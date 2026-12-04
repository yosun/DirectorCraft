import type { StateView } from '@directorcraft/core';
import type { MinimapRenderer } from '@directorcraft/surface';
import { screenToWorld, type CameraState, type MapSize, type Size } from './camera';
import { type CanvasLike, type CreateCanvas, type Ctx2D } from './canvasTypes';
import { mix, shade, toCss, type RGB } from './color';
import { FOG_EXPLORED_ALPHA, computeFogMask, fogShroud } from './fog';
import { seenBuildings } from '../sim/fog';
import { parseEntityKey, type Entity } from '../sim/state';
import { terrainColour, terrainLook } from './terrain';
import { teamColour, type RtsTokens } from './tokens';
import type { RtsMinimapHost } from '../render3d/rendererApi';

/** Minimap geometry: the square (or any) map letterboxed into a canvas of cw x ch px. */
export interface MinimapGeom {
  /** Canvas px per tile. */
  readonly u: number;
  readonly ox: number;
  readonly oy: number;
  readonly mapW: number;
  readonly mapH: number;
  /** Tile coordinates (floats) to canvas px. */
  toCanvas(tx: number, ty: number): { x: number; y: number };
  /** Canvas px to tile coordinates, clamped to the map. */
  toTile(px: number, py: number): { x: number; y: number };
}

export function minimapGeom(cw: number, ch: number, map: MapSize): MinimapGeom {
  const u = Math.min(cw / map.w, ch / map.h);
  const ox = (cw - map.w * u) / 2;
  const oy = (ch - map.h * u) / 2;
  const clamp = (v: number, hi: number): number => Math.min(hi, Math.max(0, v));
  return {
    u,
    ox,
    oy,
    mapW: map.w,
    mapH: map.h,
    toCanvas: (tx, ty) => ({ x: ox + tx * u, y: oy + ty * u }),
    toTile: (px, py) => ({ x: clamp((px - ox) / u, map.w), y: clamp((py - oy) / u, map.h) }),
  };
}

/** The camera that a click at canvas px (px, py) asks for: same zoom, centred on that tile. */
export function minimapJump(geom: MinimapGeom, cam: CameraState, px: number, py: number): CameraState {
  const t = geom.toTile(px, py);
  return { ...cam, x: t.x, y: t.y };
}

/** The part of the map the main view shows, as a tile rectangle, for the camera frame on the minimap. */
export function cameraFrame(cam: CameraState, size: Size, map: MapSize): { x0: number; y0: number; x1: number; y1: number } {
  const a = screenToWorld(cam, size, 0, 0);
  const b = screenToWorld(cam, size, size.w, size.h);
  return { x0: Math.max(0, a.x), y0: Math.max(0, a.y), x1: Math.min(map.w, b.x), y1: Math.min(map.h, b.y) };
}

const NODE_COLOUR = (role: string, t: RtsTokens): RGB => (role === 'node-timber' ? t.ok : role === 'node-vent' ? t.textDim : t.accent);

/**
 * The minimap: terrain and fog on a one-pixel-per-tile image (redrawn every few ticks), then resource nodes, buildings and
 * units by owner colour, the camera frame, selection marks and pings. It reads only the `EngineView` and the renderer's
 * camera, so it needs no `StateView`. Enemy units in the fog are not drawn.
 */
export class RtsMinimap {
  private base: CanvasLike | null = null;
  private baseTick = -99;
  private baseKey = '';
  private fog: Uint8Array;
  private colours: RGB[] = [];
  private coloursKey = '';

  constructor(
    private readonly renderer: RtsMinimapHost,
    private readonly createCanvas: CreateCanvas,
  ) {
    const s = renderer.engine.state();
    this.fog = new Uint8Array(s.tiles.w * s.tiles.h);
  }

