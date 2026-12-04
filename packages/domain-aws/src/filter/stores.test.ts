import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluate } from './engine';
import { flyToEntity, hasFlyTo, positionOf, registerFlyTo } from './cameraBridge';
import { PRESETS } from './presets';
import { print } from './query';
import { FILTER_KEY, PINS_KEY, MAX_PINS, createFilterStore, createPinStore, currentFilterView } from './stores';
import { filterStore, pinStore } from './stores';
import { makeWorld, viewOf, world } from './testWorld';
import { facet, text, NO_FILTER } from './types';

const mem = (seed: Record<string, string> = {}) => {
  const data = new Map(Object.entries(seed));
  return { data, kv: { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) } };
};

describe('filter store', () => {
  it('starts empty and persists the current and saved filters', () => {
    const m = mem();
    const s = createFilterStore(() => m.kv);
    expect(s.get().filter).toEqual(NO_FILTER);
    s.setQuery('env:prod cost>200');
    expect(s.get().error).toBeNull();
    const saved = s.save('Pricey prod');
    expect(saved).toMatchObject({ id: 'sf-1', name: 'Pricey prod', createdSeq: 1 });
    s.setFilter(facet('health', 'eq', 'critical'));
    expect(s.save('')?.name).toBe('health:critical');
    const again = createFilterStore(() => m.kv);
    expect(print(again.get().filter)).toBe('health:critical');
    expect(again.get().saved.map((x) => [x.id, x.name, print(x.filter)])).toEqual([
      ['sf-1', 'Pricey prod', 'env:prod cost>200'],
      ['sf-2', 'health:critical', 'health:critical'],
    ]);
    expect(again.get().nextSeq).toBe(3);
  });

  it('keeps the previous filter and reports where a query is wrong', () => {
    const s = createFilterStore(() => mem().kv);
    s.setQuery('region:us-west-2');
    s.setQuery('region:us-west-2 colour:red');
    expect(s.get().filter).toEqual(facet('region', 'eq', 'us-west-2'));
    expect(s.get().text).toBe('region:us-west-2 colour:red');
    expect(s.get().error).toMatchObject({ at: 17 });
    s.setQuery('');
    expect(s.get().error).toBeNull();
    expect(s.get().filter).toEqual(NO_FILTER);
  });

  it('replaces a saved filter of the same name, applies and removes by id, and refuses to save nothing', () => {
    const s = createFilterStore(() => mem().kv);
    expect(s.save('x')).toBeNull();
    s.setQuery('a');
    const first = s.save('mine')!;
    s.setQuery('b');
    const second = s.save('mine')!;
    expect(second.id).toBe(first.id);
    expect(s.get().saved).toHaveLength(1);
    s.clear();
    expect(s.apply(first.id)).toBe(true);
    expect(s.get().filter).toEqual(text('b'));
    s.remove(first.id);
    expect(s.apply(first.id)).toBe(false);
  });

  it.each([
    ['not json', '{nope'],
    ['a number', '42'],
    ['null', 'null'],
    ['wrong shape', '{"saved": 5, "text": {"x": 1}}'],
  ])('recovers from corrupt storage (%s) with defaults and a notice', (_n, raw) => {
    const s = createFilterStore(() => mem({ [FILTER_KEY]: raw }).kv);
    expect(s.get().filter).toEqual(NO_FILTER);
    expect(s.get().saved).toEqual([]);
    expect(() => s.setQuery('env:prod')).not.toThrow();
    expect(s.get().filter).toEqual(facet('environment', 'eq', 'prod'));
  });

  it('drops only the saved filters it cannot read', () => {
    const raw = JSON.stringify({ v: 1, text: 'env:prod', nextSeq: 1, saved: [{ id: 'sf-1', name: 'ok', text: 'region:us-east-1', createdSeq: 4 }, { id: 'sf-2', name: 'bad', text: 'colour:red', createdSeq: 5 }, 'junk'] });
    const s = createFilterStore(() => mem({ [FILTER_KEY]: raw }).kv);
    expect(s.get().saved.map((x) => x.name)).toEqual(['ok']);
    expect(s.get().notice).toContain('2 saved filters were unreadable');
    expect(s.get().nextSeq).toBe(5);
    expect(print(s.get().filter)).toBe('env:prod');
  });

  it('keeps working in memory when storage is full or missing', () => {
    const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } };
    const s = createFilterStore(() => full);
    s.setQuery('env:prod');
    expect(s.get().filter).toEqual(facet('environment', 'eq', 'prod'));
    expect(s.get().notice).toContain('not being saved');
    const none = createFilterStore(() => undefined);
    none.setQuery('env:prod');
    expect(none.get().filter).toEqual(facet('environment', 'eq', 'prod'));
    const broken = createFilterStore(() => ({ getItem: () => { throw new Error('denied'); }, setItem: () => {} }));
    expect(broken.get().filter).toEqual(NO_FILTER);
    expect(broken.get().notice).toContain('could not be read');
  });

  it('notifies subscribers', () => {
    const s = createFilterStore(() => mem().kv);
    const fn = vi.fn();
    const off = s.subscribe(fn);
    s.setQuery('env:prod');
    off();
    s.setQuery('env:dev');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('ships presets that all parse and mean something', () => {
    expect(PRESETS.map((p) => p.name)).toEqual(['Critical or degraded', 'Production', 'Public exposure', 'Idle (utilisation < 5%)', 'Over 200 USD a month', 'Active operations', 'Agent activity', 'Everything in us-west-2']);
    const w = makeWorld(60);
    for (const p of PRESETS) {
      const matches = w.entities.filter((e) => {
        const r = currentFilterWith(p.filter, w);
        return r.decide(e.id).visibility === 'match';
      });
      expect(matches.length, p.name).toBeGreaterThan(0);
    }
  });
});

