import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react';
import type { Point } from '@directorcraft/core';
import type { SurfaceRendererContract, SurfaceRendererProps } from '@directorcraft/surface';
import { EDGE_SCROLL_TILES_PER_SECOND, zoomIn, zoomOut, type CameraState } from '../render/camera';
import { RtsMinimap, attachMinimapInput } from '../render/minimap';
import { PLACEHOLDER_LABEL } from '../render/placeholderArt';
import type { UiState } from '../render/renderer';
import { readTokensFrom } from '../render/tokens';
import { edgeScrollDirection, panByPixels3d, panGrab3d, zoomAtPixel3d } from './camera3d';
import type { Rts3dRenderer } from './Rts3dRenderer';
import { edgeScrollBlocked, onTheMap, prefersReducedMotion, type ViewModeStore } from './rendererApi';

/** The deps of the kit the 3D view reads (a subset of `RtsRendererDeps`). */
export interface Rts3dViewDeps {
  readonly artLabel?: string;
  readonly onMinimapOrder?: (point: { x: number; y: number }) => void;
  readonly edgeScroll?: boolean;
}

export interface Rts3dKit {
  readonly renderer: Rts3dRenderer;
  readonly minimap: RtsMinimap;
  readonly contract: SurfaceRendererContract;
  readonly deps: Rts3dViewDeps;
  readonly view: ViewModeStore;
}

const ctl: CSSProperties = { minWidth: 28, padding: '2px 6px' };

/** The "2D / 3D" switch that sits in the map controls of both views. Shows the mode it switches TO. */
export function ViewToggle({ view, mode }: { view: ViewModeStore; mode: '2d' | '3d' }): ReactElement {
  const to = mode === '3d' ? '2d' : '3d';
  const blocked = to === '3d' && view.unavailable();
  const label = blocked ? 'The 3D view needs WebGL, which this browser does not offer' : `Switch to the ${to === '3d' ? '3D' : '2D'} view`;
  return (
    <button
      type="button"
      className="dc-btn"
      data-testid="rts-view-toggle"
      aria-label={label}
      title={label}
      disabled={blocked}
      onClick={() => view.set(to)}
      style={ctl}
    >
      {to === '3d' ? '3D' : '2D'}
    </button>
  );
}

