/**
 * Query language for the filter bar:
 *   env:prod region:us-west-2 health:critical cost>200 util<0.1 type:lambda tag:Owner=ana name:web not:stopped
 *   depends:web hops:2        (resources that depend on "web", up to 2 steps away)
 *   uses:db   near:db         (what "db" depends on; either direction)
 *   a OR b   (a b) OR c   NOT (a b)   has:findings   is:<registered predicate>   region:us-east-1,us-west-2
 * Implicit AND; OR binds weaker than AND; quote a value that contains spaces or punctuation: name:"web server".
 * `print(parse(text))` is the canonical spelling and parses back to the same filter.
 */
import { HEALTHS, LIFECYCLES, EXPOSURES } from '../world/contract';
import { knownFacetNames, resolveFacet, TAG_PREFIX, type FacetDef } from './facets';
import { getPredicate, predicateNames } from './predicates';
import { NO_FILTER, type FacetOp, type FacetValue, type Filter, type RelDirection } from './types';

export type ParseResult = { readonly ok: true; readonly filter: Filter } | { readonly ok: false; readonly error: string; readonly at: number };

class QueryError extends Error {
  constructor(message: string, readonly at: number) {
    super(message);
  }
}

// ------------------------------------------------------------------ lexer
type Tok = { readonly t: '('; readonly at: number } | { readonly t: ')'; readonly at: number } | { readonly t: 'word'; readonly raw: string; readonly at: number };

function lex(s: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    if (/\s/.test(c)) i++;
    else if (c === '(') out.push({ t: '(', at: i++ });
    else if (c === ')') out.push({ t: ')', at: i++ });
    else {
      const at = i;
      let inQ = false;
      let raw = '';
      for (; i < s.length; i++) {
        const ch = s[i]!;
        if (inQ) {
          if (ch === '\\' && i + 1 < s.length) raw += ch + s[++i]!;
          else {
            raw += ch;
            if (ch === '"') inQ = false;
          }
          continue;
        }
        if (/\s/.test(ch) || ch === ')') break;
        if (ch === '(' && raw.toLowerCase() === 'not:') break; // not:(a OR b)
        if (ch === '"') inQ = true;
        raw += ch;
      }
      if (inQ) throw new QueryError('A quote is not closed. Add a closing " or remove it.', at);
      out.push({ t: 'word', raw, at });
    }
  }
  return out;
}

/** Index of the first `chars` character outside quotes, or -1. */
function indexOfUnquoted(raw: string, chars: string, from = 0): number {
  let inQ = false;
  for (let i = from; i < raw.length; i++) {
    const ch = raw[i]!;
    if (inQ) {
      if (ch === '\\') i++;
      else if (ch === '"') inQ = false;
    } else if (ch === '"') inQ = true;
    else if (chars.includes(ch)) return i;
  }
  return -1;
}
function splitUnquoted(raw: string, sep: string): string[] {
  const parts: string[] = [];
  let from = 0;
  for (let i = indexOfUnquoted(raw, sep); i >= 0; i = indexOfUnquoted(raw, sep, from)) {
    parts.push(raw.slice(from, i));
    from = i + 1;
  }
  parts.push(raw.slice(from));
  return parts;
}
/** Remove quotes and backslash escapes: `"a \"b\""` -> `a "b"`. */
function unquote(raw: string): string {
  let out = '';
  let inQ = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '"') inQ = !inQ;
    else if (inQ && ch === '\\' && i + 1 < raw.length) out += raw[++i]!;
    else out += ch;
  }
  return out;
}

// ------------------------------------------------------------------ parser
/** A bare word that names a state is shorthand for that facet: `stopped` = `lifecycle:stopped`. `unknown` is in several sets and stays text. */
const SUGAR = new Map<string, { facet: string; value: string }>();
for (const [facet, values] of [['lifecycle', LIFECYCLES], ['health', HEALTHS], ['exposure', EXPOSURES]] as const) {
  for (const v of values) SUGAR.set(v, SUGAR.has(v) ? { facet: '', value: v } : { facet, value: v });
}
for (const [k, v] of [...SUGAR]) if (!v.facet) SUGAR.delete(k);

