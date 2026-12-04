import { LAYERS, type Layer } from '../world/contract';
import type { TerrainTokens } from './terrain';

export interface Tokens extends TerrainTokens {
  select: string;
  target: string;
  ok: string;
  bad: string;
  warn: string;
  accent: string;
  text: string;
  /** Overlay colour per layer: `--dc-aws-layer-<name>` when a theme defines it, else a surface token. */
  layers: Readonly<Record<Layer, string>>;
}

/** Layer -> [own token, surface token it falls back to, last-resort colour]. Every line names its tokens, so the colour guard accepts the fallback. */
const LAYER_COLOR: Readonly<Record<Layer, readonly [string, string, string]>> = {
  containment: ['--dc-aws-layer-containment', '--dc-text-dim', '#9aa5b1'],
  network: ['--dc-aws-layer-network', '--dc-ok', '#86efac'],
  membership: ['--dc-aws-layer-membership', '--dc-warn', '#ff9f43'],
  traffic: ['--dc-aws-layer-traffic', '--dc-accent', '#ffd166'],
  data: ['--dc-aws-layer-data', '--dc-select', '#7aa2ff'],
  invocation: ['--dc-aws-layer-invocation', '--dc-target', '#c9a8ff'],
  security: ['--dc-aws-layer-security', '--dc-bad', '#ff7a90'],
};

/** Theme comes only from CSS variables (INV-015). Fallbacks are used only when a variable is absent. */
export function readTokens(el: Element): Tokens {
  const cs = getComputedStyle(el);
  const v = (n: string, fb: string) => cs.getPropertyValue(n).trim() || fb;
  return {
    bg: v('--dc-world-bg', '#14283a'),
    ground: v('--dc-world-ground', '#3a5434'),
    grid: v('--dc-world-grid', '#2a3a2a'),
    select: v('--dc-select', '#7CFC00'),
    target: v('--dc-target', '#ff5a36'),
    ok: v('--dc-ok', '#3ddc84'),
    bad: v('--dc-bad', '#ff4d4d'),
    warn: v('--dc-warn', '#ffb020'),
    accent: v('--dc-accent', '#ffd166'),
    text: v('--dc-text', '#f2efe6'),
    layers: Object.fromEntries(LAYERS.map((l) => [l, v(LAYER_COLOR[l][0], v(LAYER_COLOR[l][1], LAYER_COLOR[l][2]))])) as Record<Layer, string>,
  };
}

export const tokenColor = (t: Tokens, name: string): string => ({ '--dc-ok': t.ok, '--dc-accent': t.accent, '--dc-bad': t.bad, '--dc-target': t.target } as Record<string, string>)[name] ?? t.accent;
