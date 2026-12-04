import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type Core, type DomainRegistration } from '@directorcraft/core';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorSurface, TEAM_MARKS, THEME_TOKENS, createSurfaceFixtureDomain, createSurfaceViewState, type SurfaceOptions } from './index';
import { createRtsTestDomain, type RtsTState } from './testing/rtsDomain';

afterEach(cleanup);
const mk = (reg: DomainRegistration): Core => createCore({ registrations: [reg], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore() });

// ---- fog (G-RTS-61): the domain says what the player can see; the surface asks it
const fog: SurfaceOptions = { visibleTo: (e, view) => !view.domainState<RtsTState>('rts-t').hidden.includes(e.id) };
const setup = (sel: string[] = []) => {
  const core = mk(createRtsTestDomain({ options: fog }));
  const vs = createSurfaceViewState('rts-t');
  vs.set({ selection: sel, entitiesOpen: true });
  vs.setHelp(false);
  render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
  const hide = (...ids: string[]) => act(() => void core.dispatch({ commandId: `h${ids.join('')}${Math.random()}`, domain: 'rts-t', capability: 'set-hidden', entityIds: [], args: { ids } }));
  return { core, vs, hide };
};
const listed = () => [...document.querySelectorAll('li.dc-entity')].map((e) => e.getAttribute('data-entity-id'));

describe('G-RTS-61 fog-aware lists and selection', () => {
  it('the entity list shows only what the domain says is visible, and follows the fog as it changes', () => {
    const { hide } = setup();
    expect(listed()).toContain('f3');
    hide('f3', 'h1');
    expect(listed()).not.toContain('f3');
    expect(listed()).not.toContain('h1');
    expect(screen.getByTestId('entities-toggle').textContent).toBe('Entities (4)');
    hide();
    expect(listed()).toContain('f3');
  });
  it('a hidden entity cannot be selected by the list, a saved group, a typed phrase or the select-kind gesture', () => {
    const { vs, hide } = setup();
    hide('f2');
    act(() => vs.setGroup(1, ['f1', 'f2']));
    fireEvent.keyDown(screen.getByTestId('surface'), { key: '1', code: 'Digit1' });
    expect(vs.get().selection).toEqual(['f1']);
    fireEvent.change(screen.getByTestId('shortcuts-input'), { target: { value: 'group 1' } });
    fireEvent.submit(screen.getByTestId('shortcuts-input').closest('form')!);
    expect(vs.get().selection).toEqual(['f1']);
    const vp = screen.getByTestId('viewport');
    fireEvent.pointerDown(vp, { clientX: 100, clientY: 20, button: 0, ctrlKey: true });
    fireEvent.pointerUp(vp, { clientX: 100, clientY: 20, button: 0, ctrlKey: true });
    expect(vs.get().selection).toEqual(['f1', 'f3']);
  });
  it('a domain without visibleTo lists and selects everything, as before', () => {
    const core = mk(createSurfaceFixtureDomain());
    const vs = createSurfaceViewState('fx');
    vs.set({ entitiesOpen: true });
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    expect(listed()).toEqual(['u1', 'u2', 'u3']);
  });
});

// ---- RTS theme tokens (G-RTS-68)
const css = readFileSync(join(__dirname, 'surface.css'), 'utf8');
const themes: Record<string, Record<string, string>> = {};
for (const m of css.matchAll(/data-theme='([\w-]+)'\] \{([^}]*)\}/g)) themes[m[1]!] = Object.fromEntries([...m[2]!.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((t) => [t[1]!, t[2]!.trim()]));
const lin = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const lum = (hex: string) => {
  const [r, g, b] = rgb(hex).map(lin);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
const lab = (c: number[]) => {
  const [r, g, b] = c.map(lin);
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const [x, y, z] = [f((0.4124 * r! + 0.3576 * g! + 0.1805 * b!) / 0.95047), f(0.2126 * r! + 0.7152 * g! + 0.0722 * b!), f((0.0193 * r! + 0.1192 * g! + 0.9505 * b!) / 1.08883)];
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};
// Machado et al. 2009, severity 1: how a colour reads with no red, no green or no blue cones.
const CVD: Record<string, number[][]> = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};
const seen = (hex: string, m: number[][]) => {
  const l = rgb(hex).map(lin);
  return m.map((row) => {
    const v = Math.min(1, Math.max(0, row[0]! * l[0]! + row[1]! * l[1]! + row[2]! * l[2]!));
    return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  });
};
const teams = (t: Record<string, string>) => [1, 2, 3, 4, 5, 6, 7, 8].map((n) => t[`--dc-team-${n}`]!);

describe('G-RTS-68 RTS theme tokens', () => {
  it('every token the renderers may read is defined in both presets', () => {
    for (const [name, t] of Object.entries(themes)) {
      const missing = THEME_TOKENS.filter((tok) => !t[tok]);
      expect(missing, `${name} is missing ${missing.join(', ')}`).toEqual([]);
    }
  });
  it('colours are plain hex values a canvas can read, and no token is empty', () => {
    for (const t of Object.values(themes)) for (const tok of THEME_TOKENS.filter((x) => /team|hp-|fog|shroud|explored|res-|sel-ring|minimap-bg/.test(x))) expect(t[tok]).toMatch(/^#[0-9a-f]{6}$/i);
  });
  it('text-capable RTS colours (teams, health, resources, selection ring) read at 4.5:1 on every surface colour, both themes', () => {
    const bad: string[] = [];
    for (const [name, t] of Object.entries(themes)) {
      for (const tok of THEME_TOKENS.filter((x) => /^--dc-(team-|hp-|res-|sel-ring)/.test(x))) {
        for (const bg of ['--dc-panel', '--dc-world-bg', '--dc-world-ground', '--dc-bg']) if (ratio(t[tok]!, t[bg]!) < 4.5) bad.push(`${name} ${tok} on ${bg}: ${ratio(t[tok]!, t[bg]!).toFixed(2)}`);
      }
    }
    expect(bad).toEqual([]);
  });
  it('the eight team colours stay apart for normal vision and for red-, green- and blue-blind players (CIE Lab distance of at least 20)', () => {
    for (const [name, t] of Object.entries(themes)) {
      const cols = teams(t);
      expect(new Set(cols).size).toBe(8);
      for (const [kind, m] of Object.entries(CVD)) {
        const labs = cols.map((c) => lab(seen(c, m)));
        let min = Infinity;
        for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) min = Math.min(min, Math.hypot(...labs[i]!.map((v, k) => v - labs[j]![k]!)));
        expect(min, `${name} ${kind}`).toBeGreaterThanOrEqual(20);
      }
    }
  });
  it('every team has its own shape mark', () => {
    expect(new Set(TEAM_MARKS).size).toBe(8);
  });
  it('fog, shroud and explored are three different shades, and the health ramp has three steps', () => {
    for (const t of Object.values(themes)) {
      expect(new Set([t['--dc-fog'], t['--dc-shroud'], t['--dc-explored']]).size).toBe(3);
      expect(new Set([t['--dc-hp-ok'], t['--dc-hp-warn'], t['--dc-hp-bad']]).size).toBe(3);
    }
  });
  it('the minimap uses its token in an RTS HUD', () => {
    expect(readFileSync(join(__dirname, 'realtime.css'), 'utf8')).toContain('var(--dc-minimap-bg)');
  });
});
