/**
 * RTS renderer (R4). Depends on `EngineView` and the ruleset only. R3 provides the runtime `EngineView` and calls
 * `createRtsRenderer({ engine })` to get the registration for the map.
 */
export type { EngineView, EntityVisibility, TileVisibility } from './engineView';
export { simVisibility, relationOf, entityFootprint } from './engineView';
export { createFakeEngineView, type FakeEngineView, type FakeEngineOptions } from './fakeEngineView';
export * from './camera';
export { RtsRenderer, PICK_ENTITY_FILTERS, type FrameStats, type RendererDeps, type UiState } from './renderer';
export { RtsMinimap, attachMinimapInput, cameraFrame, minimapGeom, minimapJump, surfaceMinimap, type MinimapGeom } from './minimap';
export { createRtsRenderer, prefersReducedMotion, type RtsRendererDeps, type RtsRendererKit } from './RtsView';
export type { ArtImage, ArtPack, CanvasLike, CreateCanvas, Ctx2D } from './canvasTypes';
export { PLACEHOLDER_LABEL, buildPalette, buildingArt, nodeArt, paintDescriptor, placeholderArt, styleOfRuleset, unitArt, type ArtDescriptor, type ArtStyle, type Prim } from './placeholderArt';
export { buildingDefFor, evaluatePlacement, snapFootprintOrigin, type PlacementEval } from './placement';
export { FogLayer, computeFogMask, smoothMask, FOG_EXPLORED_ALPHA, FOG_UNEXPLORED_ALPHA } from './fog';
export { Interpolator } from './interp';
export { SpatialGrid } from './spatial';
export { readTokens, readTokensFrom, type RtsTokens } from './tokens';
