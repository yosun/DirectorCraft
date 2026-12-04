import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type Core, type EventStore, type JournalEvent } from '@directorcraft/core';
import golden from './fixtures/golden-journal-v1.json';
import { filmBase, filmState, shotProvider, shotProviderWithDelete } from './film';
import { advance, atEnd, stepTime } from './playback';
import { autoKey, cameraView, DEFAULT_CAMERA, DEFAULT_DIRECTOR_RIG, directorView, fitCamera, scenePlayer } from './player';
import { reasons } from './reasons';
import { parseMove } from './shortcuts';
import { ADDED_COLORS, appearanceFor, FLOOR, HAIR_COLORS, MARKS, MAX_PERFORMERS, SKIN_TONES, performerPositionAt, positionAt, quantisePoint, samplePath, type FilmState } from './shot';

const mk = (store: EventStore = createMemoryStore()) => createCore({ registrations: [filmBase()], clock: createManualClock(0), ids: createCounterIds(), store });
const st = (c: Core): FilmState => filmState(c.view());
const G = ['perf-1', 'perf-2', 'perf-3'];
const markB = { type: 'stage-point', mark: 'B' };
const at = (x: number, y: number) => ({ type: 'stage-point', x, y });
let n = 0;
const id = (p = 'c') => `${p}-${++n}`;
const move = (target: object, ids: string[] = G, args: object = { duration: 4 }) => ({ commandId: id('mv'), domain: 'film', capability: 'move', entityIds: ids, target, args, shotTime: 0 });
const place = (ids: string[], target: object, shotTime: number | undefined) => ({ commandId: id('pl'), domain: 'film', capability: 'place-at-playhead', entityIds: ids, target, args: {}, ...(shotTime === undefined ? {} : { shotTime }) });
const cmd = (capability: string, entityIds: string[], args: object) => ({ commandId: id(capability), domain: 'film', capability, entityIds, args });
const rejectedReason = (r: unknown) => (r as { ok: false; rejection: { reason: string } }).rejection.reason;

