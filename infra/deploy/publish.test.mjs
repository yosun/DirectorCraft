import { describe, expect, it } from 'vitest';
import { invalidationPathsFor, planPublish } from './publish.mjs';
import { objectSpecFor } from './site-files.mjs';

const CACHE = {
  html: 'public, max-age=0, s-maxage=300, must-revalidate',
  hashedAssets: 'public, max-age=31536000, immutable',
  otherStatic: 'public, max-age=0, must-revalidate',
};
const spec = (key, sha256) => objectSpecFor({ key, abs: `/site/${key}`, bytes: 1 }, sha256, CACHE);
const remoteOf = (s) => ({ sha256: s.sha256, cacheControl: s.cacheControl, contentType: s.contentType });

const specs = [spec('index.html', 'h1'), spec('assets/index-grLmB4S9.js', 'j1'), spec('assets/index-DWgzPS-s.css', 'c1')];

describe('planPublish', () => {
  it('uploads nothing when every stored object matches the build', () => {
    const remote = new Map(specs.map((s) => [s.key, remoteOf(s)]));
    const plan = planPublish(specs, remote);
    expect(plan.uploads).toEqual([]);
    expect(plan.unchanged).toHaveLength(3);
    expect(plan.staleAssetKeys).toEqual([]);
  });

  it('uploads hashed assets first and index.html last, so the new HTML goes live after its assets', () => {
    const plan = planPublish(specs, new Map());
    expect(plan.uploads.map((u) => u.key)).toEqual(['assets/index-DWgzPS-s.css', 'assets/index-grLmB4S9.js', 'index.html']);
  });

  it('treats changed metadata as a change even when the bytes match', () => {
    const remote = new Map(specs.map((s) => [s.key, remoteOf(s)]));
    remote.set('index.html', { ...remoteOf(specs[0]), cacheControl: 'no-cache' });
    const plan = planPublish(specs, remote);
    expect(plan.uploads.map((u) => u.key)).toEqual(['index.html']);
  });

  it('finds only old hashed assets under assets/ as stale, never other objects', () => {
    const remote = new Map(specs.map((s) => [s.key, remoteOf(s)]));
    remote.set('assets/index-OLDOLD12.js', { sha256: 'x', cacheControl: CACHE.hashedAssets, contentType: 'text/javascript; charset=utf-8' });
    remote.set('robots.txt', { sha256: 'x', cacheControl: 'public', contentType: 'text/plain' });
    remote.set('assets/handmade.js', { sha256: 'x', cacheControl: 'public', contentType: 'text/javascript' });
    const plan = planPublish(specs, remote);
    expect(plan.staleAssetKeys).toEqual(['assets/index-OLDOLD12.js']);
  });
});

describe('invalidationPathsFor', () => {
  it('invalidates only the changed non-hashed paths', () => {
    const plan = planPublish(specs, new Map([['index.html', { sha256: 'old', cacheControl: CACHE.html, contentType: specs[0].contentType }]]));
    expect(invalidationPathsFor(plan.uploads)).toEqual(['/index.html']);
  });

  it('asks for no invalidation when only content-hashed files changed', () => {
    const remote = new Map(specs.map((s) => [s.key, remoteOf(s)]));
    remote.delete('assets/index-grLmB4S9.js');
    const plan = planPublish(specs, remote);
    expect(plan.uploads.map((u) => u.key)).toEqual(['assets/index-grLmB4S9.js']);
    expect(invalidationPathsFor(plan.uploads)).toEqual([]);
  });
});
