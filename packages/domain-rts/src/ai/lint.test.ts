import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The same source lint the sim has (sim/lint.test.ts), run over src/ai/**: the AI is part of the deterministic engine, so it
 * may not use a clock, `Math.random`, floats, timers or host globals. Tests and the test kit are exempt. Comments and string
 * literals are blanked before matching, so prose may mention a banned name.
 */
const dir = new URL('.', import.meta.url).pathname;

const sources = (): Array<{ file: string; text: string }> =>
  readdirSync(dir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'testkit.ts')
    .map((f) => ({ file: f, text: readFileSync(join(dir, f), 'utf8') }));

function blank(src: string): string {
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
  [/\bMath\.(round|ceil)\b/, 'rounding of a non-integer (state is integer; use trunc or floor on integers)'],
  [/\.sort\(\s*\)/, 'sort without a comparator (string order)'],
];

describe('AI source lint (fixed-point, no banned APIs)', () => {
  const files = sources();
  it('covers every AI source file', () => {
    expect(files.length).toBeGreaterThanOrEqual(15);
    expect(files.map((f) => f.file)).toEqual(expect.arrayContaining(['system.ts', 'view.ts', 'army.ts', 'production.ts', 'economy.ts']));
  });
  for (const [re, why] of BANNED)
    it(`no ${why}`, () => {
      const hits: string[] = [];
      for (const { file, text } of files)
        blank(text)
          .split('\n')
          .forEach((line, i) => {
            if (re.test(line)) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 100)}`);
          });
      expect(hits).toEqual([]);
    });
  it('the engine PRNG is the only source of randomness: no other generator is imported', () => {
    const rng = files.filter((f) => /\brngStep\b|\bnextRandom\b|\brandomInt\b/.test(blank(f.text))).map((f) => f.file);
    expect(rng.sort()).toEqual(['create.ts', 'system.ts']);
  });
});
