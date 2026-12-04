import { Canvas, invalidate, useFrame, useThree } from '@react-three/fiber';
import { Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Vector2, Vector3, type PerspectiveCamera } from 'three';
import { MARK_IDS, SHOT_ID, cuedIds, positionAt, quantisePoint, type Cue, type Pt } from '../shot';
import type { SurfaceRendererContract, SurfaceRendererProps } from '@directorcraft/surface';
import { filmState } from '../film';
import { DIRECTOR_AIM_HEIGHT, autoKey, cameraView, directorCapture, directorView, scenePlayer, stageStatus, type DirectorCorner } from '../player';
import { makeStageContract } from './geometry';
import { readPalette, type StagePalette } from './palette';
import { performerModelLoaded, StageScene } from './Scene';
import { EXPORT_H, EXPORT_W, movieExporter } from './movieExport';
import { ViewGizmo } from './ViewGizmo';
import { PlacedObjects } from '../objects/Objects3D';
import { ObjectPopover } from '../objects/ObjectsWidget';
import { objectLibrary, placeAsset, refusal } from '../objects/library';
import { onFloor } from '../objects/model';

/**
 * Orbit, zoom and pan are view state (INV-007, `cameraView` in player.ts), never journaled. Alt + drag or middle-drag rotates,
 * Alt + Shift + drag or Shift + middle-drag pans, the wheel or a pinch zooms, double-click a performer to centre on them,
 * and the view sphere in the corner turns the camera. The director camera is an object on the stage (`directorView.rig`).
 * Double-click empty floor to add a 3D object there (shape, file, library or generated); drop a 3D file on the stage to place it where it lands.
 */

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

  useEffect(() => cameraView.subscribe(() => invalidate()), []);

  // Advance the scene player. Registered before the performers so poses use this frame's time.
  const lastPush = useRef(0);
  const lastFrame = useRef<number | null>(null);
  useEffect(() => {
    const trackPlayback = () => {
      if (!scenePlayer.isPlaying()) lastFrame.current = null;
      else lastFrame.current ??= performance.now();
    };
    trackPlayback();
    const unsubscribe = scenePlayer.subscribe(trackPlayback);
    return () => { unsubscribe(); };
  }, []);
  useFrame(() => {
    const { azimuth, polar, radius, targetX, targetZ } = cameraView.get();
    // Pull back just enough on portrait stages to keep the cast and the marks within the horizontal field of view.
    const distance = radius * Math.max(1, 1.78 * size.height / Math.max(1, size.width));
    camera.position.set(targetX + distance * Math.sin(polar) * Math.sin(azimuth), distance * Math.cos(polar), targetZ + distance * Math.sin(polar) * Math.cos(azimuth));
    camera.lookAt(targetX, 0, targetZ);
    if (!scenePlayer.isPlaying()) return;
    const now = performance.now();
    const dt = (now - (lastFrame.current ?? now)) / 1000;
    lastFrame.current = now;
    const { time: next, ended } = scenePlayer.tick(dt, filmState(p.current.view).duration);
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
  /** The "key here" dot: not a keyframe yet. Dragging it adds one at the playhead (auto keyframe). */
  readonly ghost?: boolean;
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
      if (frames.current < 2) {
        invalidate();
        return;
      }
      if (!performerModelLoaded()) return;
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
    const rig = directorView.get();
    // The camera handles stay on screen: when the foot or aim point is outside the frame the handle sits on the nearest edge.
    const placeClamped = (key: string, x: number, z: number) => {
      const el = els.current[key];
      if (!el) return;
      UP.set(x, 0.1, z).project(camera);
      const inFront = UP.z < 1;
      const px = Math.min(size.width - 26, Math.max(26, ((UP.x + 1) / 2) * size.width));
      const py = Math.min(size.height - 14, Math.max(14, ((1 - UP.y) / 2) * size.height));
      el.style.visibility = rig.visible && inFront ? 'visible' : 'hidden';
      el.style.transform = `translate3d(${px}px, ${py}px, 0) translate(-50%, -50%)`;
    };
    placeClamped('rig-base', rig.rig.x, rig.rig.z);
    placeClamped('rig-aim', rig.rig.targetX, rig.rig.targetZ);
    for (const dot of overlay.dots.current) {
      const at = overlay.drag.current?.key === dot.key ? overlay.drag.current.at : dot.cue;
      place(dot.key, at.x, 0.08, at.y);
    }
  });
  return null;
}

