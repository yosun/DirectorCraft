import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type Core } from '@directorcraft/core';
import { createHistoryDriver } from '@directorcraft/surface';
import { HAIR_STYLES, HEADWEAR, POSES, colourWords, defaultLook, describeLook, lookFingerprint, lookProblem } from './cast';
import { filmBase, filmLook, filmState } from './film';
import { reasons } from './reasons';
import { characterPrompt, directorCamera, firstFramePrompt, frameFigures, FRAME_W } from './caster/layout';

const mk = (store = createMemoryStore()) => createCore({ registrations: [filmBase()], clock: createManualClock(0), ids: createCounterIds(), store });
const look = (c: Core, id: string) => filmLook(c.view(), id);
let n = 0;
const send = (c: Core, capability: string, ids: string[], args: Record<string, unknown>) => {
  const commandId = `t-${++n}`;
  return { ...c.dispatch({ commandId, domain: 'film', capability, entityIds: ids, args }), commandId };
};
const setLook = (c: Core, ids: string[], args: Record<string, unknown>) => send(c, 'set-look', ids, args);
const undo = (c: Core, id: string) => c.undo(`u-${++n}`, id);

describe('Character Caster looks (set-look)', () => {
  it('a performer with no authored look reads the old fixed cast look, so older journals draw the same people', () => {
    const c = mk();
    expect(filmState(c.view()).looks).toBeUndefined();
    expect(look(c, 'perf-2')).toEqual(defaultLook('perf-2', '#4f8fd9'));
    expect(look(c, 'perf-2').shirt).toBe('#4f8fd9');
  });

  it('sets colours, hair, hat, glasses, pose and notes for every selected performer in one undoable command', () => {
    const c = mk();
    const start = c.probe.hash();
    const r = setLook(c, ['perf-1', 'perf-3'], { shirt: '#1F1F1F', hairStyle: 'bun', headwear: 'cap', glasses: true, pose: 'sitting', notes: '  long coat  ' });
    expect(r.ok).toBe(true);
    for (const id of ['perf-1', 'perf-3']) expect(look(c, id)).toMatchObject({ shirt: '#1f1f1f', hairStyle: 'bun', headwear: 'cap', glasses: true, pose: 'sitting', notes: 'long coat' });
    expect(look(c, 'perf-2').pose).toBe('idle');
    const h = createHistoryDriver(c);
    expect(h.dispatch({ domain: 'film', capability: 'set-look', entityIds: ['perf-1'], args: { pose: 'clapping' } }).ok).toBe(true);
    expect(h.undo()?.ok).toBe(true);
    expect(look(c, 'perf-1').pose).toBe('sitting');
    expect(undo(c, r.commandId).ok).toBe(true);
    expect(c.probe.hash()).toBe(start);
  });

  it('rejects bad colours, long notes and a change that changes nothing, with no state change', () => {
    const c = mk();
    const h0 = c.probe.hash();
    const bad = setLook(c, ['perf-1'], { shirt: 'red' });
    expect(bad.ok).toBe(false);
    expect(setLook(c, ['perf-1'], { notes: 'x'.repeat(201) }).ok).toBe(false);
    const same = setLook(c, ['perf-1'], { pose: 'idle' });
    expect(same.ok).toBe(false);
    if (!same.ok) expect(same.rejection.reason).toBe(reasons.lookSame);
    expect(c.probe.hash()).toBe(h0);
  });

  it('refuses to undo an older look change while a later one stands', () => {
    const c = mk();
    const a = setLook(c, ['perf-1'], { pose: 'jump' });
    setLook(c, ['perf-1'], { pose: 'punch' });
    expect(a.ok).toBe(true);
    const u = undo(c, a.commandId);
    expect(u.ok).toBe(false);
    if (!u.ok) expect(u.rejection.reason).toBe(reasons.lookLater('Ada'));
  });

  it('removing a performer and undoing the removal brings the look back', () => {
    const c = mk();
    setLook(c, ['perf-2'], { hairStyle: 'afro', pants: '#7a4b2a' });
    const before = look(c, 'perf-2');
    const rm = send(c, 'remove-performer', ['perf-2'], {});
    expect(rm.ok).toBe(true);
    expect(filmState(c.view()).looks?.['perf-2']).toBeUndefined();
    expect(undo(c, rm.commandId).ok).toBe(true);
    expect(look(c, 'perf-2')).toEqual(before);
  });

  it('replay from the journal gives the same looks and hash (reload)', () => {
    const store = createMemoryStore();
    const c = mk(store);
    setLook(c, ['perf-1'], { skin: '#6b4129', hairStyle: 'ponytail', pose: 'fallen' });
    setLook(c, ['perf-4'], { headwear: 'tophat' });
    const again = mk(store);
    expect(again.probe.hash()).toBe(c.probe.hash());
    expect(look(again, 'perf-1')).toEqual(look(c, 'perf-1'));
  });

  it('property: any chain of look changes undoes back to the start hash', () => {
    const patch = fc.record(
      { pose: fc.constantFrom(...POSES), hairStyle: fc.constantFrom(...HAIR_STYLES), headwear: fc.constantFrom(...HEADWEAR), glasses: fc.boolean(), shirt: fc.constantFrom('#111111', '#d9534f', '#ffffff') },
      { requiredKeys: [] },
    );
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.subarray(['perf-1', 'perf-2', 'perf-3', 'perf-4'], { minLength: 1 }), patch), { minLength: 1, maxLength: 12 }), (steps) => {
        const c = mk();
        const h = createHistoryDriver(c);
        const start = c.probe.hash();
        for (const [ids, p] of steps) h.dispatch({ domain: 'film', capability: 'set-look', entityIds: ids, args: p });
        while (h.undo()?.ok);
        expect(c.probe.hash()).toBe(start);
      }),
      { numRuns: 80 },
    );
  });
});

