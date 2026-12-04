/**
 * What the renderer needs from the filter stream, tolerant of it not being there yet:
 *  - `filterViewOf` asks `currentFilterView` from `../filter` (no filter = everything matches);
 *  - `registerFlyTo` registers the camera move with `../filter/cameraBridge` (a no-op until that file exists).
 * Both are looked up by name on the module, so this file compiles and runs with or without the filter stream's exports.
 */
import type { StateView } from '@directorcraft/core';
import * as filterModule from '../filter';
import type { FilterView } from '../world/contract';

export const NO_FILTER: FilterView = { decide: () => ({ visibility: 'match', pinnedBy: [] }), ghosted: 0, active: false };

let override: FilterView | null = null;
/** Pin a filter view regardless of the filter stream (the acceptance scene and tests). */
export const setFilterOverride = (v: FilterView | null): void => {
  override = v;
};

type FilterFn = (view: StateView, selection: readonly string[]) => FilterView;
export function filterViewOf(view: StateView, selection: readonly string[]): FilterView {
  if (override) return override;
  const fn = (filterModule as unknown as Record<string, unknown>).currentFilterView;
  if (typeof fn !== 'function') return NO_FILTER;
  try {
    return (fn as FilterFn)(view, selection);
  } catch {
    return NO_FILTER;
  }
}

type FlyTo = (x: number, y: number) => void;
const BRIDGE = import.meta.glob<{ registerFlyTo?: (fn: FlyTo) => () => void }>('../filter/cameraBridge.ts', { eager: true });
export function registerFlyTo(fn: FlyTo): () => void {
  const mod = Object.values(BRIDGE)[0];
  return mod?.registerFlyTo ? mod.registerFlyTo(fn) : () => undefined;
}
