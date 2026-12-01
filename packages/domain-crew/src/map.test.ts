import { createCore, createCounterIds, createMemoryStore } from '@directorcraft/core';
import { describe, expect, it } from 'vitest';
import { OBJECTIVE_POS, WORKER_POS, createMapContract, layoutFor, toPx } from './map';
import { crewShortcuts } from './shortcuts';
import { registerCrew } from './register';

const SIZE = { w: 960, h: 640 };
const core = () => createCore({ registrations: [registerCrew()], clock: { now: () => 1 }, ids: createCounterIds(), store: createMemoryStore() });

describe('project map renderer contract', () => {
  const view = core().view();
  const c = createMapContract(SIZE);
  const px = (p: { x: number; y: number }) => toPx(layoutFor(SIZE), p);

  it('hit-tests workers and the objective, and misses empty ground', () => {
    expect(c.hitTest(px(WORKER_POS.W2!), view)).toBe('W2');
    expect(c.hitTest(px(OBJECTIVE_POS), view)).toBe('report-objective');
    expect(c.hitTest({ x: 5, y: 5 }, view)).toBeNull();
  });

  it('box-selecting around the west lawn gets W1..W3 and not the decoy or the objective', () => {
    const a = px({ x: 12, y: 28 });
    const b = px({ x: 40, y: 66 });
    expect(c.entitiesInRect({ x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y }, view).sort()).toEqual(['W1', 'W2', 'W3']);
  });

  it('pick resolves only the work-objective target type; a stage point never resolves', () => {
    expect(c.pick('work-objective', px(OBJECTIVE_POS), view)).toEqual({ type: 'work-objective', id: 'report-objective' });
    expect(c.pick('work-objective', px(WORKER_POS.W1!), view)).toBeNull();
    expect(c.pick('stage-point', px(OBJECTIVE_POS), view)).toBeNull();
  });
});

describe('command shortcuts', () => {
  const ctx = (groups: Record<number, string[]> = { 1: ['W1', 'W2', 'W3'] }) => ({ view: core().view(), selection: [], group: (n: number) => groups[n] ?? [], playhead: 0 });
  const assign = crewShortcuts.find((s) => s.id === 'crew-assign')!;

  it('"assign group 1 to report" resolves to the same command as the right-click path', () => {
    const r = assign.parse('assign group 1 to report', ctx());
    expect(r).toEqual({ ok: true, command: { capability: 'assign-documents', entityIds: ['W1', 'W2', 'W3'], target: { type: 'work-objective', id: 'report-objective' }, args: {} } });
  });
  it('reports an empty group and ignores other phrases', () => {
    expect(assign.parse('assign group 2 to report', ctx())).toEqual({ ok: false, error: 'Group 2 is empty. Select workers and press Ctrl+2 to save a group first.' });
    expect(assign.parse('move group 1 to mark B', ctx())).toBeNull();
  });
});
