/**
 * Add-on art generation (fal.ai, bring-your-own key). Headless first: no network call is made at import, on mount, or
 * until the user presses Generate. Imports `@directorcraft/core` at most; the host composes it with a slot list.
 */
export const ADDON_ART_PACKAGE = '@directorcraft/addon-art';

export * from './types';
export * from './credentials';
export * from './models';
export * from './flare';
export * from './imageService';
export * from './objectService';
export * from './objectModels';
export * from './ai3dObjects';
export * from './ai3dRequests';
export * from './hostedObjects';
export * from './fal';
export * from './prompts';
export * from './postprocess';
export * from './quality';
export * from './canvasAdapter';
export * from './cache';
export * from './pipeline';
export * from './hosted';
export * from './ArtStudioPanel';
