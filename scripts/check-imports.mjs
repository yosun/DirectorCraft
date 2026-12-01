#!/usr/bin/env node
// Import-rule check (structure.md, T-110). Run: `pnpm check:imports`.
// Checks: import specifiers, package.json workspace deps, `exports` maps, core determinism.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCOPE = '@directorcraft/';
const ALL = ['core', 'surface', 'domain-film', 'domain-crew', 'domain-aws', 'domain-rts', 'addon-art', 'widget-timeline', 'host', 'e2e'];

/** package short name -> allowed workspace imports */
export const ALLOWED = {
  core: [],
  surface: ['core'],
  'domain-film': ['core', 'surface'],
  'domain-aws': ['core', 'surface'],
  'domain-crew': ['core', 'surface'],
  'domain-rts': ['core', 'surface'],
  'addon-art': ['core'],
  'widget-timeline': ['core', 'surface'],
  host: ALL.filter((n) => n !== 'host' && n !== 'e2e'),
  e2e: [],
};

/** bare modules banned per package */
const BANNED_BARE = {
  core: [/^react($|\/)/, /^react-dom($|\/)/, /^three($|\/)/, /^@react-three\//],
  surface: [/^three($|\/)/, /^@react-three\//],
};

const DIRS = {
  core: 'packages/core',
  surface: 'packages/surface',
  'domain-film': 'packages/domain-film',
  'domain-crew': 'packages/domain-crew',
  'domain-aws': 'packages/domain-aws',
  'domain-rts': 'packages/domain-rts',
  'addon-art': 'packages/addon-art',
  'widget-timeline': 'packages/widget-timeline',
  host: 'apps/host',
  e2e: 'e2e',
};

const SPEC_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)(['"])([^'"\n]+)\1/gm;
const SRC_EXT = /\.(?:[cm]?[jt]sx?)$/;

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir)) {
    if (e === 'node_modules' || e === 'dist' || e.startsWith('.')) continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (SRC_EXT.test(e)) out.push(p);
  }
  return out;
}

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

export function check(root) {
  const errs = [];
  for (const name of ALL) {
    const pkgDir = join(root, DIRS[name]);
    if (!existsSync(pkgDir)) {
      errs.push(`${name}: package directory ${DIRS[name]} missing`);
      continue;
    }
    // package.json: workspace deps + exports map
    const pj = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    if (pj.name !== SCOPE + name) errs.push(`${name}: package name is ${pj.name}, expected ${SCOPE}${name}`);
    const deps = { ...pj.dependencies, ...pj.devDependencies, ...pj.peerDependencies };
    for (const d of Object.keys(deps)) {
      if (d.startsWith(SCOPE) && !ALLOWED[name].includes(d.slice(SCOPE.length)))
        errs.push(`${name}: package.json depends on ${d}, not allowed`);
    }
    const keys = Object.keys(pj.exports ?? {});
    if (!keys.includes('.')) errs.push(`${name}: exports map must expose "."`);
    for (const k of keys) if (k !== '.' && k !== './package.json') errs.push(`${name}: exports exposes deep path "${k}"; public entry only`);

    for (const file of walk(pkgDir)) {
      const rel = relative(root, file);
      const isTest = /\.test\.[cm]?[jt]sx?$/.test(file);
      const raw = readFileSync(file, 'utf8');
      const src = stripComments(raw);
      for (const m of src.matchAll(SPEC_RE)) {
        const spec = m[2];
        if (spec.startsWith('.')) {
          const target = resolve(dirname(file), spec);
          if (!(target === pkgDir || target.startsWith(pkgDir + sep)))
            errs.push(`${rel}: relative import "${spec}" escapes package`);
          continue;
        }
        if (spec.startsWith(SCOPE)) {
          const rest = spec.slice(SCOPE.length);
          const [pkg, ...deep] = rest.split('/');
          if (deep.length) errs.push(`${rel}: deep import "${spec}" (public entry only)`);
          if (pkg === name) continue;
          if (!ALLOWED[name].includes(pkg)) errs.push(`${rel}: ${name} may not import ${SCOPE}${pkg}`);
          continue;
        }
        for (const re of BANNED_BARE[name] ?? [])
          if (re.test(spec)) errs.push(`${rel}: ${name} may not import "${spec}"`);
      }
      if (name === 'core' && !isTest) {
        for (const [re, why] of [
          [/\bDate\.now\s*\(/, 'Date.now'],
          [/\bnew\s+Date\s*\(/, 'new Date()'],
          [/\bMath\.random\s*\(/, 'Math.random'],
          [/\bperformance\.now\s*\(/, 'performance.now'],
          [/\bcrypto\.randomUUID\s*\(/, 'crypto.randomUUID'],
          [/\b(?:window|document|localStorage|sessionStorage)\b/, 'DOM global'],
        ]) if (re.test(src)) errs.push(`${rel}: core must not use ${why} (inject clock/ids/storage)`);
      }
    }
  }
  return errs;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const errs = check(root);
  if (errs.length) {
    console.error('import-rule violations:\n' + errs.map((e) => '  - ' + e).join('\n'));
    process.exit(1);
  }
  console.log('import rules ok');
}
