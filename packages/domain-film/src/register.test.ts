import { describe, expect, it } from 'vitest';
import { createCore, createCounterIds, createManualClock, type ResourceRegistration } from '@directorcraft/core';
import { registerFilm } from './index';

const data = <T,>(r: ResourceRegistration | undefined) => r?.data as T;

describe('registerFilm (composed registration)', () => {
  const reg = registerFilm();
  it('registers stage renderer, timeline widget data, transport panel, shortcut and read-only probes', () => {
    expect(reg.domain).toBe('film');
    expect(reg.renderers?.map((r) => r.id)).toEqual(['film-stage']);
    expect(reg.widgets?.map((w) => [w.id, w.slot, w.provider?.id])).toEqual([['timeline', 'timeline', 'film-shot'], ['caster', 'caster', undefined], ['objects', 'objects', undefined]]);
    const kinds = (reg.resources ?? []).map((r) => r.id);
    expect(kinds).toEqual(expect.arrayContaining(['panel:film-transport', 'shortcut:film-move', 'probe:shotPositionAt', 'probe:shotCues', 'probe:stageRendered', 'probe:stageReady', 'probe:filmPlayer']));
  });
  it('mounts in a core and the typed shortcut resolves to the same Move payload as the right-click', () => {
    const core = createCore({ registrations: [reg], clock: createManualClock(0), ids: createCounterIds() });
    const sc = data<{ parse: (t: string, c: unknown) => { ok: boolean; command?: Record<string, unknown>; error?: string } | null }>(reg.resources?.find((r) => r.id === 'shortcut:film-move'));
    const ctx = { view: core.view(), selection: [], playhead: 0, group: (n: number) => (n === 1 ? ['perf-3', 'perf-1', 'perf-2'] : []) };
    const typed = sc.parse('Move group 1 to mark b', ctx);
    expect(typed?.ok).toBe(true);
    const click = { commandId: 'c1', domain: 'film', capability: 'move', entityIds: ['perf-1', 'perf-2', 'perf-3'], target: { type: 'stage-point', mark: 'B' }, args: {}, origin: 'viewport' };
    const a = core.dispatch(click);
    const b = core.dispatch({ commandId: 'c2', domain: 'film', ...typed!.command });
    expect(a.ok && b.ok).toBe(true);
    const led = core.getState().ledger.commands;
    expect(led['c2']!.canonical).toBe(led['c1']!.canonical);
    expect(sc.parse('move group 1 to mark Z', ctx)).toMatchObject({ ok: false });
    expect(sc.parse('move group 2 to mark B', ctx)).toMatchObject({ ok: false, error: expect.stringContaining('empty') });
    expect(sc.parse('hello', ctx)).toBeNull();
  });
  it('probes read the shot model only', () => {
    const core = createCore({ registrations: [reg], clock: createManualClock(0), ids: createCounterIds() });
    const p = data<{ fn: (v: unknown, id: string, t: number) => unknown }>(reg.resources?.find((r) => r.id === 'probe:shotPositionAt'));
    expect(p.fn(core.view(), 'perf-1', 0)).toEqual({ x: -2, y: 1 });
  });
});
