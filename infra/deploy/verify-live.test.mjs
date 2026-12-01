import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assetKeysFromHtml, verifyLive } from './verify-live.mjs';

const cacheControl = {
  html: 'public, max-age=0, s-maxage=300, must-revalidate',
  hashedAssets: 'public, max-age=31536000, immutable',
  otherStatic: 'public, max-age=0, must-revalidate',
};
const securityHeaders = {
  contentSecurityPolicy: "default-src 'self'; frame-ancestors 'none'",
  strictTransportSecurityMaxAgeSeconds: 31536000,
  referrerPolicy: 'strict-origin-when-cross-origin',
  frameOptions: 'DENY',
  permissionsPolicy: 'camera=()',
  crossOriginOpenerPolicy: 'same-origin',
  crossOriginResourcePolicy: 'same-origin',
};
const sha = (b) => createHash('sha256').update(b).digest('hex');
const SITE_URL = 'https://d111example.cloudfront.net';
const HTML = '<!doctype html><script type="module" src="./assets/index-grLmB4S9.js"></script><link rel="stylesheet" href="./assets/index-DWgzPS-s.css">';
const JS = 'console.log("app")';
const CSS = 'body{margin:0}';

let dir;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dc-verify-'));
  mkdirSync(path.join(dir, 'assets'), { recursive: true });
  writeFileSync(path.join(dir, 'index.html'), HTML);
  writeFileSync(path.join(dir, 'assets/index-grLmB4S9.js'), JS);
  writeFileSync(path.join(dir, 'assets/index-DWgzPS-s.css'), CSS);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/**
 * A fake CloudFront. `overrides` lets a test break one behaviour at a time.
 * Returns a fetch-compatible function that records the URLs it was asked for.
 */
function fakeCloudFront(overrides = {}) {
  const requested = [];
  const headersFor = (type, cc) => ({
    'content-type': type,
    'cache-control': cc,
    'strict-transport-security': 'max-age=31536000',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'content-security-policy': securityHeaders.contentSecurityPolicy,
    'permissions-policy': securityHeaders.permissionsPolicy,
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    ...(overrides.headers ?? {}),
  });
  const fetchImpl = async (url, init = {}) => {
    requested.push(url);
    const u = new URL(url);
    if (u.protocol === 'http:') {
      return new Response(null, { status: 301, headers: { location: `https://${u.host}${u.pathname}` } });
    }
    if (u.pathname === '/' || u.pathname.startsWith('/aws') || u.pathname.startsWith('/crew') || u.pathname.startsWith('/film') || u.pathname === '/index.html') {
      const body = overrides.indexBody ?? HTML;
      return new Response(body, { status: 200, headers: headersFor('text/html; charset=utf-8', cacheControl.html) });
    }
    if (u.pathname === '/assets/index-grLmB4S9.js') {
      const enc = init.headers?.['accept-encoding'] && !overrides.noCompression ? { 'content-encoding': 'gzip' } : {};
      return new Response(overrides.jsBody ?? JS, { status: 200, headers: { ...headersFor('text/javascript; charset=utf-8', cacheControl.hashedAssets), ...enc } });
    }
    if (u.pathname === '/assets/index-DWgzPS-s.css') {
      return new Response(CSS, { status: 200, headers: headersFor('text/css; charset=utf-8', cacheControl.hashedAssets) });
    }
    if (u.pathname.startsWith('/assets/')) {
      return new Response(overrides.missingBody ?? 'Not Found', { status: overrides.missingStatus ?? 404, headers: { 'content-type': overrides.missingType ?? 'text/plain' } });
    }
    return new Response('nope', { status: 404 });
  };
  return { fetchImpl, requested };
}

const run = (fake) => verifyLive({ siteUrl: SITE_URL, siteDir: dir, cacheControl, securityHeaders, fetchImpl: fake.fetchImpl });
const failed = (result) => result.checks.filter((c) => !c.ok).map((c) => c.name);

describe('assetKeysFromHtml', () => {
  it('returns local asset keys from relative and absolute references, and ignores external ones', () => {
    const html = '<script src="./assets/a-AbCdEf12.js"></script><link href="/assets/b-AbCdEf12.css"><script src="https://cdn.example.com/x.js"></script><link href="//cdn/y.css">';
    expect(assetKeysFromHtml(html)).toEqual(['assets/a-AbCdEf12.js', 'assets/b-AbCdEf12.css']);
  });
});

describe('verifyLive against a correct deployment', () => {
  it('passes every check', async () => {
    const result = await run(fakeCloudFront());
    expect(failed(result)).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.checks.map((c) => c.name)).toEqual(expect.arrayContaining([
      'root serves the built index.html',
      'security headers present and exact',
      'direct navigation /aws/fixture serves the app shell',
      'missing asset returns 404, not HTML',
      'http redirects to https',
    ]));
  });
});

describe('verifyLive catches each way a deployment can be wrong', () => {
  it('flags a root that serves different bytes than the build', async () => {
    expect(failed(await run(fakeCloudFront({ indexBody: '<html>old</html>' })))).toContain('root serves the built index.html');
  });

  it('flags a weakened security header', async () => {
    const result = await run(fakeCloudFront({ headers: { 'x-frame-options': 'SAMEORIGIN' } }));
    expect(failed(result)).toContain('security headers present and exact');
  });

  it('flags an asset whose bytes differ from the build', async () => {
    expect(failed(await run(fakeCloudFront({ jsBody: 'tampered' })))).toContain('asset assets/index-grLmB4S9.js served byte-identical');
  });

  it('flags a missing asset that is answered with the application shell instead of 404', async () => {
    const result = await run(fakeCloudFront({ missingStatus: 200, missingBody: '<html>shell</html>', missingType: 'text/html' }));
    expect(failed(result)).toContain('missing asset returns 404, not HTML');
  });

  it('flags a bundle that is not compressed', async () => {
    const result = await run(fakeCloudFront({ noCompression: true }));
    expect(failed(result)).toContain('bundle is compressed for browsers that accept it');
  });

  it('flags plain HTTP that is not redirected', async () => {
    const fake = fakeCloudFront();
    const fetchImpl = async (url, init) => (url.startsWith('http://') ? new Response('ok', { status: 200 }) : fake.fetchImpl(url, init));
    expect(failed(await run({ fetchImpl, requested: [] }))).toContain('http redirects to https');
  });
});
