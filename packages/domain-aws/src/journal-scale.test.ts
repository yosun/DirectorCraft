import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createCore, createManualClock, createMemoryStore, type Job } from '@directorcraft/core';
import { SANDBOX_ACCOUNT_ID, entityIdOf } from './ids';
import { registerAws } from './index';

/**
 * Gate 2 performance: a journal of 1,000 commands replays in well under a second and makes no backend call (R-o, INV-014).
 * `GATE_WRITE_JOURNAL=<file>` also writes the journal, which e2e/aws-perf.spec.ts seeds into a browser to time a real page load.
 * The mix is what a long session holds: one discovery, then configuration changes to a function and simulator steps.
 */
const COMMANDS = 1000;
const fn = entityIdOf({ cfnType: 'AWS::Lambda::Function', account: SANDBOX_ACCOUNT_ID, region: 'us-east-1', resourceId: 'storefront-image-resizer' });

describe('a journal of 1,000 commands', () => {
  it('replays in under a second with zero adapter calls and the same state', () => {
    const store = createMemoryStore();
    let calls = 0;
    const reg = registerAws();
    const registration = { ...reg, adapters: (reg.adapters ?? []).map((a) => ({ ...a, submit: (j: Job) => (calls++, a.submit(j)) })) };
    const core = createCore({ registrations: [registration], clock: createManualClock(10), store });
    expect(core.dispatch({ commandId: 'j0', domain: 'aws', capability: 'discover-account', entityIds: [], args: {}, origin: 'command-card' }).ok).toBe(true);
    for (let i = 1; i < COMMANDS; i++) {
      const r =
        i % 2 === 1
          ? core.dispatch({ commandId: `j${i}`, domain: 'aws', capability: 'update-resource', entityIds: [fn], args: { changes: { MemorySize: 256 + (i % 8) * 128 } }, origin: 'command-card' })
          : core.dispatch({ commandId: `j${i}`, domain: 'aws', capability: 'advance-simulator', entityIds: [], args: {}, origin: 'system' });
      expect(r.ok, JSON.stringify(r)).toBe(true);
    }
    const events = store.load();
    expect(events.length).toBeGreaterThan(COMMANDS);
    if (process.env['GATE_WRITE_JOURNAL']) writeFileSync(process.env['GATE_WRITE_JOURNAL'], JSON.stringify(events));

    const again = createMemoryStore(events);
    let replayCalls = 0;
    const t0 = performance.now();
    const replayed = createCore({ registrations: [{ ...reg, adapters: (reg.adapters ?? []).map((a) => ({ ...a, submit: (j: Job) => (replayCalls++, a.submit(j)) })) }], clock: createManualClock(10), store: again });
    replayed.replay();
    const ms = performance.now() - t0;
    expect(replayCalls).toBe(0);
    expect(replayed.probe.hash()).toBe(core.probe.hash());
    expect(ms, `replay of ${events.length} events took ${ms.toFixed(0)} ms`).toBeLessThan(1000);
  });
});