describe('golden old-journal fixture (R-o): a journal written before S3 replays to the same state', () => {
  const journal = golden.journal as unknown as JournalEvent[];
  it('replays the pre-S3 journal: same cues, shot length 4, zero jobs and zero adapter calls', () => {
    const core = mk(createMemoryStore(journal));
    const s = st(core);
    expect(s.duration).toBe(4);
    for (const [pid, cues] of Object.entries(golden.perf1to3)) expect(s.cues[pid]).toEqual(cues);
    expect(core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(core.replay()).toBe(core.probe.fullHash());
    expect(s.performerIds).toEqual(['perf-1', 'perf-2', 'perf-3', 'perf-4']);
  });
  it('the old {mark} Move payload is byte-identical under the new code', () => {
    const old = journal.find((e) => e.kind === 'command.accepted' && e.commandId === 'cmd-1') as { canonical: string };
    const core = mk();
    expect(core.dispatch({ commandId: 'cmd-1', domain: 'film', capability: 'move', entityIds: G, target: markB, args: { duration: 4 }, shotTime: 0 }).ok).toBe(true);
    expect(core.getState().ledger.commands['cmd-1']!.canonical).toBe(old.canonical);
  });
  it('an old Place payload (single performer, args {}) is byte-identical and gives the same cue', () => {
    const old = journal.find((e) => e.kind === 'command.accepted' && e.commandId === 'cmd-2') as { canonical: string };
    const core = mk();
    core.dispatch({ commandId: 'cmd-1', domain: 'film', capability: 'move', entityIds: G, target: markB, args: { duration: 4 }, shotTime: 0 });
    expect(core.dispatch({ commandId: 'cmd-2', domain: 'film', capability: 'place-at-playhead', entityIds: ['perf-2'], target: { type: 'stage-point', mark: 'C' }, args: {}, shotTime: 2 }).ok).toBe(true);
    expect(core.getState().ledger.commands['cmd-2']!.canonical).toBe(old.canonical);
    expect(st(core).cues['perf-2']![1]).toMatchObject({ time: 2, x: MARKS.C.x, y: MARKS.C.y });
  });
});

describe('source label (RA1 L-3)', () => {
  it('every Film edit is labelled Operator edit, like Crew: nothing here comes from a simulator', () => {
    const core = mk();
    const r = core.dispatch({ ...move(markB), commandId: 'src1' }) as { ok: true; outcome: { source: string } };
    expect(r.outcome.source).toBe('Operator edit');
    const add = core.dispatch({ ...cmd('add-performer', [], { name: 'Eve' }), commandId: 'src2' }) as { ok: true; outcome: { source: string } };
    expect(add.outcome.source).toBe('Operator edit');
  });
});

describe('free stage point (R-q, R-c)', () => {
  it('quantises to 0.05 and clamps to the floor; every entry path captures the same payload', () => {
    const a = mk();
    const b = mk();
    expect(a.dispatch({ ...move(at(3.52, -2.07)), commandId: 'x1' }).ok).toBe(true);
    expect(b.dispatch({ ...move(at(3.5, -2.05)), commandId: 'x1', origin: 'typed' }).ok).toBe(true);
    expect(a.getState().ledger.commands['x1']!.canonical).toBe(b.getState().ledger.commands['x1']!.canonical);
    expect(a.getState().ledger.commands['x1']!.payload!.target).toEqual({ type: 'stage-point', x: 3.5, y: -2.05 });
    const far = mk();
    far.dispatch({ ...move(at(900, -900), ['perf-2']), commandId: 'x2' });
    expect(far.getState().ledger.commands['x2']!.payload!.target).toEqual({ type: 'stage-point', x: FLOOR.x1, y: FLOOR.y0 });
    expect(quantisePoint({ x: 0.024, y: 0.026 })).toEqual({ x: 0, y: 0.05 });
  });
  it('the group keeps its formation around the free point (R-c); a lone performer ends on the point', () => {
    const core = mk();
    core.dispatch({ ...move(at(6, 2)), commandId: 'f1' });
    const s = st(core);
    const end = G.map((p) => performerPositionAt(s, p, 4));
    expect(end.reduce((q, p) => q + p.x, 0) / 3).toBeCloseTo(6, 5);
    expect(end.reduce((q, p) => q + p.y, 0) / 3).toBeCloseTo(2, 5);
    const one = mk();
    one.dispatch({ ...move(at(-3, 4), ['perf-4']), commandId: 'f2' });
    expect(performerPositionAt(st(one), 'perf-4', 4)).toEqual({ x: -3, y: 4 });
  });
  it('formation members that would leave the floor are clamped for a free point only', () => {
    const core = mk();
    core.dispatch({ ...move(at(15, 8)), commandId: 'f3' });
    for (const p of G) {
      const e = performerPositionAt(st(core), p, 4);
      expect(e.x).toBeLessThanOrEqual(FLOOR.x1);
      expect(e.y).toBeLessThanOrEqual(FLOOR.y1);
    }
  });
  it('rejects a malformed free target without changing state', () => {
    const core = mk();
    const h = core.probe.hash();
    for (const t of [{ type: 'stage-point', x: 1 }, { type: 'stage-point', x: Number.NaN, y: 1 }, { type: 'stage-point', mark: 'Z' }, { type: 'stage-point' }]) expect(core.dispatch(move(t)).ok).toBe(false);
    expect(core.probe.hash()).toBe(h);
  });
});

describe('waypoints (R-q)', () => {
  const setup = () => {
    const core = mk();
    core.dispatch({ ...move(markB), commandId: 'm1' });
    return core;
  };
  it('Place at playhead for a group keeps the formation around the point and is one undoable command', () => {
    const core = setup();
    const before = Object.fromEntries(G.map((p) => [p, samplePath(st(core), p, [0, 1, 3, 4])]));
    const r = core.dispatch({ ...place(G, at(2, 2), 2), commandId: 'pg' });
    expect(r.ok).toBe(true);
    const s = st(core);
    const pts = G.map((p) => performerPositionAt(s, p, 2));
    expect(pts.reduce((q, p) => q + p.x, 0) / 3).toBeCloseTo(2, 5);
    expect(pts.reduce((q, p) => q + p.y, 0) / 3).toBeCloseTo(2, 5);
    for (const p of G) expect(s.cues[p]!.map((c) => c.time)).toEqual([0, 2, 4]);
    expect(core.undo('u-pg', 'pg').ok).toBe(true);
    for (const p of G) expect(samplePath(st(core), p, [0, 1, 3, 4])).toEqual(before[p]);
  });
  it('a group Place is refused whole when one performer already has a cue at that time', () => {
    const core = setup();
    core.dispatch({ ...place(['perf-1'], markB, 2), commandId: 'p1' });
    const h = core.probe.hash();
    const r = core.dispatch({ ...place(G, at(1, 1), 2), commandId: 'p2' });
    expect(r.ok).toBe(false);
    expect(rejectedReason(r)).toMatch(/already has a cue/);
    expect(rejectedReason(r)).toContain('Ada');
    expect(core.probe.hash()).toBe(h);
  });
  it('Delete waypoint: a middle cue goes, the first and last stay, undo restores it', () => {
    const core = setup();
    core.dispatch({ ...place(['perf-2'], markB, 2), commandId: 'p1' });
    const mid = st(core).cues['perf-2']![1]!;
    const first = st(core).cues['perf-2']![0]!;
    const last = st(core).cues['perf-2']![2]!;
    const del = (cueId: string, cid: string) => ({ ...cmd('delete-cue', ['perf-2'], { performerId: 'perf-2', cueId }), commandId: cid });
    expect(rejectedReason(core.dispatch(del(first.id, 'd0')))).toMatch(/start cue/);
    expect(rejectedReason(core.dispatch(del(last.id, 'd1')))).toMatch(/last cue/);
    expect(core.dispatch(del(mid.id, 'd2')).ok).toBe(true);
    expect(st(core).cues['perf-2']!.map((c) => c.time)).toEqual([0, 4]);
    expect(core.undo('ud', 'd2').ok).toBe(true);
    expect(st(core).cues['perf-2']!.map((c) => [c.id, c.time])).toEqual([[first.id, 0], [mid.id, 2], [last.id, 4]]);
  });
  it('Move waypoint changes position and/or time; a no-change request is refused; undo restores', () => {
    const core = setup();
    core.dispatch({ ...place(['perf-2'], markB, 2), commandId: 'p1' });
    const mid = st(core).cues['perf-2']![1]!;
    const mvw = (args: object, cid: string) => ({ ...cmd('move-waypoint', ['perf-2'], { performerId: 'perf-2', cueId: mid.id, ...args }), commandId: cid });
    expect(core.dispatch(mvw({ x: 1.234, y: -2.01, newTime: 3 }, 'w1')).ok).toBe(true);
    expect(st(core).cues['perf-2']![1]).toMatchObject({ id: mid.id, time: 3, x: 1.25, y: -2 });
    expect(rejectedReason(core.dispatch(mvw({ x: 1.25, y: -2 }, 'w2')))).toMatch(/nothing to change/i);
    expect(rejectedReason(core.dispatch(mvw({ x: 1 }, 'w3')))).toMatch(/point/);
    expect(rejectedReason(core.dispatch(mvw({ newTime: 4 }, 'w4')))).toMatch(/already has a cue/);
    expect(core.dispatch(mvw({ x: 9, y: 9 }, 'w5')).ok).toBe(true); // space only
    expect(core.undo('uw5', 'w5').ok).toBe(true);
    expect(core.undo('uw1', 'w1').ok).toBe(true);
    expect(st(core).cues['perf-2']![1]).toMatchObject({ time: 2, x: MARKS.B.x, y: MARKS.B.y });
  });
});

describe('shot length (R-q)', () => {
  it('defaults to 4 s; Set shot length changes the retime bounds; shrinking below a cue is refused; undo restores', () => {
    const core = mk();
    expect(st(core).duration).toBe(4);
    core.dispatch({ ...move(markB), commandId: 'm1' });
    const len = (seconds: number, cid: string) => ({ ...cmd('set-shot-length', [], { seconds }), commandId: cid });
    expect(core.dispatch(len(10, 'l1')).ok).toBe(true);
    expect(shotProvider.duration(core.view())).toBe(10);
    const endCue = st(core).cues['perf-2']![1]!;
    const retime = { commandId: 'r1', ...shotProvider.retime({ trackId: 'perf-2', keyframeId: endCue.id, time: 9 }) };
    expect(core.dispatch(retime).ok).toBe(true);
    const h = core.probe.hash();
    const r = core.dispatch(len(5, 'l2'));
    expect(r.ok).toBe(false);
    expect(rejectedReason(r)).toMatch(/Bo has a cue at 9s, after the new length of 5s/);
    for (const bad of [0.5, 61, Number.NaN, 10]) expect(core.dispatch(len(bad, `lb${bad}`)).ok).toBe(false);
    expect(core.probe.hash()).toBe(h);
    // undo of the length is refused while a cue sits past the old length, then works after the cue returns
    expect(core.undo('ul1', 'l1').ok).toBe(false);
    expect(core.undo('ur1', 'r1').ok).toBe(true);
    expect(core.undo('ul1b', 'l1').ok).toBe(true);
    expect(st(core).duration).toBe(4);
  });
  it('Move longer than the shot is refused with a fix; shrinking is allowed down to the latest cue', () => {
    const core = mk();
    expect(rejectedReason(core.dispatch({ ...move(markB, G, { duration: 6 }), commandId: 'mx' }))).toMatch(/does not fit in the 4s shot/);
    expect(core.dispatch({ ...cmd('set-shot-length', [], { seconds: 2 }), commandId: 'l' }).ok).toBe(true);
    expect(core.dispatch({ ...move(markB, G, { duration: 2 }), commandId: 'm2' }).ok).toBe(true);
    expect(rejectedReason(core.dispatch({ ...cmd('set-shot-length', [], { seconds: 1.5 }), commandId: 'l3' }))).toMatch(/cue at 2s/);
  });
});

describe('performers (R-q)', () => {
  it('Add performer: id from the command id, default name, a free spot, entity in core, on the timeline', () => {
    const core = mk();
    const r = core.dispatch({ ...cmd('add-performer', [], {}), commandId: 'add1' });
    expect(r.ok).toBe(true);
    const e = core.view().entity('add1:performer')!;
    expect(e).toMatchObject({ archetype: 'performer', label: 'Performer 5', createdBy: 'add1' });
    const s = st(core);
    expect(s.performerIds).toContain('add1:performer');
    const p = performerPositionAt(s, 'add1:performer', 0);
    for (const o of s.performerIds.filter((x) => x !== 'add1:performer')) {
      const q = performerPositionAt(s, o, 0);
      expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThanOrEqual(1);
    }
    expect(shotProvider.tracks(core.view()).map((t) => t.label)).toContain('Performer 5');
    expect(core.dispatch({ ...cmd('add-performer', [], { name: '  Eve  ', x: 4.02, y: 3 }), commandId: 'add2' }).ok).toBe(true);
    expect(core.view().entity('add2:performer')).toMatchObject({ label: 'Eve' });
    expect(performerPositionAt(st(core), 'add2:performer', 0)).toEqual({ x: 4, y: 3 });
  });
  it('Add performer is refused on an occupied spot, with too long a name, and when the stage is full; nothing changes', () => {
    const core = mk();
    const h = core.probe.hash();
    expect(rejectedReason(core.dispatch({ ...cmd('add-performer', [], { x: -2, y: 1 }), commandId: 'a1' }))).toMatch(/Ada is standing there/);
    expect(core.dispatch({ ...cmd('add-performer', [], { name: 'x'.repeat(25) }), commandId: 'a2' }).ok).toBe(false);
    expect(core.probe.hash()).toBe(h);
    let k = 0;
    while (st(core).performerIds.length < MAX_PERFORMERS) expect(core.dispatch({ ...cmd('add-performer', [], {}), commandId: `fill-${k++}` }).ok).toBe(true);
    expect(rejectedReason(core.dispatch({ ...cmd('add-performer', [], {}), commandId: 'over' }))).toMatch(/at most 12 performers/);
  });
  it('ids are never reused; undoing an add puts the counter back, so the authored hash is the same', () => {
    const c0 = mk();
    const h0 = c0.probe.hash();
    c0.dispatch({ ...cmd('add-performer', [], {}), commandId: 'z1' });
    expect(c0.undo('uz1', 'z1').ok).toBe(true);
    expect(c0.probe.hash()).toBe(h0);
    const core = mk();
    core.dispatch({ ...cmd('add-performer', [], {}), commandId: 'a1' });
    expect(core.undo('ua1', 'a1').ok).toBe(true);
    expect(core.view().entity('a1:performer')).toBeUndefined();
    expect(st(core).performerIds).toEqual(['perf-1', 'perf-2', 'perf-3', 'perf-4']);
    core.dispatch({ ...cmd('add-performer', [], {}), commandId: 'a2' });
    expect(core.view().entity('a2:performer')?.label).toBe('Performer 5');
    expect(core.view().entity('a2:performer')?.id).not.toBe('a1:performer');
    expect(core.dispatch({ ...cmd('add-performer', [], {}), commandId: 'a1' })).toMatchObject({ ok: true, replayed: true }); // same id + payload: recorded, no second performer
    expect(st(core).performerIds.filter((p) => p.startsWith('a1')).length).toBe(0);
  });
  it('an added performer that was edited cannot be un-added until the edits are undone', () => {
    const core = mk();
    core.dispatch({ ...cmd('add-performer', [], {}), commandId: 'a1' });
    core.dispatch({ ...move(markB, ['a1:performer']), commandId: 'm1' });
    expect(rejectedReason(core.undo('ua1', 'a1'))).toMatch(/edited after being added/);
    expect(core.undo('um1', 'm1').ok).toBe(true);
    expect(core.undo('ua1b', 'a1').ok).toBe(true);
  });
  it('Remove performer restores entity, order and cues on undo; groups are not auto-extended', () => {
    const core = mk();
    core.dispatch({ ...move(markB), commandId: 'm1' });
    core.dispatch({ ...place(['perf-2'], markB, 2), commandId: 'p1' });
    const cuesBefore = st(core).cues['perf-2'];
    expect(core.dispatch({ ...cmd('remove-performer', ['perf-2', 'perf-4'], {}), commandId: 'rm' }).ok).toBe(true);
    expect(st(core).performerIds).toEqual(['perf-1', 'perf-3']);
    expect(core.view().entity('perf-2')).toBeUndefined();
    expect(shotProvider.tracks(core.view()).map((t) => t.id)).toEqual(['perf-1', 'perf-3']);
    expect(core.undo('urm', 'rm').ok).toBe(true);
    expect(st(core).performerIds).toEqual(['perf-1', 'perf-2', 'perf-3', 'perf-4']);
    expect(st(core).cues['perf-2']).toEqual(cuesBefore);
    expect(core.view().entity('perf-2')).toMatchObject({ label: 'Bo', archetype: 'performer' });
    expect(core.view().entity('perf-2')!.createdBy).toBeUndefined();
    // the restored performer can be edited and undone as before
    expect(core.undo('up1', 'p1').ok).toBe(true);
  });
  it('removal is refused for an unknown performer; undoing an earlier edit of a removed performer is refused', () => {
    const core = mk();
    core.dispatch({ ...move(markB, ['perf-2']), commandId: 'm1' });
    core.dispatch({ ...cmd('remove-performer', ['perf-2'], {}), commandId: 'rm' });
    expect(core.dispatch({ ...cmd('remove-performer', ['perf-2'], {}), commandId: 'rm2' }).ok).toBe(false);
    expect(rejectedReason(core.undo('um1', 'm1'))).toMatch(/not on the stage any more/);
    expect(core.undo('urm', 'rm').ok).toBe(true);
    expect(core.undo('um1b', 'm1').ok).toBe(true);
  });
  it('Rename keeps the id, the cues and the colour; undo restores the old name', () => {
    const core = mk();
    core.dispatch({ ...move(markB, ['perf-1']), commandId: 'm1' });
    const cues = st(core).cues['perf-1'];
    expect(core.dispatch({ ...cmd('rename-performer', ['perf-1'], { name: ' Ada Lovelace ' }), commandId: 'rn' }).ok).toBe(true);
    expect(core.view().entity('perf-1')).toMatchObject({ label: 'Ada Lovelace', props: { color: '#d9534f' } });
    expect(st(core).cues['perf-1']).toEqual(cues);
    expect(shotProvider.tracks(core.view())[0]!.label).toBe('Ada Lovelace');
    expect(rejectedReason(core.dispatch({ ...cmd('rename-performer', ['perf-1'], { name: 'Ada Lovelace' }), commandId: 'rn2' }))).toMatch(/nothing to change/);
    expect(core.dispatch({ ...cmd('rename-performer', ['perf-1'], { name: '   ' }), commandId: 'rn3' }).ok).toBe(false);
    expect(core.undo('urn', 'rn').ok).toBe(true);
    expect(core.view().entity('perf-1')?.label).toBe('Ada');
  });
  it('the palette archetype is registered with a creation capability and a spatial placement that previews like the command', () => {
    const core = mk();
    const a = core.registry.archetype('film', 'performer')!;
    expect(a.createCapability).toBe('add-performer');
    const pl = a.placement!;
    const view = core.view();
    expect(pl.kind).toBe('spatial');
    expect(pl.preview({ x: 5, y: 3 }, view, {})).toEqual({ valid: true });
    expect(pl.preview({ x: -2, y: 1 }, view, {})).toMatchObject({ valid: false, reason: expect.stringContaining('Ada') });
    expect(pl.preview({ x: 99, y: 0 }, view, {})).toMatchObject({ valid: false, reason: expect.stringContaining('off the stage') });
    const c = pl.toCommand({ x: 5.01, y: 3 }, { name: 'Zed' });
    expect(core.dispatch({ commandId: 'pal', ...c }).ok).toBe(true);
    expect(core.view().entity('pal:performer')?.label).toBe('Zed');
  });
});

describe('journal compatibility and determinism (R-o, INV-014)', () => {
  it('a journal with every new command replays to the same full hash with zero jobs and zero adapter calls', () => {
    const store = createMemoryStore();
    const core = mk(store);
    core.dispatch({ ...move(at(6, 2)), commandId: 'a' });
    core.dispatch({ ...place(G, markB, 2), commandId: 'b' });
    core.dispatch({ ...cmd('set-shot-length', [], { seconds: 12 }), commandId: 'c' });
    core.dispatch({ ...cmd('add-performer', [], { name: 'Eve' }), commandId: 'd' });
    core.dispatch({ ...cmd('rename-performer', ['perf-4'], { name: 'Dee' }), commandId: 'e' });
    core.dispatch({ ...cmd('remove-performer', ['perf-3'], {}), commandId: 'f' });
    const mid = st(core).cues['perf-1']![1]!;
    core.dispatch({ ...cmd('move-waypoint', ['perf-1'], { performerId: 'perf-1', cueId: mid.id, newTime: 3 }), commandId: 'g' });
    core.dispatch({ ...cmd('delete-cue', ['perf-2'], { performerId: 'perf-2', cueId: st(core).cues['perf-2']![1]!.id }), commandId: 'h' });
    core.undo('uf', 'f');
    const full = core.probe.fullHash();
    expect(core.replay()).toBe(full);
    const reload = mk(store);
    expect(reload.probe.fullHash()).toBe(full);
    expect(reload.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(st(reload)).toEqual(st(core));
  });
  it('new commands never submit jobs, and rejected ones change no hash', () => {
    const core = mk();
    const h = core.probe.hash();
    for (const bad of [
      cmd('set-shot-length', [], { seconds: 99 }),
      cmd('delete-cue', ['perf-1'], { performerId: 'perf-1', cueId: 'nope' }),
      cmd('move-waypoint', ['perf-1'], { performerId: 'perf-1', cueId: 'nope', newTime: 1 }),
      cmd('add-performer', [], { x: 0, y: -1.5 }),
      cmd('remove-performer', [], {}),
      cmd('rename-performer', ['perf-1', 'perf-2'], { name: 'X' }),
    ])
      expect(core.dispatch(bad).ok).toBe(false);
    expect(core.probe.hash()).toBe(h);
    expect(core.probe.stats()).toMatchObject({ jobsSubmitted: 0, adapterCalls: 0 });
  });
});

describe('path invariants (R-b, R-q): cues stay ordered and cover [0, length]', () => {
  type Op =
    | { k: 'move'; x: number; y: number; ids: number[]; d: number }
    | { k: 'place'; x: number; y: number; t: number; ids: number[] }
    | { k: 'len'; s: number }
    | { k: 'del'; p: number; c: number }
    | { k: 'wp'; p: number; c: number; x: number; y: number; t: number }
    | { k: 'retime'; p: number; c: number; t: number }
    | { k: 'add' }
    | { k: 'rm'; p: number }
    | { k: 'undo'; i: number };
  const ids = fc.uniqueArray(fc.integer({ min: 0, max: 3 }), { minLength: 1, maxLength: 4 });
  const op: fc.Arbitrary<Op> = fc.oneof(
    fc.record({ k: fc.constant('move' as const), x: fc.double({ min: -20, max: 20, noNaN: true }), y: fc.double({ min: -20, max: 20, noNaN: true }), ids, d: fc.double({ min: 0.5, max: 8, noNaN: true }) }),
    fc.record({ k: fc.constant('place' as const), x: fc.double({ min: -20, max: 20, noNaN: true }), y: fc.double({ min: -20, max: 20, noNaN: true }), t: fc.double({ min: 0, max: 12, noNaN: true }), ids }),
    fc.record({ k: fc.constant('len' as const), s: fc.double({ min: 0, max: 70, noNaN: true }) }),
    fc.record({ k: fc.constant('del' as const), p: fc.nat(5), c: fc.nat(5) }),
    fc.record({ k: fc.constant('wp' as const), p: fc.nat(5), c: fc.nat(5), x: fc.double({ min: -20, max: 20, noNaN: true }), y: fc.double({ min: -20, max: 20, noNaN: true }), t: fc.double({ min: 0, max: 12, noNaN: true }) }),
    fc.record({ k: fc.constant('retime' as const), p: fc.nat(5), c: fc.nat(5), t: fc.double({ min: 0, max: 12, noNaN: true }) }),
    fc.record({ k: fc.constant('add' as const) }),
    fc.record({ k: fc.constant('rm' as const), p: fc.nat(5) }),
    fc.record({ k: fc.constant('undo' as const), i: fc.nat(30) }),
  );
  const check = (core: Core) => {
    const s = st(core);
    for (const pid of s.performerIds) {
      const cues = s.cues[pid]!;
      expect(cues[0]!.time).toBe(0);
      for (let i = 1; i < cues.length; i++) expect(cues[i]!.time).toBeGreaterThan(cues[i - 1]!.time);
      expect(cues[cues.length - 1]!.time).toBeLessThanOrEqual(s.duration);
      for (const c of cues) expect([c.x, c.y].every(Number.isFinite)).toBe(true);
      for (let k = 0; k <= 10; k++) {
        const p = positionAt(cues, (s.duration * k) / 10);
        expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
      }
    }
    expect(Object.keys(s.cues).sort()).toEqual([...s.performerIds].sort());
    expect(s.duration).toBeGreaterThanOrEqual(1);
    expect(s.duration).toBeLessThanOrEqual(60);
  };
  it('holds after any sequence of accepted and rejected commands, undos included, and replay agrees', () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 25 }), (ops) => {
        const store = createMemoryStore();
        const core = mk(store);
        const accepted: string[] = [];
        let seq = 0;
        for (const o of ops) {
          const s = st(core);
          const pid = (i: number) => s.performerIds[i % Math.max(1, s.performerIds.length)] ?? 'perf-1';
          const cueOf = (p: string, i: number) => s.cues[p]?.[i % Math.max(1, s.cues[p]?.length ?? 1)]?.id ?? 'x';
          const cid = `p${seq++}`;
          let r: { ok: boolean } | undefined;
          switch (o.k) {
            case 'move':
              r = core.dispatch({ ...move(at(o.x, o.y), [...new Set(o.ids.map(pid))], { duration: o.d }), commandId: cid });
              break;
            case 'place':
              r = core.dispatch({ ...place([...new Set(o.ids.map(pid))], at(o.x, o.y), o.t), commandId: cid });
              break;
            case 'len':
              r = core.dispatch({ ...cmd('set-shot-length', [], { seconds: o.s }), commandId: cid });
              break;
            case 'del':
              r = core.dispatch({ ...cmd('delete-cue', [pid(o.p)], { performerId: pid(o.p), cueId: cueOf(pid(o.p), o.c) }), commandId: cid });
              break;
            case 'wp':
              r = core.dispatch({ ...cmd('move-waypoint', [pid(o.p)], { performerId: pid(o.p), cueId: cueOf(pid(o.p), o.c), x: o.x, y: o.y, newTime: o.t }), commandId: cid });
              break;
            case 'retime':
              r = core.dispatch({ commandId: cid, ...shotProvider.retime({ trackId: pid(o.p), keyframeId: cueOf(pid(o.p), o.c), time: o.t }) });
              break;
            case 'add':
              r = core.dispatch({ ...cmd('add-performer', [], {}), commandId: cid });
              break;
            case 'rm':
              r = core.dispatch({ ...cmd('remove-performer', [pid(o.p)], {}), commandId: cid });
              break;
            case 'undo':
              if (accepted.length) {
                const target = accepted[o.i % accepted.length]!;
                const u = core.undo(`u${seq}`, target);
                if (u.ok) accepted.splice(accepted.indexOf(target), 1);
              }
              break;
          }
          if (r?.ok) accepted.push(cid);
          check(core);
        }
        const full = core.probe.fullHash();
        expect(mk(store).probe.fullHash()).toBe(full);
        expect(core.probe.stats()).toMatchObject({ jobsSubmitted: 0, adapterCalls: 0 });
      }),
      { numRuns: 150 },
    );
  });
});

