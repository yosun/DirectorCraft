import type { Point, Rect } from '@directorcraft/core';

/** What the pointer state machine asks the surface to do. The renderer owns hit-testing; this owns the gestures. */
export type PointerAction =
  | { type: 'select'; ids: string[] }
  | { type: 'toggle'; id: string }
  | { type: 'add'; ids: string[] }
  | { type: 'clear' }
  | { type: 'drag'; rect: Rect | null }
  | { type: 'hover'; id: string | null }
  | { type: 'pick'; point: Point; button: 'left' | 'right'; shift?: true }
  | { type: 'place'; point: Point; shift?: true }
  | { type: 'placeMove'; point: Point }
  | { type: 'context'; point: Point; shift?: true }
  /** A selected unit was dragged and released at `point`: send the selection there, like a right-click. `rect` is the drag box, used when nothing there can be commanded (it then box-selects as usual). */
  | { type: 'drop'; point: Point; rect: Rect }
  | { type: 'cancel' }
  /** Double-click, or Ctrl-click, on an entity: select every entity of its kind that is on screen (`add` keeps the current selection too). */
  | { type: 'selectType'; id: string; add: boolean };

export type PointerMode = 'select' | 'armed' | 'placing';

export interface PointerHost {
  hitTest(p: Point): string | null;
  entitiesInRect(r: Rect): string[];
  mode(): PointerMode;
  /** True when a left-drag that starts on this (selected) entity should carry the selection to the release point instead of box-selecting. */
  carries?(id: string): boolean;
}

export interface PointerInput {
  readonly point: Point;
  readonly shift: boolean;
  /** Ctrl or Cmd held. Only set by a surface that has the select-kind gesture switched on. */
  readonly ctrl?: boolean;
  /** Milliseconds, any origin, for double-click timing. Without it a double-click is never recognised (the machine has no clock of its own). */
  readonly t?: number;
}

export const DRAG_THRESHOLD = 4;
/** Two clicks on the same entity this close in time are a double-click. */
export const DOUBLE_CLICK_MS = 350;

export function rectOf(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

/**
 * Click selects, Shift-click toggles, drag box-selects (Shift-drag adds), right-click acts on the armed/default command.
 * A drag that starts on a selected unit (when the host says it `carries`) drops the selection at the release point.
 * Armed mode: a left click picks the target. Placing mode: a left click places, right-click cancels.
 * Pure state machine: no DOM, no timers.
 */
export function createPointerMachine(host: PointerHost) {
  let pressed: { start: Point; shift: boolean; dragging: boolean; carry: boolean } | null = null;
  let lastClick: { id: string; t: number } | null = null;
  return {
    down(i: PointerInput): PointerAction[] {
      const hit = host.mode() === 'select' && !i.shift ? host.hitTest(i.point) : null;
      pressed = { start: i.point, shift: i.shift, dragging: false, carry: !!hit && !!host.carries?.(hit) };
      return [];
    },
    move(i: PointerInput): PointerAction[] {
      const mode = host.mode();
      if (mode === 'placing') return [{ type: 'placeMove', point: i.point }];
      if (pressed && mode === 'select') {
        const dx = i.point.x - pressed.start.x;
        const dy = i.point.y - pressed.start.y;
        if (pressed.dragging || Math.hypot(dx, dy) >= DRAG_THRESHOLD) {
          pressed.dragging = true;
          return [{ type: 'drag', rect: rectOf(pressed.start, i.point) }];
        }
        return [];
      }
      return pressed ? [] : [{ type: 'hover', id: host.hitTest(i.point) }];
    },
    up(i: PointerInput): PointerAction[] {
      const p = pressed;
      pressed = null;
      if (!p) return [];
      const mode = host.mode();
      if (mode === 'placing') return [{ type: 'place', point: i.point, ...(i.shift ? { shift: true as const } : {}) }];
      if (mode === 'armed') return [{ type: 'pick', point: i.point, button: 'left', ...(i.shift ? { shift: true as const } : {}) }];
      if (p.dragging && p.carry) return [{ type: 'drag', rect: null }, { type: 'drop', point: i.point, rect: rectOf(p.start, i.point) }];
      if (p.dragging) {
        const ids = host.entitiesInRect(rectOf(p.start, i.point));
        return [{ type: 'drag', rect: null }, p.shift ? { type: 'add', ids } : { type: 'select', ids }];
      }
      const hit = host.hitTest(i.point);
      if (hit && i.ctrl) {
        lastClick = null;
        return [{ type: 'selectType', id: hit, add: p.shift }];
      }
      if (hit && i.t !== undefined) {
        const double = lastClick?.id === hit && i.t - lastClick.t <= DOUBLE_CLICK_MS && i.t >= lastClick.t;
        lastClick = double ? null : { id: hit, t: i.t };
        if (double) return [{ type: 'selectType', id: hit, add: p.shift }];
      }
      if (hit) return [p.shift ? { type: 'toggle', id: hit } : { type: 'select', ids: [hit] }];
      lastClick = null;
      return p.shift ? [] : [{ type: 'clear' }];
    },
    contextmenu(i: PointerInput): PointerAction[] {
      pressed = null;
      const mode = host.mode();
      if (mode === 'placing') return [{ type: 'cancel' }];
      if (mode === 'armed') return [{ type: 'pick', point: i.point, button: 'right', ...(i.shift ? { shift: true as const } : {}) }];
      return [{ type: 'context', point: i.point, ...(i.shift ? { shift: true as const } : {}) }];
    },
    leave(): PointerAction[] {
      pressed = null;
      return [{ type: 'drag', rect: null }, { type: 'hover', id: null }];
    },
  };
}
