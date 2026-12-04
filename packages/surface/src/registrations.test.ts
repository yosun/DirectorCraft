// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

// The headless entry must not load React at all: if anything behind it imports react at runtime, this factory throws and the import fails.
vi.mock('react', () => {
  throw new Error('react was loaded by the headless surface entry');
});
vi.mock('react-dom', () => {
  throw new Error('react-dom was loaded by the headless surface entry');
});
vi.mock('react/jsx-runtime', () => {
  throw new Error('react/jsx-runtime was loaded by the headless surface entry');
});

describe('@directorcraft/surface/registrations (headless entry)', () => {
  it('loads in plain Node with no DOM and no React, and builds every kind of registration', async () => {
    expect(typeof document).toBe('undefined');
    const r = await import('./registrations');
    const C = () => null;
    expect(r.surfacePanel({ id: 'p', title: 'P', slot: 'side', component: C })).toMatchObject({ id: 'panel:p', kind: r.RESOURCE_KIND.panel });
    expect(r.surfaceProbe({ name: 'x', fn: () => 1 })).toMatchObject({ id: 'probe:x', kind: r.RESOURCE_KIND.probe });
    expect(r.surfaceHelp({ intro: 'hi' } as never)).toMatchObject({ id: 'help:main', kind: r.RESOURCE_KIND.help });
    expect(r.surfaceInspector({} as never)).toMatchObject({ id: 'inspector:main', kind: r.RESOURCE_KIND.inspector });
    expect(r.surfaceOptions({})).toMatchObject({ id: 'options:main', kind: r.RESOURCE_KIND.options });
    expect(r.surfaceOverlay({ id: 'o', title: 'O', component: C } as never)).toMatchObject({ id: 'overlay:o', kind: r.RESOURCE_KIND.overlay });
    expect(r.surfaceShortcut({ id: 's', examples: [], parse: () => null })).toMatchObject({ id: 'shortcut:s', kind: r.RESOURCE_KIND.shortcut });
    expect(r.surfaceRenderer({ id: 'v', component: C, contract: {} as never })).toMatchObject({ id: 'v' });
    expect(r.surfaceWidget({ id: 'w', title: 'W', slot: 'timeline', component: C })).toMatchObject({ id: 'w', slot: 'timeline' });
    expect(r.surfaceArgs({ capabilityId: 'c' } as never)).toMatchObject({ id: 'args:c' });
    expect(r.surfaceQueueLabel({ capabilityId: 'c' } as never)).toMatchObject({ id: 'queue-label:c' });
  });

  it('exposes the same builders as the main entry (source check, so React is never imported here)', async () => {
    const { readFileSync } = await import('node:fs');
    const main = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    const headless = readFileSync(new URL('./registrations.ts', import.meta.url), 'utf8');
    expect(main).toMatch(/export \* from '\.\/contract'/); // the builders live in contract.ts, which both entries re-export
    expect(headless).toMatch(/from '\.\/contract'/);
  });
});
