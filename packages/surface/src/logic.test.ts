import { createCore, createCounterIds, createMemoryStore } from '@directorcraft/core';
import { describe, expect, it } from 'vitest';
import { queueRows } from './logic';
import { createSurfaceFixtureDomain } from './index';

const mk = (store = createMemoryStore()) => createCore({ registrations: [createSurfaceFixtureDomain()], clock: { now: () => 0 }, ids: createCounterIds(), store });

describe('D1/D2: rejected queue rows keep their label after reload and show argument-level issues', () => {
  it('row label and reason are identical before and after reload; issues text is included', () => {
    const store = createMemoryStore();
    const core = mk(store);
    const r = core.dispatch({ commandId: 'bad', domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 2, y: 0 }, args: { duration: 'soon' }, origin: 'typed' });
    expect(r.ok).toBe(false);
    const before = queueRows(core).find((q) => q.commandId === 'bad')!;
    expect(before.state).toBe('rejected');
    expect(before.reason).toMatch(/duration/); // D2: the issue path/message is part of the reason

    const reloaded = mk(store); // fresh core replays the journal; the in-memory `issued` map is gone
    const after = queueRows(reloaded).find((q) => q.commandId === 'bad')!;
    expect(after.label).toBe(before.label);
    expect(after.label).not.toBe('unknown command');
    expect(after.capability).toBe('move');
    expect(after.reason).toBe(before.reason);
  });

  it('an old rejection record without capability fields still loads (label falls back)', () => {
    const store = createMemoryStore();
    const core = mk(store);
    core.dispatch({ commandId: 'bad', domain: 'fx', capability: 'move', entityIds: ['u1'], args: { duration: 'soon' } });
    const stripped = store.load().map((e) => {
      if (e.kind !== 'command.rejected') return e;
      const { domain: _d, capability: _c, ...rest } = e.rejection;
      return { ...e, rejection: rest };
    });
    const old = createMemoryStore();
    for (const e of stripped) old.append(e);
    expect(queueRows(mk(old)).find((q) => q.commandId === 'bad')!.label).toBe('unknown command');
  });
});
