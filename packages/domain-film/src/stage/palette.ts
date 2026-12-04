/** Stage colours come from the theme CSS variables only (plan X8). Fallbacks apply when a token is missing. */
export interface StagePalette {
  readonly studio: string;
  readonly deck: string;
  readonly keyLight: string;
  readonly fillLight: string;
  readonly tape: string;
  readonly bg: string;
  readonly ground: string;
  readonly grid: string;
  readonly select: string;
  readonly target: string;
  readonly accent: string;
  readonly mark: string;
  readonly text: string;
  readonly panel: string;
  readonly edge: string;
}

const TOKENS: Record<keyof StagePalette, [string, string]> = {
  studio: ['--dc-film-studio', '#263137'],
  deck: ['--dc-film-deck', '#a58b71'],
  keyLight: ['--dc-film-key', '#ffd9a0'],
  fillLight: ['--dc-film-fill', '#aec8cf'],
  tape: ['--dc-film-tape', '#f6dea7'],
  bg: ['--dc-world-bg', '#1b1d22'],
  ground: ['--dc-world-ground', '#2b2f36'],
  grid: ['--dc-world-grid', '#3d434d'],
  select: ['--dc-select', '#5fe08a'],
  target: ['--dc-target', '#ffd24a'],
  accent: ['--dc-accent', '#6aa8ff'],
  mark: ['--dc-text-dim', '#b9c0cc'],
  text: ['--dc-text', '#e8eaed'],
  panel: ['--dc-panel', '#262a31'],
  edge: ['--dc-panel-edge', '#4a505b'],
};

export function readPalette(el: Element | null): StagePalette {
  const cs = el ? getComputedStyle(el) : null;
  const out = {} as Record<keyof StagePalette, string>;
  for (const k of Object.keys(TOKENS) as (keyof StagePalette)[]) {
    const [token, fallback] = TOKENS[k];
    out[k] = cs?.getPropertyValue(token).trim() || fallback;
  }
  return out;
}
