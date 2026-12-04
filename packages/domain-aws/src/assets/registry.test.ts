import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AWS_ASSETS, FAMILIES, assetById, assetsSharingArtwork, classicSpriteOf, industrialSpriteOf, spriteOf } from './registry';
import { HISTORICAL_ENTRIES, MODERN_ENTRIES, historicalStats, modernStats, validateRegistry } from './validate';

const here = fileURLToPath(new URL('.', import.meta.url));
/** The 2014-derived packs are not published (assets/LICENSE-NOTE.md); a checkout without their PNGs skips their checks. */
const hasPng = (dir: string): boolean => readdirSync(join(here, '../../assets', dir)).some((f) => f.endsWith('.png'));
const PACKS = ([['classic-study', classicSpriteOf], ['industrial', industrialSpriteOf]] as const).filter(([pack]) => hasPng(pack));

describe('AWS asset registry', () => {
  it('is consistent with the 2014 deck index, the 2026 package index and the built sprites', () => {
    expect(validateRegistry()).toEqual([]);
  });

  it.each(PACKS)('registers each %s cutout at its PNG dimensions so drawing and pointer bounds agree', (pack, lookup) => {
    const dir = fileURLToPath(new URL(`../../assets/${pack}/`, import.meta.url));
    const files = readdirSync(dir).filter((file) => file.endsWith('.png')).sort();
    const study = AWS_ASSETS.flatMap((asset) => lookup(asset.id) ?? []);
    expect(study.map((s) => s.file).sort()).toEqual(files);
    for (const sprite of study) {
      const png = readFileSync(join(dir, sprite.file));
      expect([sprite.w, sprite.h], sprite.file).toEqual([png.readUInt32BE(16), png.readUInt32BE(20)]);
    }
  });

  it('keeps each installed resource variant on the frame of its base sprite', () => {
    const dir = fileURLToPath(new URL('../../assets/industrial/variants/', import.meta.url));
    const families = { s3: 's3:bucket', rds: 'rds:db-instance', ec2: 'ec2:instance' } as const;
    const files = readdirSync(dir).filter((file) => file.endsWith('.png'));
    expect(files).toHaveLength(11);
    for (const file of files) {
      const family = file.slice(0, file.indexOf('-')) as keyof typeof families;
      const original = industrialSpriteOf(families[family])!;
      const png = readFileSync(join(dir, file));
      expect([png.readUInt32BE(16), png.readUInt32BE(20)], file).toEqual([original.w, original.h]);
    }
  });

  it('covers the seven acceptance services with the artwork the 2014 deck actually has', () => {
    const img = (id: string) => assetById(id)?.historical.image;
    expect(img('route53:alias-record')).toBe('image25.png'); // signpost
    expect(img('elb:application-load-balancer')).toBe('image27.png'); // circle with fan arrows
    expect(img('ec2:instance')).toBe('image13.png'); // slab
    expect(img('autoscaling:group')).toBe('image28.png'); // four arrows
    expect(img('rds:db-instance')).toBe('image57.png'); // blue cylinder, M
    expect(img('s3:bucket')).toBe('image33.png');
    expect(img('lambda:function')).toBe('image15.png');
    for (const id of ['route53:alias-record', 'elb:application-load-balancer', 'ec2:instance', 'autoscaling:group', 'rds:db-instance', 's3:bucket', 'lambda:function']) expect(spriteOf(id)).toBeDefined();
  });

  it('keeps semantically distinct resources distinct even when they share artwork, and records the sharing', () => {
    const shared = assetsSharingArtwork();
    expect(shared.get('image27.png')).toEqual(expect.arrayContaining(['elb:application-load-balancer', 'elb:target-group']));
    expect(assetById('elb:application-load-balancer')).not.toBe(assetById('elb:target-group'));
    // RDS variants are separate assets with their own artwork, linked to the base
    expect(assetById('rds:read-replica')?.variantOf).toBe('rds:db-instance');
    expect(new Set(['rds:db-instance', 'rds:read-replica', 'rds:standby'].map((i) => assetById(i)?.historical.image)).size).toBe(3);
  });

  it('uses real AWS terms and no fictional game vocabulary', () => {
    const text = JSON.stringify(AWS_ASSETS).toLowerCase();
    for (const bad of ['barracks', 'storehouse', 'gate', 'blueprint', 'unit', 'warcraft']) expect(text).not.toContain(bad);
    for (const a of AWS_ASSETS) expect(Object.keys(FAMILIES)).toContain(a.family);
  });

  it('indexes the 2014 deck (v2.4) and de-duplicates the 2026 package by format only', () => {
    const h = historicalStats();
    expect(h.source.version).toBe('v2.4');
    expect(h.unique).toBeLessThan(h.placements);
    expect(HISTORICAL_ENTRIES.some((e) => e.duplicateOf)).toBe(true);
    const m = modernStats();
    expect(m.filesInPackage).toBeGreaterThan(m.canonical * 3); // sizes, @5x, png/svg and dark/light collapsed
    const names = new Set(MODERN_ENTRIES.map((e) => e.id));
    for (const lb of ['Application-Load-Balancer', 'Network-Load-Balancer', 'Gateway-Load-Balancer', 'Classic-Load-Balancer']) {
      expect([...names].some((n) => n.includes(`Elastic-Load-Balancing_${lb}`))).toBe(true); // distinct resource types are never merged
    }
  });

  it('is engine-independent: nothing in src/assets imports the renderer, the surface or the core', () => {
    for (const f of readdirSync(here).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts'))) {
      const src = readFileSync(join(here, f), 'utf8');
      expect(src, f).not.toMatch(/from '\.\.\/render|from '@directorcraft\//);
    }
  });
});
