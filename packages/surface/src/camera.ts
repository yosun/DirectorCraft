import type { Point, StorageLike } from '@directorcraft/core';

/** Where a renderer looks. `x`,`y` is the world point at the middle of the viewport; `zoom` 1 is the renderer's natural scale. */
export interface CameraState {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface CameraLimits {
  readonly min: number;
  readonly max: number;
  readonly initial: number;
  readonly step: number;
}
const DEFAULT_LIMITS: CameraLimits = { min: 0.25, max: 4, initial: 1, step: 1.25 };

/**
 * The camera as view state (G-RTS-58). One per domain, kept above the theme and domain switch and saved per domain in storage
 * (`dc:camera:<domain>`), so reload and switching back keep the view. Renderers read it and write it through this API; the keymap,
 * the minimap and the alert feed move it the same way.
 */
export interface CameraApi {
  get(): CameraState;
  subscribe(fn: () => void): () => void;
  set(patch: Partial<CameraState>): void;
  /** Move by a world distance (not clamped: the renderer knows the map). */
  panBy(dx: number, dy: number): void;
  /** Multiply the zoom (clamped to the domain's limits). */
  zoomBy(factor: number): void;
  centerOn(world: Point): void;
  /** Saved location in slot n (1-based), or null. */
  saved(n: number): CameraState | null;
  save(n: number): void;
  /** Go to a saved location. False when the slot is empty. */
  recall(n: number): boolean;
  reset(): void;
  readonly limits: CameraLimits;
}
export interface CameraStore extends CameraApi {
  /** Domain settings, applied when the surface mounts. */
  configure(o: { readonly zoom?: Partial<CameraLimits>; readonly start?: Point }): void;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
function readState(v: unknown): CameraState | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const [x, y, zoom] = [num(o.x), num(o.y), num(o.zoom)];
  return x === null || y === null || zoom === null || zoom <= 0 ? null : { x, y, zoom };
}

export function createCameraStore(domain: string, storage?: StorageLike): CameraStore {
  const key = `dc:camera:${domain}`;
  let limits = DEFAULT_LIMITS;
  let start: Point = { x: 0, y: 0 };
  let state: CameraState = { x: 0, y: 0, zoom: 1 };
  let slots: Record<string, CameraState> = {};
  try {
    const raw = storage?.getItem(key);
    const v: unknown = raw ? JSON.parse(raw) : null;
    const cur = readState(v);
    if (cur) state = cur;
    const sv = v && typeof v === 'object' ? (v as { saved?: unknown }).saved : null;
    if (sv && typeof sv === 'object' && !Array.isArray(sv)) {
      for (const [k, s] of Object.entries(sv)) {
        const r = /^[1-9]\d?$/.test(k) ? readState(s) : null;
        if (r) slots[k] = r;
      }
    }
  } catch {
    /* an unreadable saved camera is the default camera */
  }
  const listeners = new Set<() => void>();
  const clampZoom = (z: number) => Math.min(limits.max, Math.max(limits.min, z));
  const commit = (next: CameraState, nextSlots = slots) => {
    state = { x: next.x, y: next.y, zoom: clampZoom(next.zoom) };
    slots = nextSlots;
    try {
      storage?.setItem(key, JSON.stringify({ ...state, saved: slots }));
    } catch {
      /* the view just is not remembered */
    }
    listeners.forEach((l) => l());
  };
  return {
    get limits() {
      return limits;
    },
    get: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    set: (patch) => {
      const next = { ...state, ...patch };
      if (num(next.x) !== null && num(next.y) !== null && num(next.zoom) !== null && (next.x !== state.x || next.y !== state.y || clampZoom(next.zoom) !== state.zoom)) commit(next);
    },
    panBy(dx, dy) {
      if (num(dx) !== null && num(dy) !== null && (dx || dy)) commit({ ...state, x: state.x + dx, y: state.y + dy });
    },
    zoomBy(f) {
      if (num(f) !== null && f > 0) commit({ ...state, zoom: state.zoom * f });
    },
    centerOn: (w) => commit({ ...state, x: w.x, y: w.y }),
    saved: (n) => slots[String(n)] ?? null,
    save: (n) => commit(state, { ...slots, [String(n)]: state }),
    recall(n) {
      const s = slots[String(n)];
      if (!s) return false;
      commit(s);
      return true;
    },
    reset: () => commit({ x: start.x, y: start.y, zoom: limits.initial }),
    configure(o) {
      const had = limits;
      limits = { ...DEFAULT_LIMITS, ...(o.zoom ?? {}) };
      if (o.start) {
        const first = state.x === 0 && state.y === 0 && !storage?.getItem(key);
        start = o.start;
        if (first) state = { ...state, x: o.start.x, y: o.start.y };
      }
      if (limits !== had && clampZoom(state.zoom) !== state.zoom) state = { ...state, zoom: clampZoom(state.zoom) };
    },
  };
}

/**
 * Edge scroll direction for a pointer at `p` inside a box of `size`: -1, 0 or 1 per axis, a full push inside `margin` px of an edge.
 * Pure, so it can be tested without a browser. Returns zeros when the pointer is outside the box.
 */
export function edgeScrollVector(p: Point, size: { readonly w: number; readonly h: number }, margin: number): Point {
  if (p.x < 0 || p.y < 0 || p.x > size.w || p.y > size.h || size.w <= 0 || size.h <= 0) return { x: 0, y: 0 };
  return { x: p.x < margin ? -1 : p.x > size.w - margin ? 1 : 0, y: p.y < margin ? -1 : p.y > size.h - margin ? 1 : 0 };
}

/** The camera plus what needs to know about entities and alerts. This is `SurfaceApi.camera` and the `camera` prop of a renderer. */
export interface SurfaceCamera extends CameraApi {
  /** Centre on the middle of these entities (the ones the renderer or domain can place). False when none can be placed. */
  centerOnEntities(ids: readonly string[]): boolean;
  /** Go to the selection (the "Home" key). */
  centerOnSelection(): boolean;
  /** Jump to the newest alert with a position, then to older ones on each press (the "Space" key). False when there is none. */
  jumpToAlert(): boolean;
}
