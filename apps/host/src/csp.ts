import type { Plugin } from 'vite';

/**
 * Content-Security-Policy handling for the host page.
 *
 * The deployed policy is a response header set by the hosting stack (`infra/hosting.config.json`); this file never changes it. `DEPLOYED_CSP`
 * is a copy of its base string (the 2026-11-29 policy, owner decision G-RTS-90), kept only so a test can prove the copy and the real one agree,
 * and so the opt-in policies below are derived from it. The hosting stack's `securityHeaders.falImages` switch (owner decision 2026-12-03) adds
 * fal's queue, upload and picture hosts to connect-src for the bring-your-own-key picture add-on; with it off, every call to fal.ai is blocked,
 * which the add-on explains in plain words (`connectAllows`).
 *
 * `parsePolicy`, `connectAllows` and `metaPolicies` below are also in `@directorcraft/shared` (the picture add-on uses that copy). They are not
 * imported from there because vite loads this file natively when it reads `vite.config.ts`, and it cannot load a TypeScript workspace package.
 * `infra/test/csp.test.ts` and `packages/shared/src/csp.test.ts` check the two copies answer the same.
 *
 * Opt-in for local work: a build made with `DC_ALLOW_FAL=1` gets a `<meta>` policy that is the deployed one with `connect-src` widened
 * by exactly the fal origins below, so `vite preview` of that build can reach fal. The default build gets no policy of its own: its HTML
 * is byte for byte what it was. (`vite dev` has no policy at all, so it needs no flag.) A meta policy can only tighten what a header
 * already says, so this never loosens the deployed site.
 */
export const DEPLOYED_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' blob:; media-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests";

/** The only origins the opt-in build adds: the fal queue, its upload and API hosts, and the image host. */
export const FAL_CONNECT_ORIGINS: readonly string[] = ['https://queue.fal.run', 'https://rest.fal.ai', 'https://api.fal.ai', 'https://*.fal.media'];

/**
 * Where the CrewCraft helper listens by default. The hosting stack's `securityHeaders.crewBridge` switch (owner decision 2026-12-03) adds exactly these
 * two origins to connect-src. Same list as `CREW_BRIDGE_ORIGINS` in `infra/lib/csp.ts`; `infra/test/csp.test.ts` fails if they drift apart.
 */
export const CREW_BRIDGE_ORIGINS: readonly string[] = ['http://127.0.0.1:1337', 'http://localhost:1337'];

/** Directives a `<meta>` policy cannot carry (`frame-ancestors` is ignored there) or that would break a plain-http preview. */
const NOT_FOR_META = new Set(['frame-ancestors', 'upgrade-insecure-requests']);

export function parsePolicy(policy: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const part of policy.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), sources);
  }
  return out;
}

/** The opt-in policy: the deployed one with fal origins appended to `connect-src` and nothing else changed. */
export function falPreviewCsp(base: string = DEPLOYED_CSP): string {
  const parsed = parsePolicy(base);
  parsed.set('connect-src', [...(parsed.get('connect-src') ?? ["'self'"]), ...FAL_CONNECT_ORIGINS]);
  return [...parsed].filter(([n]) => !NOT_FOR_META.has(n)).map(([n, s]) => [n, ...s].join(' ')).join('; ');
}

/** Vite plugin: injects the meta policy into a production build when `enabled`; does nothing otherwise (default). */
export function falCspPlugin(enabled: boolean): Plugin {
  return {
    name: 'dc-allow-fal-csp',
    apply: 'build',
    transformIndexHtml: () => (enabled ? [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: falPreviewCsp() }, injectTo: 'head-prepend' }] : undefined),
  };
}

// ----------------------------------------------------------------------------------------------------------------- accounts (opt-in preview)

/**
 * The origins the account flow needs, as seen in a real sign-in (`.crew/platform/csp-needs.md`). Opt-in, like the fal policy above: a build made with
 * `DC_ALLOW_ACCOUNTS=1` gets a `<meta>` policy that is the deployed one plus exactly these, so `vite preview` of that build can load Clerk's sign-in and
 * reach fal's media host for hosted drawing. The default build and the deployed header are untouched. `frontendHost` is the sign-in service's own address,
 * named inside the publishable key; it is the only part that differs between Clerk instances.
 * Stripe Checkout is a full-page redirect, so no Stripe origin is needed here.
 */
