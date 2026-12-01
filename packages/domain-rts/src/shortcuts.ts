import type { CommandShortcut, ShortcutContext, ShortcutResult } from '@directorcraft/surface';
import { withArticle } from './article';
import type { Ruleset } from './ruleset';
import { rtsStateOf } from './runtime-state';
import type { RtsRuntime } from './runtime';
import { chooseProducer } from './capabilities';
import { findPlacement, indexRuleset, parseEntityKey, type Entity as SimEntity } from './sim';

/**
 * Typed command shortcuts (R3). Plain phrases that become the SAME commands the card sends, through the same dispatcher
 * (origin `typed`): "move group 1 to 40, 22", "train 3 workers", "build barracks near base". They are fixed patterns, not an AI, and
 * the help says so. A phrase that does not match returns null (the surface says it did not understand); one that matches but cannot
 * be carried out says why in a sentence.
 *
 * Places: tile coordinates ("40, 22"), "base" (your town hall) or "enemy base" (the first opposing start, the game's own knowledge).
 */

const NUM = '(\\d{1,3})';
const PLACE = `(?:(?:my |your )?base|enemy(?: base)?|${NUM}\\s*[, ]\\s*${NUM})`;
const WHO = '(?:(?:the )?selection|(?:the )?selected(?: units)?|group\\s+(\\d)|them)';

const err = (error: string): ShortcutResult => ({ ok: false, error });
const norm = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.!]+$/, '');
const singular = (w: string): string => w.replace(/ies$/, 'y').replace(/s$/, '');

interface Place {
  tx: number;
  ty: number;
}

function placeOf(state: ReturnType<RtsRuntime['state']>, local: number, text: string, m: RegExpExecArray, ix: number): Place | null {
  if (m[ix] !== undefined && m[ix + 1] !== undefined) return { tx: Number(m[ix]), ty: Number(m[ix + 1]) };
  if (/enemy/.test(text)) {
    const foe = state.players.find((p) => p.team !== state.players[local]?.team && p.alive);
    const start = foe ? state.map.starts[foe.id] : undefined;
    return start ? { tx: start.x, ty: start.y } : null;
  }
  const mine = state.map.starts[local];
  return mine ? { tx: mine.x, ty: mine.y } : null;
}

const groupOrSelection = (ctx: ShortcutContext, g: string | undefined): readonly string[] => (g !== undefined ? ctx.group(Number(g)) : ctx.selection);

