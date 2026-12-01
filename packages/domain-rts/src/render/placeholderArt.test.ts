import { describe, expect, it } from 'vitest';
import { FACTION_ROLES, NODE_ROLES, UNIT_ROLES, type Role } from '../ruleset/roles';
import { STORED_FACINGS, enumerateArtSlots } from '../ruleset/art';
import { getRuleset } from '../ruleset';
import { PLACEHOLDER_LABEL, buildPalette, buildingArt, descriptorBounds, nodeArt, paintDescriptor, placeholderArt, styleOfRuleset, unitArt, type ArtDescriptor, type ArtStyle, type PaintSlot } from './placeholderArt';
import { createFakeCtx } from './fakeCanvas';
import { themeTokens } from './themeFixture';

const STYLES: ArtStyle[] = ['fantasy', 'scifi'];
const BUILDINGS = FACTION_ROLES.filter((r) => !(UNIT_ROLES as readonly string[]).includes(r));
const r1 = (n: number): number => Math.round(n * 10) / 10;

/** A short, stable text of a descriptor: no colours, no pixels. */
function summary(d: ArtDescriptor) {
  const b = descriptorBounds(d);
  const slots = [...new Set(d.prims.map((p) => p.c))].sort();
  return { kind: d.kind, cell: `${d.cell.w}x${d.cell.h}`, prims: d.prims.length, kinds: [...new Set(d.prims.map((p) => p.k))].sort().join(','), bounds: [b.x0, b.y0, b.x1, b.y1].map(r1).join(','), slots: slots.join(',') };
}

const forRole = (role: Role, style: ArtStyle) => placeholderArt(role, style, { facing: 'e', footprint: { w: 3, h: 3 } });