describe('look words and checks', () => {
  it('names colours with their hex and describes a whole look', () => {
    expect(colourWords('#d9534f')).toBe('red (#d9534f)');
    const l = { ...defaultLook('perf-1', '#d9534f'), headwear: 'tophat' as const, glasses: true, notes: 'tweed waistcoat' };
    const d = describeLook(l);
    expect(d).toMatch(/fair skin/);
    expect(d).toMatch(/a red \(#d9534f\) top/);
    expect(d).toMatch(/top hat/);
    expect(d).toMatch(/glasses/);
    expect(d).toMatch(/tweed waistcoat/);
    expect(lookProblem({ hair: '#12345' })).toMatch(/colour/);
  });
  it('the fingerprint changes with the look but not with the pose', () => {
    const l = defaultLook('perf-1', '#d9534f');
    expect(lookFingerprint({ ...l, pose: 'sitting' })).toBe(lookFingerprint(l));
    expect(lookFingerprint({ ...l, shirt: '#000000' })).not.toBe(lookFingerprint(l));
  });
});

describe('first-frame matching', () => {
  const c = mk();
  const s = filmState(c.view());
  const rig = { x: 3, z: 8.4, height: 3, targetX: 3, targetZ: 0.5 };
  const names: Record<string, string> = { 'perf-1': 'Ada', 'perf-2': 'Bo', 'perf-3': 'Cy', 'perf-4': 'Dee' };
  const figs = frameFigures({ state: s, rig, t: 0, nameOf: (id) => names[id] ?? id, lookOf: (id) => look(c, id) });

  it('numbers the performers in the director camera left to right, with boxes inside the frame', () => {
    expect(figs.map((f) => f.n)).toEqual(figs.map((_, i) => i + 1));
    const xs = figs.map((f) => f.box.x + f.box.w / 2);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    for (const f of figs) expect(f.box.x >= 0 && f.box.x + f.box.w <= FRAME_W).toBe(true);
    // Ada stands left of Cy on the stage (x -2 vs 2) and the camera looks down the stage, so Ada comes first.
    expect(figs.findIndex((f) => f.id === 'perf-1')).toBeLessThan(figs.findIndex((f) => f.id === 'perf-3'));
    expect(figs.find((f) => f.id === 'perf-1')?.facing).toBe('facing the camera');
  });

  it('leaves out a performer behind the camera', () => {
    const behind = frameFigures({ state: s, rig: { x: 3, z: -9, height: 3, targetX: 3, targetZ: -20 }, t: 0, nameOf: (id) => id, lookOf: (id) => look(c, id) });
    expect(behind).toEqual([]);
    expect(directorCamera(rig).fov).toBe(46);
  });

  it('the prompt sends designs in figure order and ties each to its number and name', () => {
    const designed = new Set(['perf-3', 'perf-1']);
    const { prompt, designOrder } = firstFramePrompt({ figures: figs, designed, style: 'a test style', scene: 'a rainy alley', markup: true });
    expect(designOrder).toEqual(figs.filter((f) => designed.has(f.id)).map((f) => f.id));
    const ada = figs.find((f) => f.id === 'perf-1')!;
    expect(prompt).toContain(`${ada.n}. Ada, in the ${ada.where}`);
    expect(prompt).toContain(`image ${designOrder.indexOf('perf-1') + 2}`);
    expect(prompt).toContain('a rainy alley');
    expect(prompt).toContain(`Exactly ${figs.length} people`);
    const bo = figs.find((f) => f.id === 'perf-2');
    if (bo) expect(prompt).toMatch(/Bo has .*skin/);
    expect(characterPrompt({ name: 'Ada', look: look(c, 'perf-1'), style: 'x' })).toMatch(/Full body/);
  });
});
