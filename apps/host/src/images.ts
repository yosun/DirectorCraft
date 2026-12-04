/**
 * The host's picture service, shared by every vertical that asks for one. It is the fal.ai add-on (`@directorcraft/addon-art`) behind the
 * neutral `ImageService` contract (`@directorcraft/shared`): a vertical's `register*()` takes `{ images }`, never imports the add-on, and works
 * without it. One service per page, so the key and the picture store are the same for all of them.
 *
 * Nothing is called here at import or construction. fal is reached only from `generate`, which a draw button calls.
 */
import { createCredentialStore, createFalImageService, type CredentialStore, type FalImageEnv } from '@directorcraft/addon-art';
import type { IdbFactoryLike } from '@directorcraft/addon-art';
import type { ImageService } from '@directorcraft/shared';

export function browserImageEnv(win: Window = window): FalImageEnv {
  let keyStorage: Storage | undefined;
  try {
    keyStorage = win.localStorage;
  } catch {
    keyStorage = undefined; // storage blocked: a key stays in memory until the tab closes
  }
  return { fetch: (u, i) => win.fetch(u, i), indexedDB: win.indexedDB as unknown as IdbFactoryLike | undefined, keyStorage, document: win.document, pageUrl: win.location.href };
}

/** One fal key per page: every service that draws with fal (the Character Caster's, AI Render's) shares it, so a key is entered once. */
let credentials: CredentialStore | null = null;
export function falCredentials(): CredentialStore {
  credentials ??= createCredentialStore(browserImageEnv().keyStorage);
  return credentials;
}

let shared: ImageService | null = null;
export function imageService(): ImageService {
  shared ??= createFalImageService(browserImageEnv(), { credentials: falCredentials() });
  return shared;
}
