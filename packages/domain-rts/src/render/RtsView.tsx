import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import type { PlacementPreview, Point, Rect, RendererRegistration, StateView } from '@directorcraft/core';
import type { RendererComponentSlot, SurfaceRendererComponent, SurfaceRendererContract, SurfaceRendererProps } from '@directorcraft/surface';
import { EDGE_SCROLL_TILES_PER_SECOND, clampCamera, edgeScrollDirection, panByPixels, screenToWorld, zoomAtPixel, zoomIn, zoomOut, type CameraState, type CameraStore } from './camera';
import type { ArtImage, ArtPack } from './canvasTypes';
import type { RGB } from './color';
import type { EngineView } from './engineView';
import type { RtsRendererApi } from '../render3d/rendererApi';
import { RtsMinimap, attachMinimapInput, surfaceMinimap } from './minimap';
import { RtsRenderer, type UiState } from './renderer';
import { PLACEHOLDER_LABEL } from './placeholderArt';
import { readTokensFrom } from './tokens';
import type { Rts3dRenderer } from '../render3d/Rts3dRenderer';
import { RtsView3d, ViewToggle, type Rts3dKit } from '../render3d/RtsView3d';
import { createViewModeStore, edgeScrollBlocked, onTheMap, prefersReducedMotion, type ViewModeStore } from '../render3d/rendererApi';

export { edgeScrollBlocked, prefersReducedMotion };

export interface RtsRendererDeps {
  readonly engine: EngineView;
  readonly camera?: CameraStore;
  readonly art?: ArtPack;
  /** What to call the art when a pack is in use. addon-art says "AI generated (fal.ai)" for generated packs. */
  readonly artLabel?: string;
  readonly recolour?: (img: ArtImage, team: RGB) => ArtImage;
  /** Right-click on the minimap (world milli-tiles). The host turns it into a command. */
  readonly onMinimapOrder?: (point: { x: number; y: number }) => void;
  /** Edge scrolling of the map by this renderer. Off by default: the surface has its own opt-in edge scroll for the camera it owns. */
  readonly edgeScroll?: boolean;
  /** Where the 2D / 3D choice lives. Default: `dc:rts-view` in localStorage, `?view=` in the URL wins, 3D when WebGL is there, else 2D. */
  readonly viewMode?: ViewModeStore;
}

/** Everything R3 needs to register the map: the live renderer, its minimap, the contract and the component. */
export interface RtsRendererKit {
  /** The 2D renderer (always there). See `renderer3d` for the WebGL one. */
  readonly renderer: RtsRenderer;
  readonly minimap: RtsMinimap;
  /** The 3D renderer and its minimap, available after the first 3D view opens. */
  readonly renderer3d: Rts3dRenderer | null;
  readonly minimap3d: RtsMinimap | null;
  /** The 2D / 3D choice: read it, switch it, follow it. */
  readonly view: ViewModeStore;
  /** Delegates to whichever renderer is showing. */
  readonly contract: SurfaceRendererContract;
  readonly component: SurfaceRendererComponent;
  readonly registration: RendererRegistration;
  /** The same registration with an id, for a host that mounts both rulesets. */
  readonly dispose: () => void;
}

