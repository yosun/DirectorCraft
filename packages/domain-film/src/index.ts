import type { DomainRegistration } from '@directorcraft/core';
import { buildFilmRegistration, type FilmOptions } from './register';
import { loadPerformerModel } from './stage/Scene';

export { FILM_DOMAIN, STAGE_POINT, filmState, performerName, shotProvider } from './film';
export { cameraView, DEFAULT_CAMERA, scenePlayer } from './player';
export { advance, atEnd, stepTime, STEP_SECONDS } from './playback';
export { reasons as filmReasons } from './reasons';
export * from './shot';
export * from './cast';
export { filmLook } from './film';
export type { FilmOptions } from './register';
export { frameFigures, characterPrompt, firstFramePrompt, STYLE_PRESETS } from './caster/layout';

/** FilmCraft registration. Signature is fixed by the host; the body composes shot model, capabilities, stage, transport, shortcut and probes. */
export function registerFilm(opts: FilmOptions = {}): DomainRegistration {
  return buildFilmRegistration(opts);
}

/** Start fetching the performer model before the stage mounts, so the first frame already has the performers. Failures surface on mount. */
export function preloadFilmAssets(): void {
  void loadPerformerModel().catch(() => undefined);
}
