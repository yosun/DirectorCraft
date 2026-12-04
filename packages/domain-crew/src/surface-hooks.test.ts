import { createCore, createCounterIds, createMemoryStore } from '@directorcraft/core';
import { describe, expect, it } from 'vitest';
import { registerCrew } from './register';

const make = () => createCore({ registrations: [registerCrew()], clock: { now: () => 1 }, ids: createCounterIds(), store: createMemoryStore(), session: { actor: 'operator', grants: ['*'] } });

describe('surface hooks (irreversible, card, display id)', () => {
  it('Run queue and Start new round say they cannot be undone; undoable edits do not', () => {
    const reg = registerCrew();
    const cap = (id: string) => reg.capabilities!.find((c) => c.id === id)!;
    expect(cap('run-queue').irreversible).toMatch(/^Cannot be undone/);
    expect(cap('start-new-round').irreversible).toMatch(/^Cannot be undone/);
    expect(cap('assign-documents').irreversible).toBeUndefined();
    expect(cap('cancel-assignment').irreversible).toBeUndefined();
  });
  it('capabilities the panels cover are off the card, the rest stay on it', () => {
    const off = registerCrew().capabilities!.filter((c) => c.card === false).map((c) => c.id).sort();
    expect(off).toEqual(['cancel-assignment', 'live-sync', 'reassign-assignment', 'remove-document', 'remove-worker', 'set-crew-mode', 'supply-documents']);
  });
  it('the inspector shows an added worker by its short name, not the derived id', () => {
    const core = make();
    core.dispatch({ commandId: core.newCommandId(), domain: 'crew', capability: 'add-worker', entityIds: [], args: {} } as never);
    const added = core.view().entities({ archetype: 'worker' }).at(-1)!;
    expect(added.id).toContain(':');
    const spec = core.registry.byDomain.get('crew')!.resources!.find((r) => r.kind === 'surface-inspector')!.data as { displayId: (e: typeof added, v: ReturnType<typeof core.view>) => string | undefined };
    expect(spec.displayId(added, core.view())).toBe('W5');
    expect(spec.displayId(core.view().entity('W1')!, core.view())).toBe('W1');
    expect(spec.displayId(core.view().entity('project-report') ?? core.view().entities({ archetype: 'objective' })[0]!, core.view())).toBeUndefined();
  });
});
