import type { Schema } from '@directorcraft/core';

export interface ParamFieldBase {
  readonly name: string;
  /** Human label: the schema `.describe()` text when present, else the name with spaces ("shotLength" -> "shot length"). */
  readonly label: string;
  /** True when the field may be left empty (optional, or has a default). */
  readonly optional: boolean;
  /** Schema default, used to prefill the form. */
  readonly default?: unknown;
}
export type ParamField =
  | (ParamFieldBase & { kind: 'text' })
  | (ParamFieldBase & { kind: 'number'; min?: number; max?: number; integer: boolean })
  | (ParamFieldBase & { kind: 'boolean' })
  | (ParamFieldBase & { kind: 'enum'; options: string[] });

interface ZodLike {
  def?: { type?: string; innerType?: ZodLike; entries?: Record<string, string>; defaultValue?: unknown };
  shape?: Record<string, ZodLike>;
  description?: string;
  minValue?: number | null;
  maxValue?: number | null;
  isInt?: boolean;
}

function unwrap(z: ZodLike): { z: ZodLike; optional: boolean; hasDefault: boolean; default?: unknown; description?: string } {
  let optional = false;
  let hasDefault = false;
  let dflt: unknown;
  let description = z.description;
  let cur = z;
  for (let i = 0; i < 6; i++) {
    const t = cur.def?.type;
    if ((t === 'optional' || t === 'default' || t === 'prefault' || t === 'nullable') && cur.def?.innerType) {
      optional ||= t !== 'nullable';
      if (t === 'default' || t === 'prefault') {
        hasDefault = true;
        dflt = cur.def.defaultValue;
      }
      cur = cur.def.innerType;
      description ??= cur.description;
    } else break;
  }
  return { z: cur, optional, hasDefault, default: dflt, description };
}

const spaced = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();

/**
 * Derive simple form fields from a zod object of string/number/boolean/enum (a capability's args or an archetype's params).
 * shortcut: nested objects/arrays/unions are not rendered; a schema we cannot introspect yields no fields (validation still runs).
 * Upgrade: a domain that needs richer input registers a 'surface-args' resource (see contract.ts).
 */
export function paramFields(schema: Schema | undefined): ParamField[] {
  const shape = (schema as unknown as ZodLike | undefined)?.shape;
  if (!shape) return [];
  const out: ParamField[] = [];
  for (const [name, raw] of Object.entries(shape)) {
    const u = unwrap(raw);
    const t = u.z.def?.type;
    const base: ParamFieldBase = { name, label: u.description ?? spaced(name), optional: u.optional, ...(u.hasDefault ? { default: u.default } : {}) };
    if (t === 'number') {
      out.push({ ...base, kind: 'number', ...(u.z.minValue != null && Number.isFinite(u.z.minValue) ? { min: u.z.minValue } : {}), ...(u.z.maxValue != null && Number.isFinite(u.z.maxValue) ? { max: u.z.maxValue } : {}), integer: !!u.z.isInt });
    } else if (t === 'boolean') out.push({ ...base, kind: 'boolean' });
    else if (t === 'enum') out.push({ ...base, kind: 'enum', options: Object.values(u.z.def?.entries ?? {}) });
    else if (t === 'string' || t === undefined) out.push({ ...base, kind: 'text' });
    // other shapes (array, object, union, record...) are skipped: the domain supplies its own UI
  }
  return out;
}

/** Initial raw form values: the schema defaults. */
export function initialValues(fields: readonly ParamField[]): Record<string, unknown> {
  const v: Record<string, unknown> = {};
  for (const f of fields) if (f.default !== undefined) v[f.name] = f.default;
  return v;
}

// ------------------------------------------------------------------ human validation text
interface IssueLike {
  code?: string;
  message?: string;
  path?: readonly PropertyKey[];
  minimum?: number | bigint;
  maximum?: number | bigint;
  origin?: string;
  /** false for `.positive()` and `.negative()`: the bound itself is not allowed. */
  inclusive?: boolean;
  values?: readonly unknown[];
  format?: string;
}

