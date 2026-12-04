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
  it('checks a new packages/domain-* with no edit to the script, and fails closed on a package with no rule', () => {
    const root = fixture();
    const mkPkg = (name, deps) => {
      mkdirSync(join(root, 'packages', name, 'src'), { recursive: true });
      writeFileSync(join(root, 'packages', name, 'package.json'), JSON.stringify({ name: `@directorcraft/${name}`, exports: { '.': './src/index.ts' }, dependencies: deps }));
      writeFileSync(join(root, 'packages', name, 'src/index.ts'), `import a from '@directorcraft/domain-film';\nexport const x = a;\n`);
    };
    mkPkg('domain-newapp', { '@directorcraft/core': 'workspace:*', '@directorcraft/domain-aws': 'workspace:*' });
    mkPkg('mystery', {});
    const errs = check(root).join('\n');
    expect(errs).toMatch(/domain-newapp may not import @directorcraft\/domain-film/);
    expect(errs).toMatch(/domain-newapp: package.json depends on @directorcraft\/domain-aws, not allowed/);
    expect(errs).toMatch(/mystery: no import rule/);
  });
  it('allows the one sanctioned sub-entry (surface/registrations) and still flags every other deep path', () => {
    const root = fixture();
    writeFileSync(join(root, 'packages/domain-film/src/ok.ts'), `import { surfacePanel } from '@directorcraft/surface/registrations';\nexport const x = surfacePanel;\n`);
    expect(check(root).filter((e) => e.includes('ok.ts'))).toEqual([]);
    writeFileSync(join(root, 'packages/domain-film/src/bad2.ts'), `import a from '@directorcraft/surface/camera';\nimport b from '@directorcraft/core/registrations';\nimport c from '@directorcraft/surface/registrations/x';\n`);
    const errs = check(root).filter((e) => e.includes('bad2.ts')).join('\n');
    expect(errs).toMatch(/deep import "@directorcraft\/surface\/camera"/);
    expect(errs).toMatch(/deep import "@directorcraft\/core\/registrations"/);
    expect(errs).toMatch(/deep import "@directorcraft\/surface\/registrations\/x"/);
    const pj = JSON.parse(readFileSync(join(root, 'packages/surface/package.json'), 'utf8'));
    pj.exports['./camera'] = './src/camera.ts';
    writeFileSync(join(root, 'packages/surface/package.json'), JSON.stringify(pj));
    expect(check(root).join('\n')).toMatch(/surface: exports exposes deep path "\.\/camera"/);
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
