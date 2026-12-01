/**
 * Portrait / inspector / palette art as inline SVG data URIs. ORIGINAL placeholder drawings (assets/LICENSE-NOTE.md).
 * `awsArt(key)` returns the {world, portrait, inspector} refs the surface resolves for archetype art (INV-016).
 */
import manifest from '../../assets/manifest.json';
import { shade } from './color';

export interface ArtEntry {
  readonly label: string;
  readonly badge: string;
  readonly resource: string;
  readonly parentService: string;
  readonly color: string;
  readonly art: string;
}
const KEYS = manifest.keys as unknown as Record<string, ArtEntry>;
export const ART_KEYS = Object.keys(KEYS);
export const artEntry = (key: string): ArtEntry | undefined => KEYS[key];

/** Official files dropped under assets/official/ win over placeholders (asset-swap path). Local files only, no CDN. */
const OFFICIAL: Record<string, string> = import.meta.glob('../../assets/official/*.svg', { eager: true, query: '?url', import: 'default' });
const officialFor = (key: string, slot: 'world' | 'inspector'): string | undefined => {
  const hit = Object.entries(OFFICIAL).find(([p]) => p.endsWith(`/${key}.${slot}.svg`));
  return hit?.[1];
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const uri = (svg: string) => `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;

function isoBlock(color: string, label: string, sub: string): string {
  const top = shade(color, 1.15);
  const l = shade(color, 0.8);
  const r = shade(color, 0.56);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" role="img" aria-label="${esc(label)} (placeholder art)">` +
    `<rect width="120" height="120" rx="8" fill="#101820"/>` +
    `<ellipse cx="60" cy="88" rx="40" ry="14" fill="#000" opacity=".35"/>` +
    `<polygon points="60,40 96,58 60,76 24,58" fill="${top}" stroke="#000" stroke-opacity=".5"/>` +
    `<polygon points="24,58 60,76 60,100 24,82" fill="${l}" stroke="#000" stroke-opacity=".5"/>` +
    `<polygon points="60,76 96,58 96,82 60,100" fill="${r}" stroke="#000" stroke-opacity=".5"/>` +
    `<text x="42" y="92" font-family="Verdana,sans-serif" font-weight="700" font-size="11" fill="#fff" transform="skewY(30) translate(0,-47)" text-anchor="middle">${esc(sub)}</text>` +
    `<text x="60" y="30" font-family="Verdana,sans-serif" font-weight="700" font-size="12" fill="#fff" text-anchor="middle">${esc(label)}</text>` +
    `<text x="60" y="114" font-family="Verdana,sans-serif" font-size="7" fill="#9fb3c8" text-anchor="middle">placeholder art</text>` +
    `</svg>`
  );
}

/** Flat service badge (stands in for the Architecture Icon), with the parent service when the resource shares a badge. */
function badge(e: ArtEntry): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" role="img" aria-label="${esc(e.parentService)} / ${esc(e.resource)} (placeholder icon)">` +
    `<rect width="120" height="120" rx="8" fill="#0f1720"/>` +
    `<rect x="26" y="10" width="68" height="68" rx="6" fill="${e.color}" stroke="#fff" stroke-opacity=".6"/>` +
    `<text x="60" y="52" font-family="Verdana,sans-serif" font-weight="700" font-size="${e.badge.length > 3 ? 14 : 20}" fill="#fff" text-anchor="middle">${esc(e.badge)}</text>` +
    `<text x="60" y="94" font-family="Verdana,sans-serif" font-weight="700" font-size="9" fill="#e2e8f0" text-anchor="middle">${esc(e.resource)}</text>` +
    `<text x="60" y="106" font-family="Verdana,sans-serif" font-size="8" fill="#9fb3c8" text-anchor="middle">${esc(e.parentService)}</text>` +
    `<text x="60" y="116" font-family="Verdana,sans-serif" font-size="6" fill="#64748b" text-anchor="middle">placeholder icon</text>` +
    `</svg>`
  );
}

/** Art refs for an archetype key (e.g. 'ec2', 's3-bucket'). Unknown key -> generic block. */
export function artRefs(key: string): { world: string; portrait: string; inspector: string } {
  const e = KEYS[key] ?? { label: key, badge: key.slice(0, 3).toUpperCase(), resource: key, parentService: 'AWS', color: '#64748b', art: 'generic' };
  const world = officialFor(key, 'world') ?? uri(isoBlock(e.color, e.label, e.badge));
  const inspector = officialFor(key, 'inspector') ?? uri(badge(e));
  return { world, portrait: uri(isoBlock(e.color, e.label, e.badge)), inspector };
}

/** Art refs for every archetype key; G1's registration reads this record (`src/art.ts`). */
export const awsArt: Readonly<Record<string, { world: string; portrait: string; inspector: string }>> = Object.fromEntries(ART_KEYS.map((k) => [k, artRefs(k)]));
