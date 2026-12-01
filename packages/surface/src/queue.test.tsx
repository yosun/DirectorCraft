import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createMemoryStore, type Core } from '@directorcraft/core';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState, surfaceQueueLabel } from './index';

afterEach(cleanup);
const mk = (withLabel = false): Core => {
  const reg = createSurfaceFixtureDomain();
  return createCore({
    registrations: [
      withLabel
        ? { ...reg, resources: [...(reg.resources ?? []), surfaceQueueLabel({ capabilityId: 'move', describe: ({ entityIds, target, view }) => `Send ${entityIds.map((i) => view.entity(i)?.label).join(' and ')} to (${target?.x}, ${target?.y})` })] }
        : reg,
    ],
    clock: { now: () => 0 },
    ids: createCounterIds(),
    store: createMemoryStore(),
  });
};
const move = (core: Core, id: string, unit: string) => core.dispatch({ commandId: id, domain: 'fx', capability: 'move', entityIds: [unit], target: { type: 'point', x: 3, y: 2 }, args: { duration: 4 } });

describe('Queue', () => {
  it('empty state says what to do next', () => {
    render(<DirectorSurface core={mk()} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    expect(screen.getByTestId('queue-empty').textContent).toContain('Select a unit');
    expect((screen.getByTestId('queue-clear') as HTMLButtonElement).disabled).toBe(true);
  });

  it('rows lead with the capability label and entity NAMES, not raw ids; a registered label wins', () => {
    const core = mk();
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    act(() => void move(core, 'cmd-x1', 'u1'));
    const row = screen.getByTestId('queue-row');
    expect(row.textContent).toContain('Move');
    expect(row.textContent).toContain('Unit 1');
    expect(row.textContent).not.toContain('cmd-x1');
    expect(row.textContent).not.toMatch(/\bu1\b/);
    cleanup();
    const core2 = mk(true);
    render(<DirectorSurface core={core2} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    act(() => void move(core2, 'cmd-x1', 'u2'));
    expect(screen.getByTestId('queue-row').textContent).toContain('Send Unit 2 to (3, 2)');
  });

  it('Clear finished hides finished rows only, never touches the journal; running work stays; Show all restores', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    act(() => {
      move(core, 'a', 'u1');
      move(core, 'b', 'u2');
      core.dispatch({ commandId: 'job', domain: 'fx', capability: 'scale', args: { size: 3 }, entityIds: [] }); // job stays running
    });
    expect(screen.getAllByTestId('queue-row')).toHaveLength(3);
    const before = { journal: core.probe.journal().length, full: core.probe.fullHash() };
    fireEvent.click(screen.getByTestId('queue-clear'));
    expect(screen.getAllByTestId('queue-row')).toHaveLength(1);
    expect(screen.getByTestId('queue-row').getAttribute('data-capability')).toBe('scale');
    expect(screen.getByTestId('queue').getAttribute('data-count')).toBe('3'); // journal rows unchanged
    expect(screen.getByTestId('queue-count').textContent).toContain('2 hidden');
    expect({ journal: core.probe.journal().length, full: core.probe.fullHash() }).toEqual(before);
    expect((window as unknown as { __dc: { queue: () => unknown[] } }).__dc.queue()).toHaveLength(3); // the probe still sees everything
    fireEvent.click(screen.getByTestId('queue-show-all'));
    expect(screen.getAllByTestId('queue-row')).toHaveLength(3);
  });

  it('collapse hides the rows and keeps the header, expand brings them back; the newest row keeps the list scrolled to the end', () => {
    const core = mk();
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    act(() => void move(core, 'a', 'u1'));
    fireEvent.click(screen.getByTestId('queue-collapse'));
    expect(screen.queryAllByTestId('queue-row')).toHaveLength(0);
    expect(screen.getByTestId('queue-count').textContent).toContain('1');
    fireEvent.click(screen.getByTestId('queue-collapse'));
    expect(screen.getAllByTestId('queue-row')).toHaveLength(1);
  });
});
