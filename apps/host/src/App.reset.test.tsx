import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createCore, createStorageStore } from '@directorcraft/core';
import { createSurfaceFixtureDomain } from '@directorcraft/surface';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST_PREFS_KEY, viewKey } from './persist';

const dc = () => window.__dc as Record<string, (...a: unknown[]) => unknown>;
// App keeps module-level caches (one core per domain), so every test loads a fresh copy of it.
const freshApp = async () => (await import('./App')).App;
beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  window.history.replaceState({}, '', '/?fixture=1');
  localStorage.setItem(HOST_PREFS_KEY, JSON.stringify({ v: 1, domain: 'fx', theme: 'neutral' }));
});
afterEach(cleanup);

function seedJournal() {
  const core = createCore({ registrations: [createSurfaceFixtureDomain()], clock: { now: () => 0 }, store: createStorageStore(localStorage, 'dc:journal:fx') });
  core.dispatch({ commandId: 'seed-1', domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 3, y: 2 } });
}

describe('host: selection and view restore (X7)', () => {
  it('restores the saved selection, playhead and open widgets; ids that no longer exist are dropped', async () => {
    localStorage.setItem(viewKey('fx'), JSON.stringify({ v: 1, selection: ['u2', 'ghost', 'constructor'], playhead: 2.5, openWidgets: ['fx-timeline'] }));
    const App = await freshApp();
    render(<App />);
    await waitFor(() => expect(window.__dc).toBeDefined());
    expect(dc().selection!()).toEqual(['u2']);
    expect(dc().playhead!()).toBe(2.5);
    expect(dc().widgets!()).toEqual(['fx-timeline']);
    await waitFor(() => expect(JSON.parse(localStorage.getItem(viewKey('fx'))!).selection).toEqual(['u2']));
  });

  it('a corrupt saved view is ignored: the page renders with an empty selection', async () => {
    localStorage.setItem(viewKey('fx'), '{not json');
    const App = await freshApp();
    render(<App />);
    await waitFor(() => expect(window.__dc).toBeDefined());
    expect(dc().selection!()).toEqual([]);
    expect(screen.getByTestId('surface')).toBeTruthy();
  });
});

describe('host: Reset = a new session (R-m)', () => {
  it('confirm clears the journal, groups and view for that domain only, and remounts a fresh core', async () => {
    seedJournal();
    localStorage.setItem('dc:groups:fx', JSON.stringify({ '1': ['u1'] }));
    localStorage.setItem('dc:journal:film', '[]');
    localStorage.setItem(viewKey('fx'), JSON.stringify({ v: 1, selection: ['u1'], playhead: 1, openWidgets: [] }));
    const App = await freshApp();
    render(<App />);
    await waitFor(() => expect(window.__dc).toBeDefined());
    expect(dc().positionOf!('u1')).toEqual({ x: 3, y: 2 });
    fireEvent.click(screen.getByTestId('reset-open'));
    expect(screen.getByTestId('reset-dialog')).toBeTruthy();
    fireEvent.click(screen.getByTestId('reset-cancel'));
    expect(localStorage.getItem('dc:journal:fx')).not.toBeNull(); // cancel changes nothing
    fireEvent.click(screen.getByTestId('reset-open'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('reset-confirm'));
    });
    await waitFor(() => expect(dc().positionOf!('u1')).toEqual({ x: 0, y: 0 }));
    expect(dc().selection!()).toEqual([]);
    expect(dc().groups!()).toEqual({});
    expect(localStorage.getItem('dc:journal:film')).toBe('[]'); // other domains untouched
    const j = localStorage.getItem('dc:journal:fx');
    expect(j === null || JSON.parse(j).events?.length === 0 || JSON.parse(j).length === 0).toBe(true);
    expect(JSON.parse(localStorage.getItem('dc:groups:fx') ?? '{}')).toEqual({});
  });
});
