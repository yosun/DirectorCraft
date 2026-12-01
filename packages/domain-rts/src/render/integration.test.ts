import { describe, expect, it } from 'vitest';
import { getRuleset, type RulesetId } from '../ruleset';
import type { EngineCommand, Entity } from '../sim/state';
import { entityKey } from '../sim/state';
import { worldToScreen } from './camera';
import { createFakeCanvasFactory, createFakeCtx } from './fakeCanvas';
import { createFakeEngineView } from './fakeEngineView';
import { RtsRenderer } from './renderer';
import { themeTokens } from './themeFixture';
import { createTestWorld } from './testWorld';

const EMPTY = { selection: [], hover: null } as const;
const IDS: RulesetId[] = ['rts-fantasy', 'rts-scifi'];

describe('against the real R1 engine', () => {
  for (const id of IDS) {
    it(`${id}: own base is drawn and hit-testable, the enemy base is in the fog, and 150 ticks of orders draw without error`, () => {
      const view = createFakeEngineView({ ruleset: id, seed: 11, mapSize: 64, workers: 4 });
      const canvases = createFakeCanvasFactory();
      const size = { w: 1024, h: 768 };
      const r = new RtsRenderer({ engine: view, createCanvas: canvases.create });
      r.setViewport(size, 1);
      r.setTokens(themeTokens());
      const s = view.state();
      const start = s.map.starts[0]!;
      r.setCamera({ x: start.x + 0.5, y: start.y + 0.5, zoom: 1 });
      view.step(1);
      const g = createFakeCtx();
      const st = r.draw(g, EMPTY, 0);
      const mine = Object.values(s.entities).filter((e) => e.owner === 0);
      const theirs = Object.values(s.entities).filter((e) => e.owner === 1);
      expect(mine.length).toBeGreaterThan(3);
      expect(st.drawn).toBeGreaterThanOrEqual(mine.length);
      // the other player's start is on the far side of the map: nothing of theirs is drawn, hit-tested or boxed
      expect(theirs.every((e) => view.entityVisibility(e) !== 'visible')).toBe(true);
      const hall = mine.find((e) => e.role === 'town-hall')!;
      const hp = worldToScreen(r.camera.get(), size, hall.x / 1000, hall.y / 1000);
      expect(r.hitTest(hp)).toBe(entityKey(hall));
      const box = r.entitiesInRect({ x: 0, y: 0, w: size.w, h: size.h });
      expect(box.length).toBeGreaterThan(0);
      expect(box.every((k) => mine.some((e) => entityKey(e) === k))).toBe(true);
      // orders: workers walk to the far corner while the renderer draws six frames per tick
      const workers = mine.filter((e) => e.role === 'worker').map((e) => e.id);
      const cmd = (state: { tick: number }): EngineCommand[] => (state.tick === 1 ? [{ type: 'move', tick: state.tick, player: 0, ids: workers, x: (start.x + 8) * 1000, y: (start.y + 8) * 1000, queue: false, formation: true }] : []);
      const before = workers.map((id) => s.entities[id]!.x);
      for (let t = 0; t < 150; t++) {
        view.step(1, cmd);
        for (let f = 0; f < 6; f++) {
          view.setAlpha(f / 6);
          r.draw(g, { selection: workers.map((w) => `u${w}`), hover: null }, (t * 6 + f) * 16);
        }
      }
      const after = workers.map((id) => s.entities[id]!.x);
      expect(after).not.toEqual(before);
    });
  }
});

describe('every role of both rulesets draws, in every state', () => {
  for (const id of IDS) {
    it(`${id}: units, buildings in each stage, nodes, corpses, projectiles and casters`, () => {
      const rs = getRuleset(id);
      const w = createTestWorld({ ruleset: id, mapSize: 128, size: { w: 1280, h: 720 } });
      w.view.setLocalPlayer(-1); // a spectator sees everything
      const made: Entity[] = [];
      let n = 0;
      for (const f of rs.factions) {
        const owner = rs.factions.indexOf(f);
        for (const m of Object.values(f.roles)) {
          if (!('def' in m)) continue;
          const x = 4 + (n % 20) * 5;
          const y = 4 + Math.floor(n / 20) * 5;
          n++;
          const unit = rs.units.find((u) => u.id === m.def);
          if (unit) {
            const e = w.spawnUnit(unit.id, owner, x, y);
            made.push(e);
            if (n % 3 === 0) e.nav = { gx: 0, gy: 0, range: 0, state: 'moving', path: [], wp: 0, stuck: 0, best: 0, repaths: 0, speedCap: 0, rem: 0, pathTick: 0 };
            if (n % 4 === 0) e.orders.push({ type: 'attack', target: 1 });
            if (n % 5 === 0) e.orders.push({ type: 'cast', spell: rs.spells[0]?.id ?? 'x', target: 0, x: 0, y: 0 });
            e.facing = n % 8;
            e.status.push({ id: 'slowed', expires: 99, source: 0, stacks: 1, data: {} });
            if (e.role === 'worker') e.carry = { resource: rs.resources[0]!.id, amount: 10 };
          } else {
            const e = w.spawnBuilding(m.def, owner, x, y, n % 4 !== 0);
            if (e.construction) e.construction.progress = Math.floor((e.construction.total * (n % 3)) / 3);
            if (n % 2) e.rally = { x: (x + 2) * 1000, y: (y + 2) * 1000, target: 0 };
            made.push(e);
          }
        }
      }
      for (const role of ['node-mined', 'node-timber', 'node-vent'] as const) made.push(w.spawnNode(role, 100 + made.length, 100));
      const corpse = w.spawnUnit(rs.units[0]!.id, 0, 60, 60);
      Object.assign(corpse, { kind: 'corpse', corpse: { ticksLeft: 5 }, role: '' });
      made.push(corpse);
      const proj = w.spawnUnit(rs.units[0]!.id, 0, 62, 60);
      Object.assign(proj, { kind: 'projectile', role: '', projectile: { source: 1, target: 2, tx: 70000, ty: 60000, speed: 10000, damage: 5, damageType: rs.damageTypes[0]!, splash: 1, sourceOwner: 0 } });
      made.push(proj);
      w.view.step(1);
      w.renderer.setCamera({ x: 52, y: 20, zoom: 0.5 });
      const keys = made.filter((e) => e.kind === 'unit' || e.kind === 'building').map(entityKey);
      const g = createFakeCtx();
      expect(() => w.renderer.draw(g, { selection: keys, hover: keys[0] ?? null, flagged: keys.slice(0, 2) }, 100)).not.toThrow();
      const st = w.renderer.lastStats;
      expect(st.drawn).toBeGreaterThan(made.length / 2);
      expect(st.art.placeholder).toBeGreaterThan(10);
      expect(st.art.pack).toBe(0);
      // draw it all again with the camera everywhere
      for (const [cx, cy] of [[20, 20], [60, 60], [110, 100]] as const) {
        w.renderer.setCamera({ x: cx, y: cy, zoom: 1 });
        expect(() => w.renderer.draw(createFakeCtx(), { selection: keys, hover: null }, 200)).not.toThrow();
      }
    });
  }
});
