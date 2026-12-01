import { describe, expect, it } from 'vitest';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type Core, type EventStore } from '@directorcraft/core';
import { filmBase as registerFilm, filmState, shotProvider } from './film';
import { performerPositionAt, samplePath, MARKS } from './shot';

const mk = (store: EventStore = createMemoryStore()) =>
  createCore({ registrations: [registerFilm()], clock: createManualClock(0), ids: createCounterIds(), store });

const GROUP = ['perf-1', 'perf-2', 'perf-3'];
const markB = { type: 'stage-point', mark: 'B' };
const markC = { type: 'stage-point', mark: 'C' };
const moveCmd = (id: string, extra: Record<string, unknown> = {}) => ({ commandId: id, domain: 'film', capability: 'move', entityIds: GROUP, target: markB, args: { duration: 4 }, shotTime: 0, ...extra });
const place = (id: string, pid: string, shotTime: number | undefined) => ({ commandId: id, domain: 'film', capability: 'place-at-playhead', entityIds: [pid], target: markC, args: {}, ...(shotTime === undefined ? {} : { shotTime }) });
const retime = (id: string, pid: string, cueId: string, newTime: number) => ({ commandId: id, ...shotProvider.retime({ trackId: pid, keyframeId: cueId, time: newTime }) });
const st = (c: Core) => filmState(c.view());
const TIMES = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4];

