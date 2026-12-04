/** Both art packs share their ground pads, shadows, selection outlines and lifecycle effects. */
import { FAMILIES, assetById, classicSpriteOf, industrialSpriteOf, spriteOf, type AwsAsset } from '../assets/registry';
import { drawIndustrialMotion } from './industrialMotion';
import type { Box } from './overlays';
import { assetPack, type AssetPack } from './pack';

export type Ctx = CanvasRenderingContext2D;
interface P {
  readonly x: number;
  readonly y: number;
}
/** How a standing sprite looks: from the resource's lifecycle and health in state, never from a timer of its own. */
export type SpriteState = 'operational' | 'provisioning' | 'updating' | 'degraded' | 'stopped' | 'deleting';

// Lazy loaders inside these build-time branches keep both reference packs out of the default production bundle.
const HISTORICAL_LOADERS: Record<string, () => Promise<string>> = import.meta.env.PROD && import.meta.env.VITE_AWS_ART !== 'historical' ? {} : import.meta.glob<string>('../../assets/sprites/*.png', { query: '?url', import: 'default' });
const STUDY_LOADERS: Record<string, () => Promise<string>> = import.meta.env.PROD && import.meta.env.VITE_AWS_ART !== 'classic-study' ? {} : import.meta.glob<string>('../../assets/classic-study/*.png', { query: '?url', import: 'default' });
const INDUSTRIAL_URLS = import.meta.glob<string>('../../assets/industrial/*.png', { eager: true, query: '?url&no-inline', import: 'default' });
const INDUSTRIAL_VARIANT_URLS = import.meta.glob<string>('../../assets/industrial/variants/*.png', { eager: true, query: '?url&no-inline', import: 'default' });
export function industrialVariantUrl(variant: string | undefined): string | undefined {
  if (!variant || assetPack.get() !== 'industrial') return undefined;
  return INDUSTRIAL_VARIANT_URLS[`../../assets/industrial/variants/${variant}.png`];
}
/** Sprite files whose URL is known, by file name. Filled on demand. */
const URLS = new Map<string, string>();
const pending = new Set<string>();
const listeners = new Set<() => void>();
export const onSpriteLoaded = (fn: () => void): (() => void) => (listeners.add(fn), () => void listeners.delete(fn));
const byFile = (imports: Record<string, () => Promise<string>>) =>
  new Map(Object.entries(imports).map(([path, load]) => [path.slice(path.lastIndexOf('/') + 1), load]));
const loaders = { historical: byFile(HISTORICAL_LOADERS), 'classic-study': byFile(STUDY_LOADERS), original: byFile({}), industrial: byFile({}) };
function urlOf(file: string): string | undefined {
  const pack = assetPack.get();
  if (pack === 'industrial') {
    return INDUSTRIAL_URLS[`../../assets/industrial/${file}`] ?? INDUSTRIAL_VARIANT_URLS[`../../assets/industrial/variants/${file}`];
  }
  const key = `${pack}/${file}`;
  const known = URLS.get(key);
  if (known || pending.has(key)) return known;
  const load = loaders[pack].get(file);
  if (!load) return undefined;
  pending.add(key);
  load().then(
    (u) => {
      URLS.set(key, u);
      loaded++; // a new URL repaints a still scene
      listeners.forEach((fn) => fn());
    },
    () => undefined,
  );
  return undefined;
}

/** Resolve artwork from the active pack for the map and the inspector alike. */
export function activeSpriteOf(id: string) {
  const pack = assetPack.get();
  if (pack === 'industrial') return industrialSpriteOf(id);
  if (pack === 'classic-study') return classicSpriteOf(id);
  if (pack === 'historical') return spriteOf(id);
  return undefined;
}
export function spriteUrl(id: string | undefined): string | undefined {
  const info = id ? activeSpriteOf(id) : undefined;
  return info && urlOf(info.file);
}

