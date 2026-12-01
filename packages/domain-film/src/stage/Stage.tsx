import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Vector3 } from 'three';
import { MARK_IDS, SHOT_ID, cuedIds, positionAt, quantisePoint, type Cue, type Pt } from '../shot';
import type { SurfaceRendererContract, SurfaceRendererProps } from '@directorcraft/surface';
import { filmState } from '../film';
import { cameraView, directorView, scenePlayer, stageStatus, type DirectorCorner } from '../player';
import { makeStageContract } from './geometry';
import { readPalette, type StagePalette } from './palette';
import { performerModelLoaded, StageScene } from './Scene';

/** Orbit, zoom and pan are view state (INV-007, `cameraView` in player.ts), never journaled. Middle-drag rotates, wheel zooms. */
const DIRECTOR_AT = new Vector3(3, 1, 0.5);

function Rig({ p, contractRef }: { p: React.MutableRefObject<SurfaceRendererProps>; contractRef: React.MutableRefObject<SurfaceRendererContract | null> }) {
  const { camera, size } = useThree();
  const camRef = useRef({ camera, size: { w: size.width, h: size.height } });
  camRef.current = { camera, size: { w: size.width, h: size.height } };

  useEffect(() => {
    const contract = makeStageContract(() => camRef.current, scenePlayer.time, filmState);
    contractRef.current = contract;
    p.current.bindContract(contract);
    return () => {
      contractRef.current = null;
      p.current.bindContract(null);
    };
  }, [p, contractRef]);

  // Advance the scene player. Registered before the performers so poses use this frame's time.
  const lastPush = useRef(0);
  useFrame((_, dt) => {
    const { azimuth, polar, radius, targetX, targetZ } = cameraView.get();
    camera.position.set(targetX + radius * Math.sin(polar) * Math.sin(azimuth), radius * Math.cos(polar), targetZ + radius * Math.sin(polar) * Math.cos(azimuth));
    camera.lookAt(targetX, 0, targetZ);
    if (!scenePlayer.isPlaying()) return;
    const { time: next, ended } = scenePlayer.tick(Math.min(dt, 0.1), filmState(p.current.view).duration);
    lastPush.current += dt;
    if (ended || lastPush.current > 0.033) {
      lastPush.current = 0;
      p.current.setPlayhead(next);
    }
  });
  return null;
}

/**
 * Performer and mark labels are plain DOM in an overlay next to the canvas, positioned from the camera projection each frame.
 * (drei <Html> mounts a nested React root and throws NotFoundError on unmount when the film surface is re-mounted.)
 */
type LabelEls = Record<string, HTMLElement | null>;
const UP = new Vector3();

/** A stage point shown as a DOM marker (hover destination, placement ghost). Text is set by the frame loop, not by React. */
interface Dest {
  x: number;
  y: number;
  text: string;
  ok: boolean;
}
/** A draggable waypoint dot of a selected performer. */
export interface Dot {
  readonly key: string;
  readonly performerId: string;
  readonly cue: Cue;
  readonly index: number;
  readonly last: boolean;
}
interface DotDrag {
  key: string;
  at: Pt;
}
/** Everything the frame loop projects besides the fixed labels. Plain refs: no React render per frame or per pointer move. */
interface Overlay {
  dest: React.MutableRefObject<Dest | null>;
  dots: React.MutableRefObject<readonly Dot[]>;
  drag: React.MutableRefObject<DotDrag | null>;
}
const DEFAULT_FRAME = { x0: -6, x1: 12, y0: -4, y1: 6 };

