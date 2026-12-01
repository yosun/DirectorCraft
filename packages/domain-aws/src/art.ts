import type { ArtRef } from '@directorcraft/core';
import * as render from './render';

/**
 * Archetype art {world, portrait, inspector}. G2 (renderer/assets) may export `awsArt: Record<archetypeKey, ArtRef>` from
 * `./render` with inline SVG, data: URIs or bundled URLs; keys are the art keys below. Until then the surface shows its
 * themed glyph fallback for these placeholder keys.
 */
const provided = (render as Record<string, unknown>)['awsArt'] as Record<string, ArtRef> | undefined;

export const art = (key: string): ArtRef => provided?.[key] ?? { world: `aws:${key}:world`, portrait: `aws:${key}:portrait`, inspector: `aws:${key}:inspector` };
