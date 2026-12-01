import { cpSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { check } from './check-imports.mjs';

const repo = resolve(import.meta.dirname, '..');

function fixture() {
  const tmp = join(repo, '.tmp');
  mkdirSync(tmp, { recursive: true });
  const root = mkdtempSync(join(tmp, 'imp-'));
  for (const d of ['packages', 'apps', 'e2e']) {
    cpSync(join(repo, d), join(root, d), { recursive: true, filter: (s) => !s.includes('node_modules') });
  }
  return root;
}

describe('check-imports', () => {
  it('passes on the repo', () => {
    expect(check(repo)).toEqual([]);
  });
  it('flags deep import, forbidden edge, core DOM/nondeterminism and exports leak', () => {
    const root = fixture();
    writeFileSync(join(root, 'packages/domain-film/src/bad.ts'), `import x from '@directorcraft/core/src/schema';\nimport y from '@directorcraft/domain-aws';\n`);
    writeFileSync(join(root, 'packages/domain-crew/src/bad.ts'), `import t from '@directorcraft/widget-timeline';\n`);
    writeFileSync(join(root, 'packages/core/src/bad.ts'), `import R from 'react';\nexport const t = Date.now();\n`);
    const pj = JSON.parse(readFileSync(join(root, 'packages/surface/package.json'), 'utf8'));
    pj.exports['./deep'] = './src/deep.ts';
    writeFileSync(join(root, 'packages/surface/package.json'), JSON.stringify(pj));
    const errs = check(root).join('\n');
    expect(errs).toMatch(/deep import "@directorcraft\/core\/src\/schema"/);
    expect(errs).toMatch(/domain-film may not import @directorcraft\/domain-aws/);
    expect(errs).toMatch(/domain-crew may not import @directorcraft\/widget-timeline/);
    expect(errs).toMatch(/core may not import "react"/);
    expect(errs).toMatch(/core must not use Date\.now/);
    expect(errs).toMatch(/surface: exports exposes deep path/);
  });
  it('keeps domain-rts to core and surface, and addon-art to core only', () => {
    const root = fixture();
    writeFileSync(join(root, 'packages/domain-rts/src/bad.ts'), `import a from '@directorcraft/domain-aws';\nimport b from '@directorcraft/addon-art';\nimport c from '@directorcraft/surface/src/x';\n`);
    writeFileSync(join(root, 'packages/addon-art/src/bad.ts'), `import s from '@directorcraft/surface';\nimport d from '@directorcraft/domain-rts';\n`);
    const errs = check(root).join('\n');
    expect(errs).toMatch(/domain-rts may not import @directorcraft\/domain-aws/);
    expect(errs).toMatch(/domain-rts may not import @directorcraft\/addon-art/);
    expect(errs).toMatch(/deep import "@directorcraft\/surface\/src\/x"/);
    expect(errs).toMatch(/addon-art may not import @directorcraft\/surface/);
    expect(errs).toMatch(/addon-art may not import @directorcraft\/domain-rts/);
  });
});
