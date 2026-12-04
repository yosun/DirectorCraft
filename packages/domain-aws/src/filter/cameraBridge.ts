/**
 * Camera bridge: the filter stream asks the map to fly to a resource without importing src/render. The renderer registers the function
 * from the map view (`registerFlyTo`); search calls `flyToEntity`. With no map mounted the call does nothing and returns false.
 */
import type { StateView } from '@directorcraft/core';

type FlyTo = (x: number, y: number) => void;
let fly: FlyTo | null = null;

/** Register the function that centres the map on world tile (x, y). Returns a function that unregisters it (only if it is still the current one). */
export function registerFlyTo(fn: FlyTo): () => void {
  fly = fn;
  return () => {
    if (fly === fn) fly = null;
  };
}
/** Is a map showing (is a fly-to function registered)? */
export const hasFlyTo = (): boolean => fly !== null;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** World tile of an entity: its layout tile, or the centre of the rectangle a container occupies. */
export function positionOf(view: Pick<StateView, 'entity'>, id: string): { x: number; y: number } | null {
  const p = view.entity(id)?.props;
  if (!p) return null;
  if (finite(p['x']) && finite(p['y'])) return { x: p['x'], y: p['y'] };
  const r = p['rect'] as { x?: unknown; y?: unknown; w?: unknown; h?: unknown } | undefined;
  if (r && finite(r.x) && finite(r.y) && finite(r.w) && finite(r.h)) return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  return null;
}

/** Centre the map on a resource. False when no map is showing or the resource has no position. */
export function flyToEntity(view: Pick<StateView, 'entity'>, id: string): boolean {
  const at = positionOf(view, id);
  if (!fly || !at) return false;
  fly(at.x, at.y);
  return true;
}
