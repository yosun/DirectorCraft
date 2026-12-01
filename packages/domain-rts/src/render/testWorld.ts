import { getRuleset, type RulesetId } from '../ruleset';
import { spawnBuilding, spawnNode, spawnUnit } from '../sim/entities';
import { rulesetOf } from '../sim/engine';
import { indexRuleset } from '../sim/rules';
import { emptyField } from '../sim/testkit';
import { TILE } from '../sim/fixed';
import type { Entity } from '../sim/state';
import { createFakeEngineView, type FakeEngineView } from './fakeEngineView';
import { RtsRenderer, type RendererDeps } from './renderer';
import { createLocalCamera } from './camera';
import { createFakeCanvasFactory, createFakeCtx, type FakeCanvasFactory } from './fakeCanvas';
import { themeTokens } from './themeFixture';

/** Test helper: an empty map with a few hand-placed entities, wrapped in the fake engine view and a renderer on fake canvases. */
export interface TestWorld {
  readonly view: FakeEngineView;
  readonly renderer: RtsRenderer;
  readonly canvases: FakeCanvasFactory;
  readonly ctx: ReturnType<typeof createFakeCtx>;
  readonly rx: ReturnType<typeof indexRuleset>;
  readonly size: { w: number; h: number };
  spawnUnit(def: string, owner: number, tx: number, ty: number): Entity;
  spawnBuilding(def: string, owner: number, tx: number, ty: number, complete?: boolean): Entity;
  spawnNode(role: 'node-mined' | 'node-timber' | 'node-vent', tx: number, ty: number, size?: number): Entity;
}

export function createTestWorld(opts: { ruleset?: RulesetId; mapSize?: number; size?: { w: number; h: number }; local?: number; deps?: Partial<RendererDeps> } = {}): TestWorld {
  const id = opts.ruleset ?? 'rts-fantasy';
  const state = emptyField(id, opts.mapSize ?? 64, 2);
  const rx = indexRuleset(rulesetOf(state));
  const view = createFakeEngineView({ ruleset: getRuleset(id), state, localPlayer: opts.local ?? 0 });
  const canvases = createFakeCanvasFactory();
  const size = opts.size ?? { w: 800, h: 600 };
  const camera = createLocalCamera({ x: 12, y: 12, zoom: 1 });
  const renderer = new RtsRenderer({ engine: view, camera, createCanvas: canvases.create, reducedMotion: () => false, ...opts.deps });
  renderer.setViewport(size, 1);
  renderer.setTokens(themeTokens('skeleton-crew'));
  return {
    view,
    renderer,
    canvases,
    ctx: createFakeCtx(),
    rx,
    size,
    spawnUnit: (def, owner, tx, ty) => spawnUnit(state, rx, def, owner, tx * TILE + 500, ty * TILE + 500),
    spawnBuilding: (def, owner, tx, ty, complete = true) => spawnBuilding(state, rx, def, owner, tx, ty, complete),
    spawnNode: (role, tx, ty, size2 = 2) =>
      spawnNode(state, { tx, ty, w: size2, h: size2, role, resource: rx.ruleset.resources.find((r) => r.nodeRole === role)?.id ?? role, amount: 1000, corner: 0, site: 'main' }),
  };
}