  private refreshBase(tk: RtsTokens): void {
    const eng = this.renderer.engine;
    const s = eng.state();
    const key = `${s.tiles.w}x${s.tiles.h}|${tk.bg.join()}|${tk.ground.join()}|${tk.accent.join()}`;
    if (this.base && this.baseKey === key && s.tick - this.baseTick < 5 && s.tick >= this.baseTick) return;
    if (!this.base || this.baseKey !== key) {
      this.base = this.createCanvas(s.tiles.w, s.tiles.h);
    }
    if (this.coloursKey !== key) {
      this.colours = eng.ruleset.terrain.map((t, i) => terrainColour(terrainLook(t), tk, i));
      this.coloursKey = key;
    }
    const g = (this.base as CanvasLike).getContext('2d') as Ctx2D;
    const img = g.createImageData(s.tiles.w, s.tiles.h);
    const d = img.data;
    const shroud = fogShroud(tk);
    if (this.fog.length !== s.tiles.w * s.tiles.h) this.fog = new Uint8Array(s.tiles.w * s.tiles.h);
    computeFogMask(s, eng.localPlayer(), this.fog);
    for (let i = 0; i < s.tiles.w * s.tiles.h; i++) {
      const f = this.fog[i] as number;
      const c = f === 0 ? (this.colours[s.tiles.terrain[i] as number] as RGB) : f === FOG_EXPLORED_ALPHA ? mix(this.colours[s.tiles.terrain[i] as number] as RGB, shroud, 0.55) : shroud;
      d[i * 4] = c[0];
      d[i * 4 + 1] = c[1];
      d[i * 4 + 2] = c[2];
      d[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    this.baseKey = key;
    this.baseTick = s.tick;
  }

  /** Paints the minimap into `canvas`. `selection` holds core entity keys. */
  render(canvas: CanvasLike, selection: readonly string[], nowMs: number): void {
    const g = canvas.getContext('2d') as Ctx2D | null;
    const tk = this.renderer.tokens;
    if (!g || !tk) return;
    const eng = this.renderer.engine;
    const s = eng.state();
    const map = { w: s.tiles.w, h: s.tiles.h };
    this.refreshBase(tk);
    const geom = minimapGeom(canvas.width, canvas.height, map);
    g.fillStyle = toCss(shade(tk.bg, -0.3));
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.imageSmoothingEnabled = false;
    g.drawImage(this.base as unknown as CanvasImageSource, 0, 0, map.w, map.h, geom.ox, geom.oy, map.w * geom.u, map.h * geom.u);

    const sel = new Set<number>();
    for (const k of selection) {
      const p = parseEntityKey(k);
      if (p) sel.add(p.id);
    }
    // dots batched per colour: nodes, then buildings (3 px), then units (2 px)
    const groups = new Map<string, { colour: RGB; size: number; rects: number[] }>();
    const add = (key: string, colour: RGB, size: number, tx: number, ty: number): void => {
      let gr = groups.get(key);
      if (!gr) groups.set(key, (gr = { colour, size, rects: [] }));
      const p = geom.toCanvas(tx, ty);
      gr.rects.push(p.x - size / 2, p.y - size / 2);
    };
    const marks: Array<[number, number, number]> = [];
    for (const k in s.entities) {
      const e = s.entities[k] as Entity;
      if (e.kind === 'projectile' || e.kind === 'corpse') continue;
      const vis = eng.entityVisibility(e);
      if (vis === 'hidden' || (vis === 'remembered' && (e.kind === 'unit' || e.kind === 'building'))) continue;
      const tx = e.x / 1000;
      const ty = e.y / 1000;
      const dot = e.kind === 'unit' ? 2 : 3;
      if (e.kind === 'resource') add(`n:${e.role}`, NODE_COLOUR(e.role, tk), 2, tx, ty);
      else add(`${e.kind}:${e.owner}`, e.owner >= 0 ? teamColour(tk, e.owner) : tk.warn, dot, tx, ty);
      if (sel.has(e.id)) marks.push([tx, ty, dot + 3]);
    }
    // buildings seen earlier and not in view now: the last seen place (also the ones destroyed since)
    for (const b of seenBuildings(s, eng.localPlayer())) {
      const live = s.entities[b.id];
      if (live && eng.entityVisibility(live) === 'visible') continue;
      add(`building:${b.o}`, b.o >= 0 ? teamColour(tk, b.o) : tk.warn, 3, b.x / 1000, b.y / 1000);
    }
    for (const gr of groups.values()) {
      g.fillStyle = toCss(gr.colour);
      g.beginPath();
      for (let i = 0; i < gr.rects.length; i += 2) g.rect(gr.rects[i] as number, gr.rects[i + 1] as number, gr.size, gr.size);
      g.fill();
    }
    if (marks.length > 0) {
      g.strokeStyle = toCss(tk.select);
      g.lineWidth = 1;
      g.beginPath();
      for (const [tx, ty, r] of marks) {
        const p = geom.toCanvas(tx, ty);
        g.rect(p.x - r / 2, p.y - r / 2, r, r);
      }
      g.stroke();
    }
    // camera frame
    g.strokeStyle = toCss(tk.text);
    g.lineWidth = 1.5;
    const quad = this.renderer.visibleQuad?.();
    if (quad && quad.length >= 3) {
      // a tilted view sees a trapezoid of ground: draw it as it is, kept on the map
      g.beginPath();
      quad.forEach((q, i) => {
        const c = geom.toCanvas(Math.min(map.w, Math.max(0, q.x)), Math.min(map.h, Math.max(0, q.y)));
        if (i === 0) g.moveTo(c.x, c.y);
        else g.lineTo(c.x, c.y);
      });
      g.closePath();
      g.stroke();
    } else {
      const f = cameraFrame(this.renderer.camera.get(), this.renderer.viewport, map);
      const a = geom.toCanvas(f.x0, f.y0);
      const b = geom.toCanvas(f.x1, f.y1);
      g.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
    }
    // pings
    for (const p of this.renderer.activePings(nowMs)) {
      const c = geom.toCanvas(p.x, p.y);
      const age = (nowMs - p.born) / 900;
      g.globalAlpha = 1 - age;
      g.strokeStyle = toCss(p.kind === 'move' ? tk.ok : p.kind === 'target' ? tk.target : tk.bad);
      g.lineWidth = 2;
      g.beginPath();
      g.arc(c.x, c.y, 3 + 8 * age, 0, Math.PI * 2);
      g.stroke();
    }
    g.globalAlpha = 1;
  }
}

export interface MinimapInputOptions {
  readonly renderer: RtsMinimapHost;
  /** Right-click on the minimap: a command at this world point (milli-tiles). Optional. */
  readonly onOrder?: (point: { x: number; y: number }) => void;
}

/**
 * Click or drag on the minimap moves the camera; right-click gives `onOrder`; the arrow keys pan. Returns the cleanup.
 * The canvas is marked as an application region with a plain-words label, and made focusable.
 */
export function attachMinimapInput(canvas: HTMLCanvasElement, opts: MinimapInputOptions): () => void {
  const r = opts.renderer;
  const toCanvasPx = (ev: PointerEvent | MouseEvent): { x: number; y: number } => {
    const box = canvas.getBoundingClientRect();
    return { x: ((ev.clientX - box.left) / Math.max(1, box.width)) * canvas.width, y: ((ev.clientY - box.top) / Math.max(1, box.height)) * canvas.height };
  };
  const geom = (): MinimapGeom => {
    const s = r.engine.state();
    return minimapGeom(canvas.width, canvas.height, { w: s.tiles.w, h: s.tiles.h });
  };
  const jump = (ev: PointerEvent): void => {
    const p = toCanvasPx(ev);
    r.setCamera(minimapJump(geom(), r.camera.get(), p.x, p.y));
  };
  const down = (ev: PointerEvent): void => {
    if (ev.button === 0) {
      canvas.setPointerCapture?.(ev.pointerId);
      jump(ev);
    }
  };
  const move = (ev: PointerEvent): void => {
    if (ev.buttons & 1) jump(ev);
  };
  const ctxMenu = (ev: MouseEvent): void => {
    if (!opts.onOrder) return;
    ev.preventDefault();
    const p = toCanvasPx(ev);
    const t = geom().toTile(p.x, p.y);
    opts.onOrder({ x: Math.round(t.x * 1000), y: Math.round(t.y * 1000) });
  };
  const key = (ev: KeyboardEvent): void => {
    const step = 6;
    const by: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const d = by[ev.key];
    if (!d || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    ev.preventDefault();
    const c = r.camera.get();
    r.setCamera({ ...c, x: c.x + d[0], y: c.y + d[1] });
  };
  const was = { role: canvas.getAttribute('role'), label: canvas.getAttribute('aria-label'), tab: canvas.getAttribute('tabindex') };
  canvas.setAttribute('role', 'application');
  canvas.setAttribute('aria-label', 'Minimap of the whole map. Click or drag to move the view, or use the arrow keys.');
  canvas.tabIndex = 0;
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('contextmenu', ctxMenu);
  canvas.addEventListener('keydown', key);
  return () => {
    canvas.removeEventListener('pointerdown', down);
    canvas.removeEventListener('pointermove', move);
    canvas.removeEventListener('contextmenu', ctxMenu);
    canvas.removeEventListener('keydown', key);
    for (const [k, v] of [['role', was.role], ['aria-label', was.label], ['tabindex', was.tab]] as const) v === null ? canvas.removeAttribute(k) : canvas.setAttribute(k, v);
  };
}

/** Adapts the minimap to the surface's `minimap` slot signature (it ignores `StateView`: it reads the engine). */
export function surfaceMinimap(minimap: RtsMinimap): MinimapRenderer {
  return (canvas, _view: StateView, ctx) => minimap.render(canvas as unknown as CanvasLike, ctx.selection, performance.now());
}