function LabelProjector({ els, p, overlay, onReady }: { els: React.MutableRefObject<LabelEls>; p: React.MutableRefObject<SurfaceRendererProps>; overlay: Overlay; onReady: () => void }) {
  const frames = useRef(0);
  useFrame(({ camera, size }) => {
    // Frame 1 runs Rig (real camera) before this projector; the camera matrices are only trustworthy from frame 2 (D5).
    camera.updateMatrixWorld();
    if (frames.current < 2 || !stageStatus.ready) {
      // Ready = two frames with the real camera and the performer model loaded (labels, hit-testing and probes are then valid).
      if (frames.current < 2) frames.current++;
      if (frames.current < 2 || !performerModelLoaded()) return;
      stageStatus.ready = true;
      els.current['root']?.setAttribute('data-stage-ready', 'true');
      onReady();
      // The camera frame must show every performer: if any starts outside the default frame, fit the camera once.
      const all = filmState(p.current.view);
      const starts = all.performerIds.map((id) => positionAt(all.cues[id] ?? [], 0));
      if (cameraView.isDefault() && starts.some((q) => q.x < DEFAULT_FRAME.x0 || q.x > DEFAULT_FRAME.x1 || q.y < DEFAULT_FRAME.y0 || q.y > DEFAULT_FRAME.y1)) cameraView.frame(starts);
    }
    const s = filmState(p.current.view);
    const place = (key: string, x: number, y: number, z: number) => {
      const el = els.current[key];
      if (!el) return;
      UP.set(x, y, z).project(camera);
      const visible = UP.z < 1 && Math.abs(UP.x) < 1.2 && Math.abs(UP.y) < 1.2;
      el.style.visibility = visible ? 'visible' : 'hidden';
      el.style.transform = `translate3d(${((UP.x + 1) / 2) * size.width}px, ${((1 - UP.y) / 2) * size.height}px, 0) translate(-50%, -50%)`;
    };
    for (const id of MARK_IDS) place(`mark-${id}`, s.marks[id].x, 0.07, s.marks[id].y);
    for (const id of s.performerIds) {
      const pos = positionAt(s.cues[id] ?? [], scenePlayer.time());
      place(`label-${id}`, pos.x, 2.5, pos.y);
    }
    const d = overlay.dest.current;
    const destEl = els.current['dest'];
    if (destEl) {
      if (d) {
        place('dest', d.x, 0.05, d.y);
        destEl.dataset['ok'] = String(d.ok);
        if (destEl.textContent !== d.text) destEl.textContent = d.text;
      } else destEl.style.visibility = 'hidden';
    }
    for (const dot of overlay.dots.current) {
      const at = overlay.drag.current?.key === dot.key ? overlay.drag.current.at : dot.cue;
      place(dot.key, at.x, 0.08, at.y);
    }
  });
  return null;
}

function DirectorLook() {
  const camera = useThree((s) => s.camera);
  useEffect(() => {
    camera.lookAt(DIRECTOR_AT);
  }, [camera]);
  return null;
}

const CORNER: Record<DirectorCorner, React.CSSProperties> = {
  'bottom-right': { right: 12, bottom: 12 },
  'bottom-left': { left: 12, bottom: 12 },
  'top-right': { right: 12, top: 12 },
  'top-left': { left: 12, top: 12 },
};
const NUDGE = 0.5;
const fmt = (n: number) => String(Math.round(n * 100) / 100);

