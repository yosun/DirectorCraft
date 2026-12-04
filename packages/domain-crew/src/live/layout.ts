/**
 * Where things stand on the Live map. Pure: a function of the live entities only (no positions are stored), so replay draws the same map.
 * Folders are zones in a grid, the unfiled zone first. Sessions sit in their folder's zone, subagents as small ghosts beside their parent.
 * Units are the same 120 x 80 map units the Local simulator uses, so the surface's camera and minimap work unchanged.
 */
import type { Point, Rect, StateView } from '@directorcraft/core';
import { MAP, layoutFor, toMap, toPx, type Layout, type Size } from '../map';
import { ARCH, UNFILED, entityId } from './sync';

export interface Zone {
  /** Folder entity id, or UNFILED. */
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly count: number;
}
export interface LiveBody {
  readonly id: string;
  readonly kind: 'session' | 'subagent';
  readonly zone: string;
  /** Map units. */
  readonly x: number;
  readonly y: number;
  /** Ghost radius in map units. */
  readonly r: number;
  readonly parent?: string;
}
export interface LiveLayout {
  readonly zones: readonly Zone[];
  readonly bodies: readonly LiveBody[];
}

const HEADER = 5.5;
const PAD = 1.2;
const GAP = 1.4;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const byKey = <T,>(f: (x: T) => string) => (a: T, b: T) => (f(a) < f(b) ? -1 : f(a) > f(b) ? 1 : 0);

/** Radius and grid of `n` cells in an inner box: the biggest ghost (max 6 units) for which every session fits. */
function fit(n: number, w: number, h: number): { r: number; cols: number; cw: number; ch: number } {
  for (let r = 6; r >= 0.9; r -= 0.1) {
    const cw = r * 4.4;
    const ch = r * 3.2;
    const cols = Math.max(1, Math.floor(w / cw));
    if (Math.ceil(n / cols) * ch <= h) return { r, cols, cw, ch };
  }
  // Too many for the map: the smallest ghosts, in as many columns as fit. shortcut: they overflow the zone bottom past ~300 sessions.
  const r = 0.9;
  return { r, cols: Math.max(1, Math.floor(w / (r * 4.4))), cw: r * 4.4, ch: r * 3.2 };
}

export function liveLayout(view: Pick<StateView, 'entities'>): LiveLayout {
  const all = view.entities({ domain: 'crew' });
  const folders = all.filter((e) => e.archetype === ARCH.folder).sort(byKey((e) => `${str(e.props.name).toLowerCase()}\u0000${e.id}`));
  const sessions = all.filter((e) => e.archetype === ARCH.session);
  const subs = all.filter((e) => e.archetype === ARCH.subagent);
  const folderOf = (folderId: unknown): string => (typeof folderId === 'string' && folders.some((f) => f.id === entityId.folder(folderId)) ? entityId.folder(folderId) : UNFILED);

  const zoneIds = [UNFILED, ...folders.map((f) => f.id)];
  const cols = Math.ceil(Math.sqrt((zoneIds.length * MAP.w) / MAP.h));
  const rows = Math.ceil(zoneIds.length / cols);
  const cellW = MAP.w / cols;
  const cellH = MAP.h / rows;

  const bySession = new Map<string, typeof sessions>();
  for (const s of sessions) {
    const z = folderOf(s.props.folderId);
    bySession.set(z, [...(bySession.get(z) ?? []), s]);
  }
  const subsOf = new Map<string, typeof subs>();
  const orphans: typeof subs = [];
  for (const a of subs) {
    const parent = typeof a.props.parentSessionId === 'string' ? entityId.session(a.props.parentSessionId) : '';
    if (parent && sessions.some((s) => s.id === parent)) subsOf.set(parent, [...(subsOf.get(parent) ?? []), a]);
    else orphans.push(a);
  }

  const zones: Zone[] = [];
  const bodies: LiveBody[] = [];
  zoneIds.forEach((id, i) => {
    const x = (i % cols) * cellW + PAD;
    const y = Math.floor(i / cols) * cellH + PAD;
    const w = cellW - 2 * PAD;
    const h = cellH - 2 * PAD;
    const members = (bySession.get(id) ?? []).sort(byKey((e) => str(e.props.remoteId)));
    const loose = id === UNFILED ? orphans.sort(byKey((e) => str(e.props.remoteId))) : [];
    zones.push({ id, name: id === UNFILED ? 'No folder' : str(folders.find((f) => f.id === id)?.props.name) || 'Folder', x, y, w, h, count: members.length });
    const cells = members.length + loose.length;
    const g = fit(Math.max(1, cells), w - 2 * GAP, h - HEADER - GAP);
    const place = (e: (typeof sessions)[number], k: number, kind: 'session' | 'subagent') => {
      const cx = x + GAP + (k % g.cols) * g.cw + g.r * 1.2;
      const cy = y + HEADER + Math.floor(k / g.cols) * g.ch + g.r * 1.1;
      bodies.push({ id: e.id, kind, zone: id, x: cx, y: cy, r: g.r });
      (subsOf.get(e.id) ?? []).sort(byKey((a) => str(a.props.remoteId))).forEach((a, j) => {
        const sr = g.r * 0.5;
        bodies.push({ id: a.id, kind: 'subagent', zone: id, x: cx + g.r * 1.55 + (j % 2) * sr * 1.5, y: cy - g.r * 0.1 + Math.floor(j / 2) * sr * 1.6, r: sr, parent: e.id });
      });
    };
    members.forEach((e, k) => place(e, k, 'session'));
    loose.forEach((e, k) => place(e, members.length + k, 'subagent'));
  });
  return { zones, bodies };
}

const SLACK = 4;

export function createLiveContract(size: Size) {
  const layout: Layout = layoutFor(size);
  const px = (b: LiveBody): Point => toPx(layout, b);
  return {
    hitTest(point: Point, view: StateView): string | null {
      const hit = liveLayout(view).bodies
        .map((b) => ({ b, c: px(b) }))
        .filter(({ b, c }) => Math.hypot(point.x - c.x, point.y - c.y) <= b.r * layout.scale * 1.1 + SLACK)
        .sort((a, b) => Math.hypot(point.x - a.c.x, point.y - a.c.y) - Math.hypot(point.x - b.c.x, point.y - b.c.y));
      return hit[0]?.b.id ?? null;
    },
    entitiesInRect(rect: Rect, view: StateView): string[] {
      return liveLayout(view).bodies
        .filter((b) => {
          const c = px(b);
          const r = b.r * layout.scale;
          return c.x + r >= rect.x && c.x - r <= rect.x + rect.w && c.y + r >= rect.y && c.y - r <= rect.y + rect.h;
        })
        .map((b) => b.id);
    },
    /** A folder zone (or the unfiled zone) under the point: the target of "move the selected sessions here". */
    pick(targetType: string, point: Point, view: StateView): Record<string, unknown> | null {
      if (targetType !== 'crew-folder') return null;
      const m = toMap(layout, point);
      const z = liveLayout(view).zones.find((q) => m.x >= q.x && m.x <= q.x + q.w && m.y >= q.y && m.y <= q.y + q.h);
      return z ? { type: 'crew-folder', id: z.id } : null;
    },
    toWorld: (point: Point): Point => toMap(layout, point),
  };
}
