// Verifies the public site over HTTPS. Byte equality against the local build proves the live site is the build that was deployed.
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { contentTypeFor } from './site-files.mjs';

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

/** Local asset references in index.html (relative "./assets/x.js" or absolute "/assets/x.js"), as site keys. */
export function assetKeysFromHtml(html) {
  const refs = [...html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]);
  return [...new Set(refs.filter((r) => !/^(?:[a-z]+:|\/\/)/i.test(r)).map((r) => r.replace(/^\.\//, '').replace(/^\//, '')))].filter((k) => k.startsWith('assets/'));
}

/**
 * Runs the live checks. `fetchImpl` is injectable so the logic can be tested without a network.
 * @returns {{ ok: boolean, checks: Array<{ name: string, ok: boolean, detail: string }> }}
 */
export async function verifyLive({ siteUrl, siteDir, cacheControl, securityHeaders, fetchImpl = fetch }) {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });
  const base = siteUrl.replace(/\/+$/, '');
  const indexBytes = readFileSync(path.join(siteDir, 'index.html'));
  const indexSha = sha(indexBytes);

  const get = (p, init = {}) => fetchImpl(`${base}${p}`, { redirect: 'manual', ...init });

  // 1. The root serves the exact index.html that was built, with the HTML cache policy.
  const root = await get('/');
  const rootBody = Buffer.from(await root.arrayBuffer());
  check('root serves the built index.html', root.status === 200 && sha(rootBody) === indexSha, `status ${root.status}, sha256 ${sha(rootBody).slice(0, 12)} vs build ${indexSha.slice(0, 12)}`);
  check('html is text/html', (root.headers.get('content-type') ?? '').startsWith('text/html'), root.headers.get('content-type') ?? '(none)');
  check('html cache-control matches configuration', root.headers.get('cache-control') === cacheControl.html, root.headers.get('cache-control') ?? '(none)');

  // 2. Security headers match the configuration exactly.
  const expected = {
    'strict-transport-security': (v) => /max-age=31536000/.test(v ?? ''),
    'x-content-type-options': (v) => v === 'nosniff',
    'x-frame-options': (v) => v === securityHeaders.frameOptions,
    'referrer-policy': (v) => v === securityHeaders.referrerPolicy,
    'content-security-policy': (v) => v === securityHeaders.contentSecurityPolicy,
    'permissions-policy': (v) => v === securityHeaders.permissionsPolicy,
    'cross-origin-opener-policy': (v) => v === securityHeaders.crossOriginOpenerPolicy,
    'cross-origin-resource-policy': (v) => v === securityHeaders.crossOriginResourcePolicy,
  };
  const mismatched = Object.entries(expected)
    .filter(([name, ok]) => !ok(root.headers.get(name)))
    .map(([name]) => `${name}=${root.headers.get(name) ?? '(missing)'}`);
  check('security headers present and exact', mismatched.length === 0, mismatched.length ? `mismatched: ${mismatched.join('; ')}` : `${Object.keys(expected).length} headers match`);
  check('origin server identity removed', !/amazons3/i.test(root.headers.get('server') ?? ''), root.headers.get('server') ?? '(none)');

  // 3. Every asset named by index.html is served byte-identical, with the immutable cache policy and the right content type.
  const assets = assetKeysFromHtml(indexBytes.toString('utf8'));
  check('index.html names assets to verify', assets.length > 0, `${assets.length} asset(s)`);
  for (const key of assets) {
    const res = await get(`/${key}`, { headers: { 'accept-encoding': 'gzip, br' } });
    const body = Buffer.from(await res.arrayBuffer());
    const local = sha(readFileSync(path.join(siteDir, key)));
    const problems = [];
    if (res.status !== 200) problems.push(`status ${res.status}`);
    if (sha(body) !== local) problems.push('bytes differ from build');
    if (res.headers.get('cache-control') !== cacheControl.hashedAssets) problems.push(`cache-control ${res.headers.get('cache-control')}`);
    if (res.headers.get('content-type') !== contentTypeFor(key)) problems.push(`content-type ${res.headers.get('content-type')}`);
    check(`asset ${key} served byte-identical`, problems.length === 0, problems.length ? problems.join(', ') : `200, ${body.length} bytes, immutable`);
  }

  // 4. Compression: the JavaScript bundle is compressed when the browser accepts it.
  const js = assets.find((k) => k.endsWith('.js'));
  if (js) {
    const res = await get(`/${js}`, { headers: { 'accept-encoding': 'gzip, br' } });
    const enc = res.headers.get('content-encoding') ?? '';
    check('bundle is compressed for browsers that accept it', /\b(?:gzip|br)\b/.test(enc), enc || '(not compressed)');
    await res.arrayBuffer();
  }

  // 5. Direct navigation and refresh: client-side routes return the application shell, with the same bytes as the root.
  for (const route of ['/aws/fixture', '/crew/', '/film?x=1', '/?fixture=1']) {
    const res = await get(route);
    const body = Buffer.from(await res.arrayBuffer());
    check(`direct navigation ${route} serves the app shell`, res.status === 200 && sha(body) === indexSha, `status ${res.status}`);
  }

  // 6. A missing file is a real 404, never the application shell.
  const missing = await get(`/assets/does-not-exist-${randomUUID()}.js`);
  await missing.arrayBuffer();
  check('missing asset returns 404, not HTML', missing.status === 404 && !(missing.headers.get('content-type') ?? '').startsWith('text/html'), `status ${missing.status}, ${missing.headers.get('content-type') ?? '(none)'}`);

  // 7. Plain HTTP is redirected to HTTPS.
  const host = new URL(base).host;
  const plain = await fetchImpl(`http://${host}/`, { redirect: 'manual' });
  await plain.arrayBuffer().catch(() => {});
  const location = plain.headers.get('location') ?? '';
  check('http redirects to https', [301, 302, 307, 308].includes(plain.status) && location.startsWith('https://'), `status ${plain.status}, location ${location || '(none)'}`);

  return { ok: checks.every((c) => c.ok), checks };
}