const images = new Map<string, HTMLImageElement>();
let loaded = 0;
/** How many sprite files have arrived or finished decoding: a still scene repaints when this changes. */
export const spritesLoaded = (): number => loaded;
function image(file: string): HTMLImageElement | undefined {
  if (typeof Image === 'undefined') return undefined;
  const key = `${assetPack.get()}/${file}`;
  let img = images.get(key);
  if (!img) {
    const url = urlOf(file);
    if (!url) return undefined;
    img = new Image();
    img.onload = () => void loaded++;
    img.src = url;
    images.set(key, img);
  }
  return img.complete && img.naturalWidth > 0 ? img : undefined;
}
const industrialFiles = Object.keys(INDUSTRIAL_URLS).map((path) => path.slice(path.lastIndexOf('/') + 1));
const fileNames = (): string[] => assetPack.get() === 'industrial' ? industrialFiles : [...loaders[assetPack.get()].keys()];
/** Start loading every sprite now so the first frame that needs one does not wait. */
export function preloadSprites(): void {
  for (const f of fileNames()) image(f);
}
export const spritesReady = (): boolean => typeof Image !== 'undefined' && fileNames().every((f) => image(f));
/** Files from a particular reference pack carried by this build. The production default must report zero. */
export const spriteFileCount = (pack: AssetPack = 'historical'): number => pack === 'industrial' ? industrialFiles.length : loaders[pack].size;

/** Drawn size in unscaled CSS px: the registry gives the height, the sprite keeps its own aspect. */
export function spriteBox(asset: AwsAsset): { w: number; h: number } | undefined {
  const s = activeSpriteOf(asset.id);
  if (!s) return undefined;
  let scale = asset.sprite.heightPx / s.h;
  // Wide cutouts must fit their pad even where resources stand one tile apart.
  if (assetPack.get() !== 'historical') scale = Math.min(scale, 64 * asset.ground.tiles / s.w);
  return { w: s.w * scale, h: s.h * scale };
}

// ---------------------------------------------------------------- tinted copies (cached; a tint never edits the artwork)
const tinted = new Map<string, HTMLCanvasElement>();
function tintedCopy(key: string, src: HTMLImageElement, color: string, mode: 'atop' | 'in'): HTMLCanvasElement | undefined {
  const k = `${assetPack.get()}|${key}|${color}|${mode}`;
  let c = tinted.get(k);
  if (!c) {
    if (typeof document === 'undefined') return undefined;
    c = document.createElement('canvas');
    c.width = src.naturalWidth;
    c.height = src.naturalHeight;
    const g = c.getContext('2d');
    if (!g) return undefined;
    g.drawImage(src, 0, 0);
    g.globalCompositeOperation = mode === 'atop' ? 'source-atop' : 'source-in';
    g.fillStyle = color;
    g.fillRect(0, 0, c.width, c.height);
    tinted.set(k, c);
  }
  return c;
}

/** Standard ground anchor: an isometric pad every standing sprite shares, tinted by service family. */
export function drawPad(ctx: Ctx, at: P, s: number, tiles: number, family: keyof typeof FAMILIES, state: SpriteState, t: number, busy = false): void {
  const f = FAMILIES[family];
  const rx = 31 * tiles * s;
  const ry = 15.5 * tiles * s;
  const diamond = (k: number) => {
    ctx.beginPath();
    ctx.moveTo(at.x, at.y - ry * k);
    ctx.lineTo(at.x + rx * k, at.y);
    ctx.lineTo(at.x, at.y + ry * k);
    ctx.lineTo(at.x - rx * k, at.y);
    ctx.closePath();
  };
  ctx.save();
  // slab thickness
  diamond(1);
  ctx.translate(0, 3 * s);
  ctx.fillStyle = 'rgba(8,12,18,.85)';
  diamond(1);
  ctx.fill();
  ctx.translate(0, -3 * s);
  const rim = state === 'degraded' || state === 'deleting' ? '#ff5a4d' : state === 'provisioning' || state === 'updating' ? '#ffd166' : state === 'stopped' ? '#8a96a3' : f.color;
  const pulse = state === 'provisioning' || state === 'updating' ? 0.55 + 0.35 * Math.sin(t / 180) : state === 'degraded' ? 0.7 + 0.3 * Math.sin(t / 220) : 1;
  diamond(1);
  ctx.fillStyle = 'rgba(14,20,28,.78)';
  ctx.fill();
  ctx.globalAlpha *= pulse;
  ctx.lineWidth = Math.max(1.5, 2.2 * s);
  ctx.strokeStyle = rim;
  ctx.stroke();
  ctx.globalAlpha *= 0.18;
  diamond(0.8);
  ctx.fillStyle = rim;
  ctx.fill();
  ctx.restore();
  if (busy) drawSpinner(ctx, at, rx * 1.12, ry * 1.12, s, t);
}