describe('placeholder art descriptors', () => {
  it('has one for every role of both rulesets (snapshot of the descriptors, not pixels)', () => {
    const out: Record<string, ReturnType<typeof summary>> = {};
    for (const style of STYLES) for (const role of [...FACTION_ROLES, ...NODE_ROLES]) out[`${style}/${role}`] = summary(forRole(role, style));
    expect(out).toMatchSnapshot();
  });

  it('covers every role that the art slot table asks for, in both rulesets', () => {
    for (const id of ['rts-fantasy', 'rts-scifi'] as const) {
      const rs = getRuleset(id);
      const subjects = new Set(enumerateArtSlots(rs).slots.map((s) => s.key.subject).filter((s) => !s.startsWith('terrain:')));
      expect(subjects.size).toBeGreaterThan(10);
      for (const subject of subjects) {
        const d = placeholderArt(subject as Role, styleOfRuleset(id), { footprint: { w: 3, h: 3 } });
        expect(d.prims.length, `${id} ${subject}`).toBeGreaterThan(2);
        expect(d.placeholder).toBe(true);
      }
    }
  });

  it('gives every role its own silhouette, and the two styles differ', () => {
    for (const style of STYLES) {
      const seen = new Map<string, string>();
      for (const role of [...UNIT_ROLES, ...BUILDINGS, ...NODE_ROLES]) {
        const key = JSON.stringify(forRole(role, style).prims);
        expect(seen.get(key), `${style}/${role} equals ${seen.get(key)}`).toBeUndefined();
        seen.set(key, role);
      }
    }
    for (const role of [...UNIT_ROLES, ...BUILDINGS, ...NODE_ROLES]) expect(JSON.stringify(forRole(role, 'fantasy').prims), role).not.toBe(JSON.stringify(forRole(role, 'scifi').prims));
  });

  it('is readable at 32 px: a unit fills enough of its cell, and no part sits outside it', () => {
    for (const style of STYLES) {
      for (const role of UNIT_ROLES) {
        const d = unitArt(role, style, 'e');
        const b = descriptorBounds(d);
        const w = b.x1 - b.x0;
        const h = b.y1 - b.y0;
        expect(w, `${style}/${role} width`).toBeGreaterThanOrEqual(16);
        expect(h, `${style}/${role} height`).toBeGreaterThanOrEqual(14);
        expect(b.x0).toBeGreaterThanOrEqual(0);
        expect(b.x1).toBeLessThanOrEqual(64);
        expect(b.y1).toBeLessThanOrEqual(64);
        // at 32 px the 64 px cell is halved: the body still spans several pixels
        expect(w / 2).toBeGreaterThanOrEqual(8);
      }
    }
  });

  it('every team-coloured role has a team region, and a building has one too', () => {
    for (const style of STYLES) {
      for (const role of [...UNIT_ROLES, ...BUILDINGS]) {
        const d = forRole(role, style);
        expect(d.prims.some((p) => p.c === 'team' || p.c === 'teamDark'), `${style}/${role}`).toBe(true);
      }
      for (const role of NODE_ROLES) expect(nodeArt(role, style).prims.some((p) => p.c === 'team')).toBe(false);
    }
  });

  it('draws five facings of every unit, and the mirrored three reuse them', () => {
    for (const role of UNIT_ROLES) {
      const keys = new Set(STORED_FACINGS.map((f) => JSON.stringify(unitArt(role, 'fantasy', f).prims)));
      expect(keys.size, role).toBeGreaterThanOrEqual(3);
    }
  });

  it('animates: walk, attack and harvest frames differ, a death topples, a building stage hides the roof', () => {
    const walk = new Set([0, 1, 2, 3].map((f) => JSON.stringify(unitArt('melee', 'fantasy', 'e', { state: 'move', frame: f }))));
    expect(walk.size).toBeGreaterThanOrEqual(3);
    const atk = new Set([0, 1, 2, 3].map((f) => JSON.stringify(unitArt('melee', 'fantasy', 'e', { state: 'attack', frame: f }).prims)));
    expect(atk.size).toBe(4);
    const work = new Set([0, 1, 2, 3].map((f) => JSON.stringify(unitArt('worker', 'fantasy', 'e', { state: 'harvest', frame: f }).prims)));
    expect(work.size).toBe(4);
    expect(unitArt('melee', 'fantasy', 'e', { state: 'die', frame: 3 }).xf.rot).toBeGreaterThan(60);
    const a = buildingArt('production', 'fantasy', 3, 3, 1);
    const c = buildingArt('production', 'fantasy', 3, 3, 3);
    expect(a.clipAbove).toBeGreaterThan(c.clipAbove ?? 0);
    expect(buildingArt('production', 'fantasy', 3, 3, 0).clipAbove).toBeUndefined();
    expect(buildingArt('production', 'fantasy', 3, 3, 'rubble').prims.length).toBeGreaterThan(1);
  });

  it('a carrying worker shows its load', () => {
    expect(unitArt('worker', 'fantasy', 's', { state: 'idle', frame: 0, carrying: true }).prims.length).toBeGreaterThan(unitArt('worker', 'fantasy', 's').prims.length);
  });

  it('buildings fit their footprint: cell is footprint times 32 px', () => {
    expect(buildingArt('town-hall', 'fantasy', 4, 4).cell).toEqual({ w: 128, h: 128 });
    expect(buildingArt('supply', 'scifi', 2, 2).cell).toEqual({ w: 64, h: 64 });
  });

  it('is labelled as a placeholder', () => {
    expect(PLACEHOLDER_LABEL).toMatch(/Placeholder/);
    expect(unitArt('worker', 'fantasy', 's').placeholder).toBe(true);
  });
});

describe('palette and painter', () => {
  it('recolours the team region per player and leaves every other slot alone', () => {
    const tk = themeTokens();
    const a = buildPalette(tk, 'fantasy', 0);
    const b = buildPalette(tk, 'fantasy', 1);
    const slots = Object.keys(a) as PaintSlot[];
    for (const s of slots) {
      if (s === 'team' || s === 'teamDark') expect(a[s], s).not.toBe(b[s]);
      else expect(a[s], s).toBe(b[s]);
    }
  });

  it('paints every primitive with its slot colour', () => {
    const tk = themeTokens();
    const pal = buildPalette(tk, 'scifi', 2);
    const g = createFakeCtx();
    const d = unitArt('melee', 'scifi', 'e');
    paintDescriptor(g, d, pal, 2);
    const fills = (g.calls.get('fill') ?? 0) + (g.calls.get('fillRect') ?? 0) + (g.calls.get('stroke') ?? 0);
    expect(fills).toBe(d.prims.length);
  });
});
