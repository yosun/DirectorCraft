import type { Point, Rect, StateView } from '@directorcraft/core';

/** Project map in map units: 120 x 80. Workers W1..W3 cluster on the west lawn; W4 is a decoy far from them. */
export const MAP = { w: 120, h: 80 } as const;
export const WORKER_POS: Record<string, { x: number; y: number }> = { W1: { x: 22, y: 36 }, W2: { x: 30, y: 46 }, W3: { x: 24, y: 56 }, W4: { x: 78, y: 14 } };
/** Map position of a worker: fixtures from the table, added workers from the domain state (not entity props, so the inspector stays clean). */
export function workerPos(view: Pick<StateView, 'state'>, id: string): { x: number; y: number } | undefined {
  const added = (view.state.domain.crew as { workers?: Record<string, { x?: number; y?: number }> } | undefined)?.workers?.[id];
  return added?.x !== undefined && added.y !== undefined ? { x: added.x, y: added.y } : WORKER_POS[id];
}
export const OBJECTIVE_POS = { x: 92, y: 52 } as const;
export const WORKER_RADIUS = 4;
export const OBJECTIVE_HALF = { w: 10, h: 7 } as const;
/** Extra pointer slack in px so small bodies stay easy to hit. */
const SLACK = 4;

export interface Size {
  readonly w: number;
  readonly h: number;
}
export interface Layout {
  readonly scale: number;
  readonly ox: number;
  readonly oy: number;
}

export function layoutFor(size: Size): Layout {
  const scale = Math.max(0.1, Math.min(size.w / MAP.w, size.h / MAP.h));
  return { scale, ox: (size.w - MAP.w * scale) / 2, oy: (size.h - MAP.h * scale) / 2 };
}
export const toPx = (l: Layout, p: Point): Point => ({ x: l.ox + p.x * l.scale, y: l.oy + p.y * l.scale });
export const toMap = (l: Layout, p: Point): Point => ({ x: (p.x - l.ox) / l.scale, y: (p.y - l.oy) / l.scale });

export interface Body {
  readonly id: string;
  readonly kind: 'worker' | 'objective';
  readonly cx: number;
  readonly cy: number;
}

/** Entities of this domain with their map position (px), in draw order. */
export function bodies(view: StateView, layout: Layout): Body[] {
  return view.entities({ domain: 'crew' }).flatMap((e) => {
    const at = e.archetype === 'objective' ? OBJECTIVE_POS : workerPos(view, e.id);
    const x = Number(at?.x);
    const y = Number(at?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return [];
    const c = toPx(layout, { x, y });
    return [{ id: e.id, kind: e.archetype === 'objective' ? ('objective' as const) : ('worker' as const), cx: c.x, cy: c.y }];
  });
}

const hitBody = (b: Body, p: Point, l: Layout): boolean =>
  b.kind === 'worker'
    ? Math.hypot(p.x - b.cx, p.y - b.cy) <= WORKER_RADIUS * l.scale + SLACK
    : Math.abs(p.x - b.cx) <= OBJECTIVE_HALF.w * l.scale + SLACK && Math.abs(p.y - b.cy) <= OBJECTIVE_HALF.h * l.scale + SLACK;

const hitRect = (b: Body, r: Rect, l: Layout): boolean => {
  const hw = b.kind === 'worker' ? WORKER_RADIUS * l.scale : OBJECTIVE_HALF.w * l.scale;
  const hh = b.kind === 'worker' ? WORKER_RADIUS * l.scale : OBJECTIVE_HALF.h * l.scale;
  return b.cx + hw >= r.x && b.cx - hw <= r.x + r.w && b.cy + hh >= r.y && b.cy - hh <= r.y + r.h;
};

/** Renderer contract bound to a viewport size (hit-testing needs the px layout). */
export function createMapContract(size: Size) {
  const layout = layoutFor(size);
  return {
    hitTest(point: Point, view: StateView): string | null {
      const hit = bodies(view, layout).filter((b) => hitBody(b, point, layout));
      // nearest centre wins so overlapping slack never steals a click
      hit.sort((a, b) => Math.hypot(point.x - a.cx, point.y - a.cy) - Math.hypot(point.x - b.cx, point.y - b.cy));
      return hit[0]?.id ?? null;
    },
    entitiesInRect(rect: Rect, view: StateView): string[] {
      return bodies(view, layout)
        .filter((b) => hitRect(b, rect, layout))
        .map((b) => b.id);
    },
    pick(targetType: string, point: Point, view: StateView): Record<string, unknown> | null {
      if (targetType !== 'work-objective') return null;
      const b = bodies(view, layout).find((x) => x.kind === 'objective' && hitBody(x, point, layout));
      return b ? { type: 'work-objective', id: b.id } : null;
    },
    toWorld: (point: Point): Point => toMap(layout, point),
  };
}

/** Default size used by the static contract until the mounted component binds the real one. */
export const DEFAULT_SIZE: Size = { w: 960, h: 640 };
