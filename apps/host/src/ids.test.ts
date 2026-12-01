import { createCore, createFixtureDomain as createSurfaceFixtureDomainForTest, createMemoryStore } from '@directorcraft/core';
import { describe, expect, it } from 'vitest';
import { seededIds } from './ids';

describe('seededIds', () => {
  it('after a reload the next id is above every id in the journal, and the reload submits nothing', () => {
    const store = createMemoryStore();
    const open = () => createCore({ registrations: [createSurfaceFixtureDomainForTest()], clock: { now: () => 0 }, store, ids: seededIds(store) });
    const a = open();
    const id1 = a.newCommandId('cmd');
    a.dispatch({ commandId: id1, domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 1, y: 1 } });
    const b = open();
    expect(b.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    const id2 = b.newCommandId('cmd');
    expect(id2).not.toBe(id1);
    expect(Number(id2.split('-')[1])).toBeGreaterThan(Number(id1.split('-')[1]));
    // an unseeded counter would hand out id1 again; the seeded one never does
    expect(b.dispatch({ commandId: id2, domain: 'fx', capability: 'move', entityIds: ['u2'], target: { type: 'point', x: 2, y: 2 } }).ok).toBe(true);
  });
});