/** An operation is running on the resource (its `operationId` is set): an arc circles the pad. A still arc when motion is reduced. */
export function drawSpinner(ctx: Ctx, at: P, rx: number, ry: number, s: number, t: number): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(2, 3 * s);
  ctx.strokeStyle = '#ffd166';
  const a = (t / 420) % (Math.PI * 2);
  ctx.beginPath();
  ctx.ellipse(at.x, at.y, rx, ry, 0, a, a + Math.PI * 0.9);
  ctx.stroke();
  ctx.globalAlpha *= 0.35;
  ctx.beginPath();
  ctx.ellipse(at.x, at.y, rx, ry, 0, a + Math.PI, a + Math.PI * 1.9);
  ctx.stroke();
  ctx.restore();
}

export interface SpriteDraw {
  readonly t: number;
  readonly state: SpriteState;
  /** 0..1: how much of the sprite has been provisioned (bottom-up reveal). */
  readonly reveal: number;
  readonly selected: string | null;
  readonly hovered: string | null;
  readonly alpha: number;
  /** An operation is running on it: a spinner ring on the pad. */
  readonly busy?: boolean;
  readonly invoked?: boolean;
  readonly industrialVariant?: string;
}

// Faceplates use the service or resource's familiar shorthand instead of its instance name.
const INDUSTRIAL_MARKS: Readonly<Record<string, string>> = {
  'ec2:instance': 'EC2',
  'autoscaling:group': 'ASG',
  'elb:application-load-balancer': 'ALB',
  'elb:target-group': 'TG',
  'route53:alias-record': 'R53',
  'route53:hosted-zone': 'ZONE',
  'rds:db-instance': 'RDS',
  's3:bucket': 'S3',
  'lambda:function': 'λ',
  'sqs:queue': 'SQS',
  'dynamodb:table': 'DDB',
  'cloudfront:distribution': 'CDN',
  'iam:role': 'IAM',
  'ec2:security-group': 'SG',
  'elb:listener': 'PORT',
  'ec2:launch-template': 'TPL',
};

/** Paint a front-mounted type plate. Leave a nearer plate intact when two machines crowd together. */
export function drawIndustrialMark(ctx: Ctx, id: string, at: P, s: number, alpha: number, placed: readonly Box[]): Box | undefined {
  const asset = assetById(id);
  const mark = INDUSTRIAL_MARKS[id];
  if (!asset || !mark) return;
  const attachment = asset.representation === 'plate';
  const size = Math.round(Math.min(15, Math.max(10, 12 * s)));
  const x = Math.round(at.x + (attachment ? 10 * s : 0));
  const y = Math.round(at.y - (attachment ? 16 : 3) * s);
  ctx.save();
  ctx.font = `800 ${size}px system-ui, sans-serif`;
  const w = Math.ceil(ctx.measureText(mark).width) + 8;
  const h = size + 3;
  const left = x - Math.floor(w / 2);
  const top = y - Math.floor(h / 2);
  const box = { x: left - 1, y: top - 1, w: w + 2, h: h + 2 };
  if (placed.some((p) => box.x < p.x + p.w && p.x < box.x + box.w && box.y < p.y + p.h && p.y < box.y + box.h)) {
    ctx.restore();
    return;
  }
  ctx.globalAlpha *= alpha;
  ctx.fillStyle = '#161a1c';
  ctx.fillRect(left - 1, top, w + 2, h);
  ctx.fillRect(left, top - 1, w, h + 2);
  ctx.fillStyle = FAMILIES[asset.family].color;
  ctx.fillRect(left + 2, top, w - 4, 1);
  ctx.fillStyle = '#fff0d1';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(mark, x, y + 0.5);
  ctx.restore();
  return box;
}

/** Cast shadow: the black silhouette, flattened and sheared toward the lower right (light from the upper left). */
function drawShadow(ctx: Ctx, sil: HTMLImageElement | HTMLCanvasElement, at: P, s: number, k: number) {
  ctx.save();
  ctx.translate(at.x + 3 * s, at.y);
  ctx.transform(1, 0, -0.75, -0.3, 0, 0);
  ctx.globalAlpha *= 0.34;
  ctx.drawImage(sil, (-sil.width / 2) * k, -sil.height * k + 4 * k, sil.width * k, sil.height * k);
  ctx.restore();
}