const KEY_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
const RELATED_KEYS: Record<string, RelDirection> = { depends: 'in', uses: 'out', near: 'both' };

type Mod = { readonly mod: 'hops' | 'via'; readonly value: string; readonly at: number };
type Parsed = Filter | Mod;
const isMod = (p: Parsed): p is Mod => 'mod' in p;

function typedValue(def: FacetDef, raw: string, at: number): FacetValue {
  const v = unquote(raw);
  if (def.type === 'number') {
    if (v.trim() === '' || !Number.isFinite(Number(v))) throw new QueryError(`${def.short ?? def.key} compares numbers, but "${v}" is not a number.`, at);
    return Number(v);
  }
  if (def.type === 'boolean') {
    const l = v.toLowerCase();
    if (l !== 'true' && l !== 'false') throw new QueryError(`${def.short ?? def.key} is true or false, not "${v}".`, at);
    return l === 'true';
  }
  return v;
}

function facetFromWord(key: string, op: string, rest: string, at: number): Filter {
  const def = resolveFacet(key);
  if (!def) throw new QueryError(`"${key}" is not a filter I know. Known filters: ${knownFacetNames().join(', ')}, has:<filter>, is:<name>, depends:<name>, uses:<name>, near:<name>.`, at);
  const name = def.key;
  if (op === ':' || op === '=' || op === '~') {
    const asContains = op === '~' || (op === ':' && def.defaultOp === 'contains');
    if (asContains) {
      if (def.type !== 'string') throw new QueryError(`${def.short ?? def.key} is a ${def.type}; use ${def.short ?? def.key}:value or a comparison like ${def.short ?? def.key}>1.`, at);
      return { kind: 'facet', name, op: 'contains', value: unquote(rest) };
    }
    const parts = splitUnquoted(rest, ',');
    if (parts.length > 1) return { kind: 'facet', name, op: 'in', value: parts.map((p) => typedValue(def, p, at)) };
    return { kind: 'facet', name, op: 'eq', value: typedValue(def, rest, at) };
  }
  if (def.type !== 'number') throw new QueryError(`Only numbers can be compared with ${op}. ${def.short ?? def.key} is ${def.type === 'string' ? 'text' : def.type}; use ${def.short ?? def.key}:value.`, at);
  const cmp: FacetOp = op === '>' ? 'gt' : op === '>=' ? 'gte' : op === '<' ? 'lt' : 'lte';
  return { kind: 'facet', name, op: cmp, value: typedValue(def, rest, at) };
}

function parseTag(rest: string, at: number): Filter {
  const sepAt = indexOfUnquoted(rest, '=~');
  const keyRaw = sepAt < 0 ? rest : rest.slice(0, sepAt);
  const key = unquote(keyRaw);
  if (key === '') throw new QueryError('A tag filter needs a key: tag:Owner=ana, or tag:Owner for "has the tag".', at);
  const name = TAG_PREFIX + key;
  if (sepAt < 0) return { kind: 'facet', name, op: 'exists' };
  const valueRaw = rest.slice(sepAt + 1);
  if (rest[sepAt] === '~') return { kind: 'facet', name, op: 'contains', value: unquote(valueRaw) };
  const parts = splitUnquoted(valueRaw, ',');
  return parts.length > 1 ? { kind: 'facet', name, op: 'in', value: parts.map(unquote) } : { kind: 'facet', name, op: 'eq', value: unquote(valueRaw) };
}