export function createRtsRenderer(deps: RtsRendererDeps, id = 'rts-map'): RtsRendererKit {
  const mkCanvas = (w: number, h: number): HTMLCanvasElement => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  };
  const view = deps.viewMode ?? createViewModeStore();
  const renderer = new RtsRenderer({ engine: deps.engine, camera: deps.camera, art: deps.art, recolour: deps.recolour, reducedMotion: prefersReducedMotion });
  const minimap = new RtsMinimap(renderer, mkCanvas);
  let kit3d: Rts3dKit | null = null;
  const active = (): RtsRendererApi => (view.get() === '3d' && kit3d ? kit3d.renderer : renderer);
  const activeMinimap = (): RtsMinimap => (view.get() === '3d' && kit3d ? kit3d.minimap : minimap);
  const contract: SurfaceRendererContract = {
    hitTest: (pt: Point, _v: StateView) => active().hitTest(pt),
    entitiesInRect: (r: Rect, _v: StateView) => active().entitiesInRect(r),
    pick: (type: string, pt: Point, _v: StateView) => active().pick(type, pt),
    toWorld: (pt: Point) => active().toWorld(pt),
    toViewport: (w: Point) => active().toViewport(w),
    locate: (id: string) => active().locate(id),
    snap: (w: Point, ctx: { readonly archetypeId: string }) => active().snap(w, ctx.archetypeId),
    // `pt` is the snapped footprint origin in world tiles (the surface applies toWorld, then snap, before it asks): see placement-units.md.
    previewPlacement: (pt: Point, archetypeId: string, _p: unknown, _v: StateView): PlacementPreview => active().previewOrigin(pt, archetypeId),
    renderMinimap: (canvas: unknown, _v: StateView) => activeMinimap().render(canvas as HTMLCanvasElement, [], performance.now()),
  };
  const kit2d: Kit = { renderer, minimap, contract, deps, view };
  let disposed = false;
  const WebGLView = lazy<SurfaceRendererComponent>(async () => {
    try {
      const { Rts3dRenderer } = await import('../render3d/Rts3dRenderer');
      if (disposed) return { default: () => null };
      const webgl = new Rts3dRenderer({ engine: deps.engine, camera: deps.camera, art: deps.art, recolour: deps.recolour, reducedMotion: prefersReducedMotion });
      const kit: Rts3dKit = { renderer: webgl, minimap: new RtsMinimap(webgl, mkCanvas), contract, deps, view };
      kit3d = kit;
      return { default: (p: SurfaceRendererProps) => <RtsView3d {...p} kit={kit} /> };
    } catch {
      // Keep the game playable when a WebGL chunk cannot be loaded.
      if (!disposed) view.fallBack();
      return { default: () => null };
    }
  });
  const component: SurfaceRendererComponent = (p) => {
    const mode = useSyncExternalStore(view.subscribe, view.get, view.get);
    return mode === '3d'
      ? <Suspense fallback={<span role="status">Loading the 3D map…</span>}><WebGLView {...p} /></Suspense>
      : <RtsView {...p} kit={kit2d} />;
  };
  const slot: RendererComponentSlot = { render: component, minimap: (canvas, v, ctx) => surfaceMinimap(activeMinimap())(canvas, v, ctx) };
  return {
    renderer,
    minimap,
    get renderer3d() { return kit3d?.renderer ?? null; },
    get minimap3d() { return kit3d?.minimap ?? null; },
    view,
    contract,
    component,
    registration: { id, component: slot, contract },
    dispose: () => {
      disposed = true;
      renderer.dispose();
      kit3d?.renderer.dispose();
    },
  };
}

interface Kit {
  readonly renderer: RtsRenderer;
  readonly minimap: RtsMinimap;
  readonly contract: SurfaceRendererContract;
  readonly deps: RtsRendererDeps;
  readonly view: ViewModeStore;
}

const ctl: CSSProperties = { minWidth: 28, padding: '2px 6px' };

