/**
 * Minimal host (T-140, T-141, T-192): a bare core + the AWSCraft registration, public entry points only
 * (`@directorcraft/core` and this package's entry `./index`). In-memory store and fixture, no timeline, no surface shell,
 * no film/crew package. Exercises the registered "Reinforce to 3" card end to end.
 */
import { describe, expect, it } from 'vitest';
import { createCore, createManualClock, createMemoryStore } from '@directorcraft/core';
import { registerAws, selectFleet } from './index';

type Shortcut = { parse: (text: string, ctx: { view: unknown; selection: string[]; group: (n: number) => string[]; playhead: number }) => { ok: true; command: Record<string, unknown> } | { ok: false; error: string } | null };

const host = () => createCore({ registrations: [registerAws()], clock: createManualClock(1), store: createMemoryStore(), session: { actor: 'operator', grants: ['aws:capacity:write'] } });

describe('minimal host with the AWSCraft registration', () => {
  it('registers the reinforcement card, a renderer, panels and probes; no timeline widget', () => {
    const reg = registerAws();
    expect(reg.domain).toBe('aws');
    expect(reg.widgets ?? []).toEqual([]);
    expect(reg.renderers?.map((r) => r.id)).toEqual(['aws-iso']);
    const cap = reg.capabilities!.find((c) => c.id === 'reinforce')!;
    expect(cap).toMatchObject({ label: 'Reinforce to 3', requires: ['aws:capacity:write'] });
    const kinds = (reg.resources ?? []).map((r) => r.kind);
    const count = (k: string) => kinds.filter((x) => x === k).length;
    expect({ help: count('surface-help'), panel: count('surface-panel'), probe: count('surface-probe'), shortcut: count('surface-shortcut'), args: count('surface-args'), queueLabel: count('surface-queue-label') }).toEqual({ help: 1, panel: 3, probe: 1, shortcut: 2, args: 5, queueLabel: 8 });
  });

  it('Reinforce to 3 on the barracks: requested 3, observed desired 2; steps reach 3 of 3 ready', () => {
    const core = host();
    const r = core.dispatch({ commandId: 'c1', domain: 'aws', capability: 'reinforce', entityIds: ['asg-barracks'], origin: 'command-card' });
    expect(r.ok).toBe(true);
    expect(selectFleet(core.view())).toMatchObject({ requested: 3, observedDesired: 2, objective: '2 healthy of 3 requested, 2 in service' });
    for (const id of ['s1', 's2', 's3', 's4']) expect(core.dispatch({ commandId: id, domain: 'aws', capability: 'advance-simulator', entityIds: [], args: {} }).ok).toBe(true);
    expect(selectFleet(core.view())).toMatchObject({ requested: null, observedDesired: 3, objective: '3 of 3 ready' });
    expect(core.probe.outcome('c1')).toMatchObject({ state: 'confirmed', source: 'Local simulator' });
  });

  it('an ineligible selection (a unit instead of the barracks) is rejected before any effect', () => {
    const core = host();
    const before = core.probe.hash();
    const r = core.dispatch({ commandId: 'c1', domain: 'aws', capability: 'reinforce', entityIds: ['ec2-1'] });
    expect(r.ok).toBe(false);
    expect(core.probe.hash()).toBe(before);
    expect(core.probe.stats().adapterCalls).toBe(0);
  });

  it('typed shortcut "reinforce barracks to 3" resolves to the same payload as the card', () => {
    const sc = registerAws().resources!.find((r) => r.kind === 'surface-shortcut')!.data as Shortcut;
    const ctx = { view: undefined, selection: [], group: () => [], playhead: 0 };
    const parsed = sc.parse('Reinforce barracks to 3', ctx);
    expect(parsed && parsed.ok).toBe(true);
    expect(sc.parse('reinforce the fleet', ctx)).toBeNull();

    const typed = host();
    typed.dispatch({ commandId: 't', ...(parsed as { command: Record<string, unknown> }).command, origin: 'typed' });
    const card = host();
    card.dispatch({ commandId: 'c', domain: 'aws', capability: 'reinforce', entityIds: ['asg-barracks'], origin: 'command-card' });
    expect(typed.getState().ledger.commands['t']!.canonical).toBe(card.getState().ledger.commands['c']!.canonical);
  });

  it('the registered probe reports the derived fleet status read-only', () => {
    const core = host();
    const probe = registerAws().resources!.find((r) => r.kind === 'surface-probe')!.data as { name: string; fn: (view: unknown) => unknown };
    expect(probe.name).toBe('aws');
    expect(probe.fn(core.view())).toMatchObject({ observedDesired: 2, objective: '2 of 2 ready' });
  });
});
