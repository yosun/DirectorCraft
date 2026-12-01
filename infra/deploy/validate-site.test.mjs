import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkExternalHosts, validateSite } from './validate-site.mjs';

const ACCOUNT = '123456789012'; // placeholder: the real account id lives only in infra/hosting.config.json
let dir;

const GOOD_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>DirectorCraft</title>
    <script type="module" crossorigin src="/assets/index-grLmB4S9.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/index-DWgzPS-s.css">
  </head>
  <body><div id="root"></div></body>
</html>
`;

/** Writes a minimal, valid site. Tests replace one piece at a time to show each failure. */
function writeSite(files = {}) {
  const base = {
    'index.html': GOOD_HTML,
    'assets/index-grLmB4S9.js': 'console.log("app");',
    'assets/index-DWgzPS-s.css': 'body{margin:0}',
    'assets/woman-casual-BgtAHjZX.glb': 'glTF',
  };
  for (const [rel, content] of Object.entries({ ...base, ...files })) {
    if (content === null) continue;
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return dir;
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dc-validate-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('validateSite', () => {
  it('accepts a valid site and reports the index hash', () => {
    const report = validateSite(writeSite(), { accountId: ACCOUNT });
    expect(report.problems).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.indexSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(report.files.map((f) => f.key)).toContain('assets/index-grLmB4S9.js');
  });

  it('refuses an inline script, because the content security policy blocks it', () => {
    const html = GOOD_HTML.replace('</head>', '<script>window.x = 1;</script></head>');
    const report = validateSite(writeSite({ 'index.html': html }), { accountId: ACCOUNT });
    expect(report.ok).toBe(false);
    expect(report.problems.join('\n')).toMatch(/inline <script>/);
  });

  it('refuses inline event handlers and external references in index.html', () => {
    const html = GOOD_HTML.replace('<body>', '<body onload="alert(1)"><img src="https://cdn.example.com/x.png">');
    const report = validateSite(writeSite({ 'index.html': html }), { accountId: ACCOUNT });
    expect(report.problems.join('\n')).toMatch(/inline event handler/);
    expect(report.problems.join('\n')).toMatch(/external URL/);
  });

  it('refuses a reference to a file that is not in the build', () => {
    const report = validateSite(writeSite({ 'assets/index-grLmB4S9.js': null }), { accountId: ACCOUNT });
    expect(report.problems.join('\n')).toMatch(/missing file: \/assets\/index-grLmB4S9\.js/);
  });

  it('refuses source maps, dot-files and file types the site does not serve', () => {
    const report = validateSite(writeSite({ 'assets/index-grLmB4S9.js.map': '{}', '.env': 'X=1', 'notes.md': '# n' }), { accountId: ACCOUNT });
    const text = report.problems.join('\n');
    expect(text).toMatch(/source map must not be deployed/);
    expect(text).toMatch(/dot-file/);
    expect(text).toMatch(/unexpected file type/);
  });

  it('refuses an asset under assets/ whose name carries no content hash', () => {
    const report = validateSite(writeSite({ 'assets/app.js': 'x' }), { accountId: ACCOUNT });
    expect(report.problems.join('\n')).toMatch(/without a content hash/);
  });

  it('refuses a credential-shaped string anywhere in the build', () => {
    const report = validateSite(writeSite({ 'assets/index-grLmB4S9.js': 'const k = "AKIAABCDEFGHIJKLMNOP";' }), { accountId: ACCOUNT });
    expect(report.problems.join('\n')).toMatch(/AWS access key id/);
  });

  it('refuses the AWS account id in the build', () => {
    const report = validateSite(writeSite({ 'assets/index-grLmB4S9.js': `const a = "${ACCOUNT}";` }), { accountId: ACCOUNT });
    expect(report.problems.join('\n')).toMatch(/AWS account id/);
  });

  it('refuses a GLB over the 3 MB cap', () => {
    const big = Buffer.alloc(3 * 1024 * 1024 + 1, 1);
    const report = validateSite(writeSite({ 'assets/woman-casual-BgtAHjZX.glb': big }), { accountId: ACCOUNT });
    expect(report.problems.join('\n')).toMatch(/GLB over/);
  });

  it('reports a missing build directory as a problem, not an exception', () => {
    const report = validateSite(path.join(dir, 'does-not-exist'), { accountId: ACCOUNT });
    expect(report.ok).toBe(false);
    expect(report.problems[0]).toMatch(/Run the build first/);
  });
});

describe('checkExternalHosts', () => {
  it('allows library namespaces and documentation strings', () => {
    const problems = [];
    const warnings = [];
    checkExternalHosts('ns="http://www.w3.org/2000/svg" doc="https://react.dev/errors/1"', 'app.js', problems, warnings);
    expect(problems).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('treats the drei Draco decoder path as a warning, because the bundled model never needs it', () => {
    const problems = [];
    const warnings = [];
    checkExternalHosts('decoder="https://www.gstatic.com/draco/versioned/decoders/1.5.5/"', 'app.js', problems, warnings);
    expect(problems).toEqual([]);
    expect(warnings).toHaveLength(1);
  });

  it('fails on any other host, because the app must not depend on a third-party origin', () => {
    const problems = [];
    checkExternalHosts('fetch("https://api.example.org/v1")', 'app.js', problems, []);
    expect(problems.join('\n')).toMatch(/api\.example\.org/);
  });
});
