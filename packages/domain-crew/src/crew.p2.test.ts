import { createCore, createCounterIds, createMemoryStore, type Core } from '@directorcraft/core';
import { describe, expect, it } from 'vitest';
import { OBJECTIVE_ID } from './model';
import { registerCrew } from './register';
import { FORBIDDEN_WORDS } from './reasons';
import { explain } from './ui';
import { defaultDocuments, selectedWorkers } from './work';

const OBJ = { type: 'work-objective', id: OBJECTIVE_ID };
const make = (): Core => createCore({ registrations: [registerCrew()], clock: { now: () => 1 }, ids: createCounterIds(), store: createMemoryStore(), session: { actor: 'operator', grants: ['*'] } });
const cmd = (c: Core, capability: string, extra: Record<string, unknown> = {}) => c.dispatch({ commandId: c.newCommandId(), domain: 'crew', capability, entityIds: [], ...extra } as never);

describe('phase 2 helpers behind the panels', () => {
  it('selectedWorkers orders workers by creation number and reports the Report hall and anything else', () => {
    const c = make();
    for (let i = 0; i < 6; i++) cmd(c, 'add-worker'); // W5..W10
    const w10 = c.view().entities({ archetype: 'worker' }).at(-1)!.id;
    const got = selectedWorkers(c.getState(), [w10, 'W2', OBJECTIVE_ID, 'W1']);
    expect(got).toEqual({ workers: ['W1', 'W2', w10], objectiveSelected: true, other: [] });
  });

  it('defaultDocuments gives each worker its own document and skips one the worker already holds', () => {
    const c = make();
    cmd(c, 'supply-documents');
    expect(defaultDocuments(c.getState(), ['W1', 'W2', 'W3'])).toEqual(['D1', 'D2', 'D3']);
    cmd(c, 'assign-documents', { entityIds: ['W1'], target: OBJ, args: { documents: ['D1'] } });
    expect(defaultDocuments(c.getState(), ['W1'])).toEqual(['D2']); // D1 is queued for W1
    expect(defaultDocuments(make().getState(), ['W1'])).toEqual([]); // no documents yet: the panel explains instead
  });

  it('explain shows argument problems without the field prefix, and the reason otherwise', () => {
    const c = make();
    const bad = cmd(c, 'add-document', { args: { title: '', text: 'x' } });
    expect(explain(bad)).toBe('Give the document a title.');
    const other = cmd(c, 'run-queue');
    expect(explain(other)).toBe('Nothing is queued. Assign a document to a worker first, then press Run queue.');
    expect(explain(cmd(c, 'supply-documents'))).toBe('');
    for (const r of [bad, other]) expect(explain(r)).not.toMatch(FORBIDDEN_WORDS);
  });
});
