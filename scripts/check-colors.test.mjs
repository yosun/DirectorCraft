import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXCEPTIONS, check } from './check-colors.mjs';

const repo = resolve(import.meta.dirname, '..');

describe('T-219: renderers use theme CSS variables only (grep check)', () => {
  it('finds no hard-coded colour outside token files and documented exceptions', () => {
    expect(check(repo)).toEqual([]);
  });

  it('every documented exception names an existing file and a reason', () => {
    for (const [file, why] of Object.entries(EXCEPTIONS)) {
      expect(existsSync(join(repo, file)), file).toBe(true);
      expect(why.length, file).toBeGreaterThan(10);
    }
  });

  it('flags hex, rgb() and named colours in a renderer, but not token fallbacks', () => {
    const tmp = join(repo, '.tmp');
    mkdirSync(tmp, { recursive: true });
    const root = mkdtempSync(join(tmp, 'col-'));
    cpSync(join(repo, 'packages'), join(root, 'packages'), { recursive: true, filter: (s) => !s.includes('node_modules') });
    writeFileSync(
      join(root, 'packages/domain-crew/src/bad.tsx'),
      [
        "export const a = { fill: '#ff0000' };",
        "export const b = 'rgba(1,2,3,.5)';",
        "export const c = { color: 'white' };",
        "export const ok = 'var(--dc-text, #fff)'; // fallback next to a token is allowed",
        '// #123456 in a comment is ignored',
      ].join('\n'),
    );
    const errs = check(root);
    expect(errs.filter((e) => e.includes('domain-crew/src/bad.tsx'))).toHaveLength(3);
    expect(errs.join('\n')).toMatch(/hex colour/);
    expect(errs.join('\n')).toMatch(/rgb\(\)\/hsl\(\) colour/);
    expect(errs.join('\n')).toMatch(/named colour/);
  });

  it('scans a new packages/domain-* without any edit to the script', () => {
    const tmp = join(repo, '.tmp');
    mkdirSync(tmp, { recursive: true });
    const root = mkdtempSync(join(tmp, 'col-new-'));
    mkdirSync(join(root, 'packages/domain-newapp/src'), { recursive: true });
    for (const p of ['surface', 'widget-timeline']) mkdirSync(join(root, 'packages', p, 'src'), { recursive: true });
    writeFileSync(join(root, 'packages/domain-newapp/src/view.tsx'), "export const c = { fill: '#abcdef' };\n");
    expect(check(root).join('\n')).toMatch(/domain-newapp\/src\/view\.tsx:1 hex colour/);
  });
});
