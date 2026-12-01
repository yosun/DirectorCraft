import { describe, expect, it } from 'vitest';
import type { StorageLike } from '@directorcraft/core';
import { computeHint, GENERIC_IDLE, GENERIC_SELECTED, endSentence } from './hint';
import { createSurfaceViewState, HELP_SEEN_KEY } from './viewState';

const base = { selectionCount: 0, armed: null, placing: null, result: null } as const;
const result = { ok: true, capability: 'move', label: 'Move', state: 'confirmed', source: 'Local simulator' };

describe('context hint bar', () => {
  it('nothing selected: how to select', () => {
    expect(computeHint(base)).toMatchObject({ kind: 'idle', text: GENERIC_IDLE });
    expect(computeHint({ ...base, help: { line: 'x', idle: 'Pick a worker' } }).text).toBe('Pick a worker');
  });
  it('selection but no command: right-click or pick a command, with the count', () => {
    expect(computeHint({ ...base, selectionCount: 3 })).toMatchObject({ kind: 'selected', text: `3 selected. ${GENERIC_SELECTED}` });
    expect(computeHint({ ...base, selectionCount: 1, help: { line: 'x', selected: 'Use Reinforce.' } }).text).toBe('1 selected. Use Reinforce.');
  });
  it('armed command: its prompt plus Esc to cancel; falls back to the target type', () => {
    const armed = { label: 'Move to…', prompt: 'Click a mark', pick: 'stage-point' };
    expect(computeHint({ ...base, selectionCount: 2, armed })).toMatchObject({ kind: 'armed', text: 'Move to…: Click a mark. Esc to cancel.' });
    expect(computeHint({ ...base, armed: { label: 'Go', pick: 'tile' } }).text).toBe('Go: click a tile. Esc to cancel.');
  });
  it('a prompt that already ends in a full stop does not produce a double full stop', () => {
    const armed = { label: 'Harvest', prompt: 'Click a resource node.', pick: 'resource' };
    expect(computeHint({ ...base, armed }).text).toBe('Harvest: Click a resource node. Esc to cancel.');
    expect(computeHint({ ...base, armed: { ...armed, prompt: 'Click a resource node' } }).text).toBe('Harvest: Click a resource node. Esc to cancel.');
  });
  it('endSentence leaves exactly one terminal mark, whatever the prompt ends in', () => {
    expect(endSentence('Click a tile')).toBe('Click a tile.');
    expect(endSentence('Click a tile.')).toBe('Click a tile.');
    expect(endSentence('Click a tile...')).toBe('Click a tile...');
    expect(endSentence('Click a tile?')).toBe('Click a tile?');
    expect(endSentence('Click a tile!')).toBe('Click a tile!');
    expect(endSentence('Click a tile…')).toBe('Click a tile…');
    expect(endSentence('Click a tile, ')).toBe('Click a tile.');
    expect(endSentence('Click a tile:')).toBe('Click a tile.');
    for (const p of ['Click a tile', 'Click a tile.', 'Click a tile?', 'Click a tile,', 'Click a tile!', 'Click a tile…']) {
      expect(computeHint({ ...base, armed: { label: 'Go', prompt: p, pick: 'tile' } }).text).not.toMatch(/[.?!,:;…]\s?[.?!,:;]/);
    }
  });
  it('result: what happened with the source label; rejected shows the reason', () => {
    expect(computeHint({ ...base, selectionCount: 2, result })).toEqual({ kind: 'result', text: 'Move: confirmed. Source: Local simulator.', source: 'Local simulator' });
    expect(computeHint({ ...base, result: { ...result, ok: false, state: 'rejected', reason: 'select at least 1' } }).text).toBe('Move: rejected (select at least 1). Source: Local simulator.');
  });
  it('priority: placing > armed > result > selection', () => {
    const armed = { label: 'A', pick: 'p' };
    expect(computeHint({ ...base, selectionCount: 1, armed, result, placing: 'Bucket' }).kind).toBe('placing');
    expect(computeHint({ ...base, selectionCount: 1, armed, result }).kind).toBe('armed');
    expect(computeHint({ ...base, selectionCount: 1, result }).kind).toBe('result');
  });
});

describe('help panel view state', () => {
  const storage = (): StorageLike & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
  };
  it('open on first run, remembered after dismiss', () => {
    const st = storage();
    const a = createSurfaceViewState('film', st);
    expect(a.get().helpOpen).toBe(true);
    a.setHelp(false);
    expect(st.data.get(HELP_SEEN_KEY)).toBe('1');
    expect(createSurfaceViewState('crew', st).get().helpOpen).toBe(false);
    a.setHelp(true); // "?" reopens without clearing the remembered flag
    expect(a.get().helpOpen).toBe(true);
    expect(createSurfaceViewState('film', st).get().helpOpen).toBe(false);
  });
});