export function Stage(props: SurfaceRendererProps) {
  const latest = useRef(props);
  latest.current = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const contractRef = useRef<SurfaceRendererContract | null>(null);
  const [hoverMark, setHoverMark] = useState<string | null>(null);
  const playing = useSyncExternalStore(scenePlayer.subscribe, scenePlayer.isPlaying);
  const director = useSyncExternalStore(directorView.subscribe, directorView.get);
  // Theme colours are re-read when the theme changes (CSS variables only). The tokens live on the surface root, so read
  // them from the mounted element (document.body would only yield the fallbacks) and mount the canvases once they are known.
  const [measured, setPalette] = useState<StagePalette | null>(null);
  // The director inset is a second WebGL context. Under software rendering each frame of it costs as much as the main stage, so it
  // mounts only after the main stage is ready and the browser is idle (first-interaction budget, S8). It is not needed to select or send.
  const [mainReady, setMainReady] = useState(false);
  const [directorOn, setDirectorOn] = useState(false);
  useEffect(() => {
    if (!mainReady) return;
    const idle = (window as { requestIdleCallback?: (cb: () => void, o: { timeout: number }) => number }).requestIdleCallback;
    const id = idle ? idle(() => setDirectorOn(true), { timeout: 2500 }) : window.setTimeout(() => setDirectorOn(true), 1500);
    return () => (idle ? (window as { cancelIdleCallback?: (n: number) => void }).cancelIdleCallback?.(id) : window.clearTimeout(id));
  }, [mainReady]);
  const palette = measured ?? readPalette(null);
  useLayoutEffect(() => setPalette(readPalette(rootRef.current)), [props.themeId]);

  // Render clock follows the playhead (scrub previews; never authors) except while the player advances it.
  useEffect(() => {
    if (!scenePlayer.isPlaying() || Math.abs(props.playhead - scenePlayer.time()) > 0.25) scenePlayer.setTime(props.playhead);
  }, [props.playhead]);
  useEffect(
    () => () => {
      scenePlayer.setPlaying(false);
      stageStatus.ready = false;
    },
    [],
  );

  const overlay: Overlay = { dest: useRef<Dest | null>(null), dots: useRef<readonly Dot[]>([]), drag: useRef<DotDrag | null>(null) };
  const overlayRef = useRef(overlay);
  overlayRef.current = overlay;

  // Destination preview: where a click or right-click would send the selection (same pick the click uses).
  const hoverPoint = useRef<{ client: { x: number; y: number } | null }>({ client: null });
  const updateDest = () => {
    const el = rootRef.current;
    const cur = latest.current;
    const o = overlayRef.current;
    if (!el) return;
    if (cur.placement) {
      const world = cur.placement.point ? contractRef.current?.toWorld?.(cur.placement.point, cur.view) : undefined;
      if (!world || !cur.placement.preview) return void (o.dest.current = null);
      const q = quantisePoint(world);
      o.dest.current = { x: q.x, y: q.y, ok: cur.placement.preview.valid, text: cur.placement.preview.valid ? `Place here (${fmt(q.x)}, ${fmt(q.y)})` : cur.placement.preview.reason };
      return;
    }
    const c = hoverPoint.current.client;
    const armedPick = cur.armed?.pick === 'stage-point';
    if (!c || !(armedPick || cur.selection.length > 0)) return void (o.dest.current = null);
    const r = el.getBoundingClientRect();
    const t = contractRef.current?.pick('stage-point', { x: c.x - r.left, y: c.y - r.top }, cur.view) as { mark?: string; x?: number; y?: number } | null | undefined;
    if (!t) return void (o.dest.current = null);
    const where = t.mark ? `Mark ${t.mark}` : `(${fmt(t.x as number)}, ${fmt(t.y as number)})`;
    const point = t.mark ? cur.view.domainState<{ marks: Record<string, Pt> }>('film').marks[t.mark] : { x: t.x as number, y: t.y as number };
    o.dest.current = { x: (point as Pt).x, y: (point as Pt).y, ok: true, text: `${cur.armed?.pick === 'stage-point' ? cur.armed.label : 'Send here'}: ${where}` };
  };

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    let drag: { x: number; y: number; pan: boolean } | null = null;
    const down = (e: PointerEvent) => {
      if (e.button !== 1) return;
      e.preventDefault();
      drag = { x: e.clientX, y: e.clientY, pan: e.shiftKey };
      el.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!drag) return;
      if (drag.pan) {
        const k = cameraView.get().radius * 0.0016;
        const { azimuth } = cameraView.get();
        const dx = (e.clientX - drag.x) * k;
        const dy = (e.clientY - drag.y) * k;
        cameraView.panBy(-(dx * Math.cos(azimuth) + dy * Math.sin(azimuth)), -(-dx * Math.sin(azimuth) + dy * Math.cos(azimuth)));
      } else cameraView.orbitBy(-(e.clientX - drag.x) * 0.006, -(e.clientY - drag.y) * 0.006);
      drag = { ...drag, x: e.clientX, y: e.clientY };
    };
    const up = () => (drag = null);
    // Which mark is under the pointer (same pick the click uses), so the user sees where "there" is.
    const hoverPick = (e: PointerEvent) => {
      hoverPoint.current.client = { x: e.clientX, y: e.clientY };
      const r = el.getBoundingClientRect();
      const t = contractRef.current?.pick('stage-point', { x: e.clientX - r.left, y: e.clientY - r.top }, latest.current.view);
      setHoverMark((t?.['mark'] as string | undefined) ?? null);
      updateDest();
    };
    const leave = () => {
      hoverPoint.current.client = null;
      setHoverMark(null);
      updateDest();
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      cameraView.zoomBy(1 + Math.sign(e.deltaY) * 0.08);
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointermove', hoverPick);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('pointerup', up);
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointermove', hoverPick);
      el.removeEventListener('pointerleave', leave);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('wheel', wheel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const armedPick = props.armed?.pick === 'stage-point';
  const labelEls = useRef<LabelEls>({});
  const fs = filmState(props.view);
  const ready = measured !== null;
  const shared = { view: props.view, palette, selection: props.selection, hover: props.hover, armedPick, main: true };
  const name = (id: string) => props.view.entity(id)?.label ?? id;

  // Waypoint dots of the selected performers (view state): drag one to move that waypoint on the floor (one command on drop).
  const dots: Dot[] = cuedIds(fs, props.selection)
    .flatMap((id) => (fs.cues[id] ?? []).map((cue, index, all) => ({ key: `wp-${id}-${cue.id}`, performerId: id, cue, index, last: index === all.length - 1 && index > 0 })));
  overlay.dots.current = dots;
  // Placement ghost and armed/hover destination follow state changes too, not only the pointer.
  useEffect(updateDest, [props.placement, props.armed, props.selection, props.view]);
  // The keyboard crosshair previews the destination like the mouse does (X8).
  const kbDrove = useRef(false);
  const kbX = props.pointer?.x;
  const kbY = props.pointer?.y;
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    if (kbX === undefined || kbY === undefined) {
      if (!kbDrove.current) return;
      kbDrove.current = false;
      hoverPoint.current.client = null;
      setHoverMark(null);
      return updateDest();
    }
    kbDrove.current = true;
    const r = el.getBoundingClientRect();
    hoverPoint.current.client = { x: r.left + kbX, y: r.top + kbY };
    setHoverMark((contractRef.current?.pick('stage-point', { x: kbX, y: kbY }, latest.current.view)?.['mark'] as string | undefined) ?? null);
    updateDest();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kbX, kbY]);

  const moveDot = (dot: Dot, to: Pt) => {
    const q = quantisePoint(to);
    if (q.x === dot.cue.x && q.y === dot.cue.y) return;
    latest.current.dispatch({ capability: 'move-waypoint', entityIds: [dot.performerId], args: { shotId: SHOT_ID, performerId: dot.performerId, cueId: dot.cue.id, x: q.x, y: q.y } }, 'viewport');
  };
  const floorAt = (e: { clientX: number; clientY: number }): Pt | null => {
    const r = rootRef.current?.getBoundingClientRect();
    if (!r) return null;
    return (contractRef.current?.toWorld?.({ x: e.clientX - r.left, y: e.clientY - r.top }, latest.current.view) as Pt | undefined) ?? null;
  };
  const dotLabel = (d: Dot) => `${name(d.performerId)} ${d.index === 0 ? 'start' : d.last ? 'end' : `waypoint ${d.index}`} at ${fmt(d.cue.time)} s, position ${fmt(d.cue.x)}, ${fmt(d.cue.y)}. Drag, or use the arrow keys to move it, Delete to remove it.`;

  return (
    <div ref={(el) => { rootRef.current = el; labelEls.current['root'] = el; }} data-testid="film-stage" data-stage-ready="false" data-playing={playing} data-armed-pick={armedPick} style={{ position: 'absolute', inset: 0 }}>
      {ready && (
      <Suspense fallback={null}>
      <Canvas data-testid="film-canvas" shadows camera={{ position: [3, 20, 22], fov: 45, near: 0.1, far: 200 }} dpr={1} gl={{ antialias: false }}>
        <Rig p={latest} contractRef={contractRef} />
        <LabelProjector els={labelEls} p={latest} overlay={overlay} onReady={() => setMainReady(true)} />
        <StageScene {...shared} />
      </Canvas>
      </Suspense>
      )}
      <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden', zIndex: 3 }}>
        {MARK_IDS.map((id) => {
          const hot = hoverMark === id;
          const live = armedPick || hot;
          const sending = hot && (armedPick || props.selection.length > 0);
          return (
            <span
              key={id}
              ref={(el) => void (labelEls.current[`mark-${id}`] = el)}
              data-testid={`mark-${id}`}
              data-hover={hot}
              style={{ position: 'absolute', left: 0, top: 0, visibility: 'hidden', whiteSpace: 'nowrap', font: '800 13px/1 system-ui, sans-serif', color: live ? palette.bg : palette.text, background: live ? palette.target : palette.panel, border: `2px solid ${live ? palette.target : palette.accent}`, boxShadow: hot ? `0 0 0 3px ${palette.target}` : 'none', borderRadius: 14, height: 26, padding: '0 9px', display: 'grid', placeItems: 'center' }}
            >
              {sending ? `Mark ${id} · send here` : `Mark ${id}`}
            </span>
          );
        })}
        {fs.performerIds.map((id) => (
          <span
            key={id}
            ref={(el) => void (labelEls.current[`label-${id}`] = el)}
            data-testid={`label-${id}`}
            style={{ position: 'absolute', left: 0, top: 0, visibility: 'hidden', whiteSpace: 'nowrap', font: '700 12px/1 system-ui, sans-serif', color: palette.text, background: palette.panel, padding: '3px 6px', borderRadius: 3, border: `1px solid ${props.selection.includes(id) ? palette.select : palette.edge}` }}
          >
            {name(id)}
          </span>
        ))}
        {/* destination marker: where a click, right-click or placement would put the selection */}
        <span
          ref={(el) => void (labelEls.current['dest'] = el)}
          data-testid="destination-marker"
          data-ok="true"
          role="status"
          style={{ position: 'absolute', left: 0, top: 0, visibility: 'hidden', whiteSpace: 'nowrap', font: '700 12px/1 system-ui, sans-serif', color: palette.bg, background: palette.target, padding: '4px 8px', borderRadius: 12, border: `2px solid ${palette.edge}`, boxShadow: `0 0 0 3px ${palette.target}`, pointerEvents: 'none' }}
        />
        {dots.map((d) => (
          <button
            key={d.key}
            type="button"
            ref={(el) => void (labelEls.current[d.key] = el)}
            data-testid={`waypoint-${d.performerId}-${d.index}`}
            data-cue={d.cue.id}
            data-time={d.cue.time}
            aria-label={dotLabel(d)}
            title={dotLabel(d)}
            onPointerDown={(e) => {
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
              const at = floorAt(e);
              if (at) overlay.drag.current = { key: d.key, at };
            }}
            onPointerMove={(e) => {
              if (overlay.drag.current?.key !== d.key) return;
              const at = floorAt(e);
              if (at) overlay.drag.current = { key: d.key, at: quantisePoint(at) };
            }}
            onPointerUp={(e) => {
              e.stopPropagation();
              const cur = overlay.drag.current;
              overlay.drag.current = null;
              if (cur?.key === d.key) moveDot(d, cur.at);
            }}
            onKeyDown={(e) => {
              const step: Record<string, [number, number]> = { ArrowLeft: [-NUDGE, 0], ArrowRight: [NUDGE, 0], ArrowUp: [0, -NUDGE], ArrowDown: [0, NUDGE] };
              if (e.key === 'Delete' || e.key === 'Backspace') {
                e.preventDefault();
                e.stopPropagation();
                latest.current.dispatch({ capability: 'delete-cue', entityIds: [d.performerId], args: { shotId: SHOT_ID, performerId: d.performerId, cueId: d.cue.id } }, 'viewport');
              } else if (step[e.key]) {
                e.preventDefault();
                e.stopPropagation();
                const [dx, dy] = step[e.key] as [number, number];
                moveDot(d, { x: d.cue.x + dx, y: d.cue.y + dy });
              }
            }}
            style={{ position: 'absolute', left: 0, top: 0, visibility: 'hidden', width: 16, height: 16, padding: 0, borderRadius: '50%', border: `2px solid ${palette.bg}`, background: d.index === 0 ? palette.mark : d.last ? palette.target : palette.accent, boxShadow: `0 0 0 1px ${palette.text}`, cursor: 'grab', pointerEvents: 'auto', touchAction: 'none' }}
          />
        ))}
      </div>
      {director.visible && (
      <div
        data-testid="director-preview"
        data-label="Director camera"
        data-corner={director.corner}
        style={{ position: 'absolute', zIndex: 6, ...CORNER[director.corner], width: 320, pointerEvents: 'none', border: `2px solid ${palette.accent}`, boxShadow: `0 4px 14px ${palette.bg}`, background: palette.panel }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '3px 8px', background: palette.panel, color: palette.text, font: '800 11px/1.2 system-ui, sans-serif', letterSpacing: '0.08em', textTransform: 'uppercase', borderBottom: `1px solid ${palette.accent}` }}>
          <span data-testid="director-label">Director camera</span>
          <span style={{ color: playing ? palette.target : palette.mark }}>{playing ? '● PLAY' : '○ STANDBY'}</span>
        </div>
        <div style={{ position: 'relative', width: '100%', height: 160, background: palette.bg }}>
          {ready && directorOn && (
          <Suspense fallback={null}>
          <Canvas camera={{ position: [3, 4.2, 11], fov: 42, near: 0.1, far: 200 }} dpr={1} gl={{ antialias: false }}>
            <DirectorLook />
            <StageScene {...shared} main={false} />
          </Canvas>
          </Suspense>
          )}
          {/* viewfinder: frame corners and rule-of-thirds guides */}
          <div style={{ position: 'absolute', inset: 6, border: `1px dashed ${palette.text}`, opacity: 0.35 }} />
          <div style={{ position: 'absolute', left: '33.3%', top: 0, bottom: 0, borderLeft: `1px solid ${palette.text}`, opacity: 0.18 }} />
          <div style={{ position: 'absolute', left: '66.6%', top: 0, bottom: 0, borderLeft: `1px solid ${palette.text}`, opacity: 0.18 }} />
        </div>
      </div>
      )}
    </div>
  );
}
