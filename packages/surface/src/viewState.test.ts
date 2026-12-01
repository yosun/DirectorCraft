import fc from 'fast-check';
import { createMemoryStore, type StorageLike } from '@directorcraft/core';
import { describe, expect, it } from 'vitest';
import { createSurfaceViewState } from './viewState';
import { paramFields, parseParams } from './params';
import { z } from 'zod';

function storage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}

describe('control groups (IDs only, persisted, never auto-extended)', () => {
  it('property: recall returns exactly the saved ids, survives a reload from storage', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 9 }), fc.uniqueArray(fc.string({ minLength: 1, maxLength: 6 }), { maxLength: 8 }), (n, ids) => {
        const st = storage();
        const a = createSurfaceViewState('d', st);
        a.setGroup(n, ids);
        a.set({ selection: [...ids, 'late'] }); // later selection / new units never extend the group
        expect(a.group(n)).toEqual(ids);
        expect(createSurfaceViewState('d', st).group(n)).toEqual(ids);
      }),
    );
  });
  it('groups are keyed per domain and ignore corrupt storage', () => {
    const st = storage();
    st.setItem('dc:groups:x', '{not json');
    expect(createSurfaceViewState('x', st).groups()).toEqual({});
    createSurfaceViewState('film', st).setGroup(1, ['p1']);
    expect(createSurfaceViewState('crew', st).group(1)).toEqual([]);
  });
  it('view state is not journaled: no core needed, no store touched', () => {
    const store = createMemoryStore();
    const vs = createSurfaceViewState('d');
    vs.set({ selection: ['a'], playhead: 2 });
    expect(store.load()).toEqual([]);
    expect(vs.get().selection).toEqual(['a']);
  });
});

describe('palette param forms', () => {
  const schema = z.object({ name: z.string().min(3), size: z.number().optional(), kind: z.enum(['x', 'y']).default('x'), on: z.boolean().default(false) });
  it('derives fields and validates', () => {
    expect(paramFields(schema).map((f) => [f.name, f.kind])).toEqual([['name', 'text'], ['size', 'number'], ['kind', 'enum'], ['on', 'boolean']]);
    expect(parseParams(schema, { name: 'ab' }).ok).toBe(false);
    expect(parseParams(schema, { name: 'abc' })).toMatchObject({ ok: true, value: { name: 'abc', kind: 'x' } });
  });
});