/** Puts the inset's camera where the director camera object stands, aimed at its look-at point. */
function DirectorLook() {
  const camera = useThree((st) => st.camera);
  const { rig } = useSyncExternalStore(directorView.subscribe, directorView.get);
  useLayoutEffect(() => {
    camera.position.set(rig.x, rig.height, rig.z);
    camera.lookAt(rig.targetX, DIRECTOR_AIM_HEIGHT, rig.targetZ);
    camera.updateMatrixWorld();
    invalidate();
  }, [camera, rig]);
  return null;
}


/** Registers a function that renders the director camera once at export size and returns a PNG data URL. */
function DirectorCapture() {
  const { gl, scene, camera, advance } = useThree();
  useEffect(() => {
    directorCapture.session = {
      begin: () => {
        const cam = camera as PerspectiveCamera;
        const prevSize = gl.getSize(new Vector2());
        const prevRatio = gl.getPixelRatio();
        const prevAspect = cam.aspect;
        const prevTime = scenePlayer.time();
        const wasPlaying = scenePlayer.isPlaying();
        scenePlayer.setPlaying(false);
        return () => {
          gl.setPixelRatio(prevRatio);
          gl.setSize(prevSize.x, prevSize.y, false);
          cam.aspect = prevAspect;
          cam.updateProjectionMatrix();
          scenePlayer.setTime(prevTime);
          if (wasPlaying) scenePlayer.setPlaying(true);
          invalidate();
        };
      },
      frame: (seconds) => {
        const cam = camera as PerspectiveCamera;
        // Re-assert the export size every frame: a layout change must not shrink the picture part-way through.
        if (gl.domElement.width !== EXPORT_W || gl.domElement.height !== EXPORT_H) {
          gl.setPixelRatio(1);
          gl.setSize(EXPORT_W, EXPORT_H, false);
        }
        cam.aspect = EXPORT_W / EXPORT_H;
        cam.updateProjectionMatrix();
        scenePlayer.setTime(seconds);
        advance(performance.now() / 1000); // runs every useFrame (poses from the shot time) and renders once
        return gl.domElement;
      },
    };
    directorCapture.fn = () => {
      const cam = camera as PerspectiveCamera;
      const prevSize = gl.getSize(new Vector2());
      const prevRatio = gl.getPixelRatio();
      const prevAspect = cam.aspect;
      gl.setPixelRatio(1);
      gl.setSize(EXPORT_W, EXPORT_H, false);
      cam.aspect = EXPORT_W / EXPORT_H;
      cam.updateProjectionMatrix();
      gl.render(scene, cam);
      const url = gl.domElement.toDataURL('image/png'); // read in the same tick as the render, so no preserved buffer is needed
      gl.setPixelRatio(prevRatio);
      gl.setSize(prevSize.x, prevSize.y, false);
      cam.aspect = prevAspect;
      cam.updateProjectionMatrix();
      invalidate();
      return url;
    };
    return () => {
      directorCapture.fn = null;
      directorCapture.session = null;
    };
  }, [gl, scene, camera, advance]);
  return null;
}