describe('reason strings are plain words (X4)', () => {
  const BANNED = /\b(no-op|no-target|ineligible|invalid_\w+|not_undoable|prerequisite_failed|payload_mismatch|undefined|NaN)\b/i;
  const sample = (v: unknown): string[] => (typeof v === 'string' ? [v] : typeof v === 'function' ? sample((v as (...a: unknown[]) => unknown)('Ada', 2, 4)) : []);
  it('no registered reason contains an internal code, and each ends like a sentence', () => {
    for (const [k, v] of Object.entries(reasons)) {
      for (const text of sample(v)) {
        expect(text, k).not.toMatch(BANNED);
        expect(text, k).toMatch(/[.]$/);
        expect(text.length, k).toBeGreaterThan(12);
      }
    }
  });
  it('rejections actually produced by the dispatcher carry those plain reasons', () => {
    const core = mk();
    const out = [
      core.dispatch(place(G, markB, undefined)),
      core.dispatch(place(G, markB, 9)),
      core.dispatch({ ...move(markB, G, { duration: 9 }), commandId: 'z1' }),
      core.dispatch({ ...cmd('set-shot-length', [], { seconds: 0 }), commandId: 'z2' }),
      core.dispatch({ ...cmd('delete-cue', ['perf-1'], { performerId: 'perf-1', cueId: 'perf-1:c0' }), commandId: 'z3' }),
      core.dispatch({ ...cmd('add-performer', [], { x: 0, y: -1.5 }), commandId: 'z4' }),
      core.dispatch({ ...cmd('rename-performer', ['perf-1'], { name: '' }), commandId: 'z5' }),
    ];
    for (const r of out) {
      expect(r.ok).toBe(false);
      expect(rejectedReason(r)).not.toMatch(BANNED);
    }
  });
});

