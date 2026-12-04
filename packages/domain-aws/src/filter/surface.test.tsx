// @vitest-environment jsdom
/**
 * The panels inside the real DirectorSurface with the real AWS registration (stub renderer, so this does not depend on the map renderer):
 * the search box lands in the toolbar, the filter bar in the side column, and search selects through the surface's own selection.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createCore, createCounterIds, createMemoryStore, type Core } from '@directorcraft/core';
import { DirectorSurface, createSurfaceViewState, surfaceRenderer } from '@directorcraft/surface';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerAws } from '../index';
import { filterStore, pinStore } from './stores';

const Stub = () => <div data-testid="stub-map" />;
const stubRenderer = surfaceRenderer({ id: 'stub', component: Stub, contract: { hitTest: () => null, entitiesIn: () => [], pick: () => null } as never });

function mk(): Core {
  const reg = registerAws();
  return createCore({ registrations: [{ ...reg, renderers: [stubRenderer] }], clock: { now: () => 0 }, ids: createCounterIds(), store: createMemoryStore() });
}

beforeEach(() => {
  localStorage.clear();
  filterStore.reload();
  pinStore.reload();
});
afterEach(() => {
  cleanup();
  filterStore.clear();
  pinStore.clear();
});

describe('filter panels in the AWSCraft surface', () => {
  it('mounts the search box in the toolbar and the filter bar in the side column', () => {
    render(<DirectorSurface core={mk()} theme="neutral" />);
    expect(within(screen.getByTestId('toolbar')).getByRole('combobox', { name: /search resources/i })).toBeTruthy();
    expect(within(screen.getByTestId('panel-aws-filters')).getByTestId('aws-filter-bar')).toBeTruthy();
  });

  it('finds a seeded resource by name and selects it through the surface', () => {
    const vs = createSurfaceViewState('aws');
    render(<DirectorSurface core={mk()} theme="neutral" viewState={vs} />);
    const box = screen.getByRole('combobox', { name: /search resources/i });
    fireEvent.change(box, { target: { value: 'ec2' } });
    const first = screen.getAllByRole('option')[0]!;
    expect(first.textContent).toMatch(/EC2/i);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(vs.get().selection).toEqual([first.getAttribute('data-entity')]);
    expect(screen.getByTestId('aws-search-status').textContent).toContain('Map is not showing');
  });

  it('pins the surface selection with P, and a filter ghost count appears for the seeded base', () => {
    const vs = createSurfaceViewState('aws');
    render(<DirectorSurface core={mk()} theme="neutral" viewState={vs} />);
    act(() => vs.set({ selection: ['ec2-1'] }));
    fireEvent.keyDown(screen.getByTestId('surface'), { key: 'p' });
    expect(pinStore.get().ids).toEqual(['ec2-1']);
    fireEvent.click(screen.getByTestId('aws-filter-toggle')); // the bar is collapsed by default
    fireEvent.click(screen.getByRole('button', { name: 'Public exposure' }));
    // The seeded base has no WorldProps yet, so "exposure:public" matches none of it; the pinned and selected unit stays at full strength.
    expect(screen.getByTestId('aws-ghost-chip').textContent).toMatch(/^\d+ ghosted by filter$/);
    expect(Number(screen.getByTestId('aws-ghost-chip').textContent!.split(' ')[0])).toBeGreaterThan(0);
  });
});
