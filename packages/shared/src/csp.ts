/**
 * Reading a Content-Security-Policy (pure). A page can ask "would my policy let me connect to this address?" before it tries, and
 * say so in plain words instead of failing with a network error. Nothing here changes a policy or calls the network.
 */

export function parsePolicy(policy: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const part of policy.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), sources);
  }
  return out;
}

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
export function metaPolicies(doc: { querySelectorAll(selector: string): Iterable<{ getAttribute(name: string): string | null }> }): string[] {
  return [...doc.querySelectorAll('meta[http-equiv]')].filter((m) => m.getAttribute('http-equiv')?.toLowerCase() === 'content-security-policy').map((m) => m.getAttribute('content') ?? '');
}

/**
 * Policies in force for a page: its `<meta>` policies plus the response header of the page itself (one HEAD request to the same site).
 * A failure to ask is not a block: the browser's own report (`securitypolicyviolation`) still catches one later.
 */
export async function pagePolicies(o: {
  document: Parameters<typeof metaPolicies>[0];
  pageUrl: string;
  fetch: (url: string, init?: RequestInit) => Promise<{ headers: { get(name: string): string | null } }>;
}): Promise<string[]> {
  const policies = metaPolicies(o.document);
  try {
    const res = await o.fetch(o.pageUrl, { method: 'HEAD', cache: 'no-store' });
    const header = res.headers.get('content-security-policy');
    if (header) policies.push(header);
  } catch {
    /* the page itself could not be asked */
  }
  return policies;
}