describe('typed shortcuts (command shortcuts, not AI)', () => {
  const core = mk();
  const ctx = (groups: Record<number, string[]> = { 1: G }) => ({ view: core.view(), selection: [], playhead: 0, group: (k: number) => groups[k] ?? [] });
  const ok = (text: string) => {
    const r = parseMove(text, ctx());
    expect(r, text).toMatchObject({ ok: true });
    return (r as { command: { entityIds: string[]; target: Record<string, unknown>; args: unknown } }).command;
  };
  it('mark and free-point phrases, by group, name or all', () => {
    expect(ok('move group 1 to mark B')).toMatchObject({ entityIds: G, target: { type: 'stage-point', mark: 'B' }, args: { duration: 4 } });
    expect(ok('Move group 1 to 3.5, -2').target).toEqual({ type: 'stage-point', x: 3.5, y: -2 });
    expect(ok('move Ada to (4, 1)')).toMatchObject({ entityIds: ['perf-1'], target: { x: 4, y: 1 } });
    expect(ok('move bo to mark c')).toMatchObject({ entityIds: ['perf-2'], target: { mark: 'C' } });
    expect(ok('move dee to mark A').entityIds).toEqual(['perf-4']);
    expect(ok('move all to mark A').entityIds).toEqual(['perf-1', 'perf-2', 'perf-3', 'perf-4']);
    expect(ok('move perf-3 to 1 2').target).toEqual({ type: 'stage-point', x: 1, y: 2 });
  });
  it('gives plain errors and ignores other phrases', () => {
    expect(parseMove('hello', ctx())).toBeNull();
    expect(parseMove('move group 2 to mark B', ctx())).toMatchObject({ ok: false, error: expect.stringContaining('empty') });
    expect(parseMove('move Zed to mark B', ctx())).toMatchObject({ ok: false, error: expect.stringContaining('No performer called "Zed"') });
    expect(parseMove('move all to mark Z', ctx())).toMatchObject({ ok: false, error: expect.stringContaining('Unknown mark Z') });
  });
  it('a typed free point and the click payload compare equal (the target is quantised in the schema)', () => {
    const a = mk();
    const b = mk();
    const typed = ok('move group 1 to 3.52, -2.07');
    expect(a.dispatch({ commandId: 'k', domain: 'film', ...typed, origin: 'typed' }).ok).toBe(true);
    expect(b.dispatch({ commandId: 'k', domain: 'film', capability: 'move', entityIds: G, target: at(3.5, -2.05), args: { duration: 4 }, origin: 'viewport' }).ok).toBe(true);
    expect(a.getState().ledger.commands['k']!.canonical).toBe(b.getState().ledger.commands['k']!.canonical);
  });
  it('uses a move that fits a short shot', () => {
    const short = mk();
    short.dispatch({ ...cmd('set-shot-length', [], { seconds: 2 }), commandId: 's' });
    const r = parseMove('move group 1 to mark B', { view: short.view(), selection: [], playhead: 0, group: () => G });
    expect(r).toMatchObject({ ok: true, command: { args: { duration: 2 } } });
  });
});

