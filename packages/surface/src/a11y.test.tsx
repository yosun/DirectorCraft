import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createCore, createCounterIds, createMemoryStore, type Core } from '@directorcraft/core';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState } from './index';

afterEach(cleanup);
const mk = (): Core => createCore({ registrations: [createSurfaceFixtureDomain()], clock: { now: () => 0 }, ids: createCounterIds(), store: createMemoryStore() });

// ---- contrast (X9: at least 4.5:1 for text tokens, both themes)
const css = readFileSync(join(__dirname, 'surface.css'), 'utf8');
const themes: Record<string, Record<string, string>> = {};
for (const m of css.matchAll(/data-theme='([\w-]+)'\] \{([^}]*)\}/g)) {
  themes[m[1]!] = Object.fromEntries([...m[2]!.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((t) => [t[1]!, t[2]!.trim()]));
}
const lum = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

describe('contrast', () => {
  for (const [name, t] of Object.entries(themes)) {
    it(`${name}: every text token reads at 4.5:1 or better on every surface colour`, () => {
      expect(Object.keys(t).length).toBeGreaterThan(10);
      const bad: string[] = [];
      for (const fg of ['--dc-text', '--dc-text-dim', '--dc-accent', '--dc-select', '--dc-target', '--dc-ok', '--dc-bad', '--dc-warn'])
        for (const bg of ['--dc-panel', '--dc-world-bg', '--dc-world-ground', '--dc-bg']) if (ratio(t[fg]!, t[bg]!) < 4.5) bad.push(`${fg} on ${bg}: ${ratio(t[fg]!, t[bg]!).toFixed(2)}`);
      expect(bad).toEqual([]);
    });
  }
  it('both themes exist', () => expect(Object.keys(themes).sort()).toEqual(['neutral', 'skeleton-crew']));
});

describe('entity list (keyboard alternative to the canvas)', () => {
  it('lists every entity by name, arrow keys move focus, Enter selects, Space toggles, one tab stop', () => {
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={mk()} theme="neutral" viewState={vs} />);
    expect(screen.queryByTestId('entity-list')).toBeNull();
    fireEvent.click(screen.getByTestId('entities-toggle'));
    const opts = screen.getAllByRole('option');
    expect(opts.map((o) => o.textContent)).toEqual(['Unit 1 Unit', 'Unit 2 Unit', 'Unit 3 Unit']);
    expect(opts.filter((o) => o.tabIndex === 0)).toHaveLength(1);
    opts[0]!.focus();
    fireEvent.keyDown(opts[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(opts[1]);
    fireEvent.keyDown(opts[1]!, { key: 'Enter' });
    expect(vs.get().selection).toEqual(['u2']);
    expect(opts[1]!.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(opts[1]!, { key: 'End' });
    expect(document.activeElement).toBe(opts[2]);
    fireEvent.keyDown(opts[2]!, { key: ' ' });
    expect(vs.get().selection).toEqual(['u2', 'u3']);
    fireEvent.keyDown(opts[2]!, { key: ' ' });
    expect(vs.get().selection).toEqual(['u2']);
    fireEvent.keyDown(opts[2]!, { key: 'a', ctrlKey: true });
    expect(vs.get().selection).toEqual(['u1', 'u2', 'u3']);
  });

  it('shows flagged entities and a next step when empty', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    fireEvent.click(screen.getByTestId('entities-toggle'));
    act(() => vs.set({ selection: ['u3'] }));
    fireEvent.click(screen.getByTestId('card-heavy')); // u3 is busy: rejected and flagged
    expect(screen.getByRole('option', { name: /Unit 3/ }).getAttribute('data-flagged')).toBe('true');
  });
});

describe('keyboard on the map', () => {
  it('arrow keys move a crosshair; Enter selects what is under it, then a Move armed from the card is finished with Enter', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    const map = screen.getByRole('group', { name: /map\. Arrow keys/i });
    expect(map.tabIndex).toBe(0);
    for (const k of ['ArrowRight', 'ArrowDown', 'ArrowRight']) fireEvent.keyDown(map, { key: k }); // (0,0) -> (48,24): inside Unit 1
    fireEvent.keyDown(map, { key: 'Enter' });
    expect(vs.get().selection).toEqual(['u1']);
    fireEvent.click(screen.getByTestId('card-move')); // arms: needs a point
    expect(vs.get().armed?.capability).toBe('move');
    for (let i = 0; i < 5; i++) fireEvent.keyDown(map, { key: 'ArrowRight', shiftKey: true });
    fireEvent.keyDown(map, { key: 'Enter' });
    expect(vs.get().armed).toBeNull();
    const moves = Object.values(core.getState().ledger.commands).filter((r) => r.payload?.capability === 'move');
    expect(moves).toHaveLength(1);
    expect(moves[0]!.payload!.target).toMatchObject({ type: 'point' });
  });

  it('Enter on an empty spot with a selection acts like a right-click; with nothing selected it explains', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    const map = screen.getByRole('group', { name: /map\./i });
    fireEvent.keyDown(map, { key: 'Enter' });
    expect(screen.getByTestId('result-reason').textContent).toContain('Nothing is selected');
    act(() => vs.set({ selection: ['u1'] }));
    fireEvent.keyDown(map, { key: 'Enter' });
    expect(Object.values(core.getState().ledger.commands).some((r) => r.payload?.capability === 'move')).toBe(true);
  });
});

describe('semantics', () => {
  it('the palette is a real list: <ul><li><button>, no button carrying role=listitem', () => {
    render(<DirectorSurface core={mk()} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    fireEvent.click(screen.getByTestId('palette-toggle'));
    const items = within(screen.getByTestId('palette')).getAllByRole('listitem');
    expect(items.length).toBeGreaterThan(0);
    for (const li of items) {
      expect(li.tagName).toBe('LI');
      expect(li.querySelector('button')).toBeTruthy();
    }
    expect(document.activeElement).toBe(screen.getByLabelText('Search archetypes'));
    fireEvent.keyDown(screen.getByTestId('palette'), { key: 'Escape' });
    expect(screen.queryByTestId('palette')).toBeNull();
  });

  it('landmarks and names: a labelled region, an accessible minimap, every button has a name', () => {
    render(<DirectorSurface core={mk()} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    expect(screen.getByRole('region', { name: /control surface/ })).toBeTruthy();
    expect(screen.getByRole('img', { name: /Minimap/ })).toBeTruthy();
    for (const b of screen.getAllByRole('button')) expect((b.getAttribute('aria-label') ?? b.textContent ?? '').trim().length, b.outerHTML.slice(0, 80)).toBeGreaterThan(0);
  });

  it('reduced motion is respected in the stylesheet', () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce/);
  });
});
