/**
 * The filter engine. Pure and headless: no React, no DOM, no clock. It only reads entities and edges and returns a decision per entity.
 * It never changes a position, an id or any world state.
 *
 * Per entity: `match` (the filter selects it), `context` (kept at full strength so a match stays readable: a container of a match, the
 * target of a relation filter, or an entity that is always shown) or `ghost` (drawn faint and not interactive, in the same place).
 * Always shown whatever the filter says: selected, pinned, health critical, an active operation, agent activity.
 */
import type { Edge, Entity } from '@directorcraft/core';
import type { FilterDecision, FilterView } from '../world/contract';
import { facetMatches, resolveFacet, worldProps, type FacetDef } from './facets';
import { getPredicate } from './predicates';
import { scoreFields, searchEntities, searchFields, type Field } from './text';
import { ACTIVE_LIFECYCLES, isEmptyFilter, type Filter } from './types';

export interface FilterContext {
  readonly selection: readonly string[];
  readonly pinned: readonly string[] | ReadonlySet<string>;
}
/** What the engine reads. A core `StateView` satisfies it. */
export interface WorldLike {
  entities(): Entity[];
  edges(): Edge[];
}
export interface EvaluatedFilter extends FilterView {
  /** Entities that matched the filter itself (not counting context or always-visible ones). */
  readonly matched: number;
  readonly total: number;
}

/**
 * Edge types that mean "is inside": the container chain of a match stays visible. All are read child -> container.
 * shortcut: a fixed list of the edge types the AWS domain uses; a new containment edge type from the world stream is added here.
 */
export const CONTAINMENT_EDGES: ReadonlySet<string> = new Set(['in', 'part-of', 'in-zone', 'placed-in', 'member-of', 'contained-in', 'in-vpc', 'in-region', 'in-subnet']);

const NONE: readonly string[] = Object.freeze([]);
const PASS: FilterDecision = Object.freeze({ visibility: 'match', pinnedBy: NONE });

/** Why `e` is shown whatever the filter says. Order follows ALWAYS_VISIBLE_REASONS in the world contract. */
export function pinnedReasons(e: Entity, selected: ReadonlySet<string>, pinned: ReadonlySet<string>): readonly string[] {
  const out: string[] = [];
  const p = worldProps(e);
  if (selected.has(e.id)) out.push('selected');
  if (pinned.has(e.id)) out.push('pinned');
  if (p?.['health'] === 'critical') out.push('critical');
  if (p && (typeof p['operationId'] === 'string' && p['operationId'] !== '' ? true : ACTIVE_LIFECYCLES.has(String(p['lifecycle'])))) out.push('operation');
  if (p && typeof p['agent'] === 'string' && p['agent'] !== '') out.push('agent');
  return out.length ? out : NONE;
}

/** Entities a name or id points at: exact id, then exact name or resource id (any case), then the best text hits. */
export function resolveTarget(entities: readonly Entity[], target: string): string[] {
  const byId = entities.find((e) => e.id === target);
  if (byId) return [byId.id];
  const t = target.toLowerCase();
  const exact = entities.filter((e) => e.label?.toLowerCase() === t || (worldProps(e)?.['resourceId'] as string | undefined)?.toLowerCase() === t);
  if (exact.length) return exact.map((e) => e.id);
  const hits = searchEntities(entities, target, 50);
  const best = hits[0]?.score;
  return hits.filter((h) => h.score === best).map((h) => h.id);
}

/** Entities within `hops` edge steps of the seeds in the given direction, seeds excluded. */
function reach(seeds: readonly string[], dir: 'in' | 'out' | 'both', hops: number, out: Map<string, string[]>, inn: Map<string, string[]>): Set<string> {
  const seen = new Set(seeds);
  const found = new Set<string>();
  let frontier = [...seeds];
  for (let h = 0; h < hops && frontier.length; h++) {
    const next: string[] = [];
    for (const id of frontier) {
      // `in`: who depends on id = edges that end at id; `out`: what id depends on = edges that start at id.
      const lists = [dir !== 'out' ? inn.get(id) : undefined, dir !== 'in' ? out.get(id) : undefined];
      for (const list of lists) {
        if (!list) continue;
        for (const other of list) {
          if (seen.has(other)) continue;
          seen.add(other);
          found.add(other);
          next.push(other);
        }
      }
    }
    frontier = next;
  }
  return found;
}

const push = (m: Map<string, string[]>, k: string, v: string) => {
  const l = m.get(k);
  if (l) l.push(v);
  else m.set(k, [v]);
};

