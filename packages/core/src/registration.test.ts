import { describe, expect, it } from 'vitest';
import {
  CommandPayloadSchema,
  OriginSchema,
  canonicalJson,
  createCore,
  createCounterIds,
  createFixtureDomain,
  createManualClock,
  type Core,
  type DomainRegistration,
} from './index';

const mk = (regs: DomainRegistration[]): Core => createCore({ registrations: regs, clock: createManualClock(1000), ids: createCounterIds() });
const move = (commandId: string, extra: Record<string, unknown> = {}) => ({
  commandId, domain: 'fx', capability: 'move', entityIds: ['u2', 'u1'], target: { type: 'point', x: 5, y: 6 }, args: {}, ...extra,
});

describe('T-021 (INV-001): all ten public registration kinds', () => {
  // The fixture registers archetypes, entity instances, capabilities, target types, relationships, adapters and observations.
  // Resources, widgets and renderers are added here through the same public DomainRegistration type.
  const reg: DomainRegistration = {
    ...createFixtureDomain(),
    resources: [{ id: 'probe-x', kind: 'probe', label: 'Probe', data: { a: 1 } }],
    widgets: [{ id: 'w1', title: 'Widget', slot: 'timeline' }],
    renderers: [{ id: 'r1', contract: { hitTest: () => null, entitiesInRect: () => [], pick: () => null } }],
  };

  it('each kind is retrievable from the registry after one registration', () => {
    const core = mk([reg]);
    const r = core.registry;
    const found = {
      'entity archetypes': r.archetypes.has('fx/unit'),
      'entity instances': core.view().entity('u1')?.archetype === 'unit',
      capabilities: r.capabilities.has('fx/move'),
      'target types': r.targetTypes.has('fx/point'),
      relationships: r.relationships.has('fx/routes-to'),
      resources: r.resources.get('fx/probe-x')?.kind === 'probe',
      adapters: r.adapters.has('fx/sim'),
      observations: r.observationKinds.has('fx/desired'),
      widgets: r.widgets.get('fx/w1')?.slot === 'timeline',
      renderers: r.renderers.has('fx/r1'),
    };
    expect(Object.keys(found)).toHaveLength(10);
    expect(found).toEqual(Object.fromEntries(Object.keys(found).map((k) => [k, true])));
  });

  it('duplicate ids of any kind are refused', () => {
    const dupes: [string, Partial<DomainRegistration>][] = [
      ['resource', { resources: [{ id: 'a', kind: 'k' }, { id: 'a', kind: 'k' }] }],
      ['widget', { widgets: [{ id: 'a', title: 't', slot: 's' }, { id: 'a', title: 't', slot: 's' }] }],
      ['renderer', { renderers: [reg.renderers![0]!, reg.renderers![0]!] }],
    ];
    for (const [kind, extra] of dupes) expect(() => mk([{ domain: 'd', ...extra }]), kind).toThrow(/duplicate/);
  });
});

describe('T-060 (INV-011): resolved payload is captured immutably', () => {
  it('mutating the caller input after issue never changes the recorded payload; the record is deeply frozen', () => {
    const core = mk([createFixtureDomain()]);
    const input = move('c1', { shotTime: 2 });
    expect(core.dispatch(input).ok).toBe(true);
    const rec = core.getState().ledger.commands['c1']!;
    const snapshot = canonicalJson(rec.payload);

    (input.target as { x: number }).x = 99;
    (input.entityIds as string[]).push('u3');
    (input.args as Record<string, unknown>)['duration'] = 1;
    expect(canonicalJson(rec.payload)).toBe(snapshot);
    expect(rec.payload!.entityIds).toEqual(['u1', 'u2']); // sorted, resolved at issue time

    const p = rec.payload as unknown as { target: { x: number }; entityIds: string[]; args: Record<string, unknown> };
    expect(Object.isFrozen(p)).toBe(true);
    expect(Object.isFrozen(p.target)).toBe(true);
    expect(Object.isFrozen(p.entityIds)).toBe(true);
    expect(Object.isFrozen(p.args)).toBe(true);
    expect(() => {
      p.target.x = 1;
    }).toThrow(TypeError);
    expect(() => p.entityIds.push('u3')).toThrow(TypeError);
    expect(canonicalJson(core.getState().ledger.commands['c1']!.payload)).toBe(snapshot);
  });

  it('the recorded payload parses against the payload schema and replay returns the same record', () => {
    const core = mk([createFixtureDomain()]);
    core.dispatch(move('c1'));
    const rec = core.getState().ledger.commands['c1']!;
    expect(CommandPayloadSchema.safeParse(rec.payload).success).toBe(true);
    const before = canonicalJson(rec.payload);
    core.replay();
    expect(canonicalJson(core.getState().ledger.commands['c1']!.payload)).toBe(before);
  });
});

describe('T-016 / T-050 (INV-002): one dispatcher, every origin', () => {
  const origins = OriginSchema.options;

  it('origins include command-card, viewport, widget, typed, sdk and model', () => {
    expect(origins).toEqual(expect.arrayContaining(['command-card', 'viewport', 'widget', 'typed', 'sdk', 'model']));
  });

  it('a call tagged with any origin (including origin "model") records the same canonical payload and outcome', () => {
    const payloads = new Set<string>();
    const outcomes = new Set<string>();
    for (const origin of origins) {
      const core = mk([createFixtureDomain()]);
      const r = core.dispatch(move('c1', { origin }));
      expect(r.ok, origin).toBe(true);
      payloads.add(canonicalJson(core.getState().ledger.commands['c1']!.payload));
      outcomes.add(r.ok ? `${r.outcome.state}/${r.outcome.source}` : '');
    }
    expect([...payloads]).toHaveLength(1);
    expect([...outcomes]).toHaveLength(1);
  });

  it('a model-origin call is validated like any other: an ineligible target is rejected before effects', () => {
    const core = mk([createFixtureDomain()]);
    const before = core.probe.hash();
    const r = core.dispatch({ commandId: 'm1', domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'objective', id: 'o' }, origin: 'model' });
    expect(r.ok).toBe(false);
    expect(core.probe.hash()).toBe(before);
    expect(core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
  });

  it('the only state-writing entry points on Core are dispatch, undo, ingest, replay, setSession and engine (whose commit is a dispatch of the domain\'s registered sync capability)', () => {
    const core = mk([createFixtureDomain()]);
    const fns = Object.keys(core).filter((k) => typeof (core as unknown as Record<string, unknown>)[k] === 'function').sort();
    expect(fns).toEqual(['dispatch', 'engine', 'engineHealth', 'getSession', 'getState', 'ingest', 'newCommandId', 'replay', 'setSession', 'settled', 'storageHealth', 'subscribe', 'undo', 'view']);
  });
});

describe('optional capability display hooks (describe, irreversible, card)', () => {
  it('pass through the registry untouched; capabilities without them keep working', () => {
    const base = createFixtureDomain();
    const reg: DomainRegistration = {
      ...base,
      capabilities: (base.capabilities ?? []).map((c) => (c.id === 'move' ? { ...c, describe: () => 'Move it', irreversible: 'Cannot be undone.', card: false as const } : c)),
    };
    const r = mk([reg]).registry;
    const cap = r.capability('fx', 'move')!;
    expect(cap.describe?.(undefined as never)).toBe('Move it');
    expect(cap.irreversible).toBe('Cannot be undone.');
    expect(cap.card).toBe(false);
    const plain = r.capability('fx', 'heavy')!;
    expect([plain.describe, plain.irreversible, plain.card]).toEqual([undefined, undefined, undefined]);
  });
});
