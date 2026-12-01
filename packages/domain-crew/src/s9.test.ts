import { createCore, createCounterIds, createMemoryStore, type Core, type JournalEvent } from '@directorcraft/core';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { MAX_DOCUMENT_BYTES, readImportFile } from './fixtures';
import { OBJECTIVE_ID } from './model';
import { registerCrew } from './register';

const make = (store = createMemoryStore()): Core => createCore({ registrations: [registerCrew()], clock: { now: () => 1 }, ids: createCounterIds(), store, session: { actor: 'operator', grants: ['*'] } });

describe('F-12: importing a file checks its size before reading it', () => {
  it('a file over 20 KB is refused without calling text()', async () => {
    const text = vi.fn(async () => 'x');
    const r = await readImportFile({ size: MAX_DOCUMENT_BYTES + 1, text });
    expect(r).toMatchObject({ ok: false });
    expect(!r.ok && r.reason).toMatch(/larger than 20 KB/);
    expect(text).not.toHaveBeenCalled();
  });
  it('a file of exactly 20 KB is read', async () => {
    const text = vi.fn(async () => 'a'.repeat(MAX_DOCUMENT_BYTES));
    const r = await readImportFile({ size: MAX_DOCUMENT_BYTES, text });
    expect(r).toEqual({ ok: true, text: 'a'.repeat(MAX_DOCUMENT_BYTES) });
    expect(text).toHaveBeenCalledTimes(1);
  });
});

describe('F-6: a hostile entity id gets a real reason, not "undefined is not a worker"', () => {
  it.each(['constructor', '__proto__', 'toString'])('%s', (id) => {
    const c = make();
    c.dispatch({ commandId: 'supply', domain: 'crew', capability: 'supply-documents', entityIds: [] });
    const before = c.probe.hash();
    const r = c.dispatch({ commandId: `h-${id}`, domain: 'crew', capability: 'assign-documents', entityIds: [id], target: { type: 'work-objective', id: OBJECTIVE_ID }, args: {} });
    expect(r.ok).toBe(false);
    const reason = !r.ok ? r.rejection.reason : '';
    expect(reason).toMatch(/unknown entity/);
    expect(reason).not.toMatch(/undefined/);
    expect(c.probe.hash()).toBe(before);
  });
});

describe('F-5: the v1 golden journal replays to a pinned state', () => {
  const golden = JSON.parse(readFileSync(new URL('./fixtures/journal-v1.golden.json', import.meta.url), 'utf8')) as JournalEvent[];
  // Pinned 2026-11-29 (S9). Old code gave authored 17bf32526be20d / full 0c2ab98816beea; RA2 found the difference to be additive fields only.
  // If this fails, replaying a user's old journal now yields different state: decide whether that is intended, then re-pin with a note.
  it('authored and full hashes match the pinned values, with zero jobs', () => {
    const c = make(createMemoryStore(golden));
    expect(c.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect({ authored: c.probe.hash(), full: c.probe.fullHash() }).toEqual({ authored: '1648646dfbcc55', full: '0b29d574bf0a43' });
  });
});