export function createShortcuts(rt: RtsRuntime, ruleset: Ruleset): CommandShortcut[] {
  const domain = ruleset.id;
  const ready = (ctx: ShortcutContext): { state: ReturnType<RtsRuntime['state']>; local: number; faction: string } | ShortcutResult => {
    const st = rtsStateOf(ctx.view, domain);
    if (!st.skirmish || !rt.hasGame()) return err('Start a skirmish first.');
    const state = rt.state();
    const local = st.skirmish.local;
    return { state, local, faction: state.players[local]?.faction ?? '' };
  };
  const isReady = (r: ReturnType<typeof ready>): r is { state: ReturnType<RtsRuntime['state']>; local: number; faction: string } => 'state' in r;
  const point = (p: Place) => ({ type: 'map-point', x: p.tx * 1000 + 500, y: p.ty * 1000 + 500, tx: p.tx, ty: p.ty });
  /** Own units among `ids` that exist in the game now. */
  const unitsOf = (ctx: ShortcutContext, ids: readonly string[]): string[] => ids.filter((id) => ctx.view.entity(id)?.props.kind === 'unit');

  const order = (id: string, verb: RegExp, kind: 'move' | 'attack-move' | 'patrol'): CommandShortcut => ({
    id,
    examples: kind === 'move' ? ['move group 1 to 40, 22', 'move selection to base'] : kind === 'attack-move' ? ['attack group 2 to enemy base'] : ['patrol selection to 30, 30'],
    parse: (raw, ctx) => {
      const text = norm(raw);
      const m = new RegExp(`^${verb.source}\\s+${WHO}\\s+to\\s+${PLACE}$`).exec(text);
      if (!m) return null;
      const r = ready(ctx);
      if (!isReady(r)) return r;
      const where = placeOf(r.state, r.local, text, m, 2);
      if (!where) return err('I could not find that place.');
      const ids = unitsOf(ctx, groupOrSelection(ctx, m[1]));
      if (ids.length === 0) return err(m[1] !== undefined ? `Group ${m[1]} has no units. Select units and press Ctrl+${m[1]} to save them.` : 'Nothing is selected. Select some units first.');
      return { ok: true, command: { domain, capability: kind, entityIds: ids, target: point(where), args: { queue: false } } };
    },
  });

  const stopHold = (kind: 'stop' | 'hold'): CommandShortcut => ({
    id: `rts-${kind}`,
    examples: [`${kind} selection`, `${kind} group 3`],
    parse: (raw, ctx) => {
      const m = new RegExp(`^${kind}\\s+${WHO}$`).exec(norm(raw));
      if (!m) return null;
      const r = ready(ctx);
      if (!isReady(r)) return r;
      const ids = unitsOf(ctx, groupOrSelection(ctx, m[1]));
      return ids.length ? { ok: true, command: { domain, capability: kind, entityIds: ids, args: {} } } : err('Nothing is selected. Select some units first.');
    },
  });

  const unitByName = (name: string, faction: string) => ruleset.units.find((u) => u.faction === faction && (norm(u.name) === name || norm(u.name) === singular(name) || singular(norm(u.name)) === singular(name) || u.role === name || u.role === singular(name)));
  const buildingByName = (name: string, faction: string) => ruleset.buildings.find((b) => b.faction === faction && (norm(b.name) === name || b.role === name || b.role.replace(/-/g, ' ') === name || norm(b.name).replace(/ /g, '') === name.replace(/ /g, '')));

  const train: CommandShortcut = {
    id: 'rts-train',
    examples: ['train 3 workers', 'train melee'],
    parse: (raw, ctx) => {
      const m = /^train(?: (\d))?\s+(.+)$/.exec(norm(raw));
      if (!m) return null;
      const r = ready(ctx);
      if (!isReady(r)) return r;
      const name = m[2]!;
      const u = unitByName(name, r.faction);
      if (!u) return err(`I do not know a unit called "${name}". Your units: ${ruleset.units.filter((x) => x.faction === r.faction).map((x) => x.name).join(', ')}.`);
      const own = Object.values(r.state.entities).filter((e) => e.owner === r.local && e.kind === 'building' && e.defId === u.producedAt);
      const keys = own.map((e) => `b${e.id}`);
      const pool = ctx.selection.some((k) => keys.includes(k)) ? ctx.selection : keys;
      const chosen = chooseProducer(r.state, pool, [u.producedAt]);
      if (!chosen) return err(`You have no finished ${ruleset.buildings.find((b) => b.id === u.producedAt)?.name ?? u.producedAt} to train ${u.name} in.`);
      return { ok: true, command: { domain, capability: `train-${u.id}`, entityIds: [chosen], args: { building: chosen, count: m[1] ? Number(m[1]) : 1 } } };
    },
  };

  const research: CommandShortcut = {
    id: 'rts-research',
    examples: ['research tempered steel'],
    parse: (raw, ctx) => {
      const m = /^research\s+(.+)$/.exec(norm(raw));
      if (!m) return null;
      const r = ready(ctx);
      if (!isReady(r)) return r;
      const up = ruleset.upgrades.find((u) => u.faction === r.faction && norm(u.name) === m[1]);
      if (!up) return err(`I do not know an upgrade called "${m[1]}". Yours: ${ruleset.upgrades.filter((x) => x.faction === r.faction).map((x) => x.name).join(', ')}.`);
      const keys = Object.values(r.state.entities).filter((e) => e.owner === r.local && e.kind === 'building' && e.defId === up.researchedAt).map((e) => `b${e.id}`);
      const chosen = chooseProducer(r.state, keys, [up.researchedAt]);
      return chosen ? { ok: true, command: { domain, capability: `research-${up.id}`, entityIds: [chosen], args: { building: chosen } } } : err(`You have no finished ${ruleset.buildings.find((b) => b.id === up.researchedAt)?.name ?? up.researchedAt} to research in.`);
    },
  };

  const build: CommandShortcut = {
    id: 'rts-build',
    examples: ['build barracks near base', 'build supply building near 40, 22'],
    parse: (raw, ctx) => {
      const text = norm(raw);
      const m = new RegExp(`^build\\s+(.+?)\\s+near\\s+${PLACE}$`).exec(text);
      if (!m) return null;
      const r = ready(ctx);
      if (!isReady(r)) return r;
      const b = buildingByName(m[1]!, r.faction);
      if (!b) return err(`I do not know a building called "${m[1]}". Yours: ${ruleset.buildings.filter((x) => x.faction === r.faction).map((x) => x.name).join(', ')}.`);
      const near = placeOf(r.state, r.local, text, m, 2);
      if (!near) return err('I could not find that place.');
      // the builder: a selected worker that can build it, else the player's worker nearest to the place
      const can = (e: SimEntity): boolean => e.kind === 'unit' && e.owner === r.local && (ruleset.units.find((u) => u.id === e.defId)?.builds.includes(b.id) ?? false);
      const selected = ctx.selection.map((k) => parseEntityKey(k)).map((p) => (p ? r.state.entities[p.id] : undefined)).filter((e): e is SimEntity => !!e && can(e));
      const builder = selected[0] ?? Object.values(r.state.entities).filter(can).sort((a, c) => Math.hypot(a.x - near.tx * 1000, a.y - near.ty * 1000) - Math.hypot(c.x - near.tx * 1000, c.y - near.ty * 1000) || a.id - c.id)[0];
      if (!builder) return err('You have no worker that can build that.');
      const spot = findPlacement(r.state, indexRuleset(ruleset), r.local, b.id, near.tx, near.ty, 12, { builder: builder.id });
      if (!spot) return err(`There is no room to build ${withArticle(b.name)} near ${near.tx}, ${near.ty}. Try a place with more open ground.`);
      return { ok: true, command: { domain, capability: `build-${b.id}`, entityIds: [`u${builder.id}`], args: { tx: spot.tx, ty: spot.ty, queue: false } } };
    },
  };

  const harvest: CommandShortcut = {
    id: 'rts-harvest',
    examples: ['harvest gold with selection', 'harvest lumber with group 2'],
    parse: (raw, ctx) => {
      const m = new RegExp(`^harvest\\s+(\\w+)(?:\\s+with\\s+${WHO})?$`).exec(norm(raw));
      if (!m) return null;
      const r = ready(ctx);
      if (!isReady(r)) return r;
      const res = ruleset.resources.find((x) => x.id === m[1] || norm(x.name) === m[1]);
      if (!res) return err(`I do not know a resource called "${m[1]}". The resources are ${ruleset.resources.map((x) => x.name).join(', ')}.`);
      const ids = unitsOf(ctx, groupOrSelection(ctx, m[2]));
      if (ids.length === 0) return err('Nothing is selected. Select some workers first.');
      const first = parseEntityKey(ids[0]!);
      const w = first ? r.state.entities[first.id] : undefined;
      const nodes = Object.values(r.state.entities).filter((e) => e.kind === 'resource' && e.defId === res.id && e.node && e.node.amount > 0);
      const near = w ? nodes.sort((a, c) => Math.hypot(a.x - w.x, a.y - w.y) - Math.hypot(c.x - w.x, c.y - w.y) || a.id - c.id)[0] : nodes[0];
      if (!near) return err(`There is no ${res.name} left on the map.`);
      return { ok: true, command: { domain, capability: 'harvest', entityIds: ids, target: { type: 'resource', entityId: `r${near.id}`, x: near.x, y: near.y }, args: { queue: false } } };
    },
  };

  const rally: CommandShortcut = {
    id: 'rts-rally',
    examples: ['rally to 40, 22'],
    parse: (raw, ctx) => {
      const text = norm(raw);
      const m = new RegExp(`^rally\\s+(?:selection\\s+)?to\\s+${PLACE}$`).exec(text);
      if (!m) return null;
      const r = ready(ctx);
      if (!isReady(r)) return r;
      const where = placeOf(r.state, r.local, text, m, 1);
      const ids = ctx.selection.filter((k) => k.startsWith('b'));
      if (!where) return err('I could not find that place.');
      return ids.length ? { ok: true, command: { domain, capability: 'rally', entityIds: ids, target: point(where), args: {} } } : err('Select a building that trains units first.');
    },
  };

  const clock: CommandShortcut = {
    id: 'rts-clock',
    examples: ['pause', 'resume', 'speed 2x'],
    parse: (raw) => {
      const text = norm(raw);
      if (text === 'pause') return { ok: true, command: { domain, capability: 'pause', entityIds: [], args: {} } };
      if (text === 'resume') return { ok: true, command: { domain, capability: 'resume', entityIds: [], args: {} } };
      const m = /^speed\s+(\d(?:\.\d)?)\s*x?$/.exec(text);
      return m ? { ok: true, command: { domain, capability: 'set-speed', entityIds: [], args: { speed: Number(m[1]) } } } : null;
    },
  };

  return [order('rts-move', /(?:move|go)/, 'move'), order('rts-attack-move', /attack(?:[ -]move)?/, 'attack-move'), order('rts-patrol', /patrol/, 'patrol'), stopHold('stop'), stopHold('hold'), train, research, build, harvest, rally, clock];
}
