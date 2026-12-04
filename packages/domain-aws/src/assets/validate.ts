/**
 * Registry checks against the two generated icon indexes (2014 deck, 2026 package). Kept apart from registry.ts so the
 * 250 kB modern index is never part of the app bundle: only tests and tools import this file.
 */
import historicalIndex from '../../assets/registry/historical-2014.generated.json';
import modernIndex from '../../assets/registry/modern-2026.generated.json';
import { AWS_ASSETS, FAMILIES, assetById, classicSpriteOf, spriteOf } from './registry';

interface HistEntry {
  readonly slide: number;
  readonly image: string;
  readonly caption: string | null;
  readonly category: string;
  readonly duplicateOf?: string;
}
interface ModernEntry {
  readonly id: string;
  readonly kind: string;
  readonly svg: string;
}
export const HISTORICAL_ENTRIES = historicalIndex.entries as unknown as readonly HistEntry[];
export const MODERN_ENTRIES = modernIndex.entries as unknown as readonly ModernEntry[];
export const historicalStats = () => ({ placements: historicalIndex.total, unique: historicalIndex.unique, source: historicalIndex.source });
export const modernStats = () => ({ filesInPackage: modernIndex.filesInPackage, canonical: modernIndex.entries.length, counts: modernIndex.counts });

/** Check the registry against the two icon indexes. Returns human-readable problems (empty = consistent). */
export function validateRegistry(): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const hist = new Set(HISTORICAL_ENTRIES.map((e) => e.image));
  const modern = new Set(MODERN_ENTRIES.map((e) => e.id));
  for (const a of AWS_ASSETS) {
    if (ids.has(a.id)) problems.push(`duplicate id ${a.id}`);
    ids.add(a.id);
    if (!(a.family in FAMILIES)) problems.push(`${a.id}: unknown family ${a.family}`);
    if (a.kind === 'variant' && !(a.variantOf && assetById(a.variantOf) !== undefined)) problems.push(`${a.id}: variantOf must name another asset`);
    if (a.historical.image && !hist.has(a.historical.image)) problems.push(`${a.id}: ${a.historical.image} is not in the 2014 deck index`);
    if (a.historical.image && !spriteOf(a.id)) problems.push(`${a.id}: sprite for ${a.historical.image} is not built (run assets/pipeline/build-sprites.mjs)`);
    if (a.representation === 'sprite' && !a.historical.image && !classicSpriteOf(a.id)) problems.push(`${a.id}: missing sprite artwork`);
    for (const ref of [a.modern.resource, a.modern.service, a.modern.group]) if (ref && !modern.has(ref)) problems.push(`${a.id}: modern ref ${ref} is not in the 2026 index`);
  }
  return problems;
}
