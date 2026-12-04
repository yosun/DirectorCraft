/**
 * Filter AST. Plain data: it serialises to JSON and to query text (query.ts). A filter never carries a function; a user predicate is
 * referenced by the name it was registered under (predicates.ts).
 */
export const FACET_OPS = ['eq', 'in', 'contains', 'gt', 'gte', 'lt', 'lte', 'exists'] as const;
export type FacetOp = (typeof FACET_OPS)[number];
/** over = the other end of the edge points at the target ("depends on X"); out = the target points at it ("X depends on"); both = either way. */
export type RelDirection = 'in' | 'out' | 'both';

export type FacetValue = string | number | boolean;

export type Filter =
  | { readonly kind: 'and'; readonly args: readonly Filter[] }
  | { readonly kind: 'or'; readonly args: readonly Filter[] }
  | { readonly kind: 'not'; readonly arg: Filter }
  /** `value` is a list for `in`, absent for `exists`, a number for the numeric comparisons. */
  | { readonly kind: 'facet'; readonly name: string; readonly op: FacetOp; readonly value?: FacetValue | readonly FacetValue[] }
  /** Case-insensitive search over name, id, ARN and tag values. */
  | { readonly kind: 'text'; readonly value: string }
  /**
   * `target` is an entity id or a name (resolved when the filter is evaluated, so a saved filter survives a reload).
   * `in`: entities that depend on the target (an edge leads from them toward it, directly or in up to `hops` steps).
   * `out`: what the target depends on. `both`: either way. `relation` limits it to one edge type.
   */
  | { readonly kind: 'related'; readonly target: string; readonly direction: RelDirection; readonly hops: number; readonly relation?: string }
  /** A predicate registered with `registerPredicate`. Only the name is stored. */
  | { readonly kind: 'custom'; readonly name: string };

/** The empty filter: nothing is filtered, nothing is ghosted. */
export const NO_FILTER: Filter = { kind: 'and', args: [] };

export const and = (...args: Filter[]): Filter => ({ kind: 'and', args });
export const or = (...args: Filter[]): Filter => ({ kind: 'or', args });
export const not = (arg: Filter): Filter => ({ kind: 'not', arg });
export const facet = (name: string, op: FacetOp, value?: FacetValue | readonly FacetValue[]): Filter => (value === undefined ? { kind: 'facet', name, op } : { kind: 'facet', name, op, value });
export const text = (value: string): Filter => ({ kind: 'text', value });
export const related = (target: string, direction: RelDirection = 'in', hops = 1, relation?: string): Filter => ({ kind: 'related', target, direction, hops, ...(relation ? { relation } : {}) });
export const custom = (name: string): Filter => ({ kind: 'custom', name });

/** True when the filter would let everything through (no leaf anywhere). */
export function isEmptyFilter(f: Filter): boolean {
  if (f.kind === 'and' || f.kind === 'or') return f.args.every(isEmptyFilter);
  if (f.kind === 'not') return false;
  return false;
}

/** Lifecycle states that count as "an operation is running on it". */
export const ACTIVE_LIFECYCLES: ReadonlySet<string> = new Set(['creating', 'updating', 'deleting', 'stopping']);