function term(raw: string, at: number): Parsed {
  if (raw.toLowerCase().startsWith('not:') && raw.length > 4) {
    const inner = term(raw.slice(4), at + 4);
    if (isMod(inner)) throw new QueryError(`${inner.mod}: cannot be negated.`, at);
    return { kind: 'not', arg: inner };
  }
  const k = indexOfUnquoted(raw, ':<>=~');
  if (k < 0) {
    const plain = unquote(raw);
    const sugar = raw.includes('"') ? undefined : SUGAR.get(plain.toLowerCase());
    return sugar ? { kind: 'facet', name: sugar.facet, op: 'eq', value: sugar.value } : { kind: 'text', value: plain };
  }
  const key = raw.slice(0, k);
  if (key === '') throw new QueryError(`Put a filter name before "${raw[k]}", for example region${raw[k]}us-east-1.`, at);
  let op = raw[k]!;
  let restFrom = k + 1;
  if ((op === '<' || op === '>') && raw[k + 1] === '=') (op += '='), restFrom++;
  const rest = raw.slice(restFrom);
  if (!KEY_RE.test(key)) throw new QueryError(`"${key}" is not a filter name. Put the value in quotes to search for text that contains "${raw[k]}".`, at);
  const lk = key.toLowerCase();
  if (lk === 'tag') {
    if (op !== ':') throw new QueryError('Write a tag filter as tag:Key=value.', at);
    return parseTag(rest, at);
  }
  if (lk === 'has') {
    if (op !== ':') throw new QueryError('Write it as has:<filter name>, for example has:findings.', at);
    const name = unquote(rest);
    const def = resolveFacet(name);
    if (!def) throw new QueryError(`has: needs a filter name. Known filters: ${knownFacetNames().join(', ')}.`, at);
    return { kind: 'facet', name: def.key, op: 'exists' };
  }
  if (lk === 'is') {
    const name = unquote(rest);
    if (!getPredicate(name)) {
      const names = predicateNames();
      throw new QueryError(names.length ? `"${name}" is not a saved condition. Available: ${names.join(', ')}.` : `There are no saved conditions yet, so is:${name} cannot be used.`, at);
    }
    return { kind: 'custom', name };
  }
  if (Object.hasOwn(RELATED_KEYS, lk)) {
    const target = unquote(rest);
    if (target === '') throw new QueryError(`${lk}: needs a resource name or id, for example ${lk}:web.`, at);
    return { kind: 'related', target, direction: RELATED_KEYS[lk]!, hops: 1 };
  }
  if (lk === 'hops' || lk === 'via') return { mod: lk, value: unquote(rest), at };
  return facetFromWord(key, op, rest, at);
}

/** hops: and via: change the related filter just before them (possibly inside not:). */
function applyMod(item: Filter | undefined, m: Mod): Filter {
  if (item?.kind === 'not') return { kind: 'not', arg: applyMod(item.arg, m) };
  if (item?.kind !== 'related') throw new QueryError(`${m.mod}: goes right after depends:<name>, uses:<name> or near:<name>.`, m.at);
  if (m.mod === 'via') {
    if (m.value === '') throw new QueryError('via: needs a relationship type, for example via:member-of.', m.at);
    return { ...item, relation: m.value };
  }
  const n = Number(m.value);
  if (!Number.isInteger(n) || n < 1 || n > 10) throw new QueryError('hops: is a whole number from 1 to 10.', m.at);
  return { ...item, hops: n };
}

function parseTokens(toks: readonly Tok[], endAt: number): Filter {
  let i = 0;
  const wordIs = (t: Tok | undefined, w: string): boolean => t?.t === 'word' && t.raw === w;

  const unary = (): Parsed => {
    const t = toks[i++];
    if (!t) throw new QueryError('The query ends too early. Add something to filter by.', endAt);
    if (t.t === ')') throw new QueryError('There is a ) without a matching (.', t.at);
    if (t.t === '(') {
      const inner = or();
      const close = toks[i++];
      if (close?.t !== ')') throw new QueryError('A ( is not closed. Add a ) at the end of the group.', t.at);
      return inner;
    }
    if (t.raw === 'NOT' || t.raw.toLowerCase() === 'not:') {
      const arg = unary();
      if (isMod(arg)) throw new QueryError(`${arg.mod}: cannot be negated.`, arg.at);
      return { kind: 'not', arg };
    }
    return term(t.raw, t.at);
  };
  const and = (): Filter => {
    const items: Filter[] = [];
    for (let t = toks[i]; t && t.t !== ')' && !wordIs(t, 'OR'); t = toks[i]) {
      if (wordIs(t, 'AND')) {
        i++;
        continue;
      }
      const p = unary();
      if (isMod(p)) items[items.length - 1] = applyMod(items[items.length - 1], p);
      else items.push(p);
    }
    if (items.length === 0) throw new QueryError('Add something to filter by here.', toks[i]?.at ?? endAt);
    return items.length === 1 ? items[0]! : { kind: 'and', args: items };
  };
  const or = (): Filter => {
    const items = [and()];
    while (wordIs(toks[i], 'OR')) {
      i++;
      items.push(and());
    }
    return items.length === 1 ? items[0]! : { kind: 'or', args: items };
  };

  const result = or();
  if (i < toks.length) throw new QueryError('There is a ) without a matching (.', toks[i]!.at);
  return result;
}

