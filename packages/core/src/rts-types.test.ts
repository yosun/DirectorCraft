import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import {
  createCore,
  createManualClock,
  createMemoryStore,
  defineCapability,
  type DomainRegistration,
  type JournalEvent,
  type PlacementContract,
  type StateView,
} from './index';

/** C2 item 2 (G-RTS-52, 54, 63): command-card metadata, enforced archetype prerequisites, non-undoable flag, per-command tick. */

const hasTownHall = (v: StateView) => v.entities({ archetype: 'townhall' }).length > 0;
const gold = (v: StateView) => (v.domainState<{ gold: number }>('rts')).gold;

const rts = (over: { barracksCheck?: () => true | string; noUndoAndUndo?: boolean } = {}): DomainRegistration => ({
  domain: 'rts',
  initialState: () => ({ gold: 100 }),
  domainEvents: [{ type: 'spent', schema: z.object({ n: z.number() }) }],
  reduce: (s, e) => (e.type === 'spent' ? { gold: (s as { gold: number }).gold - (e.payload as { n: number }).n } : s),
  archetypes: [
    { id: 'worker', name: 'Worker', art: { world: 'w', portrait: 'w', inspector: 'w' } },
    { id: 'townhall', name: 'Town hall', art: { world: 't', portrait: 't', inspector: 't' }, createCapability: 'build-townhall' },
    {
      id: 'barracks',
      name: 'Barracks',
      art: { world: 'b', portrait: 'b', inspector: 'b' },
      createCapability: 'build-barracks',
      prerequisites: [
        { id: 'needs-townhall', check: (c) => (hasTownHall(c.view) ? true : 'Barracks needs a Town hall first') },
        { id: 'custom', check: over.barracksCheck ?? (() => true) },
      ],
    },
  ],
  entities: [{ id: 'w1', archetype: 'worker', label: 'Worker 1' }],
  capabilities: [
    defineCapability({
      id: 'build-townhall',
      label: 'Build Town hall',
      selection: { archetypes: ['worker'], min: 1 },
      argsSchema: z.object({}).default({}),
      undoable: false,
      execute: (c) => ({ effects: [{ kind: 'entity.created' as const, entity: { id: c.derive('th'), archetype: 'townhall', domain: 'rts', props: {} } }] }),
    }),
    defineCapability({
      id: 'build-barracks',
      label: 'Build Barracks',
      selection: { archetypes: ['worker'], min: 1 },
      argsSchema: z.object({}).default({}),
      commandCard: {
        slot: { row: 0, col: 1 },
        hotkey: 'B',
        icon: 'icons/barracks',
        cost: [{ resource: 'gold', amount: 60 }],
        time: 300,
        tooltip: 'Trains soldiers.',
        requirements: [{ label: 'Town hall', met: (c) => hasTownHall(c.view) }],
        disabledReason: (c) => (gold(c.view) >= 60 ? true : 'Not enough gold (60 needed)'),
      },
      undo: (c) => [{ kind: 'entity.removed' as const, entityId: `${c.commandId}:b` }],
      execute: (c) => ({
        effects: [
          { kind: 'domain' as const, domain: 'rts', type: 'spent', payload: { n: 60 } },
          { kind: 'entity.created' as const, entity: { id: c.derive('b'), archetype: 'barracks', domain: 'rts', props: {} } },
        ],
      }),
    }),
    defineCapability({
      id: 'move',
      label: 'Move',
      selection: { archetypes: ['worker'], min: 1 },
      argsSchema: z.object({}).default({}),
      ...(over.noUndoAndUndo ? { undoable: false as const, undo: () => [] } : { undoable: false as const }),
      execute: () => ({ effects: [] }),
    }),
  ],
});

const mk = (over?: Parameters<typeof rts>[0]) => {
  const store = createMemoryStore();
  return { core: createCore({ registrations: [rts(over)], clock: createManualClock(1), store }), store };
};
const build = (id: string, cap: string, ids = ['w1']) => ({ commandId: id, domain: 'rts', capability: cap, entityIds: ids, args: {} });

