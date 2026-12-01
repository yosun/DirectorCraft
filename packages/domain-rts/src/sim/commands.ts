import type { SystemContext } from './context';
import { emit } from './entities';
import { MAX_ORDER_QUEUE, formationTargets } from './move';
import { RULES_COMMAND_TYPES, rulesCommand } from './production-commands';
import type { ReasonCode } from './reasons';
import { EngineCommandSchema, type EngineCommand, type Entity, type Order } from './state';

/**
 * Tick-stamped player commands to orders. Runs as the first system. A command that cannot be applied leaves the state
 * unchanged except for a `rejected` event, so a bad command is visible in the sync and never half-applies.
 */

export type CommandHandler = (ctx: SystemContext, cmd: Extract<EngineCommand, { type: 'custom' }>, units: Entity[]) => string | void;
const handlers = new Map<string, CommandHandler>();

/**
 * Registers the handler of a `custom` command name. The handler receives the units of the command that the player owns
 * (ids that do not exist or belong to someone else are already dropped). Return a string to reject the command with that reason.
 */
export function registerCommand(name: string, fn: CommandHandler): void {
  handlers.set(name, fn);
}
export function unregisterCommand(name: string): void {
  handlers.delete(name);
}

function reject(ctx: SystemContext, cmd: EngineCommand, reason: ReasonCode | string): void {
  emit(ctx.state, { type: 'rejected', tick: ctx.tick, player: cmd.player, command: cmd.type === 'custom' ? `custom:${cmd.name}` : cmd.type, reason });
}

/** A rejection for input that did not even parse: whatever can be read safely goes into the event. */
function rejectMalformed(ctx: SystemContext, raw: unknown): void {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const type = typeof r.type === 'string' ? r.type.slice(0, 40) : 'unknown';
  const player = typeof r.player === 'number' && Number.isInteger(r.player) ? r.player : -1;
  emit(ctx.state, { type: 'rejected', tick: ctx.tick, player, command: type, reason: 'invalid-command' });
}

/** The units a command may order: they exist, are units, and belong to the commanding player. Order is the order of `ids`. */
function ownedUnits(ctx: SystemContext, cmd: { player: number; ids: readonly number[] }): Entity[] {
  const out: Entity[] = [];
  const seen = new Set<number>();
  for (const id of cmd.ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const e = ctx.state.entities[id];
    if (e && e.kind === 'unit' && e.owner === cmd.player && e.construction === null) out.push(e);
  }
  return out;
}

function give(e: Entity, order: Order, queue: boolean): boolean {
  if (!queue) {
    e.orders = [order];
    e.nav = null;
    return true;
  }
  if (e.orders[0]?.type === 'hold') e.orders = [];
  if (e.orders.length >= MAX_ORDER_QUEUE) return false;
  e.orders.push(order);
  return true;
}

export function commandsSystem(ctx: SystemContext): void {
  const { state } = ctx;
  for (const raw of ctx.commands) {
    // Commands come from the journal as well as from the UI: anything that does not fit the schema is refused, never thrown on.
    const parsed = EngineCommandSchema.safeParse(raw);
    if (!parsed.success) {
      rejectMalformed(ctx, raw);
      continue;
    }
    const cmd = parsed.data;
    if (cmd.tick !== ctx.tick) {
      reject(ctx, cmd, 'wrong-tick');
      continue;
    }
    const player = state.players[cmd.player];
    if (!player || !player.alive) {
      reject(ctx, cmd, 'unknown-or-defeated-player');
      continue;
    }
    if (state.match.status === 'ended') {
      reject(ctx, cmd, 'match-ended');
      continue;
    }
    if (RULES_COMMAND_TYPES.has(cmd.type)) {
      let why: string | null;
      try {
        why = rulesCommand(ctx, cmd as Parameters<typeof rulesCommand>[1]);
      } catch {
        // Handlers validate before they change anything, so an unexpected failure leaves the state as it was: refuse, never throw.
        why = 'invalid-command';
      }
      if (why) reject(ctx, cmd, why);
      continue;
    }
    const units = ownedUnits(ctx, cmd as Extract<EngineCommand, { ids: unknown }>);
    if (cmd.type === 'custom') {
      const h = handlers.get(cmd.name);
      if (!h) {
        reject(ctx, cmd, 'unknown-custom-command');
        continue;
      }
      const why = h(ctx, cmd, units);
      if (typeof why === 'string') reject(ctx, cmd, why);
      continue;
    }
    if (units.length === 0) {
      reject(ctx, cmd, 'no-controllable-units');
      continue;
    }
    switch (cmd.type) {
      case 'stop':
        for (const e of units) {
          e.orders = [];
          e.nav = null;
        }
        break;
      case 'hold':
        for (const e of units) {
          e.orders = [{ type: 'hold' }];
          e.nav = null;
        }
        break;
      case 'move':
      case 'attack-move': {
        const size = state.tiles.w;
        const slots = cmd.formation ? formationTargets(units, cmd.x, cmd.y, size) : units.map(() => [cmd.x, cmd.y] as [number, number]);
        let cap = 0;
        if (cmd.formation && units.length > 1) cap = units.reduce((m, u) => (m === 0 || (u.speed > 0 && u.speed < m) ? u.speed : m), 0);
        units.forEach((e, i) => {
          const [x, y] = slots[i] as [number, number];
          if (!give(e, { type: cmd.type, x, y, speedCap: cap }, cmd.queue)) reject(ctx, cmd, 'queue-full');
        });
        break;
      }
      case 'patrol':
        for (const e of units) if (!give(e, { type: 'patrol', ax: e.x, ay: e.y, bx: cmd.x, by: cmd.y, leg: 0, speedCap: 0 }, cmd.queue)) reject(ctx, cmd, 'queue-full');
        break;
      case 'follow': {
        const target = state.entities[cmd.target];
        if (!target) {
          reject(ctx, cmd, 'target-missing');
          break;
        }
        for (const e of units) if (e.id !== target.id && !give(e, { type: 'follow', target: target.id, dist: 2000, speedCap: 0 }, cmd.queue)) reject(ctx, cmd, 'queue-full');
        break;
      }
    }
  }
}
