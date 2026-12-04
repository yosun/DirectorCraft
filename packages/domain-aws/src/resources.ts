/**
 * Surface resource builders under the names this package already uses. They come from the headless entry of the surface, so
 * registering this domain loads no React shell (the minimal-host test and any core-only test stay free of it).
 */
export { surfacePanel as panel, surfaceShortcut as shortcut, surfaceProbe as probe, surfaceHelp as help, surfaceInspector as inspector } from '@directorcraft/surface/registrations';