/** The 3D RTS map. Frames come from a requestAnimationFrame loop reading the latest props; React renders do not drive them. */
export function RtsView3d({ kit, ...p }: SurfaceRendererProps & { kit: Rts3dKit }): ReactElement {
  const { renderer, minimap, contract, deps, view } = kit;
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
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
    // middle-drag: the ground point that was under the pointer stays under it
    let grab: { x: number; y: number } | null = null;
    const onMove = (ev: PointerEvent): void => {
      const l = local(ev);
      mouse.current = l.inside && onTheMap(root, ev.target) ? { x: l.x, y: l.y } : null;
      if (grab) renderer.setCamera(panGrab3d(renderer.camera.get(), renderer.viewport, grab, l.x, l.y, renderer.focusHeight, (x, y) => renderer.height.at(x, y)));
    };
    const onDown = (ev: PointerEvent): void => {
      const l = local(ev);
      if (!l.inside || (ev.target as Element | null)?.closest?.('[data-rts-map-controls]')) return;
      if (ev.button === 1) {
        ev.preventDefault();
        grab = renderer.toWorld({ x: l.x, y: l.y });
        return;
      }
      const armed = latest.current.armed;
      if (ev.button === 2 || (ev.button === 0 && armed)) {
        const w = renderer.toWorld({ x: l.x, y: l.y });
        renderer.addPing(w.x, w.y, armed ? 'target' : 'move', performance.now());
      }
    };
    const onUp = (): void => {
      grab = null;
    };
    const onWheel = (ev: WheelEvent): void => {
      ev.preventDefault();
      const r = root.getBoundingClientRect();
      renderer.setCamera(zoomAtPixel3d(renderer.camera.get(), renderer.viewport, Math.exp(-ev.deltaY * 0.0015), ev.clientX - r.left, ev.clientY - r.top, renderer.focusHeight, (x, y) => renderer.height.at(x, y), renderer.minZoom));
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

  // the WebGL canvas and the frame loop (the timer lives here, never at import)
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // The canvas is made here, not by React, so every mount gets a fresh one (a lost GL context cannot be reused) and every unmount can release its context.
    const canvas = document.createElement('canvas');
    canvas.setAttribute('data-testid', 'rts-canvas');
    canvas.setAttribute('role', 'img');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
    root.insertBefore(canvas, root.firstChild);
    canvasRef.current = canvas;
    const dpr0 = Math.min(2, window.devicePixelRatio || 1);
    renderer.setViewport(latest.current.size, dpr0);
    if (!renderer.attach(canvas)) {
      canvas.remove();
      canvasRef.current = null;
      view.fallBack();
      return;
    }
    let raf = 0;
    let alive = true;
    let last = performance.now();
    let lastTick = -1;
    let lastCam = '';
    let lostSince = 0;
    let minimapCleanup: (() => void) | null = null;
    let minimapEl: HTMLCanvasElement | null = null;
    let frameNo = 0;
    let sized = '';
    const frame = (): void => {
      if (!alive) return;
      const now = performance.now();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const cur = latest.current;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.floor(cur.size.w));
      const h = Math.max(1, Math.floor(cur.size.h));
      const key = `${w}x${h}@${dpr}`;
      if (key !== sized) {
        sized = key;
        renderer.setViewport({ w, h }, dpr);
      }
      if (++frameNo % 120 === 0) renderer.setTokens(readTokensFrom(root));
      if (!renderer.tokens) renderer.setTokens(readTokensFrom(root));
      // a context the browser took away and did not give back: show the 2D map instead of a frozen picture
      if (renderer.contextLost) {
        lostSince = lostSince || now;
        if (now - lostSince > 2500) {
          view.fallBack();
          return;
        }
      } else lostSince = 0;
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

      const ui: UiState = {
        selection: cur.selection,
        hover: cur.hover,
        ...(cur.flagged ? { flagged: cur.flagged } : {}),
        armed: cur.armed ? { ...(cur.armed.pick ? { pick: cur.armed.pick } : {}) } : null,
        placement: cur.placement ? { archetypeId: cur.placement.archetypeId, point: cur.placement.point, preview: cur.placement.preview } : null,
        cursor: cur.pointer ?? m,
      };
      const st = renderer.draw3d(ui, now);
      if (frameNo % 30 === 0) setStats({ drawn: st.drawn, art: renderer.artStatus });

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
      renderer.detach();
      canvas.remove();
      canvasRef.current = null;
    };
  }, [renderer, minimap, deps, view]);

  const s = renderer.engine.state();
  useEffect(() => {
    canvasRef.current?.setAttribute('aria-label', `Battlefield map, game tick ${s.tick}. Use the entity list to select units with the keyboard.`);
  });

  // read-only hook for tests and tools: where a world point is on screen right now
  useEffect(() => {
    const root = rootRef.current as (HTMLDivElement & { __rts3d?: unknown }) | null;
    if (!root) return;
    root.__rts3d = { toViewport: (x: number, y: number) => renderer.toViewport({ x, y }), toWorld: (x: number, y: number) => renderer.toWorld({ x, y }), info: () => renderer.glInfo, glContext: () => renderer.glContext };
    return () => {
      delete root.__rts3d;
    };
  }, [renderer]);

  const cam = (fn: (c: CameraState) => CameraState) => () => renderer.setCamera(fn(renderer.camera.get()));
  const step = Math.max(40, Math.min(p.size.w, p.size.h) * 0.2);
  const button = (label: string, text: string, onClick: () => void) => (
    <button key={label} type="button" className="dc-btn" aria-label={label} title={label} onClick={onClick} style={ctl}>
      {text}
    </button>
  );
  const home = s.map.starts[Math.max(0, renderer.engine.localPlayer())];
  const artText = stats.art === 'placeholder' ? PLACEHOLDER_LABEL : (deps.artLabel ?? 'Custom art pack') + (stats.art === 'mixed' ? ' (placeholders fill the gaps)' : '');
  const pl = p.placement;
  return (
    <div
      ref={rootRef}
      data-testid="rts-battlefield"
      data-renderer="rts-webgl"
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
      <div
        data-rts-map-controls=""
        data-testid="rts-map-controls"
        role="group"
        aria-label="Map view"
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.stopPropagation()}
        style={{ position: 'absolute', top: 6, right: 6, display: 'flex', gap: 3, flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '60%' }}
      >
        {button('Pan left', '\u25C0', cam((c) => panByPixels3d(c, step, 0)))}
        {button('Pan up', '\u25B2', cam((c) => panByPixels3d(c, 0, step)))}
        {button('Pan down', '\u25BC', cam((c) => panByPixels3d(c, 0, -step)))}
        {button('Pan right', '\u25B6', cam((c) => panByPixels3d(c, -step, 0)))}
        {button('Zoom out', '\u2212', cam(zoomOut))}
        {button('Zoom in', '+', cam(zoomIn))}
        {button('Centre on my base', 'Base', cam((c) => (home ? { ...c, x: home.x + 0.5, y: home.y + 0.5 } : c)))}
        <ViewToggle view={view} mode="3d" />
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