/** Decide every entity's visibility under `filter`. Linear in entities + edges for the relation-free part. */
export function evaluate(view: WorldLike, filter: Filter, ctx: FilterContext): EvaluatedFilter {
  const entities = view.entities();
  const selected = new Set(ctx.selection);
  const pinned = ctx.pinned instanceof Set ? (ctx.pinned as ReadonlySet<string>) : new Set(ctx.pinned);
  const decisions = new Map<string, FilterDecision>();
  const reasons = new Map<string, readonly string[]>();
  for (const e of entities) reasons.set(e.id, pinnedReasons(e, selected, pinned));

  const finish = (ghosted: number, active: boolean, matched: number): EvaluatedFilter => ({
    decide: (id) => decisions.get(id) ?? PASS,
    ghosted,
    active,
    matched,
    total: entities.length,
  });

  if (isEmptyFilter(filter)) {
    for (const e of entities) {
      const r = reasons.get(e.id)!;
      decisions.set(e.id, r === NONE ? PASS : { visibility: 'match', pinnedBy: r });
    }
    return finish(0, false, entities.length);
  }

  // Edges, indexed once. Containment edges also give each entity its containers.
  const edges = view.edges();
  const out = new Map<string, string[]>();
  const inn = new Map<string, string[]>();
  const parents = new Map<string, string[]>();
  const typed = new Map<string, { out: Map<string, string[]>; inn: Map<string, string[]> }>();
  for (const ed of edges) {
    push(out, ed.from, ed.to);
    push(inn, ed.to, ed.from);
    if (CONTAINMENT_EDGES.has(ed.type)) push(parents, ed.from, ed.to);
  }
  const edgesOfType = (type: string) => {
    let t = typed.get(type);
    if (!t) {
      t = { out: new Map(), inn: new Map() };
      for (const ed of edges) if (ed.type === type) (push(t.out, ed.from, ed.to), push(t.inn, ed.to, ed.from));
      typed.set(type, t);
    }
    return t;
  };

  // Resolve leaves once.
  const facets = new Map<Filter, FacetDef | undefined>();
  const reached = new Map<Filter, ReadonlySet<string>>();
  const seedsOfRelated = new Set<string>();
  const fieldCache = new Map<string, readonly Field[]>();
  const fieldsOf = (e: Entity): readonly Field[] => {
    let f = fieldCache.get(e.id);
    if (!f) fieldCache.set(e.id, (f = searchFields(e)));
    return f;
  };
  const prepare = (f: Filter): void => {
    switch (f.kind) {
      case 'and':
      case 'or':
        return void f.args.forEach(prepare);
      case 'not':
        return prepare(f.arg);
      case 'facet':
        return void facets.set(f, resolveFacet(f.name));
      case 'related': {
        const seeds = resolveTarget(entities, f.target);
        seeds.forEach((s) => seedsOfRelated.add(s));
        const g = f.relation ? edgesOfType(f.relation) : { out, inn };
        reached.set(f, reach(seeds, f.direction, f.hops, g.out, g.inn));
        return;
      }
      default:
    }
  };
  prepare(filter);

  const test = (f: Filter, e: Entity): boolean => {
    switch (f.kind) {
      case 'and':
        return f.args.every((c) => test(c, e));
      case 'or':
        return f.args.some((c) => test(c, e));
      case 'not':
        return !test(f.arg, e);
      case 'facet': {
        const def = facets.get(f);
        return def ? facetMatches(def, e, f.op, f.value) : false;
      }
      case 'text':
        return scoreFields(fieldsOf(e), f.value) > 0;
      case 'related':
        return reached.get(f)?.has(e.id) ?? false;
      case 'custom': {
        try {
          return getPredicate(f.name)?.(e) ?? false;
        } catch {
          return false;
        }
      }
    }
  };

  const matches = new Set<string>();
  for (const e of entities) if (test(filter, e)) matches.add(e.id);

  // Context: the containers of everything that stays visible, and the targets of relation filters.
  const context = new Set<string>(seedsOfRelated);
  const known = new Set(entities.map((e) => e.id));
  const stack: string[] = [];
  const keep = new Set<string>();
  for (const id of matches) keep.add(id);
  for (const [id, r] of reasons) if (r !== NONE) keep.add(id);
  for (const id of seedsOfRelated) keep.add(id);
  const seenUp = new Set<string>();
  for (const id of keep) {
    stack.push(id);
    seenUp.add(id);
  }
  while (stack.length) {
    for (const p of parents.get(stack.pop()!) ?? NONE) {
      if (seenUp.has(p)) continue;
      seenUp.add(p);
      if (known.has(p)) context.add(p);
      stack.push(p);
    }
  }

  let ghosted = 0;
  for (const e of entities) {
    const r = reasons.get(e.id)!;
    const visibility = matches.has(e.id) ? 'match' : context.has(e.id) || r !== NONE ? 'context' : 'ghost';
    if (visibility === 'ghost') ghosted++;
    decisions.set(e.id, { visibility, pinnedBy: r });
  }
  return finish(ghosted, true, matches.size);
}
