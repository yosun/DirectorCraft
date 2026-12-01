// Validates the production build before anything is uploaded. A failed check stops the deploy.
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { HASHED_ASSET, sha256Of, walkFiles } from './site-files.mjs';

/** Hosts that may appear as plain strings in the bundle (library docs and namespaces). None of them is requested at runtime. */
export const ALLOWED_BUNDLE_HOSTS = new Set([
  'www.w3.org',
  'json-schema.org',
  'react.dev',
  'github.com',
  'docs.pmnd.rs',
  'opencollective.com',
]);
/** Draco decoder path baked into drei's defaults. Reported as a warning: the bundled GLB is uncompressed and never reaches it. */
const KNOWN_UNREACHED_HOSTS = new Set(['www.gstatic.com']);

export const LIMITS = { maxGlbBytes: 3 * 1024 * 1024, maxCodeBytes: 5 * 1024 * 1024, maxTotalBytes: 20 * 1024 * 1024 };

const ALLOWED_EXTENSIONS = new Set(['.html', '.js', '.css', '.glb', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.ico', '.json', '.txt', '.woff2', '.wasm']);

const SECRET_PATTERNS = [
  ['AWS access key id', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['AWS secret or session key name', /aws_secret_access_key|aws_session_token/i],
  ['private key block', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ['Stripe live key', /\bsk_live_[A-Za-z0-9]{16,}/],
];

const TEXT_EXTENSIONS = new Set(['.html', '.js', '.css', '.json', '.svg', '.txt']);

const isLocalRef = (ref) => !/^(?:[a-z]+:|\/\/)/i.test(ref);

/**
 * Checks the site directory and returns a report. `problems` must be empty to deploy; `warnings` are informational.
 * @param {string} dir built site directory (apps/host/dist)
 * @param {{ accountId: string }} options the AWS account id that must not appear anywhere in the build
 */
export function validateSite(dir, { accountId }) {
  const problems = [];
  const warnings = [];
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return { ok: false, problems: [`site directory not found: ${dir}. Run the build first.`], warnings, files: [], totalBytes: 0 };
  }
  const files = walkFiles(dir);
  const keys = new Set(files.map((f) => f.key));
  const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);

  const indexFile = files.find((f) => f.key === 'index.html');
  if (!indexFile) problems.push('index.html is missing from the build output');

  for (const f of files) {
    const ext = path.posix.extname(f.key).toLowerCase();
    if (f.key.split('/').some((seg) => seg.startsWith('.'))) problems.push(`dot-file in build output: ${f.key}`);
    if (ext === '.map') problems.push(`source map must not be deployed: ${f.key}`);
    else if (!ALLOWED_EXTENSIONS.has(ext)) problems.push(`unexpected file type in build output: ${f.key}`);
    if (f.key.startsWith('assets/') && !HASHED_ASSET.test(f.key)) problems.push(`assets/ file without a content hash in its name: ${f.key}`);
    if (ext === '.glb' && f.bytes > LIMITS.maxGlbBytes) problems.push(`GLB over ${LIMITS.maxGlbBytes} bytes: ${f.key} (${f.bytes})`);
    if ((ext === '.js' || ext === '.css') && f.bytes > LIMITS.maxCodeBytes) problems.push(`code file over ${LIMITS.maxCodeBytes} bytes: ${f.key}`);
  }
  if (totalBytes > LIMITS.maxTotalBytes) problems.push(`build output is ${totalBytes} bytes, over the ${LIMITS.maxTotalBytes} byte budget`);

  if (indexFile) checkIndexHtml(readFileSync(indexFile.abs, 'utf8'), keys, problems);

  for (const f of files) {
    const ext = path.posix.extname(f.key).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext)) continue;
    const text = readFileSync(f.abs, 'utf8');
    for (const [label, re] of SECRET_PATTERNS) if (re.test(text)) problems.push(`${label} found in ${f.key}`);
    if (accountId && new RegExp(`(?<![0-9])${accountId}(?![0-9])`).test(text)) problems.push(`AWS account id appears in ${f.key}`);
    if (ext === '.js' || ext === '.css') {
      if (/sourceMappingURL=/.test(text)) warnings.push(`sourceMappingURL comment in ${f.key} points at a map that is not deployed`);
      checkExternalHosts(text, f.key, problems, warnings);
    }
    if (ext === '.css' && /@import/.test(text)) problems.push(`@import in ${f.key} would load another stylesheet`);
  }

  const indexSha256 = indexFile ? sha256Of(indexFile.abs) : null;
  return { ok: problems.length === 0, problems, warnings, files, totalBytes, indexSha256 };
}

/** index.html must work under the CSP: one module script, one stylesheet, no inline script, no inline handlers, no external refs. */
export function checkIndexHtml(html, keys, problems) {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  const moduleScripts = scripts.filter(([, attrs]) => /type\s*=\s*["']module["']/i.test(attrs) && /\bsrc\s*=/i.test(attrs));
  if (moduleScripts.length !== 1) problems.push(`index.html must reference exactly one module script (found ${moduleScripts.length})`);
  for (const [, attrs, body] of scripts) {
    if (!/\bsrc\s*=/i.test(attrs)) problems.push('index.html has an inline <script>, which the content security policy forbids');
    else if (body.trim()) problems.push('index.html has a <script> with both src and inline body');
  }
  if (/<base\b/i.test(html)) problems.push('index.html contains a <base> element');
  if (/\son[a-z]+\s*=/i.test(html)) problems.push('index.html contains inline event handler attributes, which the content security policy forbids');
  if (/https?:\/\//i.test(html) || /(?:src|href)\s*=\s*["']\/\//i.test(html)) problems.push('index.html references an external URL');
  const refs = [...html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]).filter(isLocalRef);
  for (const ref of refs) {
    const key = ref.replace(/^\.\//, '').replace(/^\//, '');
    if (!keys.has(key)) problems.push(`index.html references a missing file: ${ref}`);
  }
  if (!refs.some((r) => /assets\/.+\.js$/.test(r))) problems.push('index.html does not reference a JavaScript bundle under assets/');
}

/** Hosts that appear as literal URLs in code. Unknown hosts fail the build because the app must not depend on other origins. */
export function checkExternalHosts(text, label, problems, warnings) {
  const hosts = new Set([...text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase()));
  for (const host of hosts) {
    if (ALLOWED_BUNDLE_HOSTS.has(host)) continue;
    if (KNOWN_UNREACHED_HOSTS.has(host)) {
      warnings.push(`${label} contains a literal URL for ${host} (drei's default Draco decoder path); the bundled GLB is uncompressed and does not request it`);
      continue;
    }
    problems.push(`${label} contains a URL for an unlisted host: ${host}`);
  }
}
