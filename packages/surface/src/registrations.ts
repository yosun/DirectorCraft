/**
 * `@directorcraft/surface/registrations`: the headless half of the surface. Everything a domain needs to REGISTER itself (the resource
 * and renderer builders, the resource kinds, the option builder and the types it passes them) with no React component, no DOM and no CSS
 * behind it. A registration test in plain Node, or a host that only builds registrations, imports this entry instead of
 * `@directorcraft/surface`, which also loads the React shell. Both entries export the same builders, so a domain can use either.
 *
 * Only `contract.ts` and `options.ts` are re-exported, and both import React and other surface files as types only. A test
 * (`registrations.test.ts`) fails if that stops being true.
 */
export {
  RESOURCE_KIND,
  THEME_IDS,
  THEME_TOKENS,
  TEAM_MARKS,
  surfaceRenderer,
  surfaceWidget,
  surfacePanel,
  surfaceShortcut,
  surfaceHelp,
  surfaceArgs,
  surfaceQueueLabel,
  surfaceInspector,
  surfaceOverlay,
  surfaceProbe,
} from './contract';
export { surfaceOptions } from './options';
export type * from './contract';
export type * from './options';
export type { SurfaceOverlaySpec, SurfaceOverlayProps } from './Overlay';