/** The RTS map. Frames come from a requestAnimationFrame loop reading the latest props; React renders do not drive them. */
function RtsView({ kit, ...p }: SurfaceRendererProps & { kit: Kit }) {
  const { renderer, minimap, contract, deps, view } = kit;
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const latest = useRef(p);
  latest.current = p;
  const mouse = useRef<Point | null>(null);
  const edgeSince = useRef(0);
  const [stats, setStats] = useState({ drawn: 0, art: 'placeholder' as 'placeholder' | 'mixed' | 'pack' });
  const [camKey, setCamKey] = useState('');
  const reduced = useMemo(() => prefersReducedMotion(), []);

  useLayoutEffect(() => {
    const dpr = typeof window === 'undefined' ? 1 : Math.min(2, window.devicePixelRatio || 1);
    renderer.setViewport(p.size, dpr);
  }, [renderer, p.size.w, p.size.h]);

  useEffect(() => {
    p.bindContract(contract);
    return () => p.bindContract(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contract]);

  useEffect(() => {
    const root = rootRef.current;
    if (root) renderer.setTokens(readTokensFrom(root));
  }, [renderer, p.themeId]);

  // the surface owns the camera (saved per domain, moved by its keys): use it, and follow it
  useLayoutEffect(() => {
    renderer.bindCamera(p.camera ?? null);
    return () => renderer.bindCamera(null);
  }, [renderer, p.camera]);
  useEffect(() => renderer.subscribeCamera(() => setCamKey(`${renderer.camera.get().zoom.toFixed(2)},${renderer.camera.get().x.toFixed(1)},${renderer.camera.get().y.toFixed(1)}`)), [renderer]);
  // alerts with a place ping the map and the minimap
  useEffect(() => p.alerts?.onPing((a) => a.at && renderer.addPing(a.at.x, a.at.y, 'alert', performance.now())), [renderer, p.alerts]);

  // pointer feedback and camera input. Listeners never stop propagation: the surface owns click, box and right-click.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const local = (ev: PointerEvent | MouseEvent): { x: number; y: number; inside: boolean } => {
      const r = root.getBoundingClientRect();
      return { x: ev.clientX - r.left, y: ev.clientY - r.top, inside: ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom };
    };
    let panning: { x: number; y: number } | null = null;
    const onMove = (ev: PointerEvent): void => {
      const l = local(ev);
      // Only a pointer that is on the map itself counts: not over the HUD, a dialog, the alert feed or the map's own buttons.
      mouse.current = l.inside && onTheMap(root, ev.target) ? { x: l.x, y: l.y } : null;
      if (panning) {
        renderer.setCamera(panByPixels(renderer.camera.get(), ev.clientX - panning.x, ev.clientY - panning.y));
        panning = { x: ev.clientX, y: ev.clientY };
      }
    };
    const onDown = (ev: PointerEvent): void => {
      const l = local(ev);
      if (!l.inside || (ev.target as Element | null)?.closest?.('[data-rts-map-controls]')) return;
      if (ev.button === 1) {
        ev.preventDefault();
        panning = { x: ev.clientX, y: ev.clientY };
        return;
      }
      const w = screenToWorld(renderer.camera.get(), renderer.viewport, l.x, l.y);
      const armed = latest.current.armed;
      if (ev.button === 2 || (ev.button === 0 && armed)) renderer.addPing(w.x, w.y, armed ? 'target' : 'move', performance.now());
    };
    const onUp = (): void => {
      panning = null;
    };
    const onWheel = (ev: WheelEvent): void => {
      ev.preventDefault();
      const r = root.getBoundingClientRect();
      renderer.setCamera(zoomAtPixel(renderer.camera.get(), renderer.viewport, Math.exp(-ev.deltaY * 0.0015), ev.clientX - r.left, ev.clientY - r.top));
    };
    const noAutoscroll = (ev: MouseEvent): void => {
      if (ev.button === 1) ev.preventDefault();
    };
    const forget = (): void => void (mouse.current = null);
    const onOut = (ev: MouseEvent): void => {
      if (!ev.relatedTarget) forget(); // the pointer left the window
    };
    window.addEventListener('blur', forget);
    document.addEventListener('mouseout', onOut);
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointerup', onUp, true);
    root.addEventListener('wheel', onWheel, { passive: false });
    root.addEventListener('mousedown', noAutoscroll);
    return () => {
      window.removeEventListener('blur', forget);
      document.removeEventListener('mouseout', onOut);
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointerup', onUp, true);
      root.removeEventListener('wheel', onWheel);
      root.removeEventListener('mousedown', noAutoscroll);
    };
  }, [renderer]);

  // the frame loop (the timer lives here, never at import)
  useEffect(() => {
    const canvas = canvasRef.current;
    const root = rootRef.current;
    if (!canvas || !root) return;
    const g = canvas.getContext('2d');
    if (!g) return;
    let raf = 0;
    let alive = true;
    let last = performance.now();
    let lastTick = -1;
    let lastCam = '';
    let minimapCleanup: (() => void) | null = null;
    let minimapEl: HTMLCanvasElement | null = null;
    let frameNo = 0;
    const frame = (): void => {
      if (!alive) return;
      const now = performance.now();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const cur = latest.current;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.floor(cur.size.w));
      const h = Math.max(1, Math.floor(cur.size.h));
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }
      if (++frameNo % 120 === 0) renderer.setTokens(readTokensFrom(root));
      if (!renderer.tokens) renderer.setTokens(readTokensFrom(root));
      // edge scroll: the pointer rests in the 8 px band at the edge for a moment
      const m = mouse.current;
      const dir = deps.edgeScroll !== true || !m || cur.dragRect || edgeScrollBlocked() ? { x: 0, y: 0 } : edgeScrollDirection(m.x, m.y, renderer.viewport);
      if (dir.x !== 0 || dir.y !== 0) {
        if (edgeSince.current === 0) edgeSince.current = now;
        if (now - edgeSince.current > 200) {
          const c = renderer.camera.get();
          const v = EDGE_SCROLL_TILES_PER_SECOND * dt;
          renderer.setCamera({ ...c, x: c.x + dir.x * v, y: c.y + dir.y * v });
        }
      } else edgeSince.current = 0;

      // the surface's camera is not clamped (it does not know the map): keep the view on the map
      const cam0 = renderer.camera.get();
      const fitted = clampCamera(cam0, renderer.viewport, { w: renderer.engine.state().tiles.w, h: renderer.engine.state().tiles.h });
      if (fitted.x !== cam0.x || fitted.y !== cam0.y || fitted.zoom !== cam0.zoom) renderer.camera.set(fitted);

      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const ui: UiState = {
        selection: cur.selection,
        hover: cur.hover,
        ...(cur.flagged ? { flagged: cur.flagged } : {}),
        armed: cur.armed ? { ...(cur.armed.pick ? { pick: cur.armed.pick } : {}) } : null,
        placement: cur.placement ? { archetypeId: cur.placement.archetypeId, point: cur.placement.point, preview: cur.placement.preview } : null,
        cursor: cur.pointer ?? m,
      };
      const st = renderer.draw(g, ui, now);
      if (frameNo % 30 === 0) setStats({ drawn: st.drawn, art: st.art.pack === 0 ? 'placeholder' : st.art.placeholder === 0 ? 'pack' : 'mixed' });

      // minimap: redraw when the tick or the camera changed (the surface only calls it on journal changes)
      const mc = cur.minimapCanvas?.() ?? null;
      if (mc !== minimapEl) {
        minimapCleanup?.();
        minimapEl = mc;
        minimapCleanup = mc ? attachMinimapInput(mc, { renderer, ...(deps.onMinimapOrder ? { onOrder: deps.onMinimapOrder } : {}) }) : null;
        lastTick = -1;
      }
      const c = renderer.camera.get();
      const ck = `${c.x.toFixed(2)},${c.y.toFixed(2)},${c.zoom}`;
      if (mc && (renderer.engine.tick() !== lastTick || ck !== lastCam || renderer.activePings(now).length > 0)) {
        minimap.render(mc as unknown as Parameters<RtsMinimap['render']>[0], cur.selection, now);
        lastTick = renderer.engine.tick();
        lastCam = ck;
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      minimapCleanup?.();
    };
  }, [renderer, minimap, deps]);

  const cam = (fn: (c: CameraState) => CameraState) => () => renderer.setCamera(fn(renderer.camera.get()));
  const step = Math.max(40, Math.min(p.size.w, p.size.h) * 0.2);
  const button = (label: string, text: string, onClick: () => void) => (
    <button key={label} type="button" className="dc-btn" aria-label={label} title={label} onClick={onClick} style={ctl}>
      {text}
    </button>
  );
  const home = renderer.engine.state().map.starts[Math.max(0, renderer.engine.localPlayer())];
  const s = renderer.engine.state();
  const artText = stats.art === 'placeholder' ? PLACEHOLDER_LABEL : (deps.artLabel ?? 'Custom art pack') + (stats.art === 'mixed' ? ' (placeholders fill the gaps)' : '');
  const pl = p.placement;
  return (
    <div
      ref={rootRef}
      data-testid="rts-battlefield"
      data-renderer="rts-canvas"
      data-ruleset={renderer.engine.ruleset.id}
      data-tick={s.tick}
      data-drawn={stats.drawn}
      data-selected-ids={p.selection.join(',')}
      data-armed={p.armed ? p.armed.capability : ''}
      data-placing={pl ? pl.archetypeId : ''}
      data-placement-valid={pl?.preview ? String(pl.preview.valid) : ''}
      data-art-status={stats.art}
      data-reduced-motion={String(reduced)}
      data-cam={camKey}
      style={{ position: 'absolute', inset: 0, overflow: 'hidden', userSelect: 'none' }}
    >
      <canvas
        ref={canvasRef}
        data-testid="rts-canvas"
        role="img"
        aria-label={`Battlefield map, game tick ${s.tick}. Use the entity list to select units with the keyboard.`}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }}
      />
      <div
        data-rts-map-controls=""
        data-testid="rts-map-controls"
        role="group"
        aria-label="Map view"
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.stopPropagation()}
        style={{ position: 'absolute', top: 6, right: 6, display: 'flex', gap: 3, flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '60%' }}
      >
        {button('Pan left', '\u25C0', cam((c) => panByPixels(c, step, 0)))}
        {button('Pan up', '\u25B2', cam((c) => panByPixels(c, 0, step)))}
        {button('Pan down', '\u25BC', cam((c) => panByPixels(c, 0, -step)))}
        {button('Pan right', '\u25B6', cam((c) => panByPixels(c, -step, 0)))}
        {button('Zoom out', '\u2212', cam(zoomOut))}
        {button('Zoom in', '+', cam(zoomIn))}
        {button('Centre on my base', 'Base', cam((c) => (home ? { ...c, x: home.x + 0.5, y: home.y + 0.5 } : c)))}
        {!view.unavailable() && <ViewToggle view={view} mode="2d" />}
      </div>
      <div
        data-testid="rts-art-status"
        style={{ position: 'absolute', left: 6, bottom: 6, padding: '1px 6px', background: 'var(--dc-panel)', color: 'var(--dc-text)', border: '1px solid var(--dc-panel-edge)', fontSize: 11, pointerEvents: 'none' }}
      >
        {artText}
      </div>
      {pl && (
        <div
          role="status"
          data-testid="rts-placement-status"
          style={{ position: 'absolute', left: 6, bottom: 28, maxWidth: '60%', padding: '3px 8px', background: 'var(--dc-panel)', border: `1px solid ${pl.preview?.valid === false ? 'var(--dc-bad)' : 'var(--dc-ok)'}`, color: 'var(--dc-text)', fontSize: 12, pointerEvents: 'none' }}
        >
          {!pl.preview ? 'Move over the map to see where it can go.' : pl.preview.valid ? 'You can build here. Click to place it.' : pl.preview.reason}
        </div>
      )}
    </div>
  );
}