const currentFilterWith = (filter: ReturnType<typeof facet>, w: ReturnType<typeof makeWorld>) => evaluate(w.view(), filter, { selection: [], pinned: [] });

describe('pin store', () => {
  it('pins, unpins, toggles and persists', () => {
    const m = mem();
    const s = createPinStore(() => m.kv);
    s.pin(['a', 'b', 'a']);
    expect(s.get().ids).toEqual(['a', 'b']);
    s.toggle(['a', 'b']);
    expect(s.get().ids).toEqual([]);
    s.toggle(['a', 'c']);
    expect(s.get().ids).toEqual(['a', 'c']);
    s.unpin(['a']);
    expect(createPinStore(() => m.kv).get().ids).toEqual(['c']);
    s.clear();
    expect(s.get().ids).toEqual([]);
  });

  it('is safe for ids that look like Object.prototype members', () => {
    const s = createPinStore(() => mem().kv);
    s.pin(['__proto__', 'constructor', 'toString', 'hasOwnProperty']);
    expect(s.get().ids).toEqual(['__proto__', 'constructor', 'toString', 'hasOwnProperty']);
    expect(s.isPinned('constructor')).toBe(true);
    expect(s.isPinned('valueOf')).toBe(false);
    const view = viewOf([world('__proto__', 'p', { cfnType: 'AWS::EC2::Instance' }), world('constructor', 'c', { cfnType: 'AWS::EC2::Instance' })], []);
    const r = currentFilterWith(facet('region', 'eq', 'nowhere'), { view: () => view } as never);
    expect(r.decide('__proto__').visibility).toBe('ghost');
    expect(r.decide('toString').visibility).toBe('match'); // unknown id: never ghosted
  });

  it('unpins what disappeared from the world, but waits for what it has not seen yet', () => {
    const s = createPinStore(() => mem().kv);
    s.pin(['kept', 'gone', 'later']);
    s.prune(new Set(['kept', 'gone']));
    expect(s.get().ids).toEqual(['kept', 'gone', 'later']); // "later" is from another session: not seen yet
    s.prune(new Set(['kept']));
    expect(s.get().ids).toEqual(['kept', 'later']);
    s.prune(new Set(['kept', 'later']));
    s.prune(new Set(['kept']));
    expect(s.get().ids).toEqual(['kept']);
  });

  it('caps the list and recovers from corrupt or full storage', () => {
    const s = createPinStore(() => mem().kv);
    s.pin(Array.from({ length: MAX_PINS + 20 }, (_, i) => `p${i}`));
    expect(s.get().ids).toHaveLength(MAX_PINS);
    for (const raw of ['{', '[]', '{"ids": 3}', 'null']) {
      const c = createPinStore(() => mem({ [PINS_KEY]: raw }).kv);
      expect(c.get().ids).toEqual([]);
      expect(() => c.pin(['x'])).not.toThrow();
    }
    const partly = createPinStore(() => mem({ [PINS_KEY]: JSON.stringify({ ids: ['a', 3, '', 'a', 'b'] }) }).kv);
    expect(partly.get().ids).toEqual(['a', 'b']);
    const full = createPinStore(() => ({ getItem: () => null, setItem: () => { throw new Error('quota'); } }));
    full.pin(['a']);
    expect(full.get().ids).toEqual(['a']);
    expect(full.get().notice).toContain('not being saved');
  });
});

