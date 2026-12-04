/**
 * Build-time account settings, read once. No Clerk code here: this file is on the default path, which must not load Clerk.
 * `VITE_CLERK_PUBLISHABLE_KEY` is Clerk's public key (safe in a page). A secret key (`sk_...`) is never accepted.
 */
export interface PlatformEnv {
  readonly VITE_CLERK_PUBLISHABLE_KEY?: string | undefined;
  readonly VITE_PLATFORM_API_BASE?: string | undefined;
}

export interface PlatformConfig {
  /** Clerk publishable key; undefined when accounts are not configured in this build. */
  readonly publishableKey: string | undefined;
  /** API base without a trailing slash. Default `/api` (same origin). */
  readonly apiBase: string;
}

/** What the page says when no publishable key was set at build time. */
export const NOT_CONFIGURED_WORDS = 'Accounts are not configured in this build. Hosted drawing is off, and the Art Studio still works with your own fal key.';

export const isPublishableKey = (k: string): boolean => /^pk_(test|live)_[A-Za-z0-9+/=_-]{10,}$/.test(k);

export function readPlatformConfig(env: PlatformEnv): PlatformConfig {
  const key = env.VITE_CLERK_PUBLISHABLE_KEY?.trim();
  const base = (env.VITE_PLATFORM_API_BASE?.trim() || '/api').replace(/\/+$/, '');
  return { publishableKey: key && isPublishableKey(key) ? key : undefined, apiBase: base || '/api' };
}

export const platformConfig = (): PlatformConfig => readPlatformConfig(import.meta.env as PlatformEnv);
