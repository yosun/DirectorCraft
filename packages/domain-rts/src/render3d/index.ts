/** The 3D (WebGL) RTS map. The 2D renderer in `../render` stays as the fallback. */
export { Rts3dRenderer, derivePickables, DEFAULT_LAYERS, type Rts3dDeps, type Frame3dWithPings } from './Rts3dRenderer';
export { RtsView3d, ViewToggle, type Rts3dKit, type Rts3dViewDeps } from './RtsView3d';
export * from './camera3d';
export { VIEW_MODE_KEY, createViewModeStore, resolveViewMode, webglAvailable, type PingKind, type RtsMinimapHost, type RtsPing, type RtsRendererApi, type ViewMode, type ViewModeStore } from './rendererApi';
export type { Frame3d, HeightHolder, Layer3d, Layer3dContext, LayerFactory, Pickable } from './frame';