describe('currentFilterView', () => {
  afterEach(() => {
    filterStore.clear();
    pinStore.clear();
  });

  it('is memoised on the world, the filter, the selection and the pins', () => {
    const w = makeWorld(10);
    const view = w.view();
    const a = currentFilterView(view, ['res-1']);
    expect(currentFilterView(view, ['res-1'])).toBe(a);
    // core.view() returns a new object on every call; the state under it is what identifies the world.
    expect(currentFilterView({ ...view }, ['res-1'])).toBe(a);
    expect(currentFilterView(view, ['res-2'])).not.toBe(a);
    filterStore.setQuery('region:us-west-2');
    const b = currentFilterView(view, ['res-1']);
    expect(b).not.toBe(a);
    expect(b.active).toBe(true);
    pinStore.pin(['res-3']);
    const c = currentFilterView(view, ['res-1']);
    expect(c).not.toBe(b);
    expect(c.decide('res-3').pinnedBy).toContain('pinned');
    expect(currentFilterView(w.view(), ['res-1'])).not.toBe(c); // a different world state
  });
});

describe('camera bridge', () => {
  const view = viewOf([world('a', 'a', { cfnType: 'AWS::EC2::Instance', x: 3, y: 4 }), { id: 'z', archetype: 'vpc', domain: 'aws', props: { rect: { x: 2, y: 2, w: 4, h: 6 } } }, { id: 'n', archetype: 'x', domain: 'aws', props: {} }], []);

  it('is a no-op that reports false when no map is showing', () => {
    expect(hasFlyTo()).toBe(false);
    expect(flyToEntity(view, 'a')).toBe(false);
  });

  it('flies to a resource tile, a container centre, and reports a resource with no position', () => {
    const fly = vi.fn();
    const off = registerFlyTo(fly);
    expect(hasFlyTo()).toBe(true);
    expect(flyToEntity(view, 'a')).toBe(true);
    expect(fly).toHaveBeenLastCalledWith(3, 4);
    expect(flyToEntity(view, 'z')).toBe(true);
    expect(fly).toHaveBeenLastCalledWith(4, 5);
    expect(flyToEntity(view, 'n')).toBe(false);
    expect(flyToEntity(view, 'missing')).toBe(false);
    expect(positionOf(view, 'n')).toBeNull();
    off();
    expect(hasFlyTo()).toBe(false);
  });

  it('does not unregister a newer map when an older one goes away', () => {
    const first = registerFlyTo(vi.fn());
    const second = vi.fn();
    const offSecond = registerFlyTo(second);
    first();
    expect(flyToEntity(view, 'a')).toBe(true);
    expect(second).toHaveBeenCalled();
    offSecond();
  });
});
