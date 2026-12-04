import * as THREE from 'three';
import type { CanvasLike, CreateCanvas, Ctx2D } from '../render/canvasTypes';
import { ShelfPacker } from './entities3d-math';

/**
 * Sprite atlas: a few big canvases (pages), each uploaded as one texture, so every sprite on a page is drawn by one instanced draw
 * call. A sprite is painted into a free cell once (by the caller's `paint`) and found again by its key. When every page is full the
 * page used least recently is wiped and reused, and `generation` goes up so the layer knows to look its sprites up again.
 */
export interface AtlasRegion {
  readonly page: AtlasPage;
  /** Top-left texel and size of the picture (gutter excluded). */
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  /** False once the page was wiped: the picture is gone. */
  valid: boolean;
}

export class AtlasPage {
  readonly canvas: CanvasLike;
  readonly g: Ctx2D;
  readonly texture: THREE.CanvasTexture;
  readonly packer: ShelfPacker;
  readonly regions = new Map<string, AtlasRegion>();
  lastUsed = 0;
  dirty = true;

  constructor(
    readonly index: number,
    readonly size: number,
    gutter: number,
    createCanvas: CreateCanvas,
  ) {
    this.canvas = createCanvas(size, size);
    this.g = this.canvas.getContext('2d') as Ctx2D;
    this.packer = new ShelfPacker(size, gutter);
    const t = new THREE.CanvasTexture(this.canvas as unknown as HTMLCanvasElement);
    t.colorSpace = THREE.SRGBColorSpace;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = 4;
    this.texture = t;
  }

  wipe(): void {
    for (const r of this.regions.values()) r.valid = false;
    this.regions.clear();
    this.packer.reset();
    this.g.clearRect(0, 0, this.size, this.size);
    this.dirty = true;
  }
}

export interface AtlasOptions {
  readonly size?: number;
  readonly maxPages?: number;
  readonly gutter?: number;
}

export class SpriteAtlas {
  readonly pages: AtlasPage[] = [];
  /** Goes up every time a page is wiped. */
  generation = 0;
  /** Pictures painted since creation (tests and the done report). */
  painted = 0;
  private readonly size: number;
  private readonly maxPages: number;
  private readonly gutter: number;

  constructor(
    private readonly createCanvas: CreateCanvas,
    opts: AtlasOptions = {},
  ) {
    this.size = opts.size ?? 2048;
    this.maxPages = opts.maxPages ?? 4;
    this.gutter = opts.gutter ?? 4;
  }

  /** The picture under `key` if it is in the atlas. */
  peek(key: string, stamp: number): AtlasRegion | undefined {
    for (const p of this.pages) {
      const r = p.regions.get(key);
      if (r) {
        p.lastUsed = stamp;
        return r;
      }
    }
    return undefined;
  }

  /** Reserves a cell of `w` x `h` texels for `key` and lets `paint` draw into it at its top-left. */
  add(key: string, w: number, h: number, stamp: number, paint: (g: Ctx2D, x: number, y: number) => void): AtlasRegion {
    let at: { page: AtlasPage; x: number; y: number } | null = null;
    for (let i = this.pages.length - 1; i >= 0 && !at; i--) {
      const p = this.pages[i] as AtlasPage;
      const r = p.packer.alloc(w, h);
      if (r) at = { page: p, ...r };
    }
    if (!at && this.pages.length < this.maxPages) {
      const p = new AtlasPage(this.pages.length, this.size, this.gutter, this.createCanvas);
      this.pages.push(p);
      const r = p.packer.alloc(w, h);
      if (r) at = { page: p, ...r };
    }
    if (!at) {
      let lru = this.pages[0] as AtlasPage;
      for (const p of this.pages) if (p.lastUsed < lru.lastUsed) lru = p;
      lru.wipe();
      this.generation++;
      const r = lru.packer.alloc(w, h);
      if (!r) throw new Error(`sprite ${w}x${h} does not fit an atlas page of ${this.size}`);
      at = { page: lru, ...r };
    }
    const region: AtlasRegion = { page: at.page, x: at.x, y: at.y, w, h, valid: true };
    paint(at.page.g, at.x, at.y);
    at.page.regions.set(key, region);
    at.page.lastUsed = stamp;
    at.page.dirty = true;
    this.painted++;
    return region;
  }

  /** Tells three which pages changed since the last call (one texture upload per changed page). */
  flush(): void {
    for (const p of this.pages) {
      if (p.dirty) {
        p.texture.needsUpdate = true;
        p.dirty = false;
      }
    }
  }

  /** Drops every picture (the theme changed, so every sprite is stale). */
  clear(): void {
    for (const p of this.pages) p.wipe();
    this.generation++;
  }

  get count(): number {
    let n = 0;
    for (const p of this.pages) n += p.regions.size;
    return n;
  }

  dispose(): void {
    for (const p of this.pages) p.texture.dispose();
    this.pages.length = 0;
  }
}
