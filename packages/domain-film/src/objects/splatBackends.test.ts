import { describe, expect, it } from 'vitest';
import { Object3D } from 'three';
import { BUILTIN_SPLATS, drawSplat, prepareSplat, registerSplatBackend, splatBackends, type SplatBackend } from './splatBackends';

const rows = new Uint8Array(32 * 4);
const ctx = { api: 'webgl2' as const, count: 4, highQuality: true };
const fake = (id: string, o: Partial<SplatBackend> = {}): SplatBackend & { created: number } => {
  const b = {
    id,
    label: `${id} renderer`,
    created: 0,
    supports: () => true as const,
    load: () => Promise.resolve(),
    create() {
      b.created++;
      return { object: new Object3D(), dispose: () => undefined };
    },
    ...o,
  };
  return b;
};

describe('splat renderers are add-ons with the built-in one as the fallback', () => {
  it('the built-in renderer is always last, and is used when nothing else is registered', async () => {
    expect(splatBackends().map((b) => b.id)).toEqual(['builtin']);
    const off = registerSplatBackend(fake('spark'));
    expect(splatBackends().map((b) => b.id)).toEqual(['spark', 'builtin']);
    off();
    expect(splatBackends()).toEqual([BUILTIN_SPLATS]);
  });

  it('a preferred renderer that can draw here draws', async () => {
    const spark = fake('spark');
    const off = registerSplatBackend(spark);
    const c = await drawSplat(prepareSplat(rows), ctx, null);
    expect([c.backend.id, c.fellBack, spark.created]).toEqual(['spark', null, 1]);
    off();
  });

  it('falls back when a renderer is not available here, fails to load, or throws while building, and says why', async () => {
    const offs = [
      registerSplatBackend(fake('radix', { supports: () => 'needs WebGPU' })),
      registerSplatBackend(fake('broken', { load: () => Promise.reject(new Error('chunk failed')) })),
      registerSplatBackend(fake('throws', { create: () => { throw new Error('shader did not compile'); } })),
    ];
    // The built-in renderer builds in node too: three.js objects need no WebGL context until they are drawn.
    const c = await drawSplat(prepareSplat(rows), ctx, null).catch((e: Error) => e);
    expect(c).not.toBeInstanceOf(Error);
    const choice = c as Awaited<ReturnType<typeof drawSplat>>;
    expect(choice.backend.id).toBe('builtin');
    expect(choice.fellBack).toBe('radix renderer: needs WebGPU; broken renderer could not draw it (chunk failed); throws renderer could not draw it (shader did not compile)');
    choice.drawing.dispose();
    offs.forEach((f) => f());
  });

  it('cannot replace the built-in renderer or register one id twice', () => {
    const off = registerSplatBackend(fake('builtin'));
    expect(splatBackends().map((b) => b.id)).toEqual(['builtin']);
    off();
    const a = registerSplatBackend(fake('spark'));
    registerSplatBackend(fake('spark'));
    expect(splatBackends().map((b) => b.id)).toEqual(['spark', 'builtin']);
    a();
  });
});
