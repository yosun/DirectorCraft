import type { Ruleset } from '../ruleset/schema';
import type { ArtImage, ArtPack, CanvasLike, CreateCanvas, Ctx2D } from '../render/canvasTypes';
import { shade, toCss, type RGB } from '../render/color';
import {
  buildPalette,
  buildingPalette,
  descriptorBounds,
  paintDescriptor,
  placeholderArt,
  styleOfRuleset,
  unitArt,
  type ArtDescriptor,
  type ArtPalette,
  type ArtStyle,
} from '../render/placeholderArt';
import { slotOf, type SpriteSpec } from '../render/sprites';
import { tokensKey, teamColour, type RtsTokens } from '../render/tokens';
import type { SpriteAtlas, AtlasRegion } from './entities3d-atlas';
import { cellTexels, packKey, placeholderKey, placeholderPpu, unitBody, type Bounds } from './entities3d-math';

/** What the painter needs to know about the thing a sprite is for. */
export interface SpriteSubject {
  readonly owner: number;
  readonly fw: number;
  readonly fh: number;
}

export interface ResolvedSprite {
  readonly region: AtlasRegion;
  /** Art cell size in art pixels (32 px = 1 tile): what a unit quad is sized from. */
  readonly cellW: number;
  readonly cellH: number;
  /** True when the picture came from the art pack, false for the placeholder art. */
  readonly pack: boolean;
}

interface Resolved {
  region: AtlasRegion;
  cellW: number;
  cellH: number;
  pack: boolean;
}

/**
 * Paints sprites into the atlas, from the art pack when it has the slot and from the placeholder art otherwise: the same choice, the
 * same picture and the same one-pixel outline the 2D renderer makes, so the two views show the same art. `budget` is how many new
 * pictures may be painted before `resolve` starts answering null (the caller retries next frame).
 */
export class SpritePainter {
  budget = Infinity;
  readonly style: ArtStyle;
  private tk: RtsTokens | null = null;
  private tkey = '';
  private readonly palettes = new Map<string, ArtPalette>();
  private readonly scratch = new Map<string, CanvasLike>();
  private readonly bounds = new Map<string, { w: number; h: number }>();
  private readonly out: Resolved = { region: null as unknown as AtlasRegion, cellW: 0, cellH: 0, pack: false };
  /** Last art that was painted: which source it came from, for the "placeholder art" counters. */
  packPainted = 0;
  placeholderPainted = 0;

  constructor(
    private readonly ruleset: Ruleset,
    private readonly createCanvas: CreateCanvas,
    private readonly art: ArtPack | undefined,
    private readonly recolour: ((img: ArtImage, team: RGB) => ArtImage) | undefined,
  ) {
    this.style = styleOfRuleset(ruleset.id);
  }

  /** Sets the theme tokens. Returns true when they differ from before (every picture is stale). */
  setTokens(tk: RtsTokens): boolean {
    const key = tokensKey(tk);
    const changed = key !== this.tkey;
    this.tk = tk;
    if (changed) {
      this.tkey = key;
      this.palettes.clear();
    }
    return changed;
  }

  /** Art-pixel body bounds of a role, for the pick boxes: the placeholder art's, the same box the 2D hit test uses. */
  bodyOf(role: string): { w: number; h: number } {
    let b = this.bounds.get(role);
    if (!b) {
      const raw: Bounds = descriptorBounds(unitArt(role as never, this.style, 'e'));
      this.bounds.set(role, (b = unitBody(raw)));
    }
    return b;
  }

  private palette(owner: number, building: boolean): ArtPalette {
    const key = `${owner < 0 ? 'n' : owner}${building ? 'b' : ''}`;
    let p = this.palettes.get(key);
    if (!p) this.palettes.set(key, (p = (building ? buildingPalette : buildPalette)(this.tk as RtsTokens, this.style, Math.max(0, owner))));
    return p;
  }

  private canvas(w: number, h: number): CanvasLike {
    const key = `${w}x${h}`;
    let c = this.scratch.get(key);
    if (!c) {
      if (this.scratch.size > 24) this.scratch.clear();
      this.scratch.set(key, (c = this.createCanvas(w, h)));
    } else (c.getContext('2d') as Ctx2D).clearRect(0, 0, w, h);
    return c;
  }

