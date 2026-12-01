import { cleanup, render, screen } from '@testing-library/react';
import fc from 'fast-check';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, createManualClock, createMemoryStore } from '@directorcraft/core';
import { ID, capacityLabel, objectiveLabel, registerAws, selectFleet, simulatorPending } from '@directorcraft/domain-aws';
import { App } from './App';

/**
 * T-407 spec-text parity: the UI strings the spec quotes are checked against the rulings (R-a as amended by R-p).
 * Source of the quotes: DIRECTORCRAFT_SPEC.md ("2 of 3 ready", "Reinforce to 3") and the status rule ("Live Kiro: not verified").
 */
const repo = resolve(import.meta.dirname, '../../..');

describe('"N of T ready" appears only when T units are in service (R-p)', () => {
  it('property: the label reads "N of T ready" exactly when inService = T, and otherwise says what it counts', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 4 }), fc.integer({ min: 0, max: 4 }), fc.integer({ min: 0, max: 4 }), fc.boolean(), (target, inService, healthy, requested) => {
        const ready = Math.min(healthy, inService); // readiness = |inService ∩ healthy|
        const label = objectiveLabel({ ready, inService, target, requested });
        if (inService === target) expect(label).toBe(`${ready} of ${target} ready`);
        else {
          expect(label).not.toMatch(/ ready$/);
          // more in service than asked for: a scale-in is removing units (RA1 L-6)
          if (inService > target) expect(label).toBe(`Scaling in to ${target}: ${ready} healthy, ${inService} in service`);
          else expect(label).toBe(`${ready} healthy of ${target} ${requested ? 'requested' : 'desired'}, ${inService} in service`);
        }
      }),
    );
  });

  it('driven through the real fleet: Reinforce to 3, step the simulator; "2 of 3 ready" then "3 of 3 ready", never before three are in service', () => {
    const core = createCore({ registrations: [registerAws()], clock: createManualClock(10), store: createMemoryStore() });
    const labels: string[] = [];
    const seenAt = (): void => {
      const f = selectFleet(core.view());
      labels.push(f.objective);
      if (/^\d+ of \d+ ready$/.test(f.objective)) expect(f.inService.length, f.objective).toBe(f.requested ?? f.observedDesired);
    };
    seenAt();
    expect(labels[0]).toBe('2 of 2 ready'); // baseline: two in service and healthy, nothing requested
    const r = core.dispatch({ commandId: 'r1', domain: 'aws', capability: 'reinforce', entityIds: [ID.asg], args: { size: 3 }, origin: 'command-card' });
    expect(r.ok).toBe(true);
    seenAt();
    expect(labels.at(-1)).toBe('2 healthy of 3 requested, 2 in service');
    for (let i = 0; i < 20 && simulatorPending(core.view()); i++) {
      core.dispatch({ commandId: `t${i}`, domain: 'aws', capability: 'advance-simulator', entityIds: [], args: {}, origin: 'system' });
      seenAt();
    }
    expect(labels).toContain('2 of 3 ready');
    expect(labels.at(-1)).toBe('3 of 3 ready');
    expect(labels.indexOf('2 of 3 ready')).toBeLessThan(labels.indexOf('3 of 3 ready'));
    // no label before the third unit is in service uses the word "ready" for a count of 3
    for (const l of labels.slice(0, labels.indexOf('2 of 3 ready'))) expect(l).not.toMatch(/of 3 ready/);
  });
});

describe('"Reinforce to N"', () => {
  it('the command card is "Reinforce to 3" and every size 1..4 reads its real N in queue and result text', () => {
    const cap = registerAws().capabilities?.find((c) => c.id === 'reinforce');
    expect(cap?.label).toBe('Reinforce to 3');
    for (const n of [1, 2, 3, 4]) expect(capacityLabel('reinforce', { size: n })).toBe(`Reinforce to ${n}`);
    expect(capacityLabel('reinforce')).toBe('Reinforce to 3');
  });
});

describe('"Live Kiro: not verified" with its one-line explanation', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/?fixture=1');
  });
  afterEach(cleanup);

  it('the host status line says Live Kiro is not verified and why, in one line, beside it', () => {
    render(<App />);
    const status = screen.getByTestId('live-kiro-status');
    const why = screen.getByTestId('live-kiro-why');
    expect(status.textContent).toBe('Live Kiro: not verified');
    expect(why.textContent).toMatch(/No Kiro gateway has returned a verified result/);
    expect(why.textContent).toMatch(/Local simulator/);
    expect(why.textContent).not.toMatch(/\n/);
    expect(status.nextElementSibling).toBe(why); // beside it
  });
});

describe('no user-visible string contains an internal reason code (X4)', () => {
  const FORBIDDEN = /no-op|no-target|ineligible/i;
  const PACKAGES = ['surface', 'domain-film', 'domain-crew', 'domain-aws', 'widget-timeline'];

  function* sources(dir: string): Generator<string> {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'dist' || name === 'assets') continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) yield* sources(p);
      else if (/\.(ts|tsx)$/.test(name) && !/\.(test|d)\.tsx?$/.test(name) && !/testkit/.test(name)) yield p;
    }
  }
  const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');
  const stringLiterals = (s: string) => [...s.matchAll(/(['"`])((?:\\.|(?!\1)[^\\])*)\1/g)].map((m) => m[2]!);
  // JSX text between tags is user-visible too
  const jsxText = (s: string) => [...s.matchAll(/>([^<>{}=]*[A-Za-z][^<>{}=]*)</g)].map((m) => m[1]!);

  it('scans every domain and surface source file: string literals and JSX text carry no internal words', () => {
    const hits: string[] = [];
    let files = 0;
    for (const pkg of PACKAGES) {
      for (const f of sources(join(repo, 'packages', pkg, 'src'))) {
        files++;
        const code = stripComments(readFileSync(f, 'utf8'));
        for (const t of [...stringLiterals(code), ...jsxText(code)]) if (FORBIDDEN.test(t)) hits.push(`${f.slice(repo.length + 1)}: ${t.slice(0, 80)}`);
      }
    }
    expect(files).toBeGreaterThan(40);
    expect(hits).toEqual([]);
  });
});
