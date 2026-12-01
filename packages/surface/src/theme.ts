import { useEffect, useState } from 'react';
import { THEME_TOKENS, type ThemeId, type ThemeToken } from './contract';

/** Read one theme CSS variable as seen by `el` (renderers must never hard-code theme colours). */
export function readThemeToken(el: Element, token: ThemeToken): string {
  return getComputedStyle(el).getPropertyValue(token).trim();
}

/** All tokens for the current theme; recomputes when `themeId` changes. Attach `ref` to any element inside the surface. */
export function useThemeTokens(el: Element | null, themeId: ThemeId): Record<ThemeToken, string> {
  const [tokens, setTokens] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!el) return;
    setTokens(Object.fromEntries(THEME_TOKENS.map((t) => [t, readThemeToken(el, t)])));
  }, [el, themeId]);
  return tokens as Record<ThemeToken, string>;
}
