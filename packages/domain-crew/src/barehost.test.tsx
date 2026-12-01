// @vitest-environment jsdom
import { createCore, createCounterIds, createMemoryStore } from '@directorcraft/core';
import { DirectorSurface } from '@directorcraft/surface';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { registerCrew } from './index';

afterEach(cleanup);

/** Bare host: only public exports of core, surface and domain-crew. No timeline package, no app shell. */
describe('CrewCraft in a bare host (T-129)', () => {
  it('mounts through the surface public export with only the crew registration and runs the Local simulator flow', async () => {
    const core = createCore({ registrations: [registerCrew()], clock: { now: () => 1 }, ids: createCounterIds(), store: createMemoryStore() });
    render(<DirectorSurface core={core} theme="neutral" />);
    expect(screen.getByTestId('surface')).toBeTruthy();
    expect(screen.getByTestId('crew-map')).toBeTruthy();
    expect(screen.queryByTestId('widget-timeline')).toBeNull();
    expect(screen.queryByTestId('widget-toolbar')?.children.length ?? 0).toBe(0);

    const T = { type: 'work-objective', id: 'report-objective' };
    const send = (capability: string, extra: Record<string, unknown> = {}) =>
      act(() => void core.dispatch({ commandId: core.newCommandId(), domain: 'crew', capability, entityIds: [], ...extra } as never));
    send('supply-documents');
    send('assign-documents', { entityIds: ['W1', 'W2', 'W3'], target: T });
    const rows = screen.getAllByTestId('crew-queue-row');
    expect(rows.map((r) => `${r.dataset.worker}/${r.dataset.doc}`)).toEqual(['W1/D1', 'W2/D2', 'W3/D3']);
    expect(screen.getByTestId('crew-queue').dataset.jobCount).toBe('0');

    await act(async () => {
      screen.getByTestId('crew-run-queue').click();
      await core.settled();
    });
    expect(screen.getByTestId('crew-queue').dataset.jobCount).toBe('3');
    const report = screen.getByTestId('crew-report-panel').textContent ?? '';
    expect(report).toContain('W1 / D1');
    expect(report).toContain('LANTERN-ORCHID-4471');
    expect(screen.getByTestId('crew-live-status').textContent).toBe('Live Kiro: not verified');
    const probe = (window as unknown as { __dc: { crewReport: () => { markdown: string } } }).__dc;
    expect(probe.crewReport().markdown).toContain('GLACIER-FERN-3315');
    expect(within(screen.getByTestId('crew-map')).getAllByTestId(/^entity-/).length).toBe(5);
  });
});