export const ACCOUNT_STATIC_ORIGINS: Readonly<Record<string, readonly string[]>> = {
  // Clerk Protect probes a few extra ports (443, 8443, 18443, 2082, 992) on its per-client host, and the bot check calls Cloudflare. fal.media: hosted pictures and uploads.
  'connect-src': ['https://*.client.protect.clerk.com:*', 'https://challenges.cloudflare.com', 'https://*.challenges.cloudflare.com', 'https://*.fal.media'],
  'script-src': ['https://cdn.protect.clerk.com', 'https://specter.protect.clerk.com', 'https://challenges.cloudflare.com'],
  'img-src': ['https://img.clerk.com', 'https://challenges.cloudflare.com'],
  'frame-src': ['https://challenges.cloudflare.com'],
};
/** Directives that also take the Clerk frontend host. */
export const ACCOUNT_FRONTEND_DIRECTIVES: readonly string[] = ['connect-src', 'script-src'];

/** The additions to each directive for one Clerk frontend host, in the order they are appended. */
export function accountAdditions(frontendHost: string | undefined): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [d, o] of Object.entries(ACCOUNT_STATIC_ORIGINS)) out.set(d, [...o]);
  if (frontendHost) for (const d of ACCOUNT_FRONTEND_DIRECTIVES) out.set(d, [`https://${frontendHost}`, ...(out.get(d) ?? [])]);
  return out;
}

/** The opt-in account policy: the deployed one with the account origins appended to the directives they belong to and nothing else changed. */
export function accountPreviewCsp(base: string = DEPLOYED_CSP, frontendHost?: string): string {
  const parsed = parsePolicy(base);
  for (const [d, add] of accountAdditions(frontendHost)) parsed.set(d, [...(parsed.get(d) ?? (d === 'frame-src' ? (parsed.get('default-src') ?? ["'self'"]) : ["'self'"])), ...add]);
  return [...parsed].filter(([n]) => !NOT_FOR_META.has(n)).map(([n, s]) => [n, ...s].join(' ')).join('; ');
}

/** The Clerk frontend host named in a publishable key (`pk_test_<base64 of "host$">`), or undefined. */
export function clerkHostOf(key: string | undefined): string | undefined {
  const m = /^pk_(?:test|live)_([A-Za-z0-9+/=_-]{10,})$/.exec(key?.trim() ?? '');
  if (!m) return undefined;
  try {
    const host = atob(m[1]!.replace(/-/g, '+').replace(/_/g, '/')).replace(/\$$/, '');
    return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ? host.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/** Vite plugin: injects the account meta policy into a production build when `enabled`; does nothing otherwise (default). */
export function accountCspPlugin(enabled: boolean, publishableKey?: string): Plugin {
  return {
    name: 'dc-allow-accounts-csp',
    apply: 'build',
    transformIndexHtml: () => (enabled ? [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: accountPreviewCsp(DEPLOYED_CSP, clerkHostOf(publishableKey)) }, injectTo: 'head-prepend' }] : undefined),
  };
}

// ----------------------------------------------------------------------------------------------------------------- reading a policy

const hostMatches = (pattern: string, host: string): boolean => (pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) && host.length > pattern.length - 1 : pattern === host);

/** Whether one policy lets the page connect to `url` (fetch, XHR, WebSocket). No policy, or one without connect-src and default-src, allows it. */
export function connectAllows(policy: string, url: string, pageOrigin: string): boolean {
  const d = parsePolicy(policy);
  const sources = d.get('connect-src') ?? d.get('default-src');
  if (!sources) return true;
  const u = new URL(url);
  const page = new URL(pageOrigin);
  return sources.some((raw) => {
    const s = raw.toLowerCase();
    if (s === "'none'") return false;
    if (s === '*') return u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'wss:' || u.protocol === 'ws:';
    if (s === "'self'") return u.origin === page.origin;
    if (s.endsWith(':') && !s.includes('/')) return u.protocol === s;
    const m = /^(?:([a-z]+):\/\/)?([^/:]+)(?::(\d+|\*))?(?:\/.*)?$/.exec(s);
    if (!m) return false;
    const [, scheme, host, port] = m;
    if (scheme ? `${scheme}:` !== u.protocol : u.protocol !== page.protocol && !(page.protocol === 'http:' && u.protocol === 'https:')) return false;
    if (port && port !== '*' && port !== (u.port || (u.protocol === 'https:' ? '443' : '80'))) return false;
    return hostMatches(host!, u.hostname);
  });
}

/** Every policy in force that this page can read without a network call: `<meta>` policies. (A header is read separately.) */
export function metaPolicies(doc: Pick<Document, 'querySelectorAll'>): string[] {
  return [...doc.querySelectorAll('meta[http-equiv]')].filter((m) => m.getAttribute('http-equiv')?.toLowerCase() === 'content-security-policy').map((m) => m.getAttribute('content') ?? '');
}