/** Parse query text. Empty text is the empty filter. Never throws. */
export function parse(text: string): ParseResult {
  try {
    const toks = lex(text);
    if (toks.length === 0) return { ok: true, filter: NO_FILTER };
    return { ok: true, filter: parseTokens(toks, text.length) };
  } catch (e) {
    if (e instanceof QueryError) return { ok: false, error: e.message, at: e.at };
    throw e;
  }
}

// ------------------------------------------------------------------ printer
const quoteWord = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
/** A value or key: bare when it is safe, quoted otherwise. */
const needsQuote = (s: string): boolean => s === '' || /[\s"(),\\]/.test(s);
const qv = (v: FacetValue): string => (typeof v === 'string' && needsQuote(v) ? quoteWord(v) : String(v));
const qKey = (s: string): string => (needsQuote(s) || /[=~]/.test(s) ? quoteWord(s) : s);

function printText(s: string): string {
  const reserved = s === 'AND' || s === 'OR' || s === 'NOT' || s.toLowerCase().startsWith('not:') || SUGAR.has(s.toLowerCase());
  return reserved || needsQuote(s) || /[:<>=~]/.test(s) ? quoteWord(s) : s;
}

function printFacet(f: Extract<Filter, { kind: 'facet' }>): string {
  const def = resolveFacet(f.name);
  const isTag = f.name.startsWith(TAG_PREFIX);
  const shortName = def?.short ?? def?.key ?? f.name;
  const list = Array.isArray(f.value) ? (f.value as readonly FacetValue[]) : f.value === undefined ? [] : [f.value as FacetValue];
  if (f.op === 'exists') return isTag ? `tag:${qKey(f.name.slice(TAG_PREFIX.length))}` : `has:${shortName}`;
  const one = list.length ? qv(list[0]!) : '""';
  if (isTag) {
    const k = `tag:${qKey(f.name.slice(TAG_PREFIX.length))}`;
    if (f.op === 'contains') return `${k}~${one}`;
    return `${k}=${list.map(qv).join(',')}`;
  }
  switch (f.op) {
    case 'eq':
      return `${shortName}${def?.defaultOp === 'eq' ? ':' : '='}${one}`;
    case 'in':
      return `${shortName}${def?.defaultOp === 'eq' ? ':' : '='}${list.map(qv).join(',')}`;
    case 'contains':
      return `${shortName}${def?.defaultOp === 'contains' ? ':' : '~'}${one}`;
    case 'gt':
      return `${shortName}>${one}`;
    case 'gte':
      return `${shortName}>=${one}`;
    case 'lt':
      return `${shortName}<${one}`;
    default:
      return `${shortName}<=${one}`;
  }
}

/** Canonical query text of a filter. */
export function print(f: Filter): string {
  switch (f.kind) {
    case 'and':
      return f.args.map((c) => (c.kind === 'and' || c.kind === 'or' ? `(${print(c)})` : print(c))).join(' ');
    case 'or':
      return f.args.map((c) => (c.kind === 'or' ? `(${print(c)})` : print(c))).join(' OR ');
    case 'not': {
      if (f.arg.kind === 'and' || f.arg.kind === 'or') return `NOT (${print(f.arg)})`;
      const inner = print(f.arg);
      return inner.startsWith('NOT ') ? `NOT ${inner}` : `not:${inner}`;
    }
    case 'facet':
      return printFacet(f);
    case 'text':
      return printText(f.value);
    case 'custom':
      return `is:${qv(f.name)}`;
    case 'related': {
      const key = f.direction === 'in' ? 'depends' : f.direction === 'out' ? 'uses' : 'near';
      return `${key}:${qv(f.target)}${f.hops !== 1 ? ` hops:${f.hops}` : ''}${f.relation ? ` via:${qv(f.relation)}` : ''}`;
    }
  }
}