describe('transport and camera view state (INV-007)', () => {
  it('advance stops at the end, or wraps to 0 and keeps playing when looping', () => {
    expect(advance(3.9, 0.05, 4, false)).toEqual({ time: 3.95, ended: false });
    expect(advance(3.95, 0.1, 4, false)).toEqual({ time: 4, ended: true });
    expect(advance(3.95, 0.1, 4, true)).toEqual({ time: 0, ended: false });
    fc.assert(
      fc.property(fc.double({ min: 0, max: 60, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 1, max: 60, noNaN: true }), fc.boolean(), (t, dt, d, loop) => {
        const r = advance(Math.min(t, d), dt, d, loop);
        expect(r.time).toBeGreaterThanOrEqual(0);
        expect(r.time).toBeLessThanOrEqual(d);
      }),
    );
  });
  it('stepTime moves 0.1 s and clamps; atEnd tells Play to restart', () => {
    expect(stepTime(0, -1, 4)).toBe(0);
    expect(stepTime(0.95, 1, 4)).toBe(1.05);
    expect(stepTime(3.95, 1, 4)).toBe(4);
    expect(atEnd(4, 4)).toBe(true);
    expect(atEnd(3.5, 4)).toBe(false);
  });
  it('the scene player pauses, loops, steps and restarts from the end without touching authored state', () => {
    const core = mk();
    const h = core.probe.hash();
    scenePlayer.setTime(0);
    scenePlayer.setLooping(true);
    expect(scenePlayer.isLooping()).toBe(true);
    scenePlayer.play(4, 0);
    expect(scenePlayer.isPlaying()).toBe(true);
    expect(scenePlayer.tick(5, 4)).toEqual({ time: 0, ended: false }); // looped
    scenePlayer.setLooping(false);
    expect(scenePlayer.tick(5, 4)).toEqual({ time: 4, ended: true });
    expect(scenePlayer.isPlaying()).toBe(false);
    expect(scenePlayer.play(4)).toBe(0); // at the end: restart
    expect(scenePlayer.step(1, 4)).toBe(0.1);
    expect(scenePlayer.isPlaying()).toBe(false);
    scenePlayer.setPlaying(false);
    scenePlayer.setTime(0);
    expect(core.probe.hash()).toBe(h);
  });
  it('the camera orbits, zooms and pans within limits and resets', () => {
    cameraView.reset();
    expect(cameraView.isDefault()).toBe(true);
    cameraView.orbitBy(0.5, 9);
    cameraView.zoomBy(100);
    cameraView.panBy(100, -100);
    const c = cameraView.get();
    expect(c.polar).toBe(1.45);
    expect(c.radius).toBe(45);
    expect([c.targetX, c.targetZ]).toEqual([FLOOR.x1, FLOOR.y0]);
    expect(cameraView.isDefault()).toBe(false);
    cameraView.reset();
    expect(cameraView.get()).toEqual(DEFAULT_CAMERA);
  });
});

