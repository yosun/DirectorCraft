import { describe, expect, it } from 'vitest';
import type { CommandShortcut, ShortcutContext } from '@directorcraft/surface';
import { mkGame, playTo, startGame, type Game } from './runtime-testkit';
import type { RulesetId } from './ruleset';

const RULESETS: readonly RulesetId[] = ['rts-fantasy', 'rts-scifi'];

const shortcuts = (g: Game): CommandShortcut[] => g.reg.resources!.filter((r) => r.kind === 'surface-shortcut').map((r) => r.data as CommandShortcut);
const ctxOf = (g: Game, selection: string[] = [], groups: Record<number, string[]> = {}): ShortcutContext => ({ view: g.core.view(), selection, group: (n) => groups[n] ?? [], playhead: 0 });
const parse = (g: Game, text: string, ctx: ShortcutContext) => {
  for (const s of shortcuts(g)) {
    const r = s.parse(text, ctx);
    if (r) return r;
  }
  return null;
};

describe.each(RULESETS)('typed command shortcuts %s', (id) => {
  const setup = (): { g: Game; hall: string; workers: string[] } => {
    const g = mkGame(id);
    startGame(g, { aiCount: 0 });
    g.rt.stepTicks(5);
    const es = Object.values(g.rt.state().entities).filter((e) => e.owner === 0);
    return { g, hall: `b${es.find((e) => e.role === 'town-hall')!.id}`, workers: es.filter((e) => e.role === 'worker').map((e) => `u${e.id}`) };
  };
  const run = (g: Game, n: string, r: ReturnType<typeof parse>) => {
    if (!r || !r.ok) throw new Error(`not a command: ${JSON.stringify(r)}`);
    return g.core.dispatch({ commandId: n, ...r.command, domain: id, tick: g.rt.tick() ?? 0, origin: 'typed' });
  };

  it('"move group 1 to 40, 22" and the card give the same command', () => {
    const { g, workers } = setup();
    const r = parse(g, 'Move group 1 to 40, 22', ctxOf(g, [], { 1: workers }));
    expect(r).toMatchObject({ ok: true, command: { capability: 'move', entityIds: workers, target: { type: 'map-point', tx: 40, ty: 22, x: 40500, y: 22500 } } });
    expect(run(g, 'ty', r).ok).toBe(true);
    const card = g.core.dispatch({ commandId: 'card', domain: id, capability: 'move', entityIds: workers, target: { type: 'map-point', x: 40500, y: 22500, tx: 40, ty: 22 }, args: { queue: false }, tick: g.rt.tick() ?? 0, origin: 'command-card' });
    expect(card.ok).toBe(true);
    expect(g.core.getState().ledger.commands.ty!.canonical).toBe(g.core.getState().ledger.commands.card!.canonical);
  });

  it('an empty group says what to do instead of failing silently', () => {
    const { g } = setup();
    const r = parse(g, 'move group 4 to base', ctxOf(g));
    expect(r).toMatchObject({ ok: false });
    if (r && !r.ok) expect(r.error).toMatch(/Group 4 has no units/);
  });

  it('"train 3 workers" queues up to the supply and cost the engine allows', () => {
    const { g, hall } = setup();
    const r = parse(g, 'train 3 workers', ctxOf(g, []));
    expect(r).toMatchObject({ ok: true, command: { entityIds: [hall], args: { count: 3 } } });
    const p = g.rt.probe().players[0]!;
    const res = run(g, 'tr', r);
    expect(res.ok).toBe(p.supply.used + 3 <= p.supply.cap);
    if (!res.ok) expect(res.rejection.reason).toMatch(/supply|resources/i);
  });

  it('"build <building> near base" finds a free spot and a builder', () => {
    const { g } = setup();
    const f = g.ruleset.factions[0]!;
    const supply = g.ruleset.buildings.find((b) => b.id === (f.roles.supply as { def: string }).def)!;
    const r = parse(g, `build ${supply.name} near base`, ctxOf(g));
    expect(r).toMatchObject({ ok: true, command: { capability: `build-${supply.id}` } });
    expect(run(g, 'bd', r).ok).toBe(true);
    g.rt.stepTicks(2);
    expect(Object.values(g.rt.state().entities).some((e) => e.kind === 'building' && e.defId === supply.id && e.construction !== null)).toBe(true);
    const unknown = parse(g, 'build castle near base', ctxOf(g));
    expect(unknown).toMatchObject({ ok: false });
  });

  it('"harvest <resource> with selection" sends the nearest node', () => {
    const { g, workers } = setup();
    const res = g.ruleset.resources[0]!;
    const r = parse(g, `harvest ${res.name.toLowerCase()} with selection`, ctxOf(g, workers));
    expect(r).toMatchObject({ ok: true, command: { capability: 'harvest', target: { type: 'resource' } } });
    expect(run(g, 'hv', r).ok).toBe(true);
  });

  it('pause, resume and speed', () => {
    const { g } = setup();
    expect(run(g, 'sp1', parse(g, 'pause', ctxOf(g))).ok).toBe(true);
    expect(g.rt.status().paused).toBe(true);
    expect(run(g, 'sp2', parse(g, 'speed 2x', ctxOf(g))).ok).toBe(true);
    expect(g.rt.status().speedPermille).toBe(2000);
    expect(run(g, 'sp3', parse(g, 'resume', ctxOf(g))).ok).toBe(true);
  });

  it('a phrase that is not a command returns null; before a game they all say to start one', () => {
    const { g } = setup();
    expect(parse(g, 'make me a sandwich', ctxOf(g))).toBeNull();
    const pre = mkGame(id);
    const r = parse(pre, 'train 2 workers', ctxOf(pre));
    expect(r).toMatchObject({ ok: false, error: 'Start a skirmish first.' });
  });

  it('every example the shortcuts list is understood (not null) once a game exists', () => {
    const { g, workers } = setup();
    for (const s of shortcuts(g)) for (const ex of s.examples) expect(s.parse(ex, ctxOf(g, workers, { 1: workers, 2: workers, 3: workers })), `${s.id}: ${ex}`).not.toBeNull();
    void playTo;
  });
});
