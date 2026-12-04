/**
 * Minimal host (T-140, T-141, T-192): a bare core + the AWSCraft registration, public entry points only
 * (`@directorcraft/core` and this package's entry `./index`). In-memory store and fixture, no timeline, no surface shell,
 * no film/crew package. Exercises the registered "Set desired capacity" card end to end; the legacy `reinforce` stays registered (hidden) so old journals replay.
 */
import { describe, expect, it } from 'vitest';
import { createCore, createManualClock, createMemoryStore } from '@directorcraft/core';
import { registerAws, selectFleet } from './index';

type Shortcut = { parse: (text: string, ctx: { view: unknown; selection: string[]; group: (n: number) => string[]; playhead: number }) => { ok: true; command: Record<string, unknown> } | { ok: false; error: string } | null };

const host = () => createCore({ registrations: [registerAws()], clock: createManualClock(1), store: createMemoryStore(), session: { actor: 'operator', grants: ['aws:capacity:write'] } });

describe('minimal host with the AWSCraft registration', () => {
  it('registers the Set desired capacity card, a renderer, panels and probes; no timeline widget', () => {
    const reg = registerAws();
    expect(reg.domain).toBe('aws');
    expect(reg.widgets ?? []).toEqual([]);
    expect(reg.renderers?.map((r) => r.id)).toEqual(['aws-iso']);
    const cap = reg.capabilities!.find((c) => c.id === 'set-desired-capacity')!;
    expect(cap).toMatchObject({ label: 'Set desired capacity to 3', requires: ['aws:capacity:write'] });
    expect(cap.card).toBeUndefined();
    // The legacy id is registered and hidden from the card so journals written before R-v replay.
    expect(reg.capabilities!.find((c) => c.id === 'reinforce')).toMatchObject({ label: 'Reinforce to 3', requires: ['aws:capacity:write'], card: false });
    expect(reg.capabilities!.find((c) => c.id === 'scale-in')).toMatchObject({ card: false });
    expect(reg.capabilities!.find((c) => c.id === 'terminate')).toMatchObject({ card: false });
    const kinds = (reg.resources ?? []).map((r) => r.kind);
    const count = (k: string) => kinds.filter((x) => x === k).length;
    expect({ help: count('surface-help'), probe: count('surface-probe'), shortcut: count('surface-shortcut') }).toEqual({ help: 1, probe: 1, shortcut: 4 });
    // The simulator clock lives inside the Operations panel (one timer, one Step button).
    const panels = (reg.resources ?? []).filter((r) => r.kind === 'surface-panel').map((r) => r.id);
    expect(panels).toEqual(expect.arrayContaining(['panel:aws-modebar', 'panel:aws-account', 'panel:aws-changesets', 'panel:aws-operations', 'panel:aws-fleet', 'panel:aws-inspector']));
  });

  it('Set desired capacity to 3 on the Auto Scaling group: requested 3, observed desired 2; steps reach 3 of 3 ready', () => {
    const core = host();
    const r = core.dispatch({ commandId: 'c1', domain: 'aws', capability: 'set-desired-capacity', entityIds: ['asg-barracks'], origin: 'command-card' });
    expect(r.ok).toBe(true);
    expect(selectFleet(core.view())).toMatchObject({ requested: 3, observedDesired: 2, objective: '2 healthy of 3 requested, 2 in service' });
    for (const id of ['s1', 's2', 's3', 's4']) expect(core.dispatch({ commandId: id, domain: 'aws', capability: 'advance-simulator', entityIds: [], args: {} }).ok).toBe(true);
    expect(selectFleet(core.view())).toMatchObject({ requested: null, observedDesired: 3, objective: '3 of 3 ready' });
    expect(core.probe.outcome('c1')).toMatchObject({ state: 'confirmed', source: 'Local simulator' });
  });

  it('an ineligible selection (an instance instead of the Auto Scaling group) is rejected before any effect', () => {
    const core = host();
    const before = core.probe.hash();
    const r = core.dispatch({ commandId: 'c1', domain: 'aws', capability: 'set-desired-capacity', entityIds: ['ec2-1'] });
    expect(r.ok).toBe(false);
    expect(core.probe.hash()).toBe(before);
    expect(core.probe.stats().adapterCalls).toBe(0);
  });

  it('typed shortcut "set desired capacity of <group> to 3" resolves to the same payload as the card', () => {
    const sc = registerAws().resources!.find((r) => r.kind === 'surface-shortcut' && (r.data as { id: string }).id === 'aws-set-desired-capacity')!.data as Shortcut;
    const typed = host();
    const ctx = { view: typed.view(), selection: [], group: () => [], playhead: 0 };
    const parsed = sc.parse('Set desired capacity of the group to 3', ctx);
    expect(parsed && parsed.ok).toBe(true);
    expect(sc.parse('set desired capacity of nothing-here to 3', ctx)).toMatchObject({ ok: false });
    expect(sc.parse('set the fleet', ctx)).toBeNull();
    expect(sc.parse('reinforce barracks to 3', ctx)).toBeNull();

    typed.dispatch({ commandId: 't', ...(parsed as { command: Record<string, unknown> }).command, origin: 'typed' });
    const card = host();
    card.dispatch({ commandId: 'c', domain: 'aws', capability: 'set-desired-capacity', entityIds: ['asg-barracks'], origin: 'command-card' });
    expect(typed.getState().ledger.commands['t']!.canonical).toBe(card.getState().ledger.commands['c']!.canonical);
  });

  it('the legacy Reinforce payload still dispatches and runs, so old journals and old callers keep working', () => {
    const core = host();
    expect(core.dispatch({ commandId: 'old', domain: 'aws', capability: 'reinforce', entityIds: ['asg-barracks'], origin: 'command-card' }).ok).toBe(true);
    expect(selectFleet(core.view())).toMatchObject({ requested: 3, observedDesired: 2, change: 'reinforce' });
  });

  it('the registered probe reports the derived fleet status read-only', () => {
    const core = host();
    const probe = registerAws().resources!.find((r) => r.kind === 'surface-probe')!.data as { name: string; fn: (view: unknown) => unknown };
    expect(probe.name).toBe('aws');
    expect(probe.fn(core.view())).toMatchObject({ observedDesired: 2, objective: '2 of 2 ready' });
  });
});
