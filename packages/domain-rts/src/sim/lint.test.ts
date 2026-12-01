import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Source-text lint over packages/domain-rts/src/sim/**: the engine must stay deterministic and integer-only. Tests and the
 * test kit are exempt (they may time and print). Comments and string literals are blanked before matching, so prose may
 * mention a banned name.
 */
const dir = new URL('.', import.meta.url).pathname;

const sources = (): Array<{ file: string; text: string }> =>
  readdirSync(dir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'testkit.ts')
    .map((f) => ({ file: f, text: readFileSync(join(dir, f), 'utf8') }));

/** Replaces comments, string literals and regex literals by spaces, keeping line structure. */
export function blank(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i] as string;
    const n = src[i + 1];
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') (out += ' '), i++;
    } else if (c === '/' && n === '*') {
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) (out += src[i] === '\n' ? '\n' : ' '), i++;
      out += '  ';
      i += 2;
    } else if (c === "'" || c === '"' || c === '`') {
      out += ' ';
      i++;
      while (i < src.length && src[i] !== c) {
        if (src[i] === '\\') (out += ' '), i++;
        out += src[i] === '\n' ? '\n' : ' ';
        i++;
      }
      out += ' ';
      i++;
    } else out += c, i++;
  }
  return out;
}

const BANNED: Array<[RegExp, string]> = [
  [/\bDate\b/, 'Date'],
  [/\bperformance\b/, 'performance'],
  [/\bMath\.(random|sin|cos|tan|asin|acos|atan|atan2|sinh|cosh|tanh|pow|exp|expm1|log|log2|log10|log1p|hypot|cbrt|fround)\b/, 'non-integer or non-deterministic Math function'],
  [/\*\*/, 'exponent operator (use multiplication)'],
  [/\b(setTimeout|setInterval|setImmediate|requestAnimationFrame|queueMicrotask)\b/, 'timer'],
  [/\b(window|document|navigator|localStorage|sessionStorage|crypto)\b/, 'browser or host global'],
  [/\bfrom\s+['"](react|react-dom|three|node:[a-z/]+)['"]/, 'DOM or host import'],
  [/\bimport\s*\(/, 'dynamic import'],
  [/\b(process|globalThis|require)\b/, 'host global'],
  [/\bNumber\.parseFloat\b|\bparseFloat\b/, 'parseFloat'],
  [/(?<![\w.])\d+\.\d+(?![\w.])/, 'floating-point literal'],
  [/\b\d+e-\d+\b/i, 'floating-point literal'],
  [/\bFloat(32|64)Array\b/, 'float typed array'],
];

describe('sim source lint (fixed-point, no banned APIs)', () => {
  const files = sources();

  it('covers every sim source file', () => {
    expect(files.length).toBeGreaterThanOrEqual(14);
    expect(files.map((f) => f.file)).toContain('engine.ts');
  });

  for (const [re, why] of BANNED) {
    it(`no ${why}`, () => {
      const hits: string[] = [];
      for (const { file, text } of files) {
        blank(text)
          .split('\n')
          .forEach((line, i) => {
            if (re.test(line)) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 100)}`);
          });
      }
      // path.ts keeps its A* open-list key in a Float64Array: integers only, packed above 2^32, so 64-bit floats are the right container.
      const allowed = why === 'float typed array' ? hits.filter((h) => !h.startsWith('path.ts:')) : hits;
      expect(allowed).toEqual([]);
    });
  }

  it('the blanking helper hides comments and strings but keeps code', () => {
    const t = blank("const a = 'Date.now()'; // Math.random()\n/* Math.sin */ const b = Math.imul(2, 3);");
    expect(t).not.toMatch(/Date|random|sin/);
    expect(t).toMatch(/Math\.imul\(2, 3\)/);
  });

  it('the lint itself catches what it should', () => {
    const bad = blank('const t = Date.now() + Math.random() * 2 ** 3 + 1.5;');
    expect(BANNED.filter(([re]) => re.test(bad)).length).toBeGreaterThanOrEqual(4);
  });
});
