import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = join(here, '..');
const sources = readdirSync(here).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f));
const specifiers = (file: string): string[] => [...readFileSync(join(here, file), 'utf8').matchAll(/(?:from\s*|import\s*\(\s*|import\s+)(['"])([^'"\n]+)\1/g)].map((m) => m[2]!);

describe('CrewCraft import graph (T-129, T-193)', () => {
  it('imports only core, surface, react, zod and its own files: no timeline, no host, no other domain', () => {
    const all = sources.flatMap((f) => specifiers(f).map((s) => ({ f, s })));
    expect(all.length).toBeGreaterThan(10);
    const bad = all.filter(({ s }) => !(s.startsWith('./') || ['@directorcraft/core', '@directorcraft/surface', 'react', 'zod'].includes(s)));
    expect(bad).toEqual([]);
    expect(all.filter(({ s }) => /widget-timeline|apps\/host|domain-film|domain-aws|three/.test(s))).toEqual([]);
  });

  it('declares no dependency on the timeline widget or the host', () => {
    const pj = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
    expect(Object.keys(pj.dependencies).filter((d) => d.startsWith('@directorcraft/')).sort()).toEqual(['@directorcraft/core', '@directorcraft/surface']);
  });
});
