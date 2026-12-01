import { createFakeIdbFactory } from '@directorcraft/core';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST_PREFS_KEY } from './persist';

vi.setConfig({ testTimeout: 60_000 });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dc = (): any => window.__dc;
const freshApp = async () => (await import('./App')).App;
const prefs = (domain: string) => localStorage.setItem(HOST_PREFS_KEY, JSON.stringify({ v: 1, domain, theme: 'neutral' }));
const started = async () => {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Start skirmish' })).toBeTruthy(), { timeout: 20_000 });
  fireEvent.click(screen.getByRole('button', { name: 'Start skirmish' }));
  await waitFor(() => expect(dc().rts().status).toBe('running'));
};

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem('dc:help-seen', '1'); // a first visit opens the help, which holds the game clock (F-10); these tests are about a game that runs
  window.history.replaceState({}, '', '/');
  Object.defineProperty(window.navigator, 'serviceWorker', { value: undefined, configurable: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('host: the two RTS domains in the switcher', () => {
  it('lists five domains, RealmCraft and OutpostCraft switch like the others and keep separate games', async () => {
    vi.stubGlobal('indexedDB', createFakeIdbFactory());
    prefs('rts-fantasy');
    const App = await freshApp();
    render(<App />);
    expect(['FilmCraft', 'CrewCraft', 'AWSCraft', 'RealmCraft', 'OutpostCraft'].every((n) => !!screen.getByRole('button', { name: n }))).toBe(true);
    await started();
    expect(dc().domain()).toBe('rts-fantasy');
    expect(dc().rts().ruleset).toBe('rts-fantasy');
    fireEvent.click(screen.getByTestId('switch-rts-scifi'));
    await waitFor(() => expect(screen.getByTestId('host').dataset.domain).toBe('rts-scifi'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start skirmish' })).toBeTruthy(), { timeout: 20_000 });
    expect(dc().rts().ruleset).toBe('rts-scifi');
    expect(dc().rts().status).toBe('idle'); // its own journal: no game yet
  });

  it('the RTS probe is read-only state and the surface calls the reset "New skirmish"', async () => {
    vi.stubGlobal('indexedDB', createFakeIdbFactory());
    prefs('rts-scifi');
    const App = await freshApp();
    render(<App />);
    await started();
    expect(screen.getByTestId('reset-open').textContent).toBe('New skirmish');
    const p = dc().rts();
    expect(p).toMatchObject({ ruleset: 'rts-scifi', status: 'running' });
    expect(p.players).toHaveLength(2);
    expect(typeof p.hash).toBe('string');
    expect(Object.keys(window.__dc!).filter((k) => /dispatch|select$|set|place|drive/i.test(k) && typeof (window.__dc as Record<string, unknown>)[k] === 'function' && k !== 'selection' && k !== 'placement')).toEqual([]);
  });

  it('reload: the game continues from the journal in IndexedDB, same units, no divergence', async () => {
    const idb = createFakeIdbFactory();
    vi.stubGlobal('indexedDB', idb);
    prefs('rts-fantasy');
    let App = await freshApp();
    let view = render(<App />);
    await started();
    await act(async () => void (await new Promise((r) => setTimeout(r, 2500)))); // past the first syncs
    const before = dc().rts();
    expect(before.tick).toBeGreaterThan(5);
    view.unmount();
    vi.resetModules(); // a new page
    App = await freshApp();
    view = render(<App />);
    await waitFor(() => expect(window.__dc && dc().rts && dc().rts().status === 'running').toBe(true), { timeout: 20_000 });
    const after = dc().rts();
    expect(after.ruleset).toBe('rts-fantasy');
    expect(after.players[0].units).toBe(before.players[0].units);
    expect(after.tick).toBeLessThanOrEqual(before.tick + 30);
    expect(after.diverged).toBe(false);
    expect(localStorage.getItem('dc:journal:rts-fantasy')).toBeNull();
  });

  it('switching away and back leaves the game paused, not playing behind the other domain', async () => {
    vi.stubGlobal('indexedDB', createFakeIdbFactory());
    prefs('rts-fantasy');
    const App = await freshApp();
    render(<App />);
    await started();
    await act(async () => void (await new Promise((r) => setTimeout(r, 1500))));
    fireEvent.click(screen.getByTestId('switch-crew'));
    await waitFor(() => expect(dc().domain()).toBe('crew'), { timeout: 20_000 });
    await act(async () => void (await new Promise((r) => setTimeout(r, 1200))));
    fireEvent.click(screen.getByTestId('switch-rts-fantasy'));
    await waitFor(() => expect(dc().domain?.()).toBe('rts-fantasy'));
    await waitFor(() => expect(dc().rts().paused).toBe(true));
    const t = dc().rts().tick;
    await act(async () => void (await new Promise((r) => setTimeout(r, 1200))));
    expect(dc().rts().tick).toBe(t);
  });
});

describe('host: storage notices and tools', () => {
  it('with no IndexedDB the game still opens (localStorage fallback) and the page says so once, in words', async () => {
    prefs('rts-fantasy');
    const App = await freshApp();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('host-notice')).toBeTruthy(), { timeout: 20_000 });
    expect(screen.getByTestId('host-notice').textContent).toMatch(/would not open its game storage/);
    fireEvent.click(screen.getByTestId('host-notice-dismiss'));
    expect(screen.queryByTestId('host-notice')).toBeNull();
    await started();
    await waitFor(() => expect(localStorage.getItem('dc:journal:rts-fantasy')).toBeTruthy());
  });

  it('Saved games and Art Studio appear for the RTS domains only', async () => {
    vi.stubGlobal('indexedDB', createFakeIdbFactory());
    prefs('rts-fantasy');
    const App = await freshApp();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('open-files')).toBeTruthy(), { timeout: 20_000 });
    expect(screen.getByTestId('open-art')).toBeTruthy();
    fireEvent.click(screen.getByTestId('open-art'));
    await waitFor(() => expect(screen.getByTestId('art-drawer')).toBeTruthy(), { timeout: 20_000 });
    fireEvent.keyDown(screen.getByTestId('art-drawer'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('art-drawer')).toBeNull());
    fireEvent.click(screen.getByTestId('switch-crew'));
    await waitFor(() => expect(screen.queryByTestId('open-files')).toBeNull());
  });

  it('the game menu asks for the Reset dialog through the surface resetRequest prop, not by clicking its button', async () => {
    vi.stubGlobal('indexedDB', createFakeIdbFactory());
    prefs('rts-fantasy');
    const App = await freshApp();
    render(<App />);
    await started();
    const click = vi.spyOn(HTMLElement.prototype, 'click');
    const { requestRts } = await import('./rts/registry');
    act(() => requestRts({ type: 'new-skirmish', domain: 'rts-fantasy' }));
    await waitFor(() => expect(screen.getByTestId('reset-dialog')).toBeTruthy());
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it('New skirmish confirms, offers the export, then empties the journal and shows the setup again', async () => {
    const idb = createFakeIdbFactory();
    vi.stubGlobal('indexedDB', idb);
    prefs('rts-fantasy');
    const App = await freshApp();
    render(<App />);
    await started();
    await act(async () => void (await new Promise((r) => setTimeout(r, 2200))));
    fireEvent.click(screen.getByTestId('reset-open'));
    expect(screen.getByTestId('reset-export')).toBeTruthy();
    fireEvent.click(screen.getByTestId('reset-cancel'));
    expect(dc().rts().status).toBe('running'); // cancel changes nothing
    fireEvent.click(screen.getByTestId('reset-open'));
    await act(async () => void fireEvent.click(screen.getByTestId('reset-confirm')));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start skirmish' })).toBeTruthy(), { timeout: 20_000 });
    expect(dc().rts().status).toBe('idle');
    // a new page finds nothing
    vi.resetModules();
    cleanup();
    const App2 = await freshApp();
    render(<App2 />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start skirmish' })).toBeTruthy(), { timeout: 20_000 });
  });
});