function saveDirectorImage() {
  const url = directorCapture.fn?.();
  if (!url) return;
  const a = document.createElement('a');
  a.href = url;
  a.download = `director-camera-${scenePlayer.time().toFixed(2)}s.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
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
  // "Add a 3D object" popover: the floor point that was double-clicked and where on screen (view state).
  const [adder, setAdder] = useState<{ at: Pt; screen: Pt } | null>(null);
  const [dropping, setDropping] = useState(false);
  const [dropNote, setDropNote] = useState<string | null>(null);
  const playing = useSyncExternalStore(scenePlayer.subscribe, scenePlayer.isPlaying);
  const director = useSyncExternalStore(directorView.subscribe, directorView.get);
  // Theme colours are re-read when the theme changes (CSS variables only). The tokens live on the surface root, so read
  // them from the mounted element (document.body would only yield the fallbacks) and mount the canvases once they are known.
  const [measured, setPalette] = useState<StagePalette | null>(null);
  // The director inset is a second WebGL context. Under software rendering each frame of it costs as much as the main stage, so it
  // mounts only after the main stage is ready and the browser is idle (first-interaction budget, S8). It is not needed to select or send.
  const [mainReady, setMainReady] = useState(false);
  const [directorOn, setDirectorOn] = useState(false);
  // Tap the inset to see the director camera full screen; the X (or Escape) goes back.
  const [full, setFull] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  // Movie export is one shared piece of state (movieExporter): the inset, this full-screen view and the timeline show the same progress.
  const movie = useSyncExternalStore(movieExporter.subscribe, movieExporter.state);
  useEffect(() => {
    directorCapture.duration = () => filmState(latest.current.view).duration;
    return () => {
      directorCapture.duration = null;
    };
  }, []);
  const closeFull = () => {
    movieExporter.cancel();
    setFull(false);
  };
  useEffect(() => {
    if (!full) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      closeFull();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [full]);
  useEffect(() => {
    if (!director.visible) closeFull();
  }, [director.visible]);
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
    invalidate();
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
    invalidate();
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
      // Middle button, or Alt (Option) + left button for a trackpad: camera drag. Plain left drag stays box-select.
      const camera = e.button === 1 || (e.button === 0 && e.altKey);
      if (!camera) return;
      e.preventDefault();
      e.stopPropagation(); // keep the surface from starting a selection box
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
    const up = (e: PointerEvent) => {
      if (!drag) return;
      e.stopPropagation();
      drag = null;
    };
    // Double-click a performer (or a 3D object) to centre the camera on them; double-click empty floor to add a 3D object there.
    // The surface captures the pointer on press, so the double-click is delivered to the surface root, not to this element: it is
    // heard on the document and kept only when the stage itself (not a button, the director inset or a panel on it) is under the pointer.
    const dbl = (e: MouseEvent) => {
      const top = document.elementFromPoint(e.clientX, e.clientY);
      if (!top || !el.contains(top) || top.closest('.film-monitor, .obj-popover, .film-drop-note, button, input, select, textarea, a')) return;
      const r = el.getBoundingClientRect();
      const local = { x: e.clientX - r.left, y: e.clientY - r.top };
      const view = latest.current.view;
      const id = contractRef.current?.hitTest(local, view);
      if (!id) {
        const g = contractRef.current?.toWorld?.(local, view) as Pt | undefined;
        if (g && onFloor(g)) setAdder({ at: quantisePoint(g), screen: local });
        return;
      }
      const ent = view.entity(id);
      const pos = ent?.archetype === '3d-object' ? { x: Number(ent.props['x']), y: Number(ent.props['y']) } : positionAt(filmState(view).cues[id] ?? [], scenePlayer.time());
      cameraView.set({ targetX: pos.x, targetZ: pos.y });
    };
    // Drop a 3D file on the stage: it goes into the object library and is placed where it was dropped.
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    const dragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDropping(true);
    };
    const dragLeave = (e: DragEvent) => {
      if (e.target === el) setDropping(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDropping(false);
      const file = e.dataTransfer?.files[0];
      if (!file) return;
      const r = el.getBoundingClientRect();
      const g = contractRef.current?.toWorld?.({ x: e.clientX - r.left, y: e.clientY - r.top }, latest.current.view) as Pt | undefined;
      if (!g || !onFloor(g)) return setDropNote('Drop the file on the floor of the stage.');
      const at = quantisePoint(g);
      setDropNote(`Reading ${file.name}…`);
      void file
        .arrayBuffer()
        .then((b) => objectLibrary.importBytes(new Uint8Array(b), file.name, 'import'))
        .then((res) => {
          if (!res.ok) return setDropNote(res.problem);
          const d = placeAsset(latest.current.dispatch, res.asset, at);
          setDropNote(d.ok ? `${res.asset.name} placed at (${fmt(at.x)}, ${fmt(at.y)}).` : refusal(d));
        })
        .catch(() => setDropNote('The file could not be read.'));
    };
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
      // A trackpad pinch arrives as a wheel event with Ctrl held and small continuous deltas.
      cameraView.zoomBy(e.ctrlKey ? Math.exp(Math.max(-40, Math.min(40, e.deltaY)) * 0.01) : 1 + Math.sign(e.deltaY) * 0.08);
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointermove', hoverPick);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('pointerup', up);
    el.addEventListener('wheel', wheel, { passive: false });
    document.addEventListener('dblclick', dbl);
    el.addEventListener('dragover', dragOver);
    el.addEventListener('dragleave', dragLeave);
    el.addEventListener('drop', drop);
    return () => {
      document.removeEventListener('dblclick', dbl);
      el.removeEventListener('dragover', dragOver);
      el.removeEventListener('dragleave', dragLeave);
      el.removeEventListener('drop', drop);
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
  // Auto keyframe: where the playhead is not on a keyframe, each selected performer gets a "key here" dot. Dragging it adds a keyframe.
  const autoKeyOn = useSyncExternalStore(autoKey.subscribe, autoKey.get);
  const keyT = autoKeyOn && !playing ? Math.round(props.playhead * 20) / 20 : 0;
  const ghosts: Dot[] =
    keyT > 0 && keyT <= fs.duration
      ? cuedIds(fs, props.selection)
          .filter((id) => !(fs.cues[id] ?? []).some((c) => Math.abs(c.time - keyT) < 1e-6))
          .map((id) => {
            const at = positionAt(fs.cues[id] ?? [], keyT);
            return { key: `kh-${id}`, performerId: id, cue: { id: 'key-here', time: keyT, x: Math.round(at.x * 100) / 100, y: Math.round(at.y * 100) / 100 }, index: -1, last: false, ghost: true };
          })
      : [];
  overlay.dots.current = [...dots, ...ghosts];
  // The render clock is the playhead's source for auto keyframe (set while a stage is mounted).
  useEffect(() => {
    autoKey.clock = () => scenePlayer.time();
    return () => {
      autoKey.clock = null;
    };
  }, []);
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
    if (dot.ghost) {
      latest.current.dispatch({ capability: 'place-at-playhead', entityIds: [dot.performerId], target: { type: 'stage-point', x: q.x, y: q.y }, args: {}, shotTime: dot.cue.time }, 'viewport');
      return;
    }
    latest.current.dispatch({ capability: 'move-waypoint', entityIds: [dot.performerId], args: { shotId: SHOT_ID, performerId: dot.performerId, cueId: dot.cue.id, x: q.x, y: q.y } }, 'viewport');
  };
  const floorAt = (e: { clientX: number; clientY: number }): Pt | null => {
    const r = rootRef.current?.getBoundingClientRect();
    if (!r) return null;
    return (contractRef.current?.toWorld?.({ x: e.clientX - r.left, y: e.clientY - r.top }, latest.current.view) as Pt | undefined) ?? null;
  };
  // The director camera object: drag its foot to move it, drag the aim marker to point it. View state, applied live.
  const rigDrag = useRef<'base' | 'aim' | null>(null);
  const rigHandle = (kind: 'base' | 'aim') => {
    const label = kind === 'base' ? 'Cam, the director camera position' : 'Aim, the director camera aim point';
    const apply = (at: Pt) => directorView.setRig(kind === 'base' ? { x: at.x, z: at.y } : { targetX: at.x, targetZ: at.y });
    return (
      <button
        key={`rig-${kind}`}
        type="button"
        ref={(el) => void (labelEls.current[`rig-${kind}`] = el)}
        data-testid={`director-${kind}`}
        data-kind={kind}
        className="film-rig-handle"
        aria-label={`${label}. Drag it, or use the arrow keys.`}
        title={kind === 'base' ? 'Drag to move the director camera' : 'Drag to aim the director camera'}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
          rigDrag.current = kind;
        }}
        onPointerMove={(e) => {
          if (rigDrag.current !== kind) return;
          const at = floorAt(e);
          if (at) apply(at);
        }}
        onPointerUp={(e) => {
          e.stopPropagation();
          rigDrag.current = null;
        }}
        onKeyDown={(e) => {
          const step: Record<string, [number, number]> = { ArrowLeft: [-NUDGE, 0], ArrowRight: [NUDGE, 0], ArrowUp: [0, -NUDGE], ArrowDown: [0, NUDGE] };
          const d = step[e.key];
          if (!d) return;
          e.preventDefault();
          e.stopPropagation();
          const cur = directorView.get().rig;
          apply(kind === 'base' ? { x: cur.x + d[0], y: cur.z + d[1] } : { x: cur.targetX + d[0], y: cur.targetZ + d[1] });
        }}
      >
        {kind === 'base' ? 'Cam' : 'Aim'}
      </button>
    );
  };
  const dotLabel = (d: Dot) => d.ghost ? `${name(d.performerId)} at ${fmt(d.cue.time)} s: drag, or use the arrow keys, to add a keyframe here (auto keyframe).` : `${name(d.performerId)} ${d.index === 0 ? 'start' : d.last ? 'end' : `waypoint ${d.index}`} at ${fmt(d.cue.time)} s, position ${fmt(d.cue.x)}, ${fmt(d.cue.y)}. Drag, or use the arrow keys to move it, Delete to remove it.`;

  return (
    <div ref={(el) => { rootRef.current = el; labelEls.current['root'] = el; }} className="film-stage" data-testid="film-stage" data-stage-ready="false" data-playing={playing} data-armed-pick={armedPick}>
      {ready && (
      <Suspense fallback={null}>
      <Canvas data-testid="film-canvas" shadows camera={{ position: [3, 20, 22], fov: 45, near: 0.1, far: 200 }} dpr={1} frameloop={playing ? 'always' : 'demand'} gl={{ antialias: false }}>
        <Rig p={latest} contractRef={contractRef} />
        <LabelProjector els={labelEls} p={latest} overlay={overlay} onReady={() => setMainReady(true)} />
        <StageScene {...shared} />
        <PlacedObjects view={props.view} palette={palette} selection={props.selection} main />
      </Canvas>
      </Suspense>
      )}
      <div className="film-map-labels">
        {MARK_IDS.map((id) => {
          const hot = hoverMark === id;
          const live = armedPick || hot;
          const sending = hot && (armedPick || props.selection.length > 0);
          return (
            <span
              key={id}
              ref={(el) => void (labelEls.current[`mark-${id}`] = el)}
              data-testid={`mark-${id}`}
              className="film-mark"
              data-hover={hot}
              data-live={live}
            >
              {sending ? `Mark ${id} · send here` : `Mark ${id}`}
            </span>
          );
        })}
        {fs.performerIds.map((id) => (
          <span
            key={id}
            ref={(el) => void (labelEls.current[`label-${id}`] = el)}
            className="film-performer"
            data-selected={props.selection.includes(id)}
            data-testid={`label-${id}`}
          >
            {name(id)}
          </span>
        ))}
        {/* destination marker: where a click, right-click or placement would put the selection */}
        <span
          ref={(el) => void (labelEls.current['dest'] = el)}
          className="film-destination"
          data-testid="destination-marker"
          data-ok="true"
          role="status"
        />
        {[...dots, ...ghosts].map((d) => (
          <button
            key={d.key}
            type="button"
            ref={(el) => void (labelEls.current[d.key] = el)}
            data-testid={d.ghost ? `keyhere-${d.performerId}` : `waypoint-${d.performerId}-${d.index}`}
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
              if (at) {
                overlay.drag.current = { key: d.key, at: quantisePoint(at) };
                invalidate();
              }
            }}
            onPointerUp={(e) => {
              e.stopPropagation();
              const cur = overlay.drag.current;
              overlay.drag.current = null;
              if (cur?.key === d.key) moveDot(d, cur.at);
            }}
            onKeyDown={(e) => {
              const step: Record<string, [number, number]> = { ArrowLeft: [-NUDGE, 0], ArrowRight: [NUDGE, 0], ArrowUp: [0, -NUDGE], ArrowDown: [0, NUDGE] };
              if (!d.ghost && (e.key === 'Delete' || e.key === 'Backspace')) {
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
            style={{ position: 'absolute', left: 0, top: 0, visibility: 'hidden', width: 16, height: 16, padding: 0, borderRadius: d.ghost ? 3 : '50%', border: d.ghost ? `2px dashed ${palette.select}` : `2px solid ${palette.bg}`, background: d.ghost ? 'transparent' : d.index === 0 ? palette.mark : d.last ? palette.target : palette.accent, boxShadow: `0 0 0 1px ${palette.text}`, cursor: 'grab', pointerEvents: 'auto', touchAction: 'none' }}
          />
        ))}
        {rigHandle('base')}
        {rigHandle('aim')}
      </div>
      {adder && <ObjectPopover at={adder.at} screen={adder.screen} box={{ w: props.size.w, h: props.size.h }} view={props.view} dispatch={props.dispatch} onClose={() => setAdder(null)} />}
      {dropping && <div className="obj-stage-drop" aria-hidden="true">Drop a 3D file on the floor to place it there</div>}
      {dropNote && (
        <div className="film-drop-note" role="status" data-testid="object-drop-note">
          {dropNote}
          <button type="button" className="dc-btn" aria-label="Dismiss" onPointerDown={(e) => e.stopPropagation()} onClick={() => setDropNote(null)}>
            ✕
          </button>
        </div>
      )}
      <ViewGizmo side={director.corner.endsWith('right') && director.corner.startsWith('top') ? 'left' : 'right'} />
      {director.visible && (
      <div
        className="film-monitor"
        data-testid="director-preview"
        data-label="Director camera"
        data-corner={director.corner}
        data-full={full}
        style={full ? undefined : CORNER[director.corner]}
        {...(full ? { role: 'dialog', 'aria-modal': true, 'aria-label': 'Director camera, full screen' } : {})}
        // The inset's buttons must not start a selection box or take pointer capture from the surface (which would swallow the click).
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onPointerMove={full ? (e) => e.stopPropagation() : undefined}
        onContextMenu={full ? (e) => { e.preventDefault(); e.stopPropagation(); } : undefined}
        onWheel={full ? (e) => e.stopPropagation() : undefined}
      >
        <div className="film-monitor-head">
          <span data-testid="director-label">Director camera</span>
          <span className="film-monitor-tools">
            <span className="film-monitor-state" data-playing={playing}>{playing ? 'Play' : 'Standby'}</span>
            <button type="button" className="film-monitor-btn" data-testid="director-save" disabled={!directorOn} aria-label="Save director camera image" title={directorOn ? 'Save this frame as a PNG' : 'The director camera is still loading'} onClick={saveDirectorImage}>
              {full ? 'Save image' : '⤓'}
            </button>
            <button
              type="button"
              className="film-monitor-btn"
              data-testid="director-movie"
              disabled={!movie.running && (!!movie.disabledReason || (full && !directorOn))}
              aria-label={movie.running ? `Cancel the movie export, ${Math.round((movie.done / Math.max(1, movie.total)) * 100)}%` : 'Export movie (MP4, 1080p)'}
              title={movie.running ? 'Cancel' : movie.disabledReason ?? 'Render the whole shot from the director camera as a 1080p MP4'}
              onClick={movie.running ? movieExporter.cancel : movieExporter.start}
            >
              {movie.running ? `${full ? 'Cancel ' : ''}${Math.round((movie.done / Math.max(1, movie.total)) * 100)}%` : full ? 'Export movie' : 'Movie'}
            </button>
            {!full && (
              <button type="button" className="film-monitor-btn" data-testid="director-full" aria-label="Show director camera full screen" title="Full screen" onClick={() => setFull(true)}>
                ⤢
              </button>
            )}
            {full && (
              <button ref={closeRef} type="button" className="film-monitor-btn" data-testid="director-close" aria-label="Close full screen" title="Close (Esc)" onClick={closeFull}>
                ✕
              </button>
            )}
          </span>
        </div>
        {(movie.note || (full && movie.disabledReason)) && (
          <div className="film-monitor-note" role="status" data-testid="director-movie-note">
            {movie.note || movie.disabledReason}
          </div>
        )}
        <div className="film-monitor-stage">
        <div className="film-monitor-picture">
          {ready && directorOn && (
            <Suspense fallback={null}>
              <Canvas camera={{ position: [3, 3.1, 10.8], fov: 46, near: 0.1, far: 200 }} dpr={1} frameloop={playing ? 'always' : 'demand'} gl={{ antialias: false }}>
                <DirectorLook />
                <DirectorCapture />
                <StageScene {...shared} main={false} />
                <PlacedObjects view={props.view} palette={palette} selection={props.selection} main={false} />
              </Canvas>
            </Suspense>
          )}
          <div aria-hidden="true" className="film-viewfinder" />
          {!full && <button type="button" className="film-monitor-tap" aria-label="Show director camera full screen" tabIndex={-1} onClick={() => setFull(true)} />}
        </div>
        </div>
      </div>
      )}
    </div>
  );
}
