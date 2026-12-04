import { describe, expect, it } from 'vitest';
import { createCore, createManualClock, createMemoryStore } from '@directorcraft/core';
import { buildKeymap, type DomainHotkey, type SurfaceApi, type SurfaceOptions } from '@directorcraft/surface';
import { registerRtsFantasy, registerRtsScifi, rtsHandleOf } from './index';
import { mkGame, startGame } from './runtime-testkit';

describe.each([
  ['rts-fantasy', registerRtsFantasy, 'RealmCraft'],
  ['rts-scifi', registerRtsScifi, 'OutpostCraft'],
] as const)('registration %s', (domain, register, label) => {
  it('has the domain id, label, an engine, capabilities, archetypes and a renderer', () => {
    const reg = register();
    expect(reg).toMatchObject({ domain, label, engine: { sync: 'engine-sync', snapshot: 'engine-snapshot' } });
    expect((reg.capabilities ?? []).length).toBeGreaterThan(30);
    expect(reg.renderers?.map((r) => r.id)).toEqual(['rts-map']);
    expect(reg.resources?.filter((r) => r.kind === 'surface-help')).toHaveLength(1);
  });

  it('mounts in a headless core and makes no adapter call', () => {
    const reg = register();
    const core = createCore({ registrations: [reg], clock: createManualClock(1), store: createMemoryStore(), session: { actor: 'operator', grants: ['*'] } });
    expect(core.registry.capability(domain, 'move')).toBeDefined();
    expect(core.probe.stats().adapterCalls).toBe(0);
    expect(rtsHandleOf(reg)?.runtime.hasGame()).toBe(false);
  });

  it('returns a fresh registration each call', () => {
    expect(register()).not.toBe(register());
  });
});

// ---------------------------------------------------------------------------------------------------- what the registration wires up

