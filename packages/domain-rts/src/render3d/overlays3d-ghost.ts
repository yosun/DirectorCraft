import * as THREE from 'three';
import type { CanvasLike, CreateCanvas, Ctx2D } from '../render/canvasTypes';
import { buildingPalette, paintDescriptor, placeholderArt, styleOfRuleset, type ArtPalette } from '../render/placeholderArt';
import type { Ruleset } from '../ruleset';
import { tokensKey, type RtsTokens } from '../render/tokens';
import { BILLBOARD_TILT, footprintBaseZ, footprintBillboard } from './entities3d-math';

/**
 * The placement ghost's building: the same placeholder art the entity layer paints for a finished building, drawn once into a canvas
 * texture per (role, footprint, owner, theme) and stood on the footprint the way the entity layer stands a building (stretched over
 * the footprint, leaning back with the camera, bottom edge on the front of the footprint).
 */

/** The four corners (bottom-left, bottom-right, top-right, top-left) of a footprint billboard, as x y z triples, in `out`. */
export function ghostCorners(tx: number, ty: number, fw: number, fh: number, ground: number, pitchRad: number, out: Float32Array): Float32Array {
  const size = footprintBillboard(fw, fh);
  const tilt = pitchRad * BILLBOARD_TILT;
  const ux = 0;
  const uy = Math.cos(tilt);
  const uz = -Math.sin(tilt);
  const cx = tx + fw / 2;
  const bz = footprintBaseZ(ty + fh / 2, fh);
  const hw = size.w / 2;
  const set = (i: number, x: number, y: number, z: number): void => {
    out[i * 3] = x;
    out[i * 3 + 1] = y;
    out[i * 3 + 2] = z;
  };
  set(0, cx - hw, ground, bz);
  set(1, cx + hw, ground, bz);
  set(2, cx + hw + ux * size.h, ground + uy * size.h, bz + uz * size.h);
  set(3, cx - hw + ux * size.h, ground + uy * size.h, bz + uz * size.h);
  return out;
}

/** Mix of white towards `c` by `k`: the tint a translucent ghost is multiplied by (linear colour). */
export const tintOf = (c: readonly [number, number, number], k: number): [number, number, number] => [1 + (c[0] - 1) * k, 1 + (c[1] - 1) * k, 1 + (c[2] - 1) * k];

export class GhostSprites {
  private readonly cache = new Map<string, THREE.CanvasTexture | null>();
  private tkey = '';
  private pal: ArtPalette | null = null;
  private palOwner = -2;
  private readonly style;

  constructor(
    private readonly ruleset: Ruleset,
    private readonly createCanvas: CreateCanvas,
  ) {
    this.style = styleOfRuleset(ruleset.id);
  }

  /** Texture of the building `role` with footprint fw x fh for `owner`, painted on first use. Null when it cannot be painted. */
  texture(role: string, fw: number, fh: number, owner: number, tk: RtsTokens): THREE.CanvasTexture | null {
    const key = tokensKey(tk);
    if (key !== this.tkey) {
      this.clear();
      this.tkey = key;
    }
    const id = `${role}|${fw}x${fh}|${owner}`;
    const hit = this.cache.get(id);
    if (hit !== undefined) return hit;
    let tex: THREE.CanvasTexture | null = null;
    try {
      if (!this.pal || this.palOwner !== owner) {
        this.pal = buildingPalette(tk, this.style, Math.max(0, owner));
        this.palOwner = owner;
      }
      const d = placeholderArt(role as never, this.style, { facing: 's', pose: { state: 'idle', frame: 0 }, footprint: { w: Math.max(1, fw), h: Math.max(1, fh) }, stage: 0 });
      const ppu = 2;
      const c: CanvasLike = this.createCanvas(Math.ceil(d.cell.w * ppu), Math.ceil(d.cell.h * ppu));
      paintDescriptor(c.getContext('2d') as Ctx2D, d, this.pal, ppu, false);
      tex = new THREE.CanvasTexture(c as unknown as HTMLCanvasElement);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;
    } catch {
      tex = null;
    }
    this.cache.set(id, tex);
    return tex;
  }

  clear(): void {
    for (const t of this.cache.values()) t?.dispose();
    this.cache.clear();
    this.pal = null;
    this.palOwner = -2;
  }
}