describe('undo returns the same authored hash for every edit (R-n)', () => {
  it('move, place, delete, move waypoint, retime, shot length, add, rename, remove: dispatch, undo, hash equals the one before', () => {
    const core = mk();
    core.dispatch({ ...move(markB), commandId: 'seed' });
    const mid = () => st(core).cues['perf-2']![1]!;
    const steps: [string, () => { commandId: string }][] = [
      ['move to a free point', () => ({ ...move(at(6, 2), ['perf-4']), commandId: 'e1' })],
      ['place a group waypoint', () => ({ ...place(G, at(2, 2), 2), commandId: 'e2' })],
      ['move a waypoint', () => ({ ...cmd('move-waypoint', ['perf-2'], { performerId: 'perf-2', cueId: mid().id, x: 1, y: 1, newTime: 2.5 }), commandId: 'e3' })],
      ['retime', () => ({ commandId: 'e4', ...shotProvider.retime({ trackId: 'perf-2', keyframeId: mid().id, time: 1.5 }) })],
      ['delete a waypoint', () => ({ ...cmd('delete-cue', ['perf-2'], { performerId: 'perf-2', cueId: mid().id }), commandId: 'e5' })],
      ['shot length', () => ({ ...cmd('set-shot-length', [], { seconds: 9 }), commandId: 'e6' })],
      ['add a performer', () => ({ ...cmd('add-performer', [], { name: 'Eve' }), commandId: 'e7' })],
      ['rename', () => ({ ...cmd('rename-performer', ['perf-1'], { name: 'Ada L' }), commandId: 'e8' })],
      ['remove', () => ({ ...cmd('remove-performer', ['perf-1', 'perf-3'], {}), commandId: 'e9' })],
    ];
    for (const [name, make] of steps) {
      const before = core.probe.hash();
      const c = make();
      expect(core.dispatch(c).ok, name).toBe(true);
      expect(core.probe.hash(), `${name} changes state`).not.toBe(before);
      expect(core.undo(`u-${c.commandId}`, c.commandId).ok, `${name} undo`).toBe(true);
      expect(core.probe.hash(), `${name} undo restores the hash`).toBe(before);
      // redo = the same payload under a fresh id, then undo again
      const again = { ...c, commandId: `${c.commandId}-redo` };
      expect(core.dispatch(again).ok, `${name} redo`).toBe(true);
      expect(core.undo(`u-${again.commandId}`, again.commandId).ok).toBe(true);
      expect(core.probe.hash(), `${name} undo, redo, undo`).toBe(before);
      core.dispatch({ ...c, commandId: `${c.commandId}-keep` }); // keep the edit for the next step
    }
  });
});