/** Small configuration attachments share the plate's bounds and leave its central label visible. */
export function drawPlateMachine(ctx: Ctx, id: string, at: P, s: number, state: SpriteState, t: number, busy: boolean): void {
  if (assetPack.get() !== 'industrial') return;
  const info = industrialSpriteOf(id);
  const img = info && image(info.file);
  if (!img || !info) return;
  const k = Math.min(23 / info.w, 17 / info.h) * s;
  const x = at.x - 22 * s;
  const y = at.y - 20 * s;
  const w = info.w * k;
  const h = info.h * k;
  if ((state !== 'operational' && state !== 'updating') || !drawIndustrialMotion(ctx, id, x, y, w, h, t, busy || state === 'updating', img)) {
    ctx.drawImage(img, x, y, w, h);
  }
}

/** Draw one registry asset standing on the ground point `at`. Returns false when the asset has no sprite yet. */
export function drawAssetSprite(ctx: Ctx, assetId: string, at: P, s: number, st: SpriteDraw): boolean {
  const asset = assetById(assetId);
  const info = asset ? activeSpriteOf(asset.id) : undefined;
  if (!asset || !info) return false;
  const variantFile = industrialVariantUrl(st.industrialVariant) ? `${st.industrialVariant}.png` : undefined;
  const variant = variantFile && image(variantFile);
  const img = variant || image(info.file);
  const box = spriteBox(asset)!;
  drawPad(ctx, at, s, asset.ground.tiles, asset.family, st.state, st.t, st.busy ?? false);
  if (!img) return true; // pad first; the sprite follows once decoded
  const k = (box.h * s) / info.h; // sprite px -> screen px
  const w = info.w * k;
  const h = info.h * k;
  const x = at.x - info.anchor.x * k;
  const y = at.y - info.anchor.y * k + 2 * s;
  const filename = variant && variantFile ? variantFile : info.file;
  ctx.save();
  ctx.globalAlpha *= st.alpha;
  const shadow = info.shadow ? image(info.shadow) : tintedCopy(filename, img, '#000', 'in');
  if (shadow) drawShadow(ctx, shadow, at, s, k);
  const outline = st.selected ?? st.hovered;
  if (outline) {
    const halo = tintedCopy(filename, img, outline, 'in');
    if (halo) {
      const grow = (st.selected ? 3.2 : 2) * s;
      ctx.save();
      ctx.globalAlpha *= st.selected ? 0.95 : 0.7;
      // a ring of offset copies gives an even outline without a blur filter
      for (let a = 0; a < 8; a++) ctx.drawImage(halo, x + Math.cos((a * Math.PI) / 4) * grow, y + Math.sin((a * Math.PI) / 4) * grow, w, h);
      ctx.restore();
    }
  }
  if (st.state === 'provisioning' && st.reveal < 1) {
    const cut = h * (1 - st.reveal);
    ctx.save();
    ctx.globalAlpha *= 0.28;
    ctx.drawImage(img, x, y, w, h); // the unbuilt part is a ghost
    ctx.restore();
    ctx.save();
    ctx.beginPath();
    ctx.rect(x - 2, y + cut, w + 4, h - cut + 4);
    ctx.clip();
    ctx.drawImage(img, x, y, w, h);
    ctx.restore();
    ctx.fillStyle = '#ffd166';
    ctx.fillRect(x, y + cut - 1, w, Math.max(1, 1.5 * s)); // scan line at the construction front
  } else if (st.state === 'degraded') {
    const red = tintedCopy(filename, img, 'rgba(255,40,40,.5)', 'atop');
    ctx.drawImage(img, x, y, w, h);
    if (red) {
      ctx.globalAlpha *= 0.6 + 0.4 * Math.sin(st.t / 220);
      ctx.drawImage(red, x, y, w, h);
    }
  } else if (st.state === 'stopped') {
    const grey = tintedCopy(filename, img, 'rgba(120,128,138,.72)', 'atop');
    ctx.drawImage(grey ?? img, x, y, w, h);
  } else if (st.state === 'deleting') {
    // fading, with a red scan line sweeping down the artwork
    const sweep = (st.t / 900) % 1;
    ctx.globalAlpha *= 0.55;
    ctx.drawImage(img, x, y, w, h);
    ctx.fillStyle = '#ff5a4d';
    ctx.fillRect(x, y + h * sweep, w, Math.max(1, 2 * s));
  } else if (variant || assetPack.get() !== 'industrial' || st.state === 'provisioning' || !drawIndustrialMotion(ctx, assetId, x, y, w, h, st.t, st.state === 'updating' || !!st.busy || !!st.invoked, img)) {
    ctx.drawImage(img, x, y, w, h);
  }
  ctx.restore();
  return true;
}
