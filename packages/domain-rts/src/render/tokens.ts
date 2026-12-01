import { mix, parseColor, rotateHue, toCss, toHsl, type RGB } from './color';

/**
 * Theme tokens the RTS renderer and panels use. Everything comes from CSS custom properties (surface THEME_TOKENS plus the
 * four team colours `--dc-team-0..3` asked for in G-RTS-68). While the theme has no team colours, they are derived from
 * `--dc-accent` by rotating its hue, so the four teams stay distinct in either theme.
 */
export interface RtsTokens {
  readonly bg: RGB;
  readonly worldBg: RGB;
  readonly grid: RGB;
  readonly ground: RGB;
  readonly panel: RGB;
  readonly panelEdge: RGB;
  readonly text: RGB;
  readonly textDim: RGB;
  readonly accent: RGB;
  readonly select: RGB;
  readonly target: RGB;
  readonly ok: RGB;
  readonly bad: RGB;
  readonly warn: RGB;
  readonly unit: RGB;
  readonly unitEdge: RGB;
  /** One colour per player slot 0..3. */
  readonly team: readonly [RGB, RGB, RGB, RGB];
}

/** Reads one CSS custom property; returns '' when it is not set. */
export type TokenGetter = (name: string) => string;

const NEUTRAL_GREY: RGB = [128, 128, 128];
const TEAM_HUES = [0, 100, 200, 290] as const;

export function readTokens(get: TokenGetter): RtsTokens {
  const c = (name: string, fb: RGB = NEUTRAL_GREY): RGB => {
    const v = get(name);
    return v ? parseColor(v, fb) : fb;
  };
  const accent = c('--dc-accent');
  const team = TEAM_HUES.map((deg, i) => {
    const v = get(`--dc-team-${i}`);
    if (v) return parseColor(v, accent);
    const [, s] = toHsl(accent);
    return rotateHue(accent, deg, { sat: Math.max(0.55, s), light: 0.5 });
  }) as unknown as RtsTokens['team'];
  const bg = c('--dc-bg');
  return {
    bg,
    worldBg: c('--dc-world-bg', bg),
    grid: c('--dc-world-grid'),
    ground: c('--dc-world-ground'),
    panel: c('--dc-panel'),
    panelEdge: c('--dc-panel-edge'),
    text: c('--dc-text'),
    textDim: c('--dc-text-dim'),
    accent,
    select: c('--dc-select'),
    target: c('--dc-target'),
    ok: c('--dc-ok'),
    bad: c('--dc-bad'),
    warn: c('--dc-warn'),
    unit: c('--dc-unit'),
    unitEdge: c('--dc-unit-edge'),
    team,
  };
}

/** Reads the tokens as `element` sees them (browser). */
export const readTokensFrom = (element: Element): RtsTokens => {
  const cs = getComputedStyle(element);
  return readTokens((n) => cs.getPropertyValue(n).trim());
};

/** Stable text of the tokens, to know when a cached sprite or terrain chunk is stale. */
export const tokensKey = (t: RtsTokens): string =>
  [t.bg, t.ground, t.grid, t.unit, t.accent, t.select, ...t.team].map((c) => toCss(c)).join('');

export const teamColour = (t: RtsTokens, player: number): RGB => t.team[((player % 4) + 4) % 4] as RGB;

/** Colour used for an entity owner relative to the local player: own, ally, enemy, neutral. */
export type Relation = 'own' | 'ally' | 'enemy' | 'neutral';
export const relationColour = (t: RtsTokens, r: Relation): RGB => (r === 'own' ? t.select : r === 'ally' ? mix(t.select, t.accent, 0.5) : r === 'enemy' ? t.bad : t.warn);