describe('film demo column (headless)', () => {
  it('Move writes {0:start, 4:B+offset}, keeping each performer offset from the centroid', () => {
    const core = mk();
    expect(core.dispatch(moveCmd('m1')).ok).toBe(true);
    const s = st(core);
    for (const id of GROUP) expect(s.cues[id]!.map((c) => c.time)).toEqual([0, 4]);
    const p1 = performerPositionAt(s, 'perf-1', 4);
    const p2 = performerPositionAt(s, 'perf-2', 4);
    expect(p1.x - p2.x).toBeCloseTo(-2 - 0, 5);
    expect(p1.y - p2.y).toBeCloseTo(1 - -1.5, 5);
    // the extra performer is untouched
    expect(s.cues['perf-4']!).toHaveLength(1);
    expect(MARKS.B).toBeDefined();
  });

  it('D3 (R-c): the group centroid at issue time is captured in the Move payload; equal for every entry path; repeat of the id after later edits is still a replay', () => {
    const core = mk();
    const centroidAt0 = { x: GROUP.reduce((a, id) => a + performerPositionAt(st(core), id, 0).x, 0) / 3, y: GROUP.reduce((a, id) => a + performerPositionAt(st(core), id, 0).y, 0) / 3 };
    expect(core.dispatch(moveCmd('m1', { origin: 'viewport' })).ok).toBe(true);
    const payload = core.getState().ledger.commands['m1']!.payload!;
    expect((payload.args as { anchor: unknown }).anchor).toEqual(centroidAt0);

    // another entry path (typed) in a fresh core: byte-equal canonical payload
    const typed = mk();
    typed.dispatch(moveCmd('t1', { origin: 'typed' }));
    expect(typed.getState().ledger.commands['t1']!.canonical).toBe(core.getState().ledger.commands['m1']!.canonical);

    // state moved on (performers now sit at B); the same id + same input is a recorded replay, not payload_mismatch
    const r = core.dispatch(moveCmd('m1'));
    expect(r).toMatchObject({ ok: true, replayed: true });
    // a different explicit anchor on the same id is a mismatch
    expect(core.dispatch(moveCmd('m1', { args: { duration: 4, anchor: { x: 9, y: 9 } } }))).toMatchObject({ ok: false, rejection: { code: 'payload_mismatch' } });

    // replay from the journal is deterministic and issues nothing
    const store = createMemoryStore(core.probe.journal());
    const again = mk(store);
    expect(again.probe.hash()).toBe(core.probe.hash());
    expect(again.probe.stats().commandsAccepted).toBe(0);
  });

  it('full demo: move, place at 2s at C, retime 2->3: at C at 3s, at B+offset at 4s, other two paths = original', () => {
    const core = mk();
    core.dispatch(moveCmd('m1'));
    const before = Object.fromEntries(GROUP.map((id) => [id, samplePath(st(core), id, TIMES)]));
    expect(core.dispatch(place('p1', 'perf-2', 2)).ok).toBe(true);
    const s1 = st(core);
    expect(s1.cues['perf-2']!.map((c) => c.time)).toEqual([0, 2, 4]);
    expect(performerPositionAt(s1, 'perf-2', 2)).toEqual(MARKS.C);
    expect(performerPositionAt(s1, 'perf-2', 4)).toEqual(before['perf-2']![8]); // endpoint preserved
    const cueId = s1.cues['perf-2']![1]!.id;
    expect(core.dispatch(retime('r1', 'perf-2', cueId, 3)).ok).toBe(true);
    const s2 = st(core);
    expect(s2.cues['perf-2']!.map((c) => c.time)).toEqual([0, 3, 4]);
    expect(s2.cues['perf-2']![1]!.id).toBe(cueId); // same cue, new time
    expect(performerPositionAt(s2, 'perf-2', 3)).toEqual(MARKS.C);
    expect(performerPositionAt(s2, 'perf-2', 4)).toEqual(before['perf-2']![8]);
    for (const id of ['perf-1', 'perf-3']) expect(samplePath(s2, id, TIMES)).toEqual(before[id]);
  });

  it('rejections change nothing: no state hash change (R-g)', () => {
    const core = mk();
    core.dispatch(moveCmd('m1'));
    const h = core.probe.hash();
    const cueB = st(core).cues['perf-2']![1]!.id;
    const bad = [
      place('x1', 'perf-2', undefined), // no shot time
      place('x2', 'perf-2', 0), // at the start cue
      place('x3', 'perf-2', 4), // onto the endpoint
      place('x4', 'perf-2', 9), // past the 4 s shot
      { ...place('x5', 'perf-2', 2), entityIds: [] },
      retime('x6', 'perf-2', cueB, 4.5), // outside
      retime('x7', 'perf-2', cueB, 0), // before / onto start
      retime('x8', 'perf-2', 'nope', 1),
      moveCmd('x9', { args: { duration: 9 } }), // longer than the shot
      moveCmd('x10', { entityIds: ['perf-1', 'ghost'] }),
      moveCmd('x11', { target: { type: 'work-objective', id: 'o' } }),
    ];
    for (const b of bad) {
      const r = core.dispatch(b);
      expect(r.ok, b.commandId).toBe(false);
    }
    expect(core.probe.hash()).toBe(h);
    expect(core.probe.stats()).toMatchObject({ jobsSubmitted: 0, adapterCalls: 0 });
  });

  it('idempotent: same id + same payload no new effect; typed and click payloads compare equal; different payload rejected', () => {
    const core = mk();
    core.dispatch(moveCmd('m1', { origin: 'viewport' }));
    const h = core.probe.hash();
    const again = core.dispatch(moveCmd('m1', { origin: 'typed' }));
    expect(again.ok && again.replayed).toBe(true);
    expect(core.probe.hash()).toBe(h);
    const diff = core.dispatch(moveCmd('m1', { target: markC }));
    expect(!diff.ok && diff.rejection.code).toBe('payload_mismatch');
    // the same direction with a different id produces the same cues modulo ids
    const other = mk();
    other.dispatch(moveCmd('m9', { origin: 'typed' }));
    const strip = (c: Core) => GROUP.map((id) => samplePath(st(c), id, TIMES));
    expect(strip(other)).toEqual(strip(core));
  });

  it('undo (R-h): compensating event for Move, Place, Retime; refuses out-of-order undo', () => {
    const core = mk();
    const initial = Object.fromEntries(GROUP.map((id) => [id, samplePath(st(core), id, TIMES)]));
    core.dispatch(moveCmd('m1'));
    const moved = samplePath(st(core), 'perf-2', TIMES);
    core.dispatch(place('p1', 'perf-2', 2));
    const cueId = st(core).cues['perf-2']![1]!.id;
    core.dispatch(retime('r1', 'perf-2', cueId, 3));
    const u0 = core.undo('u0', 'm1');
    expect(!u0.ok && u0.rejection.code).toBe('not_undoable'); // later edits exist
    expect(core.undo('u1', 'r1').ok).toBe(true);
    expect(st(core).cues['perf-2']!.map((c) => c.time)).toEqual([0, 2, 4]);
    expect(core.undo('u2', 'p1').ok).toBe(true);
    expect(samplePath(st(core), 'perf-2', TIMES)).toEqual(moved);
    expect(core.undo('u3', 'm1').ok).toBe(true);
    for (const id of GROUP) expect(samplePath(st(core), id, TIMES)).toEqual(initial[id]);
    // the journal was appended to, never truncated
    expect(core.probe.journal().some((e) => e.kind === 'command.undone')).toBe(true);
    expect(core.undo('u3', 'm1').ok).toBe(true); // idempotent by undo id
  });

  it('replay and reload rebuild the same state with zero jobs and zero adapter calls (INV-014)', () => {
    const store = createMemoryStore();
    const core = mk(store);
    core.dispatch(moveCmd('m1'));
    core.dispatch(place('p1', 'perf-2', 2));
    core.dispatch(retime('r1', 'perf-2', st(core).cues['perf-2']![1]!.id, 3));
    const full = core.probe.fullHash();
    expect(core.replay()).toBe(full);
    const reloaded = mk(store);
    expect(reloaded.probe.fullHash()).toBe(full);
    expect(reloaded.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(samplePath(st(reloaded), 'perf-2', TIMES)).toEqual(samplePath(st(core), 'perf-2', TIMES));
  });

  it('timed-content provider exposes the same shot: tracks per performer, keyframes = cues, retime builds the command', () => {
    const core = mk();
    core.dispatch(moveCmd('m1'));
    core.dispatch(place('p1', 'perf-2', 2));
    const tracks = shotProvider.tracks(core.view());
    expect(tracks.map((t) => t.id)).toEqual(['perf-1', 'perf-2', 'perf-3', 'perf-4']);
    const t2 = tracks.find((t) => t.id === 'perf-2')!;
    expect(t2.keyframes.map((k) => k.time)).toEqual([0, 2, 4]);
    expect(t2.clips.map((c) => [c.start, c.end])).toEqual([[0, 2], [2, 4]]);
    expect(shotProvider.duration(core.view())).toBe(4);
    expect(shotProvider.retime({ trackId: 'perf-2', keyframeId: 'k', time: 3 })).toMatchObject({ capability: 'retime-cue', entityIds: ['perf-2'], args: { shotId: 'shot-1', performerId: 'perf-2', cueId: 'k', newTime: 3 } });
  });
});
