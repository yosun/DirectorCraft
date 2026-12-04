import { useRef, useSyncExternalStore } from 'react';
import { cameraView } from '../player';

/**
 * A small view sphere in a corner of the stage (view state only). Drag the sphere to turn the camera around the scene;
 * click one of its dots to look from that side (front, back, left, right, top). It reads the same camera as the stage,
 * so it turns while you orbit by any other means. The arrow buttons in the Camera panel remain as a keyboard route.
 */
const SIZE = 88;
const C = SIZE / 2;
const R = 31;
const DRAG_GAIN = 0.012;
/** Centre-to-centre distance that keeps two 20 px dots apart. */
const MIN_GAP = 22;

interface Side {
  readonly id: string;
  readonly letter: string;
  readonly label: string;
  /** Where the camera sits relative to the look-at point. */
  readonly v: readonly [number, number, number];
  readonly azimuth?: number;
  readonly polar: number;
}
const SIDES: readonly Side[] = [
  { id: 'front', letter: 'F', label: 'front', v: [0, 0, 1], azimuth: 0, polar: 1.1 },
  { id: 'back', letter: 'B', label: 'back', v: [0, 0, -1], azimuth: Math.PI, polar: 1.1 },
  { id: 'right', letter: 'R', label: 'right', v: [1, 0, 0], azimuth: Math.PI / 2, polar: 1.1 },
  { id: 'left', letter: 'L', label: 'left', v: [-1, 0, 0], azimuth: -Math.PI / 2, polar: 1.1 },
  { id: 'top', letter: 'T', label: 'top', v: [0, 1, 0], polar: 0.15 },
];

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export function ViewGizmo({ side }: { side: 'left' | 'right' }) {
  const cam = useSyncExternalStore(cameraView.subscribe, cameraView.get);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const sinA = Math.sin(cam.azimuth);
  const cosA = Math.cos(cam.azimuth);
  const sinP = Math.sin(cam.polar);
  const cosP = Math.cos(cam.polar);
  // Camera basis: d points from the look-at point to the camera, r is screen-right, u is screen-up.
  const d = [sinP * sinA, cosP, sinP * cosA] as const;
  const r = [cosA, 0, -sinA] as const;
  const u = [-cosP * sinA, sinP, -cosP * cosA] as const;
  const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const items = SIDES.map((s) => ({ s, x: C + dot(s.v, r) * R, y: C - dot(s.v, u) * R, depth: dot(s.v, d) })).sort((a, b) => a.depth - b.depth);
  // Two sides can project onto almost the same spot (back and top from above). Push the farther dot away so no two buttons overlap.
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const far = items[i]!;
        const near = items[j]!;
        let dx = far.x - near.x;
        let dy = far.y - near.y;
        const len = Math.hypot(dx, dy);
        if (len >= MIN_GAP) continue;
        if (len < 0.01) { dx = far.x - C || 0.01; dy = far.y - C || -1; }
        const k = MIN_GAP / Math.hypot(dx, dy);
        far.x = Math.min(SIZE - 10, Math.max(10, near.x + dx * k));
        far.y = Math.min(SIZE - 10, Math.max(10, near.y + dy * k));
      }
    }
  }

  const snap = (s: Side) => {
    const current = cameraView.get();
    cameraView.set({ polar: s.polar, ...(s.azimuth === undefined ? {} : { azimuth: current.azimuth + wrap(s.azimuth - current.azimuth) }) });
  };
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

  return (
    <div
      className="film-gizmo"
      data-testid="view-gizmo"
      data-side={side}
      role="group"
      aria-label="View sphere. Drag to turn the camera, or choose a side."
      style={{ width: SIZE, height: SIZE, [side]: 12 }}
      onPointerDown={stop}
      onPointerUp={stop}
      onPointerMove={stop}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onWheel={stop}
    >
      <div
        className="film-gizmo-ball"
        title="Drag to turn the camera around the stage"
        style={{ width: R * 2 + 14, height: R * 2 + 14, left: C - R - 7, top: C - R - 7 }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          e.stopPropagation();
          const from = drag.current;
          if (!from) return;
          cameraView.orbitBy(-(e.clientX - from.x) * DRAG_GAIN, -(e.clientY - from.y) * DRAG_GAIN);
          drag.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerUp={(e) => {
          e.stopPropagation();
          drag.current = null;
        }}
      />
      {items.map(({ s, x, y, depth }) => (
        <button
          key={s.id}
          type="button"
          className="film-gizmo-dot"
          data-testid={`view-${s.id}`}
          data-near={depth >= 0}
          aria-label={`View from the ${s.label}`}
          title={`View from the ${s.label}`}
          style={{ left: x - 10, top: y - 10, zIndex: depth >= 0 ? 2 : 1 }}
          onClick={() => snap(s)}
        >
          {s.letter}
        </button>
      ))}
    </div>
  );
}
