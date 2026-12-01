// Helpers for the built site: walking the output directory, hashing files, and deciding how each file is stored and cached.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

/** Vite emits content-hashed names such as assets/index-grLmB4S9.js. These names change whenever the bytes change. */
export const HASHED_ASSET = /^assets\/[^/]+-[A-Za-z0-9_-]{6,}\.[A-Za-z0-9]+$/;

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.glb': 'model/gltf-binary',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

export const contentTypeFor = (key) => CONTENT_TYPES[path.posix.extname(key).toLowerCase()] ?? 'application/octet-stream';

/** Every regular file under `dir`, as posix relative keys, sorted. Dot-files are returned too so validation can reject them. */
export function walkFiles(dir) {
  const out = [];
  const visit = (abs, rel) => {
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      const childAbs = path.join(abs, entry.name);
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(childAbs, childRel);
      else if (entry.isFile()) out.push({ key: childRel, abs: childAbs, bytes: statSync(childAbs).size });
    }
  };
  visit(dir, '');
  return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

export const sha256Of = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** Cache class: 'hashedAssets' (immutable), 'html' (revalidated, short edge TTL) or 'otherStatic'. */
export function cacheClassFor(key) {
  if (HASHED_ASSET.test(key)) return 'hashedAssets';
  if (path.posix.extname(key).toLowerCase() === '.html') return 'html';
  return 'otherStatic';
}

/** The object metadata written to S3 for one site file. */
export function objectSpecFor(file, sha256, cacheControlByClass) {
  const cls = cacheClassFor(file.key);
  return {
    key: file.key,
    abs: file.abs,
    bytes: file.bytes,
    sha256,
    hashed: cls === 'hashedAssets',
    cacheClass: cls,
    cacheControl: cacheControlByClass[cls],
    contentType: contentTypeFor(file.key),
  };
}
