/**
 * Asset pack: which artwork the world draws.
 *   historical  the 2014 AWS Simple Icons v2.4 sprites (assets/sprites). Not published until their permitted use is settled (docs/aws-art-licensing.md).
 *   classic-study  local study sprites based on the 2014 artwork.
 *   industrial  purpose-built pixel art for the infrastructure world, the production default.
 *   original    neutral procedural bodies and labelled plates.
 * Dev defaults to historical and accepts ?awsArt=classic-study|historical|original.
 * A local preview may explicitly build either reference pack with VITE_AWS_ART.
 */
export type AssetPack = 'historical' | 'original' | 'classic-study' | 'industrial';

export const HISTORICAL_BUILD: boolean = !import.meta.env.PROD || import.meta.env.VITE_AWS_ART === 'historical';
const CLASSIC_STUDY_BUILD: boolean = !import.meta.env.PROD || import.meta.env.VITE_AWS_ART === 'classic-study';
export const isAssetPack = (p: string | null): p is AssetPack => p === 'industrial' || p === 'original' || p === 'historical' || p === 'classic-study';

function initial(): AssetPack {
  if (import.meta.env.PROD) {
    const configured = import.meta.env.VITE_AWS_ART;
    return isAssetPack(configured) ? configured : 'industrial';
  }
  if (typeof location !== 'undefined') {
    const q = new URLSearchParams(location.search).get('awsArt');
    if (isAssetPack(q)) return q;
  }
  return 'historical';
}

let current: AssetPack = initial();
const listeners = new Set<() => void>();
export const assetPack = {
  get: (): AssetPack => current,
  /** A pack the build does not carry cannot be selected. */
  set(p: AssetPack) {
    const missing = (p === 'historical' && !HISTORICAL_BUILD) || (p === 'classic-study' && !CLASSIC_STUDY_BUILD);
    const next = missing ? current : p;
    if (next === current) return;
    current = next;
    listeners.forEach((l) => l());
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};