describe.each(['rts-fantasy', 'rts-scifi'] as const)('registration %s, with a game', (id) => {
  const game = () => {
    const g = mkGame(id);
    startGame(g, { aiCount: 1 });
    g.rt.stepTicks(5);
    return g;
  };
  const options = (g: ReturnType<typeof mkGame>): SurfaceOptions => g.reg.resources!.find((r) => r.kind === 'surface-options')!.data as SurfaceOptions;
  const fakeApi = (g: ReturnType<typeof mkGame>, selection: string[] = []) => {
    const picked: string[][] = [];
    const api = { selection, select: (ids: string[]) => void picked.push([...ids]), notify: () => ({}) as never, view: g.core.view(), camera: { centerOnEntities: () => true } } as unknown as SurfaceApi;
    return { api, picked };
  };

  it('turns the surface into a real-time one: no undo, a 3x3 card with pages, fog-aware lists, the game menu on Esc', () => {
    const o = options(game());
    expect(o).toMatchObject({ commandCard: { columns: 3, rows: 3, ticksPerSecond: 10 }, escOverlay: 'game-menu', history: { enabled: false }, hud: { selectionGrid: { max: 24, columns: 8 } } });
    expect(o.commandCard!.pages!.map((p) => p.id).sort()).toEqual(['build', 'research', 'special', 'train']);
    expect(o.camera).toMatchObject({ edgeScroll: false });
  });

  it('edge scroll is opt-in and lives in the renderer only (the surface loop would double the speed and does not know about dialogs)', () => {
    const reg = id === 'rts-fantasy' ? registerRtsFantasy({ edgeScroll: true }) : registerRtsScifi({ edgeScroll: true });
    expect((reg.resources!.find((r) => r.kind === 'surface-options')!.data as SurfaceOptions).camera).toMatchObject({ edgeScroll: false });
  });

  it('fog: an enemy unit that nobody of yours can see is not listed; yours and the visible ones are', () => {
    const g = game();
    const visibleTo = options(g).visibleTo!;
    const es = Object.values(g.core.getState().entities);
    const mine = es.find((e) => e.props.owner === 0 && e.props.kind === 'unit')!;
    const foe = es.find((e) => e.props.owner === 1 && e.props.kind === 'unit')!;
    expect(visibleTo(mine, g.core.view())).toBe(true);
    expect(visibleTo(foe, g.core.view())).toBe(false);
    expect(visibleTo({ ...foe, id: 'u99999' }, g.core.view())).toBe(true); // already gone from the engine: nothing to hide
  });

  it('domain hotkeys: idle worker cycles through idle workers, army and town hall select what they say', () => {
    const g = game();
    const keys = new Map(options(g).hotkeys!.map((h: DomainHotkey) => [h.id, h]));
    const idle = fakeApi(g);
    keys.get('idle-worker')!.run(idle.api);
    expect(idle.picked).toHaveLength(1);
    expect(g.core.getState().entities[idle.picked[0]![0]!]!.props).toMatchObject({ owner: 0, kind: 'unit' });
    const next = fakeApi(g, idle.picked[0]!);
    keys.get('idle-worker')!.run(next.api);
    expect(next.picked[0]![0]).not.toBe(idle.picked[0]![0]);
    const base = fakeApi(g);
    keys.get('base')!.run(base.api);
    expect(base.picked[0]).toHaveLength(1);
    const army = fakeApi(g);
    keys.get('army')!.run(army.api);
    expect(army.picked[0]).toEqual([]);
  });

  it('F8 centres the camera on the town hall it selects (F-11)', () => {
    const g = game();
    const centred: string[][] = [];
    const base = fakeApi(g);
    (base.api as unknown as { camera: object }).camera = { centerOnEntities: (ids: string[]) => (centred.push([...ids]), true) };
    options(g).hotkeys!.find((h: DomainHotkey) => h.id === 'base')!.run(base.api);
    expect(centred).toEqual([base.picked[0]]);
  });

  it('a pause hotkey sends the journaled pause and resume orders and does not clash with another domain key or a card key (F-11)', () => {
    const g = mkGame(id);
    const hot = options(g).hotkeys!.find((h: DomainHotkey) => h.id === 'pause-toggle')!;
    const sent: string[] = [];
    const api = { notify: () => ({}) as never, dispatch: (c: { capability: string }) => (sent.push(c.capability), g.core.dispatch({ commandId: `hk${sent.length}`, domain: id, capability: c.capability, entityIds: [], args: {} })) } as unknown as SurfaceApi;
    hot.run(api);
    expect(sent).toEqual([]); // no game yet: it says so instead of sending an order
    startGame(g);
    hot.run(api);
    expect(g.rt.status().paused).toBe(true);
    hot.run(api);
    expect(g.rt.status().paused).toBe(false);
    expect(sent).toEqual(['pause', 'resume']);
    // one key, one meaning: no two domain keys and no root-page card key share the chord
    const chords = [...options(g).hotkeys!.map((h: DomainHotkey) => h.chord), ...(g.reg.capabilities ?? []).filter((c) => !c.commandCard?.page).map((c) => c.commandCard?.hotkey).filter((k): k is string => !!k)];
    expect(options(g).hotkeys!.map((h: DomainHotkey) => h.chord)).toContain('Ctrl+P');
    const km = buildKeymap(chords.map((chord, i) => ({ id: `k${i}`, label: chord, chord, context: 'global', group: 'Domain' as const })));
    expect(km.conflicts).toEqual([]);
  });

  it('build palette: searchable by name, faction and role; needs a worker; placement is judged by the engine; the command goes to the builder', () => {
    const g = game();
    const f = g.ruleset.factions[0]!;
    const prod = g.ruleset.buildings.find((b) => b.id === (f.roles.production as { def: string }).def)!;
    const found = g.core.registry.searchArchetypes(prod.name.toLowerCase().slice(0, 4), id).map((r) => r.archetype.id);
    expect(found).toContain(prod.id);
    expect(g.core.registry.searchArchetypes('production', id).length).toBeGreaterThan(1);
    const arch = g.core.registry.archetype(id, prod.id)!;
    const es = Object.values(g.core.getState().entities);
    const worker = es.find((e) => e.props.owner === 0 && e.archetype === (f.roles.worker as { def: string }).def)!;
    const hall = es.find((e) => e.props.owner === 0 && e.props.kind === 'building')!;
    const ctx = (sel: string[]) => ({ command: { domain: id, capability: arch.createCapability!, entityIds: sel, args: {} }, args: {}, view: g.core.view(), actor: 'player' });
    expect(g.core.registry.unmetPrerequisite(id, prod.id, ctx([hall.id]))).toBe('Select a worker that can build this first.');
    const start = g.rt.state().map.starts[0]!;
    // a spot on top of the town hall is refused with the engine's sentence, a free one is accepted
    expect(arch.placement!.preview({ x: start.x, y: start.y }, g.core.view(), {}, [worker.id])).toMatchObject({ valid: false });
    expect(arch.placement!.preview({ x: -4, y: 3 }, g.core.view(), {}, [worker.id])).toEqual({ valid: false, reason: 'That spot is off the map.' });
    const cmd = arch.placement!.toCommand({ x: 30, y: 31 }, {}, { selection: [hall.id, worker.id], view: g.core.view() });
    expect(cmd).toMatchObject({ capability: `build-${prod.id}`, entityIds: [worker.id], args: { tx: 30, ty: 31 } });
  });
});
