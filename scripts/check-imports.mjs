#!/usr/bin/env node
// Import-rule check (structure.md, T-110). Run: `pnpm check:imports`.
// Checks: import specifiers, package.json workspace deps, `exports` maps, core determinism.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCOPE = '@directorcraft/';
/** Sub-entries a package may expose besides `.`, and the only deep specifiers others may import. Each must stay headless (see its own test). */
export const SANCTIONED_SUBPATHS = { surface: ['registrations'] };
const sanctioned = (name) => SANCTIONED_SUBPATHS[name] ?? [];

/** Rule for every `packages/domain-*` package, present or future: a domain imports core, surface and shared public entries only. */
const DOMAIN_RULE = ['core', 'surface', 'shared'];
const isDomain = (name) => /^domain-[a-z0-9][a-z0-9-]*$/.test(name);

/** Workspace package names found under packages/ (the directory name is the short package name). */
export function discoverPackages(root) {
  const dir = join(root, 'packages');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => !n.startsWith('.') && n !== 'node_modules' && statSync(join(dir, n)).isDirectory() && existsSync(join(dir, n, 'package.json'))).sort();
}

/** package short name -> allowed workspace imports */
export const ALLOWED = {
  core: [],
  /** Dependency-free helpers any vertical may use (MP4 writer and encoder). Imports no workspace package. */
  shared: [],
  surface: ['core'],
  /** Says what it needs from a hosted service itself (`HostedArtService`), so it never imports the platform contract. */
  'addon-art': ['core', 'shared'],
  'platform-contract': [],
  'platform-server': ['platform-contract'],
  /** Implements `addon-art`'s hosted service over the platform contract; its tests keep the two in step. */
  'addon-account': ['core', 'platform-contract', 'addon-art'],
  'widget-timeline': ['core', 'surface'],
  host: null, // everything under packages/ (computed per run)
  e2e: [],
};

/**
 * The hosted-accounts add-on and its backend. They are not part of the public repository, which builds and tests without them
 * (accounts off), so their absence is not an error. When present, their rules above apply.
 */
export const OPTIONAL = new Set(['platform-contract', 'platform-server', 'addon-account']);

/** bare modules banned per package */
const BANNED_BARE = {
  core: [/^react($|\/)/, /^react-dom($|\/)/, /^three($|\/)/, /^@react-three\//],
  surface: [/^three($|\/)/, /^@react-three\//],
  shared: [/^react($|\/)/, /^react-dom($|\/)/, /^three($|\/)/, /^@react-three\//],
  'platform-contract': [/^react($|\/)/, /^react-dom($|\/)/, /^@clerk\//, /^stripe($|\/)/, /^@aws-sdk\//],
  'platform-server': [/^react($|\/)/, /^react-dom($|\/)/, /^@clerk\/(clerk-|react)/],
};

/** Where a short name lives: apps and e2e are fixed, everything else is packages/<name>. */
const dirOf = (name) => (name === 'host' ? 'apps/host' : name === 'e2e' ? 'e2e' : `packages/${name}`);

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
  const found = discoverPackages(root);
  const names = [...found, 'host', 'e2e'];
  // A fixed package that has gone missing is an error; so is a new package that has no rule (it would be silently unchecked).
  for (const fixed of Object.keys(ALLOWED)) {
    if (fixed !== 'host' && fixed !== 'e2e' && !OPTIONAL.has(fixed) && !found.includes(fixed)) errs.push(`${fixed}: package directory ${dirOf(fixed)} missing`);
  }
  const allowedOf = (name) => (name === 'host' ? found : ALLOWED[name] ?? (isDomain(name) ? DOMAIN_RULE : null));
  for (const name of names) {
    const pkgDir = join(root, dirOf(name));
    if (!existsSync(pkgDir)) {
      errs.push(`${name}: package directory ${dirOf(name)} missing`);
      continue;
    }
    const allowed = allowedOf(name);
    if (!allowed) {
      errs.push(`${name}: no import rule. Name it domain-<x> to get the domain rule (core and surface only), or add a row to ALLOWED in scripts/check-imports.mjs`);
      continue;
    }
    // package.json: workspace deps + exports map
    const pj = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    if (pj.name !== SCOPE + name) errs.push(`${name}: package name is ${pj.name}, expected ${SCOPE}${name}`);
    const deps = { ...pj.dependencies, ...pj.devDependencies, ...pj.peerDependencies };
    for (const d of Object.keys(deps)) {
      if (d.startsWith(SCOPE) && !allowed.includes(d.slice(SCOPE.length)))
        errs.push(`${name}: package.json depends on ${d}, not allowed`);
    }
    const keys = Object.keys(pj.exports ?? {});
    if (!keys.includes('.')) errs.push(`${name}: exports map must expose "."`);
    for (const k of keys) if (k !== '.' && k !== './package.json' && !sanctioned(name).some((sub) => k === `./${sub}`)) errs.push(`${name}: exports exposes deep path "${k}"; public entry only`);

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
          if (deep.length && !(deep.length === 1 && sanctioned(pkg).includes(deep[0]))) errs.push(`${rel}: deep import "${spec}" (public entry only)`);
          if (pkg === name) continue;
          if (!allowed.includes(pkg)) errs.push(`${rel}: ${name} may not import ${SCOPE}${pkg}`);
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
