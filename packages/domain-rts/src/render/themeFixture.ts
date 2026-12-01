import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTokens, type RtsTokens, type TokenGetter } from './tokens';

/**
 * Test helper (never imported by shipped code): the real theme variables, read from the surface stylesheet, so tests run on
 * the colours users see and the renderer source needs no colour literals.
 */
const CSS = join(import.meta.dirname, '../../../surface/src/surface.css');

export type ThemeName = 'skeleton-crew' | 'neutral';

export function themeVars(theme: ThemeName): Record<string, string> {
  const css = readFileSync(CSS, 'utf8');
  const start = css.indexOf(`.dc-surface[data-theme='${theme}']`);
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  const out: Record<string, string> = {};
  for (const m of css.slice(open + 1, close).matchAll(/(--dc-[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1] as string] = (m[2] as string).trim();
  return out;
}

export const themeGetter = (theme: ThemeName): TokenGetter => {
  const v = themeVars(theme);
  return (n) => v[n] ?? '';
};

export const themeTokens = (theme: ThemeName = 'skeleton-crew'): RtsTokens => readTokens(themeGetter(theme));
