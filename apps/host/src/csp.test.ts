import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { KEY_HOSTS, PRICING_URL, QUEUE_BASE, STORAGE_INITIATE_URL } from '@directorcraft/addon-art';
import { connectAllows, DEPLOYED_CSP, falCspPlugin, falPreviewCsp, FAL_CONNECT_ORIGINS, metaPolicies, parsePolicy } from './csp';

const repo = resolve(import.meta.dirname, '../../..');
const infra = JSON.parse(readFileSync(resolve(repo, 'infra/hosting.config.json'), 'utf8')) as Record<string, Record<string, unknown>>;
const html = (p: ReturnType<typeof falCspPlugin>) => (p.transformIndexHtml as unknown as () => unknown)();

describe('CSP: the default build is unchanged (owner decision G-RTS-90)', () => {
  it('the copy kept here equals the deployed policy in infra/hosting.config.json', () => {
    const found = JSON.stringify(infra).match(/"contentSecurityPolicy":"([^"]+)"/)?.[1];
    expect(found).toBeTruthy();
    expect(DEPLOYED_CSP).toBe(found);
  });

  it('the deployed policy still only connects to this site and blob: (nothing of fal is allowed)', () => {
    expect(parsePolicy(DEPLOYED_CSP).get('connect-src')).toEqual(["'self'", 'blob:']);
    expect(DEPLOYED_CSP).not.toMatch(/fal\./);
  });

  it('without the flag the plugin adds nothing to the page', () => {
    expect(html(falCspPlugin(false))).toBeUndefined();
  });

  it('the page source carries no policy of its own', () => {
    expect(readFileSync(resolve(repo, 'apps/host/index.html'), 'utf8')).not.toMatch(/Content-Security-Policy/i);
  });

  it('the build flag is read as an explicit opt-in: only DC_ALLOW_FAL=1 turns it on', () => {
    const cfg = readFileSync(resolve(repo, 'apps/host/vite.config.ts'), 'utf8');
    expect(cfg).toMatch(/falCspPlugin\(process\.env\.DC_ALLOW_FAL === '1'\)/);
  });
});

