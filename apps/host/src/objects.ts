/**
 * The host's 3D-object service for FilmCraft's "Add a 3D object". On the live site the site's own server holds every provider key and
 * pays, within daily limits (infra/lambda/gen); run locally, the person's own keys are used. Splats come from AI3D (Sana Sprint draws a picture the person checks,
 * fixes and approves; Idol or TripoSplat makes the splat), with Muse Ember (Meta) checking pictures and FLUX.3 Klein (AI3D), Muse Image
 * (Meta) or GPT Image 2.6 (OpenAI) fixing them. Picking an object out of a busy picture (SAM 3D) and text to mesh (Hunyuan 3D) stay on
 * fal.ai. All keys are the person's own. The fal service's IndexedDB store (`directorcraft-objects`) keeps every object file, imports too.
 *
 * Nothing is called here at import or construction. A provider is reached only from a button press.
 */
import { createAi3dObjectService, createFalObjectService, createHostedObjectService, withHostedFallback } from '@directorcraft/addon-art';
import { combineObjectServices, type ObjectService } from '@directorcraft/shared';
import { browserImageEnv, falCredentials } from './images';

let shared: ObjectService | null = null;
export function objectService(): ObjectService {
  if (shared) return shared;
  const env = browserImageEnv();
  const fal = createFalObjectService(env, { credentials: falCredentials() });
  const ai3d = createAi3dObjectService({ fetch: env.fetch, keyStorage: env.keyStorage, store: fal.store, document: env.document, newId: () => crypto.randomUUID() });
  // On directorcraft.tech the site's server holds the keys (`/api/gen`); elsewhere (pnpm dev) the person's own keys are used.
  const hosted = createHostedObjectService({ fetch: env.fetch, store: fal.store });
  shared = combineObjectServices(withHostedFallback(hosted, ai3d), fal);
  return shared;
}
