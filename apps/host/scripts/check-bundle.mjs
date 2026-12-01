// Bundle budget (X11): initial JS must stay under 500 kB gzip per route. A route is a domain: the entry chunk and
// everything it imports statically, plus the lazy chunks that domain's dynamic import pulls in.
// Usage: node scripts/check-bundle.mjs <outDir containing .vite/manifest.json>   (see `pnpm check:bundle`)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const BUDGET = 500 * 1000; // bytes gzip, stricter than 500 KiB
const outDir = process.argv[2];
if (!outDir) {
  console.error('usage: check-bundle.mjs <outDir>');
  process.exit(2);
}
const manifest = JSON.parse(readFileSync(join(outDir, '.vite', 'manifest.json'), 'utf8'));
const entryKey = Object.keys(manifest).find((k) => manifest[k].isEntry);
if (!entryKey) {
  console.error('no entry chunk in manifest');
  process.exit(2);
}
const sizes = new Map();
const gz = (file) => {
  if (!sizes.has(file)) sizes.set(file, gzipSync(readFileSync(join(outDir, file))).length);
  return sizes.get(file);
};
/** Static closure of chunk keys (imports only, no dynamic imports). */
function closure(key, seen = new Set()) {
  if (seen.has(key)) return seen;
  seen.add(key);
  for (const i of manifest[key].imports ?? []) closure(i, seen);
  return seen;
}
const total = (keys) => [...keys].reduce((n, k) => n + gz(manifest[k].file), 0);
const initial = closure(entryKey);
const initialBytes = total(initial);
const kb = (n) => `${(n / 1000).toFixed(1)} kB`;
let failed = false;
const report = (name, bytes) => {
  const bad = bytes > BUDGET;
  failed ||= bad;
  console.log(`${bad ? 'FAIL' : 'ok  '} ${name.padEnd(28)} ${kb(bytes)} gzip (budget ${kb(BUDGET)})`);
};
report('initial (entry + static)', initialBytes);
for (const dyn of manifest[entryKey].dynamicImports ?? []) {
  const keys = new Set([...initial, ...closure(dyn)]);
  report(`route via ${dyn}`, total(keys));
}
process.exit(failed ? 1 : 0);