describe('CSP: the opt-in policy for local preview builds', () => {
  it('with the flag the page gets one meta policy', () => {
    const tags = html(falCspPlugin(true)) as { tag: string; attrs: Record<string, string>; injectTo: string }[];
    expect(tags).toHaveLength(1);
    expect(tags[0]).toMatchObject({ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy' }, injectTo: 'head-prepend' });
    expect(tags[0]!.attrs.content).toBe(falPreviewCsp());
  });

  it('adds exactly the fal origins to connect-src and changes no other directive', () => {
    const base = parsePolicy(DEPLOYED_CSP);
    const fal = parsePolicy(falPreviewCsp());
    expect(fal.get('connect-src')).toEqual([...base.get('connect-src')!, ...FAL_CONNECT_ORIGINS]);
    expect(FAL_CONNECT_ORIGINS).toEqual(['https://queue.fal.run', 'https://rest.fal.ai', 'https://api.fal.ai', 'https://*.fal.media']);
    for (const [name, sources] of base) {
      if (name === 'connect-src' || name === 'frame-ancestors' || name === 'upgrade-insecure-requests') continue;
      expect(fal.get(name), name).toEqual(sources);
    }
    // directives a meta policy cannot carry (or that break a plain-http preview) are left out
    expect(fal.has('frame-ancestors')).toBe(false);
    expect(fal.has('upgrade-insecure-requests')).toBe(false);
    expect(falPreviewCsp()).not.toMatch(/\*(?!\.fal\.media)|http:/); // no wildcard hosts but the media host
  });
});

describe('connectAllows: reading a policy the way the browser does', () => {
  const page = 'https://example.org/';
  it('the deployed policy blocks fal and allows this site', () => {
    expect(connectAllows(DEPLOYED_CSP, 'https://queue.fal.run/fal-ai/x', page)).toBe(false);
    expect(connectAllows(DEPLOYED_CSP, 'https://rest.fal.ai/storage', page)).toBe(false);
    expect(connectAllows(DEPLOYED_CSP, 'https://example.org/assets/a.js', page)).toBe(true);
    expect(connectAllows(DEPLOYED_CSP, 'https://other.example/', page)).toBe(false);
  });
  it('the opt-in policy allows the fal hosts and still blocks anything else', () => {
    const p = falPreviewCsp();
    expect(connectAllows(p, 'https://queue.fal.run/', page)).toBe(true);
    expect(connectAllows(p, 'https://rest.fal.ai/', page)).toBe(true);
    expect(connectAllows(p, 'https://v3.fal.media/files/a.png', page)).toBe(true);
    expect(connectAllows(p, 'https://api.fal.ai/', page)).toBe(true); // the connection check (F-07)
    expect(connectAllows(p, 'https://fal.run/', page)).toBe(false); // nothing calls it
    expect(connectAllows(p, 'https://evil.example/', page)).toBe(false);
  });
  it('falls back to default-src, and no policy or no connect rule allows', () => {
    expect(connectAllows("default-src 'self'", 'https://queue.fal.run/', page)).toBe(false);
    expect(connectAllows("img-src 'self'", 'https://queue.fal.run/', page)).toBe(true);
    expect(connectAllows("connect-src 'none'", 'https://example.org/', page)).toBe(false);
    expect(connectAllows('connect-src https:', 'https://queue.fal.run/', page)).toBe(true);
    expect(connectAllows('connect-src *', 'https://queue.fal.run/', page)).toBe(true);
    expect(connectAllows('connect-src queue.fal.run', 'https://queue.fal.run/', page)).toBe(true);
  });
  it('reads meta policies from the document', () => {
    document.head.innerHTML = '<meta http-equiv="Content-Security-Policy" content="connect-src \'self\'"><meta http-equiv="refresh" content="1">';
    expect(metaPolicies(document)).toEqual(["connect-src 'self'"]);
    document.head.innerHTML = '';
  });
});

describe('the opt-in policy and the add-on agree (F-07)', () => {
  const page = 'http://localhost:4173';
  it('every host the add-on sends the key to, and every URL it calls, is reachable in the DC_ALLOW_FAL build', () => {
    const csp = falPreviewCsp();
    for (const h of KEY_HOSTS) expect(connectAllows(csp, `https://${h}/x`, page), h).toBe(true);
    for (const u of [QUEUE_BASE, STORAGE_INITIATE_URL, PRICING_URL]) expect(connectAllows(csp, u, page), u).toBe(true);
    expect(connectAllows(csp, 'https://v3.fal.media/files/a.png', page)).toBe(true);
  });
  it('the key is never sent to a host the opt-in build does not open', () => {
    const csp = falPreviewCsp();
    for (const h of KEY_HOSTS) expect(connectAllows(DEPLOYED_CSP, `https://${h}/x`, page), `${h} stays closed by default`).toBe(false);
    expect(connectAllows(csp, 'https://fal.run/x', page)).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------------------- accounts (opt-in preview)
import { accountAdditions, accountCspPlugin, accountPreviewCsp, ACCOUNT_STATIC_ORIGINS, clerkHostOf } from './csp';

// A publishable key is `pk_test_` + base64 of "<frontend host>$". This one is made up for the test.
const KEY = `pk_test_${btoa('example-host-12.clerk.accounts.dev$')}`;
const HOST = 'example-host-12.clerk.accounts.dev';

describe('CSP: accounts', () => {
  it('the deployed policy is byte-identical to what it was before accounts existed, and still opens nothing for sign-in or payment', () => {
    // The literal below is the policy as shipped before this change (infra/hosting.config.json, owner decision G-RTS-90).
    expect(DEPLOYED_CSP).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' blob:; media-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests",
    );
    const found = JSON.stringify(infra).match(/"contentSecurityPolicy":"([^"]+)"/)?.[1];
    expect(found).toBe(DEPLOYED_CSP);
    expect(DEPLOYED_CSP).not.toMatch(/clerk|stripe|cloudflare|fal\./i);
  });

  it('the policy in infra/hosting.config.json carries no account origin, and the accounts switch is off', () => {
    // The file also holds the platform backend section (secret names such as STRIPE_SECRET_KEY), so only the header settings are scanned.
    const headers = infra['securityHeaders'] as Record<string, unknown>;
    expect(JSON.stringify(headers.contentSecurityPolicy)).not.toMatch(/clerk|stripe|cloudflare/i);
    expect(headers.accounts).toBe(false);
    expect(headers.clerkFrontendHost).toBe('');
  });

  it('without the flag the account plugin adds nothing, and the build config picks it only for DC_ALLOW_ACCOUNTS=1', () => {
    expect(html(accountCspPlugin(false, KEY))).toBeUndefined();
    const cfg = readFileSync(resolve(repo, 'apps/host/vite.config.ts'), 'utf8');
    expect(cfg).toMatch(/process\.env\.DC_ALLOW_ACCOUNTS === '1' \? accountCspPlugin\(true, process\.env\.VITE_CLERK_PUBLISHABLE_KEY\) : falCspPlugin\(process\.env\.DC_ALLOW_FAL === '1'\)/);
  });

  it('the page source still carries no policy of its own', () => {
    expect(readFileSync(resolve(repo, 'apps/host/index.html'), 'utf8')).not.toMatch(/Content-Security-Policy/i);
  });

  it('reads the sign-in host out of a publishable key, and refuses anything else', () => {
    expect(clerkHostOf(KEY)).toBe(HOST);
    for (const bad of [undefined, '', 'sk_test_abcdefghijklmnop', 'pk_test_!!!', `pk_test_${btoa('not a host$')}`]) expect(clerkHostOf(bad), String(bad)).toBeUndefined();
  });

  it('with the flag the page gets one meta policy: the deployed one plus the listed origins, and nothing else changes', () => {
    const tags = html(accountCspPlugin(true, KEY)) as { tag: string; attrs: Record<string, string> }[];
    expect(tags).toHaveLength(1);
    expect(tags[0]!.attrs.content).toBe(accountPreviewCsp(DEPLOYED_CSP, HOST));
    const base = parsePolicy(DEPLOYED_CSP);
    const acc = parsePolicy(accountPreviewCsp(DEPLOYED_CSP, HOST));
    const added = accountAdditions(HOST);
    for (const [name, sources] of base) {
      if (name === 'frame-ancestors' || name === 'upgrade-insecure-requests') continue;
      if (added.has(name)) expect(acc.get(name), name).toEqual([...sources, ...added.get(name)!]);
      else expect(acc.get(name), name).toEqual(sources);
    }
    // frame-src had no rule of its own: it keeps what default-src gave it and adds Cloudflare's check frame
    expect(acc.get('frame-src')).toEqual(["'self'", 'https://challenges.cloudflare.com']);
    expect(acc.has('frame-ancestors')).toBe(false);
    expect([...added.keys()].sort()).toEqual(['connect-src', 'frame-src', 'img-src', 'script-src']);
    expect(Object.keys(ACCOUNT_STATIC_ORIGINS).sort()).toEqual(['connect-src', 'frame-src', 'img-src', 'script-src']);
  });

  it('opens the sign-in host for scripts and calls, fal media for downloads, and still blocks everything else (no Stripe: checkout is a redirect)', () => {
    const p = accountPreviewCsp(DEPLOYED_CSP, HOST);
    const page = 'http://localhost:4173/';
    expect(connectAllows(p, `https://${HOST}/v1/client`, page)).toBe(true);
    expect(connectAllows(p, 'https://v3.fal.media/files/a.png', page)).toBe(true);
    expect(connectAllows(p, 'https://abc.client.protect.clerk.com:8443/x', page)).toBe(true);
    expect(connectAllows(p, 'https://queue.fal.run/x', page)).toBe(false); // the server holds the key; the page never calls fal's queue
    expect(connectAllows(p, 'https://api.stripe.com/x', page)).toBe(false);
    expect(connectAllows(p, 'https://js.stripe.com/x', page)).toBe(false);
    expect(connectAllows(p, 'https://evil.example/', page)).toBe(false);
    const d = parsePolicy(p);
    expect(d.get('script-src')).toContain(`https://${HOST}`);
    expect(d.get('script-src')).not.toContain("'unsafe-inline'");
    expect(d.get('script-src')).not.toContain("'unsafe-eval'");
  });

  it('without a publishable key the policy still carries the fixed origins but no sign-in host', () => {
    expect(parsePolicy(accountPreviewCsp(DEPLOYED_CSP, undefined)).get('script-src')).toEqual(["'self'", ...ACCOUNT_STATIC_ORIGINS['script-src']!]);
  });
});
