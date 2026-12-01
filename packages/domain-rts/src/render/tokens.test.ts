import { describe, expect, it } from 'vitest';
import { contrast, parseColor, toCss, type RGB } from './color';
import { readTokens } from './tokens';
import { themeGetter, themeTokens, type ThemeName } from './themeFixture';

const THEMES: ThemeName[] = ['skeleton-crew', 'neutral'];
const dist = (a: RGB, b: RGB): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('theme tokens', () => {
  it('reads every token from the theme CSS variables', () => {
    for (const t of THEMES) {
      const tk = themeTokens(t);
      expect(toCss(tk.accent)).toBe(themeGetter(t)('--dc-accent').toLowerCase());
      expect(toCss(tk.bg)).toBe(themeGetter(t)('--dc-bg').toLowerCase());
    }
  });

  it('derives four team colours that differ from each other and from the ground, in both themes', () => {
    for (const t of THEMES) {
      const tk = themeTokens(t);
      for (let i = 0; i < 4; i++) {
        expect(dist(tk.team[i] as RGB, tk.ground)).toBeGreaterThan(60);
        for (let j = i + 1; j < 4; j++) expect(dist(tk.team[i] as RGB, tk.team[j] as RGB)).toBeGreaterThan(70);
      }
    }
  });

  it('uses --dc-team-N when the theme provides it', () => {
    const tk = readTokens((n) => (n === '--dc-team-2' ? '#102030' : n === '--dc-accent' ? '#c9a24a' : ''));
    expect(toCss(tk.team[2])).toBe('#102030');
  });

  it('falls back to grey, not to a crash, on a missing or odd value', () => {
    expect(parseColor('banana')).toEqual([128, 128, 128]);
    expect(parseColor('rgb(10, 20, 30)')).toEqual([10, 20, 30]);
    expect(parseColor('#abc')).toEqual([170, 187, 204]);
    expect(readTokens(() => '').text).toEqual([128, 128, 128]);
  });

  it('keeps the colours the map and bars draw readable against the ground: 3:1 for ring and bar colours, 4.5:1 for text', () => {
    for (const t of THEMES) {
      const tk = themeTokens(t);
      expect(contrast(tk.text, tk.panel)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tk.textDim, tk.panel)).toBeGreaterThanOrEqual(4.5);
      for (const c of [tk.select, tk.bad, tk.ok, tk.warn]) expect(contrast(c, tk.ground)).toBeGreaterThanOrEqual(3);
    }
  });
});
