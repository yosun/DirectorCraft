import { surfaceRenderer } from '@directorcraft/surface';
import { AwsIsoView } from './AwsIsoView';
import { createEngine, makeContract } from './engine';
import { renderMinimap } from './minimap';

/**
 * AWSCraft isometric battlefield (G2). Stable export name: `awsRenderer` (G1 registers it).
 * The static `contract` uses a default camera; while mounted, the live contract bound through `bindContract` replaces it.
 */
export const awsRenderer = surfaceRenderer({ id: 'aws-iso', title: 'Architecture map', component: AwsIsoView, contract: makeContract(createEngine()), minimap: renderMinimap });

export { ART_KEYS, artEntry, artRefs, awsArt } from './svgArt';
