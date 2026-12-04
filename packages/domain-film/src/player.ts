/**
 * Scene-player view state (INV-007): play/pause and the render clock. Not journaled, no timers at import.
 * The stage advances `time` from its frame loop while `playing`; the timeline widget never owns playback,
 * so closing the widget keeps the scene playing.
 */
import { FLOOR } from './shot';
import { advance, atEnd, stepTime } from './playback';

type Listener = () => void;

let playing = false;
let looping = false;
let renderTime = 0;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

export const scenePlayer = {
  isPlaying: () => playing,
  setPlaying(v: boolean) {
    if (playing !== v) {
      playing = v;
      emit();
    }
  },
  isLooping: () => looping,
  setLooping(v: boolean) {
    if (looping !== v) {
      looping = v;
      emit();
    }
  },
  /** Advance by dt (frame loop). Returns the new time and whether the shot ended; the caller mirrors it to the playhead. */
  tick(dt: number, duration: number) {
    const r = advance(renderTime, dt, duration, looping);
    renderTime = r.time;
    if (r.ended) scenePlayer.setPlaying(false);
    return r;
  },
  /** Pause and move one step. Returns the new time for the caller to mirror to the playhead. */
  step(direction: 1 | -1, duration: number, from = renderTime) {
    scenePlayer.setPlaying(false);
    renderTime = stepTime(from, direction, duration);
    return renderTime;
  },
  /** Press Play: from the end it restarts at 0. Returns the time to mirror to the playhead. */
  play(duration: number, from = renderTime) {
    if (atEnd(from, duration)) renderTime = 0;
    scenePlayer.setPlaying(true);
    return renderTime;
  },
  /** Shot time the stage is currently drawing. Equals the playhead unless playing. */
  time: () => renderTime,
  setTime(t: number) {
    renderTime = t;
  },
  subscribe(l: Listener) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

/** What each performer was last drawn at, for the read-only probe (canvas pixels are never the proof). */
export const renderedPositions: Record<string, { x: number; y: number; t: number }> = {};

/** True once the main stage canvas has rendered frames with the real camera (labels and hit-testing are valid from then). */
export const stageStatus = { ready: false };

/**
 * Camera view state (INV-007): orbit, zoom and pan of the main viewport. Never journaled. The stage frame loop reads it;
 * the camera controls (phase 2 UI) and the pointer gestures write it.
 */
export interface CameraState {
  readonly azimuth: number;
  readonly polar: number;
  readonly radius: number;
  /** Look-at point on the floor. */
  readonly targetX: number;
  readonly targetZ: number;
}
export const DEFAULT_CAMERA: CameraState = { azimuth: 0.16, polar: 0.99, radius: 14.2, targetX: 2.4, targetZ: 0.55 };
const clampCam = (c: CameraState): CameraState => ({
  azimuth: c.azimuth,
  polar: Math.min(1.45, Math.max(0.15, c.polar)),
  radius: Math.min(45, Math.max(8, c.radius)),
  targetX: Math.min(FLOOR.x1, Math.max(FLOOR.x0, c.targetX)),
  targetZ: Math.min(FLOOR.y1, Math.max(FLOOR.y0, c.targetZ)),
});
let cam: CameraState = DEFAULT_CAMERA;
const camListeners = new Set<Listener>();
const camSet = (next: CameraState) => {
  cam = clampCam(next);
  camListeners.forEach((l) => l());
};
/**
 * Camera that shows every point: centred on their bounding box, backed off when they are spread wider than the default frame
 * (shortcut: the default frame is about 14 x 9 stage units at radius 13; the zoom is linear in the spread, not a true projection fit).
 */
export function fitCamera(points: readonly { x: number; y: number }[]): CameraState {
  if (!points.length) return DEFAULT_CAMERA;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanY = Math.max(...ys) - Math.min(...ys);
  return clampCam({
    ...DEFAULT_CAMERA,
    targetX: (Math.max(...xs) + Math.min(...xs)) / 2,
    targetZ: (Math.max(...ys) + Math.min(...ys)) / 2,
    radius: DEFAULT_CAMERA.radius * Math.max(1, (spanX + 4) / 14, (spanY + 3) / 9),
  });
}

export const cameraView = {
  /** Frame every point (see `fitCamera`). */
  frame: (points: readonly { x: number; y: number }[]) => camSet(fitCamera(points)),
  get: () => cam,
  set: (patch: Partial<CameraState>) => camSet({ ...cam, ...patch }),
  orbitBy: (dAzimuth: number, dPolar: number) => camSet({ ...cam, azimuth: cam.azimuth + dAzimuth, polar: cam.polar + dPolar }),
  zoomBy: (factor: number) => camSet({ ...cam, radius: cam.radius * factor }),
  /** Pan on the floor plane, in stage units (x right, z toward the camera). */
  panBy: (dx: number, dz: number) => camSet({ ...cam, targetX: cam.targetX + dx, targetZ: cam.targetZ + dz }),
  reset: () => camSet(DEFAULT_CAMERA),
  isDefault: () => cam === DEFAULT_CAMERA || (Object.keys(DEFAULT_CAMERA) as (keyof CameraState)[]).every((k) => cam[k] === DEFAULT_CAMERA[k]),
  subscribe(l: Listener) {
    camListeners.add(l);
    return () => { camListeners.delete(l); };
  },
};

/**
 * Auto keyframe (INV-007 view state, on by default; the checkbox is in the timeline). While it is on and the playhead is past
 * the start, sending a performer somewhere keys them there at the playhead instead of replacing the whole path, and the stage
 * shows a "key here" dot on each selected performer. `clock` is set by the mounted stage; with no stage (a headless test) auto
 * keyframe never applies, so the model stays deterministic.
 */
let autoKeyOn = true;
let autoKeyState: { readonly enabled: boolean } = { enabled: true };
const autoKeyListeners = new Set<Listener>();
export const autoKey = {
  clock: null as null | (() => number),
  get: () => autoKeyOn,
  /** An immutable snapshot for subscribers. */
  state: () => autoKeyState,
  set(enabled: boolean) {
    autoKeyOn = enabled;
    autoKeyState = { enabled };
    autoKeyListeners.forEach((l) => l());
  },
  subscribe(l: Listener) {
    autoKeyListeners.add(l);
    return () => {
      autoKeyListeners.delete(l);
    };
  },
  /** The shot time (on the 0.05 s grid) a send should key at, or null when auto keyframe does not apply right now. */
  keyTime(duration: number): number | null {
    if (!autoKeyOn || !autoKey.clock) return null;
    const t = Math.round(autoKey.clock() * 20) / 20;
    return t > 0 && t <= duration ? t : null;
  },
};

/**
 * The director-camera inset (INV-007 view state): shown or hidden, and which corner of the stage it sits in.
 */
export type DirectorCorner = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
export const DIRECTOR_CORNERS: readonly DirectorCorner[] = ['bottom-right', 'bottom-left', 'top-left', 'top-right'];
/**
 * The director camera is an object on the stage (view state, never journaled): a tripod base on the floor (x, z), a lens
 * height, and a look-at point on the floor. The inset shows what it sees; dragging its base or its target on the stage moves it.
 */
export interface DirectorRig {
  readonly x: number;
  readonly z: number;
  readonly height: number;
  readonly targetX: number;
  readonly targetZ: number;
}
/** Set by the director inset's canvas while it is mounted: renders one frame at export size and returns it as a PNG data URL. */
export const directorCapture: {
  fn: null | (() => string | null);
  /** Frame-by-frame rendering for the movie export: `begin` switches the canvas to export size and returns the function that restores it. */
  session: null | { begin(): () => void; frame(seconds: number): HTMLCanvasElement };
  /** The current shot length, set by the mounted stage. */
  duration: null | (() => number);
} = { fn: null, session: null, duration: null };
export const DEFAULT_DIRECTOR_RIG: DirectorRig = { x: 3, z: 8.4, height: 3, targetX: 3, targetZ: 0.5 };
/** Height of the point on the performers the lens aims at (about chest height). */
export const DIRECTOR_AIM_HEIGHT = 1;
const clampRig = (r: DirectorRig): DirectorRig => ({
  x: Math.min(FLOOR.x1 + 8, Math.max(FLOOR.x0 - 8, r.x)),
  z: Math.min(FLOOR.y1 + 8, Math.max(FLOOR.y0 - 8, r.z)),
  height: Math.min(8, Math.max(0.6, r.height)),
  targetX: Math.min(FLOOR.x1, Math.max(FLOOR.x0, r.targetX)),
  targetZ: Math.min(FLOOR.y1, Math.max(FLOOR.y0, r.targetZ)),
});
let director: { readonly visible: boolean; readonly corner: DirectorCorner; readonly rig: DirectorRig } = { visible: true, corner: 'bottom-right', rig: DEFAULT_DIRECTOR_RIG };
const directorListeners = new Set<Listener>();
const directorSet = (next: typeof director) => {
  director = next;
  directorListeners.forEach((l) => l());
};
export const directorView = {
  get: () => director,
  setVisible: (visible: boolean) => directorSet({ ...director, visible }),
  /** Next corner, clockwise from the bottom right. */
  moveNext: () => directorSet({ ...director, corner: DIRECTOR_CORNERS[(DIRECTOR_CORNERS.indexOf(director.corner) + 1) % DIRECTOR_CORNERS.length] as DirectorCorner }),
  /** Move or aim the camera object. */
  setCorner: (corner: DirectorCorner) => directorSet({ ...director, corner }),
  setRig: (patch: Partial<DirectorRig>) => directorSet({ ...director, rig: clampRig({ ...director.rig, ...patch }) }),
  resetRig: () => directorSet({ ...director, rig: DEFAULT_DIRECTOR_RIG }),
  reset: () => directorSet({ visible: true, corner: 'bottom-right', rig: DEFAULT_DIRECTOR_RIG }),
  subscribe(l: Listener) {
    directorListeners.add(l);
    return () => directorListeners.delete(l);
  },
};