describe('archetype prerequisites are enforced (G-RTS-54)', () => {
  it('refuses the createCapability with the check\'s sentence, changes no authored state and journals one rejection', () => {
    const { core, store } = mk();
    const before = core.probe.hash();
    const r = core.dispatch(build('b1', 'build-barracks'));
    expect(!r.ok && r.rejection).toMatchObject({ code: 'prerequisite_failed', reason: 'Barracks needs a Town hall first', capability: 'build-barracks' });
    expect(core.probe.hash()).toBe(before);
    expect(store.load().map((e) => e.kind)).toEqual(['command.rejected']);
    expect(core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
  });

  it('accepts it once the prerequisite holds, and the same check is what a build menu reads', () => {
    const { core } = mk();
    expect(core.registry.unmetPrerequisite('rts', 'barracks', { command: { domain: 'rts', capability: 'build-barracks', entityIds: ['w1'], args: {} }, args: {}, view: core.view(), actor: 'operator' })).toBe('Barracks needs a Town hall first');
    expect(core.dispatch(build('t1', 'build-townhall')).ok).toBe(true);
    expect(core.registry.unmetPrerequisite('rts', 'barracks', { command: { domain: 'rts', capability: 'build-barracks', entityIds: ['w1'], args: {} }, args: {}, view: core.view(), actor: 'operator' })).toBeNull();
    const r = core.dispatch(build('b2', 'build-barracks'));
    expect(r.ok).toBe(true);
    expect(core.view().entities({ archetype: 'barracks' })).toHaveLength(1);
  });

  it('a prerequisite that throws becomes a rejection, not an exception', () => {
    const { core } = mk({ barracksCheck: () => { throw new Error('bad data'); } });
    core.dispatch(build('t1', 'build-townhall'));
    const r = core.dispatch(build('b1', 'build-barracks'));
    expect(!r.ok && r.rejection).toMatchObject({ code: 'prerequisite_failed' });
    expect(!r.ok && r.rejection.reason).toMatch(/Barracks.*bad data/);
  });

  it('replaying a journal with such a rejection gives the same state and calls nothing', () => {
    const { core, store } = mk();
    core.dispatch(build('b1', 'build-barracks'));
    core.dispatch(build('t1', 'build-townhall'));
    core.dispatch(build('b2', 'build-barracks'));
    const again = createCore({ registrations: [rts()], clock: createManualClock(9), store: createMemoryStore(store.load() as JournalEvent[]) });
    expect(again.probe.fullHash()).toBe(core.probe.fullHash());
    expect(again.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
  });
});

describe('command-card metadata (G-RTS-52)', () => {
  it('is carried on the registration for the surface to read', () => {
    const { core } = mk();
    expect(core.registry.capability('rts', 'build-barracks')?.commandCard).toMatchObject({ slot: { row: 0, col: 1 }, hotkey: 'B', icon: 'icons/barracks', cost: [{ resource: 'gold', amount: 60 }], time: 300 });
    const reqs = core.registry.capability('rts', 'build-barracks')?.commandCard?.requirements ?? [];
    expect(reqs[0]!.met!({ view: core.view(), entityIds: [], actor: 'x' })).toBe(false);
  });

  it('disabledReason is enforced by the dispatcher with the same sentence, after prerequisites', () => {
    const { core } = mk();
    core.dispatch(build('t1', 'build-townhall'));
    expect(core.dispatch(build('b1', 'build-barracks')).ok).toBe(true); // 100 -> 40
    const r = core.dispatch(build('b2', 'build-barracks'));
    expect(!r.ok && r.rejection).toMatchObject({ code: 'prerequisite_failed', reason: 'Not enough gold (60 needed)' });
    expect(gold(core.view())).toBe(40);
  });
});

describe('orders that are final by design (G-RTS-63)', () => {
  it('undo is refused with a "final" reason and changes nothing', () => {
    const { core } = mk();
    core.dispatch(build('m1', 'move'));
    const before = core.probe.hash();
    const r = core.undo('u1', 'm1');
    expect(!r.ok && r.rejection).toMatchObject({ code: 'not_undoable', reason: '"Move" is final: it cannot be undone' });
    expect(core.probe.hash()).toBe(before);
  });

  it('declaring undoable:false and registering undo is a registration error', () => {
    expect(() => createCore({ registrations: [rts({ noUndoAndUndo: true })], clock: createManualClock(1) })).toThrow(/undoable:false and registers undo/);
  });
});

describe('per-command tick stamp (INV-003)', () => {
  const tickCmd = (id: string, tick?: number) => ({ ...build(id, 'move'), ...(tick !== undefined ? { tick } : {}) });

  it('is captured in the payload and the canonical string, and absent when not given', () => {
    const { core } = mk();
    core.dispatch(tickCmd('a', 42));
    core.dispatch(tickCmd('b'));
    expect(core.getState().ledger.commands['a']!.payload).toMatchObject({ tick: 42 });
    expect(core.getState().ledger.commands['a']!.canonical).toContain('"tick":42');
    expect(core.getState().ledger.commands['b']!.payload).not.toHaveProperty('tick');
    expect(core.getState().ledger.commands['b']!.canonical).not.toContain('tick');
  });

  it('a repeated id with the same tick is a recorded replay; with another tick it is a payload mismatch', () => {
    const { core } = mk();
    core.dispatch(tickCmd('a', 7));
    expect(core.dispatch(tickCmd('a', 7))).toMatchObject({ ok: true, replayed: true });
    const r = core.dispatch(tickCmd('a', 8));
    expect(!r.ok && r.rejection.code).toBe('payload_mismatch');
  });

  it('must be a non-negative integer', () => {
    const { core } = mk();
    for (const bad of [-1, 1.5]) expect(core.dispatch(tickCmd(`x${bad}`, bad))).toMatchObject({ ok: false, rejection: { code: 'invalid_envelope' } });
  });

  it('survives a journal round trip (payload and hash)', () => {
    const { core, store } = mk();
    core.dispatch(tickCmd('a', 42));
    const again = createCore({ registrations: [rts()], clock: createManualClock(1), store: createMemoryStore(JSON.parse(JSON.stringify(store.load())) as JournalEvent[]) });
    expect(again.getState().ledger.commands['a']!.payload).toMatchObject({ tick: 42 });
    expect(again.probe.fullHash()).toBe(core.probe.fullHash());
  });
});

describe('placement contract (G-RTS-54, types)', () => {
  it('toCommand can use the selection from its context; contracts written for two arguments still fit the type', () => {
    const builder: PlacementContract = {
      kind: 'spatial',
      preview: (_p, _v, _params, selection) => (selection?.length ? { valid: true } : { valid: false, reason: 'Select a worker first' }),
      toCommand: (p, _params, ctx) => ({ domain: 'rts', capability: 'build-barracks', entityIds: [...(ctx?.selection ?? [])], target: { type: 'point', x: p.x, y: p.y } }),
    };
    const legacy: PlacementContract = { kind: 'spatial', preview: () => ({ valid: true }), toCommand: (p) => ({ domain: 'rts', capability: 'x', entityIds: [], target: { type: 'point', x: p.x, y: p.y } }) };
    const { core } = mk();
    const ctx = { selection: ['w1'], view: core.view() };
    expect(builder.toCommand({ x: 1, y: 2 }, {}, ctx).entityIds).toEqual(['w1']);
    expect(builder.preview({ x: 0, y: 0 }, core.view(), {}, [])).toEqual({ valid: false, reason: 'Select a worker first' });
    expect(legacy.toCommand({ x: 1, y: 2 }, {}).entityIds).toEqual([]);
  });
});
