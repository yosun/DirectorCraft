import type { Point } from '@directorcraft/core';

export type AlertKind = 'info' | 'attack' | 'complete' | 'warn';

/** What a domain or driver reports: "Your base is under attack", "Barracks complete". `at` is a world point the camera can jump to. */
export interface AlertInput {
  readonly text: string;
  readonly kind?: AlertKind;
  readonly at?: Point;
  readonly entityId?: string;
  /** Name of a sound for the host to play. The surface never plays audio; it calls the registered `sound` hook when the player allows it. */
  readonly sound?: string;
  /** Alerts with the same key inside the dedupe window fold into one row with a count. Default: kind and text. */
  readonly key?: string;
}

export interface Alert {
  readonly id: number;
  readonly text: string;
  readonly kind: AlertKind;
  readonly at?: Point;
  readonly entityId?: string;
  readonly key: string;
  /** How many times it happened inside the window. */
  readonly count: number;
  /** Time of the latest occurrence (ms). */
  readonly time: number;
}

export const FEED_MAX = 50;
export const JUMP_DEPTH = 8;

/**
 * The alert feed (G-RTS-60): a bounded list in view state, an "under attack" style dedupe, an eight-deep jump history for the
 * jump-to-alert key, and a ping hook for the minimap. Pure data plus listeners; no DOM, no audio.
 */
export interface AlertFeed {
  notify(a: AlertInput): Alert;
  list(): readonly Alert[];
  /** Snapshot that changes on every change (for useSyncExternalStore). */
  version(): number;
  subscribe(fn: () => void): () => void;
  /** Called for every alert that carries a world point, repeats included, so a minimap can ping where it is happening now. */
  onPing(fn: (a: Alert) => void): () => void;
  /** World point of the next alert to jump to: newest first, then older ones (up to eight), wrapping. Null when no alert has a position. */
  nextJump(): { readonly alert: Alert; readonly at: Point } | null;
  clear(): void;
  configure(o: { readonly dedupeMs?: number; readonly now?: () => number; readonly sound?: ((name: string) => void) | undefined }): void;
  /** The player has used the page, so a browser allows sound. Sound is silent before this. */
  markGesture(): void;
  setMuted(muted: boolean): void;
}

export function createAlertFeed(now: () => number = () => Date.now()): AlertFeed {
  let clock = now;
  let dedupeMs = 8000;
  let sound: ((name: string) => void) | undefined;
  let gesture = false;
  let muted = false;
  let items: Alert[] = [];
  let seq = 0;
  let ver = 0;
  let jump = -1;
  const subs = new Set<() => void>();
  const pings = new Set<(a: Alert) => void>();
  const emit = () => {
    ver++;
    subs.forEach((s) => s());
  };
  return {
    notify(a) {
      const kind = a.kind ?? 'info';
      const key = a.key ?? `${kind}:${a.text}`;
      const t = clock();
      const prev = [...items].reverse().find((x) => x.key === key && t - x.time <= dedupeMs);
      let out: Alert;
      if (prev) {
        out = { ...prev, count: prev.count + 1, time: t, ...(a.at ? { at: a.at } : {}) };
        items = items.map((x) => (x === prev ? out : x));
      } else {
        out = { id: ++seq, text: a.text, kind, key, count: 1, time: t, ...(a.at ? { at: a.at } : {}), ...(a.entityId ? { entityId: a.entityId } : {}) };
        items = [...items, out].slice(-FEED_MAX);
      }
      jump = -1;
      if (a.sound && gesture && !muted) sound?.(a.sound);
      if (out.at) pings.forEach((p) => p(out));
      emit();
      return out;
    },
    list: () => items,
    version: () => ver,
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    onPing(fn) {
      pings.add(fn);
      return () => void pings.delete(fn);
    },
    nextJump() {
      const withPos = [...items].reverse().filter((x) => x.at).slice(0, JUMP_DEPTH);
      if (!withPos.length) return null;
      jump = (jump + 1) % withPos.length;
      const alert = withPos[jump]!;
      return { alert, at: alert.at! };
    },
    clear() {
      items = [];
      jump = -1;
      emit();
    },
    configure(o) {
      if (o.dedupeMs !== undefined) dedupeMs = o.dedupeMs;
      if (o.now) clock = o.now;
      sound = o.sound;
    },
    markGesture() {
      gesture = true;
    },
    setMuted(m) {
      muted = m;
    },
  };
}
