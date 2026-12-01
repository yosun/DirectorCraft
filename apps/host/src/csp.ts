import type { Plugin } from 'vite';

/**
 * Content-Security-Policy handling for the host page.
 *
 * The deployed policy is a response header set by the hosting stack (`infra/hosting.config.json`, owner decision G-RTS-90); this file never
 * changes it. `DEPLOYED_CSP` is a copy kept only so a test can prove the copy and the real one agree, and so the opt-in policy below is
 * derived from it. With `connect-src 'self' blob:` every call from the Art Studio to fal.ai is blocked, which the studio explains in plain
 * words (`connectAllows`).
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
