import { describe, expect, it } from 'vitest';
import { computeHint } from '@directorcraft/surface';
import { DOMAINS } from './domains';

/** G-RTS-174 note: an armed hint for any command of any domain has exactly one full stop, and every prompt keeps its wording. */
describe('armed hint text, every domain', () => {
  it.each(DOMAINS.map((d) => d.id))('%s: no doubled punctuation, wording unchanged except a removed duplicate stop', async (id) => {
    const reg = (await DOMAINS.find((d) => d.id === id)!.load())();
    let checked = 0;
    for (const c of reg.capabilities ?? []) {
      const pick = c.arming?.pick ?? c.acceptedTargets?.[0];
      if (!pick) continue;
      const prompt = c.arming?.prompt;
      const text = computeHint({ selectionCount: 1, armed: { label: c.label, ...(prompt ? { prompt } : {}), pick }, placing: null, result: null }).text;
      const body = (prompt ?? `click a ${pick}`).replace(/\.+$/, '');
      expect(text, c.id).toBe(`${c.label}: ${body}. Esc to cancel.`);
      expect(text.slice(c.label.length + 1), c.id).not.toMatch(/[.?!,:;…]\s?[.?!,:;]/);
      checked++;
    }
    // Crew and AWS have no click-to-target commands, so their armed hint is only reachable through a panel; Film and the RTS rulesets have some.
    if (id !== 'crew' && id !== 'aws') expect(checked).toBeGreaterThan(0);
  });
});
