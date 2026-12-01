import { describe, expect, it } from 'vitest';
import { HOST_PREFS_KEY, parseHostPrefs, readHostPrefs, writeHostPrefs } from './persist';

const D = ['film', 'crew', 'aws'];
const T = ['skeleton-crew', 'neutral'];
const ok = (o: unknown) => JSON.stringify(o);

describe('parseHostPrefs', () => {
  it('accepts known domain and theme', () => {
    expect(parseHostPrefs(ok({ v: 1, domain: 'aws', theme: 'neutral' }), D, T)).toEqual({ domain: 'aws', theme: 'neutral' });
  });
  it.each([
    ['null', null],
    ['empty', ''],
    ['not json', '{oops'],
    ['array', '[1]'],
    ['number', '7'],
    ['unknown version', ok({ v: 2, domain: 'aws', theme: 'neutral' })],
    ['missing version', ok({ domain: 'aws', theme: 'neutral' })],
  ])('ignores %s', (_n, raw) => {
    expect(parseHostPrefs(raw, D, T)).toEqual({});
  });
  it('drops unknown or mistyped fields one by one and keeps the good one', () => {
    expect(parseHostPrefs(ok({ v: 1, domain: 'mars', theme: 'neutral' }), D, T)).toEqual({ theme: 'neutral' });
    expect(parseHostPrefs(ok({ v: 1, domain: 'crew', theme: 'hot-pink' }), D, T)).toEqual({ domain: 'crew' });
    expect(parseHostPrefs(ok({ v: 1, domain: 5, theme: ['neutral'] }), D, T)).toEqual({});
  });
  it('ignores a fixture domain id when the fixture is not offered', () => {
    expect(parseHostPrefs(ok({ v: 1, domain: 'fx' }), D, T)).toEqual({});
  });
});

describe('read/write', () => {
  it('round-trips through storage and survives a throwing storage', () => {
    const m = new Map<string, string>();
    const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    writeHostPrefs(s, { domain: 'crew', theme: 'neutral' });
    expect(m.has(HOST_PREFS_KEY)).toBe(true);
    expect(readHostPrefs(s, D, T)).toEqual({ domain: 'crew', theme: 'neutral' });
    const bad = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('full');
      },
    };
    expect(readHostPrefs(bad, D, T)).toEqual({});
    expect(() => writeHostPrefs(bad, { domain: 'film', theme: 'neutral' })).not.toThrow();
    expect(readHostPrefs(undefined, D, T)).toEqual({});
  });
});

import { clearDomainStorage, parseSavedView, viewKey } from './persist';
describe('saved view', () => {
  it('parses a good record and rejects anything else without throwing', () => {
    expect(parseSavedView(JSON.stringify({ v: 1, selection: ['a', 3, 'b'], playhead: 2, openWidgets: ['w'] }))).toEqual({ selection: ['a', 'b'], playhead: 2, openWidgets: ['w'] });
    expect(parseSavedView(JSON.stringify({ v: 1, selection: 'x', playhead: -1 }))).toEqual({ selection: [], playhead: 0, openWidgets: [] });
    for (const bad of [null, '', '{', '[]', '"x"', JSON.stringify({ v: 2 })]) expect(parseSavedView(bad)).toBeNull();
  });
  it('clearDomainStorage removes that domain only', () => {
    const m = new Map<string, string>([['dc:journal:a', '1'], ['dc:journal:a:quarantine', '1'], ['dc:groups:a', '1'], ['dc:camera:a', '1'], ['dc:settings', 'keep'], [viewKey('a'), '1'], ['dc:journal:b', '1']]);
    clearDomainStorage({ removeItem: (k) => void m.delete(k) }, 'a');
    expect([...m.keys()].sort()).toEqual(['dc:journal:b', 'dc:settings']); // the camera goes with the session; key remaps (dc:settings) stay
  });
});
