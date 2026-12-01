import type { CanvasLike, CreateCanvas, Ctx2D } from './canvasTypes';

/**
 * A 2D context that draws nothing and counts calls, for tests and the perf harness (no DOM needed). Every method call is
 * counted by name; "draw ops" are the calls that put pixels down (fill, stroke, fillRect, drawImage, ...), the number a real
 * browser's raster cost follows. Property writes (fillStyle, lineWidth, ...) are stored and not counted.
 */
export const DRAW_OPS = ['fill', 'stroke', 'fillRect', 'strokeRect', 'drawImage', 'fillText', 'putImageData', 'clip'] as const;

export interface FakeCtx {
  readonly calls: Map<string, number>;
  /** Arguments of recorded methods (see `createFakeCtx({ record })`), in call order. */
  readonly log: Array<{ readonly op: string; readonly args: readonly unknown[] }>;
  /** Every image buffer `createImageData` handed out (the fog layer keeps and rewrites one). */
  readonly images: Array<{ readonly width: number; readonly height: number; readonly data: Uint8ClampedArray }>;
  /** Total draw ops since the last `resetCounts`. */
  drawOps(): number;
  total(): number;
  resetCounts(): void;
}

export function createFakeCtx(opts: { readonly record?: readonly string[] } = {}): Ctx2D & FakeCtx {
  const calls = new Map<string, number>();
  const log: FakeCtx['log'] = [];
  const images: FakeCtx['images'] = [];
  const record = new Set(opts.record ?? []);
  const props: Record<string, unknown> = { fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: 'butt', globalAlpha: 1, font: '', imageSmoothingEnabled: true };
  const extra: FakeCtx = {
    calls,
    log,
    images,
    drawOps: () => DRAW_OPS.reduce((n, k) => n + (calls.get(k) ?? 0), 0),
    total: () => [...calls.values()].reduce((a, b) => a + b, 0),
    resetCounts: () => {
      calls.clear();
      log.length = 0;
    },
  };
  return new Proxy({} as Ctx2D & FakeCtx, {
    get(_t, prop: string) {
      if (prop in extra) return (extra as unknown as Record<string, unknown>)[prop];
      if (prop in props) return props[prop];
      if (prop === 'createImageData') {
        return (w: number, h: number) => {
          calls.set(prop, (calls.get(prop) ?? 0) + 1);
          const img = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
          images.push(img);
          return img;
        };
      }
      if (prop === 'measureText') return (s: string) => ({ width: s.length * 6 });
      return (...a: unknown[]) => {
        calls.set(prop, (calls.get(prop) ?? 0) + 1);
        if (record.has(prop)) log.push({ op: prop, args: a });
      };
    },
    set(_t, prop: string, v) {
      props[prop] = v;
      return true;
    },
  });
}

export interface FakeCanvasFactory {
  readonly create: CreateCanvas;
  /** Every canvas made so far (terrain chunks, sprites, fog layer). */
  readonly made: Array<CanvasLike & { readonly ctx: Ctx2D & FakeCtx }>;
}

export function createFakeCanvasFactory(): FakeCanvasFactory {
  const made: FakeCanvasFactory['made'] = [];
  return {
    made,
    create(w, h) {
      const ctx = createFakeCtx();
      const c = { width: w, height: h, ctx, getContext: () => ctx as Ctx2D };
      made.push(c);
      return c;
    },
  };
}
