import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from './App';
import { HOST_PREFS_KEY } from './persist';

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState({}, '', '/?fixture=1');
});
afterEach(cleanup);

describe('App persistence', () => {
  it('restores the saved domain and theme after a lazy load, and writes changes back', async () => {
    localStorage.setItem(HOST_PREFS_KEY, JSON.stringify({ v: 1, domain: 'fx', theme: 'neutral' }));
    render(<App />);
    expect(screen.getByTestId('host').dataset.domain).toBe('fx');
    expect(screen.getByTestId('host').dataset.themeId).toBe('neutral');
    await waitFor(() => expect(window.__dc).toBeDefined());
    expect(window.__dc!.domain).toBeTypeOf('function');
    expect(JSON.parse(localStorage.getItem(HOST_PREFS_KEY)!)).toEqual({ v: 1, domain: 'fx', theme: 'neutral' });
  });

  it('falls back to the first domain and default theme for unknown saved values', () => {
    localStorage.setItem(HOST_PREFS_KEY, JSON.stringify({ v: 1, domain: 'nope', theme: 'nope' }));
    render(<App />);
    expect(screen.getByTestId('host').dataset.domain).toBe('film');
    expect(screen.getByTestId('host').dataset.themeId).toBe('skeleton-crew');
  });
});