  /** The art with its dark one-pixel outline (so a sprite stands out of any ground), drawn into `dest` at (x, y). */
  private paintOutlined(dest: Ctx2D, x: number, y: number, d: ArtDescriptor, pal: ArtPalette, ppu: number, w: number, h: number): void {
    const tmp = this.canvas(w, h);
    paintDescriptor(tmp.getContext('2d') as Ctx2D, d, pal, ppu, false);
    // the silhouette lives on a second scratch of the same size under another key
    const sil = this.createSilhouette(tmp, w, h, ppu);
    dest.drawImage(sil as unknown as CanvasImageSource, x, y);
    dest.drawImage(tmp as unknown as CanvasImageSource, x, y);
  }

  private createSilhouette(tmp: CanvasLike, w: number, h: number, ppu: number): CanvasLike {
    const key = `sil${w}x${h}`;
    let c = this.scratch.get(key);
    if (!c) this.scratch.set(key, (c = this.createCanvas(w, h)));
    const g = c.getContext('2d') as Ctx2D;
    g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, w, h);
    const o = Math.max(1, Math.round(ppu * 0.75));
    for (const [dx, dy] of [[-o, 0], [o, 0], [0, -o], [0, o]] as const) g.drawImage(tmp as unknown as CanvasImageSource, dx, dy);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = toCss(shade((this.tk as RtsTokens).bg, -0.35));
    g.fillRect(0, 0, w, h);
    g.globalCompositeOperation = 'source-over';
    return c;
  }

  /**
   * The atlas picture for one sprite, painting it when it is new. Returns null when it is new and the paint budget is spent.
   * The returned object is reused by the next call: copy what you need.
   */
  resolve(atlas: SpriteAtlas, stamp: number, spec: SpriteSpec, who: SpriteSubject): ResolvedSprite | null {
    const tk = this.tk as RtsTokens;
    const out = this.out;
    if (this.art) {
      let slotId = spec.slotId;
      let img = this.art(slotId);
      let frame = spec.frame;
      if (!img) {
        slotId = spec.idleSlotId;
        img = this.art(slotId);
        frame = 0;
      }
      const slot = img ? (slotOf(this.ruleset, slotId) ?? slotOf(this.ruleset, spec.slotId)) : undefined;
      if (img && slot) {
        const key = packKey(slotId, frame, who.owner);
        const cw = slot.cell.w;
        const ch = slot.cell.h;
        let region = atlas.peek(key, stamp);
        if (!region) {
          if (this.budget <= 0) return null;
          this.budget--;
          const cell = cellTexels(cw, ch, 1);
          const team = who.owner >= 0 ? teamColour(tk, who.owner) : null;
          const src = this.recolour && team ? this.recolour(img, team) : img;
          const frames = Math.max(1, Math.round(src.width / cw));
          const f = frame % frames;
          region = atlas.add(key, cell.w, cell.h, stamp, (g, x, y) => g.drawImage(src as unknown as CanvasImageSource, f * cw, 0, cw, ch, x, y, cell.w, cell.h));
          this.packPainted++;
        }
        out.region = region;
        out.cellW = cw;
        out.cellH = ch;
        out.pack = true;
        return out;
      }
    }
    const key = placeholderKey({
      style: this.style,
      role: spec.role,
      pose: spec.pose,
      frame: spec.frame,
      stored: spec.stored,
      carrying: spec.carrying,
      stage: spec.stage,
      fw: who.fw,
      fh: who.fh,
      owner: who.owner,
      tokensKey: this.tkey,
    });
    // the art cell: 64 x 64 for units and nodes, 32 px per footprint tile for buildings (what placeholderArt makes)
    const cellW = spec.kind === 'building' ? Math.max(1, who.fw) * 32 : 64;
    const cellH = spec.kind === 'building' ? Math.max(1, who.fh) * 32 : 64;
    let region = atlas.peek(key, stamp);
    if (!region) {
      if (this.budget <= 0) return null;
      this.budget--;
      const d = this.descriptor(spec, who);
      const ppu = placeholderPpu(d.cell.w, d.cell.h);
      const w = Math.ceil(d.cell.w * ppu);
      const h = Math.ceil(d.cell.h * ppu);
      const pal = this.palette(who.owner, d.kind !== 'unit');
      region = atlas.add(key, w, h, stamp, (g, x, y) => this.paintOutlined(g, x, y, d, pal, ppu, w, h));
      this.placeholderPainted++;
    }
    out.region = region;
    out.cellW = cellW;
    out.cellH = cellH;
    out.pack = false;
    return out;
  }

  private descriptor(spec: SpriteSpec, who: SpriteSubject): ArtDescriptor {
    return placeholderArt(spec.role, this.style, {
      facing: spec.stored,
      pose: { state: spec.pose, frame: spec.frame, carrying: spec.carrying },
      footprint: { w: Math.max(1, who.fw), h: Math.max(1, who.fh) },
      stage: spec.stage,
    });
  }
}