/** Zod's stock English messages. An author-written message (e.g. "use only lowercase letters") never matches and is kept verbatim. */
const ZOD_DEFAULT = /^(Invalid input(: expected .*)?$|Too small: |Too big: |Invalid option: |Invalid string: |Invalid (email|url|uuid|regex|number|date|datetime|time|ip|cidr|base64|json|emoji)\b|Unrecognized keys?: |Invalid key |Invalid element |Number must |String must )/;

const unit = (origin: string | undefined, n: number | bigint, plural = true): string =>
  origin === 'string' ? `${n} character${plural && Number(n) !== 1 ? 's' : ''}` : origin === 'array' || origin === 'set' ? `${n} item${plural && Number(n) !== 1 ? 's' : ''}` : String(n);

/** One issue in plain words. `label` is the field's human label. Raw Zod text ("expected string, received undefined") never shows. */
export function humanIssue(issue: IssueLike, label: string): string {
  const msg = issue.message ?? '';
  if (msg && !ZOD_DEFAULT.test(msg)) return msg;
  const cap = label.charAt(0).toUpperCase() + label.slice(1);
  switch (issue.code) {
    case 'invalid_type':
      return /received undefined/.test(msg) ? `${cap} is required.` : `${cap} is not valid. Check the value.`;
    case 'too_small': {
      const n = issue.minimum ?? 0;
      return issue.origin === 'string' || issue.origin === 'array' || issue.origin === 'set'
        ? Number(n) === 1 && issue.origin === 'string' ? `${cap} is required.` : `${cap} needs at least ${unit(issue.origin, n)}.`
        : issue.inclusive === false ? `${cap} must be more than ${n}.` : `${cap} must be at least ${n}.`;
    }
    case 'too_big': {
      const n = issue.maximum ?? 0;
      return issue.origin === 'string' || issue.origin === 'array' || issue.origin === 'set' ? `${cap} can have at most ${unit(issue.origin, n)}.` : issue.inclusive === false ? `${cap} must be less than ${n}.` : `${cap} must be at most ${n}.`;
    }
    case 'invalid_value':
      return issue.values?.length ? `${cap}: pick one of ${issue.values.map(String).join(', ')}.` : `${cap} is not one of the allowed choices.`;
    case 'invalid_format':
      return `${cap} is not in the expected format.`;
    case 'unrecognized_keys':
      return 'This command was given an option it does not know.';
    default:
      return `${cap} is not valid.`;
  }
}

/** Issues of a failed parse, keyed by top-level field name ('' for whole-object issues), in plain words. */
export function humanIssues(schema: Schema | undefined, issues: readonly IssueLike[]): Record<string, string> {
  const fields = paramFields(schema);
  const out: Record<string, string> = {};
  for (const i of issues) {
    const key = i.path && i.path.length ? String(i.path[0]) : '';
    if (key in out) continue;
    const label = fields.find((f) => f.name === key)?.label ?? (key || 'value');
    out[key] = humanIssue(i, label);
  }
  return out;
}

export type ParseOutcome = { ok: true; value: unknown } | { ok: false; error: string; fieldErrors: Record<string, string> };

/** Validate raw form values against the schema. Returns parsed params, or plain-words errors (never raw Zod text). */
export function parseParams(schema: Schema | undefined, raw: Record<string, unknown>): ParseOutcome {
  if (!schema) return { ok: true, value: {} };
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) if (v !== '' && v !== undefined) cleaned[k] = v;
  const r = schema.safeParse(cleaned);
  if (r.success) return { ok: true, value: r.data };
  const fieldErrors = humanIssues(schema, r.error.issues as IssueLike[]);
  const first = Object.values(fieldErrors)[0] ?? 'These values are not valid.';
  return { ok: false, error: first, fieldErrors };
}
