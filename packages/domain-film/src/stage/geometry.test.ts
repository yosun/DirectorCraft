import { PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';
import { createCore, createCounterIds, createManualClock } from '@directorcraft/core';
import { filmBase, filmState } from '../film';
import { MARK_PICK_RADIUS, makeStageContract, nearestMark, toScreen, type CameraView } from './geometry';

// Same camera the stage starts with: orbit (azimuth 0, polar 0.92, radius 22) around (3, 0, 0.5).
const mkCam = (): CameraView => {
  const camera = new PerspectiveCamera(45, 1000 / 600, 0.1, 200);
  const polar = 0.92;
  camera.position.set(3, 22 * Math.cos(polar), 0.5 + 22 * Math.sin(polar));
  camera.lookAt(3, 0, 0.5);
  camera.updateProjectionMatrix();
  return { camera, size: { w: 1000, h: 600 } };
};

describe('mark snapping (RA1 L-2)', () => {
  const marks = { A: { x: 0, y: 0 }, B: { x: 8, y: -4 }, C: { x: 5, y: 5 } } as never;
  it('snaps only right on a mark; a point a little beside it stays free', () => {
    expect(MARK_PICK_RADIUS).toBeLessThan(1);
    expect(nearestMark({ x: 5.3, y: 5.3 }, marks)).toBe('C');
    expect(nearestMark({ x: 6.2, y: 5 }, marks)).toBeNull();
    expect(nearestMark({ x: 2, y: 0 }, marks)).toBeNull();
  });
});

describe('stage renderer contract (headless, no GL)', () => {
  const core = createCore({ registrations: [filmBase()], clock: createManualClock(0), ids: createCounterIds() });
  const view = core.view();
  const cam = mkCam();
  const contract = makeStageContract(() => cam, () => 0, filmState);

  it('hitTest finds the performer under its projected body and nothing in empty space', () => {
    const at = toScreen({ x: -2, y: 1 }, cam)!;
    expect(contract.hitTest(at, view)).toBe('perf-1');
    expect(contract.hitTest({ x: at.x + 3, y: at.y - 3 }, view)).toBe('perf-1');
    expect(contract.hitTest({ x: 5, y: 5 }, view)).toBeNull();
  });

  it('entitiesInRect box-selects the three performers around A and not the extra one', () => {
    const pts = ['perf-1', 'perf-2', 'perf-3'].map((id) => toScreen(filmState(view).cues[id]!.map((c) => ({ x: c.x, y: c.y }))[0]!, cam)!);
    const x = Math.min(...pts.map((p) => p.x)) - 40;
    const y = Math.min(...pts.map((p) => p.y)) - 40;
    const w = Math.max(...pts.map((p) => p.x)) + 40 - x;
    const h = Math.max(...pts.map((p) => p.y)) + 40 - y;
    expect(contract.entitiesInRect({ x, y, w, h }, view).sort()).toEqual(['perf-1', 'perf-2', 'perf-3']);
  });

  it('pick resolves a click on a mark to a stage-point target, and refuses other target types and empty ground', () => {
    const s = filmState(view);
    for (const m of ['A', 'B', 'C'] as const) {
      const px = toScreen(s.marks[m], cam, 0)!;
      expect(contract.pick('stage-point', px, view)).toEqual({ type: 'stage-point', mark: m });
    }
    expect(contract.pick('work-objective', toScreen(s.marks.B, cam, 0)!, view)).toBeNull();
    // empty floor is a free point (quantised to 0.05), not a mark
    const free = contract.pick('stage-point', toScreen({ x: -6.02, y: -4.97 }, cam, 0)!, view) as { x: number; y: number };
    expect(free).toMatchObject({ type: 'stage-point', x: -6, y: -4.95 });
    expect(Object.keys(free).sort()).toEqual(['type', 'x', 'y']);
    // far outside the floor is empty space
    expect(contract.pick('stage-point', { x: 500, y: 2 }, view)).toBeNull();
  });

  it('hit-testing follows the performers as the shot plays', () => {
    const c2 = createCore({ registrations: [filmBase()], clock: createManualClock(0), ids: createCounterIds() });
    c2.dispatch({ commandId: 'm', domain: 'film', capability: 'move', entityIds: ['perf-1', 'perf-2', 'perf-3'], target: { type: 'stage-point', mark: 'B' }, args: {} });
    let t = 4;
    const late = makeStageContract(() => cam, () => t, filmState);
    const end = toScreen({ x: filmState(c2.view()).cues['perf-2']![1]!.x, y: filmState(c2.view()).cues['perf-2']![1]!.y }, cam)!;
    expect(late.hitTest(end, c2.view())).toBe('perf-2');
    t = 0;
    expect(late.hitTest(end, c2.view())).not.toBe('perf-2');
  });
});
