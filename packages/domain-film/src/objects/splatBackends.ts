/**
 * Splat renderers are add-ons: each one says whether it can draw a given splat in this canvas, loads its own code only when it is chosen,
 * and builds a three.js object for one placement. The built-in renderer (`splatMesh.ts`, WebGL2, always bundled) is the last entry and the
 * fallback: when a better renderer is not available here, fails to load or throws while building, the stage draws with the built-in one and
 * the 3D Objects list says why.
 *
 * Registering more (for example Spark on the WebGL stage, Radix on a WebGPU stage) is one `registerSplatBackend` call; nothing else changes.
 * The order of registration is the order of preference.
 */
import type { Object3D } from 'three';
import { SplatMesh, splatTextures, unpackSplats, type SplatTextures } from './splatMesh';

/** What a backend may check before it is chosen. */
export interface SplatContext {
  /** 'webgl2' for the current stage; 'webgpu' for a stage that runs three's WebGPU renderer. */
  readonly api: 'webgl2' | 'webgpu';
  /** Splats in the file. */
  readonly count: number;
  /** The user asked for the best splat quality the browser can give. */
  readonly highQuality: boolean;
}

/** A splat file ready for any backend: the `.splat` rows, and the built-in renderer's textures (made once per file). */
export interface PreparedSplat {
  readonly rows: Uint8Array;
  readonly count: number;
  builtin(): SplatTextures;
}

export function prepareSplat(rows: Uint8Array): PreparedSplat {
  let textures: SplatTextures | undefined;
  return { rows, count: Math.floor(rows.length / 32), builtin: () => (textures ??= splatTextures(unpackSplats(rows))) };
}

export interface SplatDrawing {
  readonly object: Object3D;
  dispose(): void;
}

export interface SplatBackend {
  readonly id: string;
  /** Shown in the 3D Objects list ("Drawn with: ..."). */
  readonly label: string;
  /** True, or plain words saying why not here (for example "needs WebGPU"). Must not load anything. */
  supports(ctx: SplatContext): true | string;
  /** Loads the backend's code (a dynamic import). Called at most once; a rejection makes the stage fall back. */
  load(): Promise<void>;
  /** One drawing of one placement. `renderer` is the canvas's three.js renderer, for backends that need it. */
  create(splat: PreparedSplat, renderer: unknown): SplatDrawing;
}

export const BUILTIN_SPLATS: SplatBackend = {
  id: 'builtin',
  label: 'Built-in splat renderer',
  supports: (ctx) => (ctx.api === 'webgl2' ? true : 'draws on the WebGL stage only'),
  load: () => Promise.resolve(),
  create(splat) {
    const mesh = new SplatMesh(splat.builtin());
    return { object: mesh, dispose: () => mesh.dispose() };
  },
};

const backends: SplatBackend[] = [];
const loads = new Map<string, Promise<void>>();

/** Add a renderer, ahead of the ones already registered except the built-in one (which always stays last). */
export function registerSplatBackend(b: SplatBackend): () => void {
  if (b.id === BUILTIN_SPLATS.id || backends.some((x) => x.id === b.id)) return () => undefined;
  backends.push(b);
  return () => {
    const i = backends.indexOf(b);
    if (i >= 0) backends.splice(i, 1);
    loads.delete(b.id);
  };
}

export const splatBackends = (): readonly SplatBackend[] => [...backends, BUILTIN_SPLATS];

export interface SplatChoice {
  readonly drawing: SplatDrawing;
  readonly backend: SplatBackend;
  /** Why a preferred renderer was passed over, in plain words, or null when the first choice drew it. */
  readonly fellBack: string | null;
}

/**
 * Draw with the first renderer that supports this splat here and loads and builds without an error. The built-in renderer is tried last
 * and, on the WebGL stage, always succeeds or throws its own error (which the caller shows).
 */
export async function drawSplat(splat: PreparedSplat, ctx: SplatContext, renderer: unknown): Promise<SplatChoice> {
  const passed: string[] = [];
  for (const b of splatBackends()) {
    const ok = b.supports(ctx);
    if (ok !== true) {
      if (b !== BUILTIN_SPLATS && ctx.highQuality) passed.push(`${b.label}: ${ok}`);
      continue;
    }
    try {
      let p = loads.get(b.id);
      if (!p) {
        p = b.load();
        loads.set(b.id, p);
        p.catch(() => loads.delete(b.id));
      }
      await p;
      return { drawing: b.create(splat, renderer), backend: b, fellBack: passed.length ? passed.join('; ') : null };
    } catch (e) {
      if (b === BUILTIN_SPLATS) throw e;
      passed.push(`${b.label} could not draw it (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  throw new Error(passed.join('; ') || 'No splat renderer can draw here.');
}