describe('camera frame and director inset (view state)', () => {
  it('fitCamera centres on the performers and backs off when they are spread wide', () => {
    expect(fitCamera([])).toEqual(DEFAULT_CAMERA);
    const near = fitCamera([{ x: 0, y: 0 }, { x: 4, y: 2 }]);
    expect([near.targetX, near.targetZ]).toEqual([2, 1]);
    expect(near.radius).toBe(DEFAULT_CAMERA.radius);
    const wide = fitCamera([{ x: -9, y: -7 }, { x: 15, y: 8 }]);
    expect(wide.radius).toBeGreaterThan(DEFAULT_CAMERA.radius);
    expect(wide.targetX).toBe(3);
    fc.assert(
      fc.property(fc.array(fc.record({ x: fc.double({ min: FLOOR.x0, max: FLOOR.x1, noNaN: true }), y: fc.double({ min: FLOOR.y0, max: FLOOR.y1, noNaN: true }) }), { minLength: 1, maxLength: 12 }), (pts) => {
        const c = fitCamera(pts);
        expect(c.radius).toBeGreaterThanOrEqual(DEFAULT_CAMERA.radius);
        expect(c.radius).toBeLessThanOrEqual(45);
        expect(c.targetX).toBeGreaterThanOrEqual(FLOOR.x0);
        expect(c.targetX).toBeLessThanOrEqual(FLOOR.x1);
      }),
    );
  });
  it('the director inset hides, shows and cycles its corner without authoring anything', () => {
    const core = mk();
    const h = core.probe.hash();
    directorView.reset();
    expect(directorView.get()).toEqual({ visible: true, corner: 'bottom-right', rig: DEFAULT_DIRECTOR_RIG });
    directorView.setVisible(false);
    expect(directorView.get().visible).toBe(false);
    const seen = new Set<string>();
    for (let i = 0; i < 4; i++) (directorView.moveNext(), seen.add(directorView.get().corner));
    expect(seen.size).toBe(4);
    expect(directorView.get().corner).toBe('bottom-right');
    directorView.reset();
    expect(core.probe.hash()).toBe(h);
  });
  it('the director camera object moves and aims within bounds, resets, and authors nothing', () => {
    const core = mk();
    const h = core.probe.hash();
    directorView.reset();
    directorView.setRig({ x: 4, z: 9, targetX: 1, targetZ: 2 });
    expect(directorView.get().rig).toMatchObject({ x: 4, z: 9, targetX: 1, targetZ: 2, height: DEFAULT_DIRECTOR_RIG.height });
    directorView.setRig({ x: 1e6, z: -1e6, height: 99, targetX: 1e6, targetZ: -1e6 });
    const r = directorView.get().rig;
    expect(r.x).toBeLessThanOrEqual(FLOOR.x1 + 8);
    expect(r.z).toBeGreaterThanOrEqual(FLOOR.y0 - 8);
    expect(r.height).toBe(8);
    expect(r.targetX).toBe(FLOOR.x1);
    expect(r.targetZ).toBe(FLOOR.y0);
    directorView.resetRig();
    expect(directorView.get().rig).toEqual(DEFAULT_DIRECTOR_RIG);
    expect(core.probe.hash()).toBe(h);
  });
  it('the four original performers differ in skin tone, and added performers cycle through the skin tones and hair colours', () => {
    const originals = ['perf-1', 'perf-2', 'perf-3', 'perf-4'].map((id) => appearanceFor(id, '#000000'));
    expect(new Set(originals.map((o) => o.skin)).size).toBe(4);
    expect(new Set(originals.map((o) => o.hair)).size).toBe(4);
    const added = ADDED_COLORS.map((c, i) => appearanceFor(`cmd-${i}:performer`, c));
    expect(new Set(added.map((a) => a.skin)).size).toBeGreaterThanOrEqual(4);
    for (const a of [...originals, ...added]) {
      expect(SKIN_TONES as readonly string[]).toContain(a.skin);
      expect(HAIR_COLORS as readonly string[]).toContain(a.hair);
    }
    expect(appearanceFor('cmd-9:performer', '#123456')).toEqual(appearanceFor('cmd-9:performer', '#123456'));
  });
  it('a move with no duration fills the shot, so a longer shot gets a longer move (a 4 s shot still gives 4)', () => {
    const core = mk();
    const lastTime = (c: Core, pid: string) => (st(c).cues[pid] ?? []).at(-1)?.time;
    expect(core.dispatch({ ...move(markB, G, {}), commandId: 'long-default-4' }).ok).toBe(true);
    expect(lastTime(core, 'perf-1')).toBe(4);
    const long = mk();
    expect(long.dispatch({ ...cmd('set-shot-length', [], { seconds: 12 }), commandId: 'len12' }).ok).toBe(true);
    expect(long.dispatch({ ...move(markB, G, {}), commandId: 'mv-fill' }).ok).toBe(true);
    expect(lastTime(long, 'perf-1')).toBe(12);
    // an explicit duration is kept
    expect(long.dispatch({ ...move(markB, G, { duration: 6 }), commandId: 'mv-6' }).ok).toBe(true);
    expect(lastTime(long, 'perf-1')).toBe(6);
  });
  describe('auto keyframe', () => {
    const pathAt = (c: Core, pid: string, t: number) => performerPositionAt(st(c), pid, t);
    const cueTimes = (c: Core, pid: string) => (st(c).cues[pid] ?? []).map((q) => q.time);
    const withClock = (t: number | null, f: () => void) => {
      const prev = autoKey.clock;
      const on = autoKey.get();
      autoKey.clock = t === null ? null : () => t;
      try {
        f();
      } finally {
        autoKey.clock = prev;
        autoKey.set(on);
      }
    };

    it('a send with the playhead past 0 keys the performer at the playhead and keeps the rest of the path; undo restores it', () => {
      const core = mk();
      expect(core.dispatch({ ...move(markB, ['perf-1']), commandId: 'ak-mv' }).ok).toBe(true);
      const before = cueTimes(core, 'perf-1');
      const hash = core.probe.hash();
      withClock(2.02, () => {
        autoKey.set(true);
        const r = core.dispatch({ commandId: 'ak-send', domain: 'film', capability: 'move', entityIds: ['perf-1'], target: at(3, 3), args: {} });
        expect(r.ok).toBe(true);
      });
      expect(cueTimes(core, 'perf-1')).toEqual([0, 2, 4]);
      expect(pathAt(core, 'perf-1', 2)).toEqual({ x: 3, y: 3 });
      expect(before).toEqual([0, 4]);
      expect(core.undo('ak-undo', 'ak-send').ok).toBe(true);
      expect(core.probe.hash()).toBe(hash);
    });

    it('a send on an existing keyframe time moves that keyframe; at 0, with it switched off, with no stage, or with a duration, the move fills the shot as before', () => {
      const core = mk();
      core.dispatch({ ...move(markB, ['perf-1']), commandId: 'ak2-mv' });
      withClock(4, () => {
        autoKey.set(true);
        expect(core.dispatch({ commandId: 'ak2-end', domain: 'film', capability: 'move', entityIds: ['perf-1'], target: at(1, 1), args: {} }).ok).toBe(true);
      });
      expect(cueTimes(core, 'perf-1')).toEqual([0, 4]);
      expect(pathAt(core, 'perf-1', 4)).toEqual({ x: 1, y: 1 });
      const fills = (label: string, t: number | null, on: boolean, args: object = {}) => {
        const c = mk();
        withClock(t, () => {
          autoKey.set(on);
          expect(c.dispatch({ commandId: `ak3-${label}`, domain: 'film', capability: 'move', entityIds: ['perf-1'], target: markB, args }).ok).toBe(true);
        });
        return cueTimes(c, 'perf-1');
      };
      expect(fills('zero', 0, true)).toEqual([0, 4]);
      expect(fills('off', 2, false)).toEqual([0, 4]);
      expect(fills('nostage', null, true)).toEqual([0, 4]);
      expect(fills('duration', 2, true, { duration: 3 })).toEqual([0, 3]);
    });

    it('a group keeps its formation, and the timeline can add a keyframe where the performers already are', () => {
      const core = mk();
      core.dispatch({ ...move(markB, G), commandId: 'ak4-mv' });
      const here = G.map((id) => pathAt(core, id, 2));
      const make = (shotProviderWithDelete as unknown as { addKeyframe(v: ReturnType<Core['view']>, a: { trackIds: string[]; time: number }): Record<string, unknown> }).addKeyframe;
      const cmd = make(core.view(), { trackIds: G, time: 2 });
      expect(cmd['capability']).toBe('place-at-playhead');
      expect(cmd['shotTime']).toBe(2);
      expect(core.dispatch({ commandId: 'ak4-add', ...(cmd as object) } as never).ok).toBe(true);
      G.forEach((id, i) => {
        expect(cueTimes(core, id)).toEqual([0, 2, 4]);
        const p = pathAt(core, id, 2);
        expect(Math.abs(p.x - (here[i] as { x: number }).x)).toBeLessThan(0.06);
        expect(Math.abs(p.y - (here[i] as { y: number }).y)).toBeLessThan(0.06);
      });
      // a second keyframe at the same time is refused with the reason
      const again = core.dispatch({ commandId: 'ak4-again', ...(make(core.view(), { trackIds: ['perf-1'], time: 2 }) as object) } as never);
      expect(again.ok).toBe(false);
    });
  });
});
