import { z } from 'zod';
import { defineCapability, EngineSyncArgsSchema, type CapabilityRegistration } from '@directorcraft/core';
import type { Ruleset } from './ruleset';
import { reasonWords } from './reasons-ui';
import { EV, SnapshotEventSchema, rtsStateOf, syncEntityEffects, syncRecordOf, type SkirmishRecord } from './runtime-state';
import { SnapshotSchema, SyncSummarySchema, rulesetHash } from './sim';
import { buildSetup, startSkirmishArgsSchema, type StartSkirmishArgs } from './skirmish';
import { toEngineCommands } from './capabilities-orders';
import type { RtsRuntime } from './runtime';


/**
 * Game-level capabilities: the ones that are not an order to units. All are final (`undoable: false`) and off the command card; the
 * setup overlay, the game menu, the clock controls and typed shortcuts reach them.
 */

const SOURCE = 'Local simulator';

export function gameCapabilities(rt: RtsRuntime, ruleset: Ruleset): CapabilityRegistration<never>[] {
  const domain = ruleset.id;
  const hash = rulesetHash(ruleset);
  const startSchema = startSkirmishArgsSchema(ruleset);

  const startSkirmish = defineCapability<StartSkirmishArgs>({
    id: 'start-skirmish',
    label: 'Start skirmish',
    undoable: false,
    card: false,
    argsSchema: startSchema,
    source: SOURCE,
    // The ruleset hash is captured in the payload, so a replay by a build with different rules is noticed (createEngine refuses a mismatch).
    resolveArgs: ({ args }) => ({ ...(args as object), rulesetHash: hash }),
    prerequisites: [
      {
        id: 'no-game-yet',
        check: ({ view }) => (rtsStateOf(view, domain).skirmish ? reasonWords('game-running') : true),
      },
    ],
    describe: (a) => `Start a skirmish on a ${(a as Partial<StartSkirmishArgs>).mapSize ?? 64} tile map`,
    execute: (ctx) => {
      const setup = buildSetup(ctx.args);
      const record: SkirmishRecord = { setup: { ...setup, startingWorkers: setup.startingWorkers }, difficulty: ctx.args.difficulty, local: 0, commandId: ctx.commandId };
      return { effects: [{ kind: 'domain', domain, type: EV.started, payload: record }] };
    },
  });

  const pause = defineCapability<Record<string, never>>({
    id: 'pause',
    label: 'Pause',
    undoable: false,
    card: false,
    argsSchema: z.object({ at: z.number().int().nonnegative().optional() }).default({}) as never,
    source: SOURCE,
    // The engine tick of the pause goes into the journal with the pause itself, so a reload stands exactly where the game stopped (G-RTS-171).
    resolveArgs: ({ args }) => (rt.hasGame() ? { ...(args as object), at: rt.tick() } : args),
    describe: () => 'Pause the game',
    execute: (ctx) => {
      const at = (ctx.args as { at?: number }).at;
      return { effects: [{ kind: 'domain', domain, type: EV.clock, payload: { ...rtsStateOf(ctx.view, domain).clock, paused: true, ...(at !== undefined ? { tick: at } : {}) } }] };
    },
  });

  const resume = defineCapability<Record<string, never>>({
    id: 'resume',
    label: 'Resume',
    undoable: false,
    card: false,
    argsSchema: z.object({}).default({}) as never,
    source: SOURCE,
    describe: () => 'Resume the game',
    execute: (ctx) => {
      const { tick: _pausedAt, ...clock } = rtsStateOf(ctx.view, domain).clock;
      return { effects: [{ kind: 'domain', domain, type: EV.clock, payload: { ...clock, paused: false } }] };
    },
  });

  const setSpeed = defineCapability<{ speed: number }>({
    id: 'set-speed',
    label: 'Game speed',
    undoable: false,
    card: false,
    argsSchema: z.object({ speed: z.number({ error: 'Choose a speed from 0.5 to 4.' }).min(0.5, 'The slowest speed is 0.5x.').max(4, 'The fastest speed is 4x.').default(1).describe('Speed (1 = normal)') }),
    source: SOURCE,
    describe: (a) => `Game speed ${(a as { speed?: number }).speed ?? 1}x`,
    execute: (ctx) => ({ effects: [{ kind: 'domain', domain, type: EV.clock, payload: { ...rtsStateOf(ctx.view, domain).clock, speedPermille: Math.round(ctx.args.speed * 1000) } }] }),
  });

  const resign = defineCapability<Record<string, never>>({
    id: 'resign',
    label: 'Resign',
    undoable: false,
    card: false,
    argsSchema: z.object({ at: z.number().int().nonnegative().optional() }).default({}) as never,
    source: SOURCE,
    resolveArgs: ({ args }) => (rt.hasGame() ? { ...(args as object), at: rt.tick() } : args),
    irreversible: 'Cannot be undone. Resigning destroys everything you own and ends the game for you.',
    describe: () => 'Resign the game',
    prerequisites: [
      {
        id: 'game-is-on',
        check: ({ view }) => {
          if (!rtsStateOf(view, domain).skirmish || !rt.hasGame()) return reasonWords('no-game');
          return rt.state().match.status === 'ended' ? reasonWords('game-over') : true;
        },
      },
    ],
    execute: (ctx) => {
      const st = rtsStateOf(ctx.view, domain);
      const tick = ctx.command.tick ?? (ctx.args as { at?: number }).at ?? 0;
      const cmds = toEngineCommands({ kind: 'resign', ids: [], args: {}, tick, player: st.skirmish?.local ?? 0, view: ctx.view, ruleset });
      if (typeof cmds === 'string') return { effects: [], outcome: { state: 'failed', reason: reasonWords(cmds) } };
      return { effects: cmds.map((cmd) => ({ kind: 'domain' as const, domain, type: EV.order, payload: { tick, cmd } })) };
    },
  });

  // ---- the two capabilities core's engine driver journals through (core-driver.md section 2)
  const engineSync = defineCapability<z.infer<typeof SyncArgs>>({
    id: 'engine-sync',
    label: 'Sync',
    undoable: false,
    card: false,
    argsSchema: SyncArgs,
    source: SOURCE,
    execute: (ctx) => {
      const { tick, hash: h, data } = ctx.args;
      const names = (defId: string): string => ruleset.units.find((u) => u.id === defId)?.name ?? ruleset.buildings.find((b) => b.id === defId)?.name ?? ruleset.resources.find((r) => r.id === defId)?.name ?? defId;
      const effects = data ? syncEntityEffects(domain, data.events, ctx.view, names, ctx.commandId) : [];
      const record = data ? syncRecordOf(data) : { tick, hash: h, match: { status: 'running' as const, winnerTeam: -1 }, players: [], outcomes: [], dropped: 0 };
      return { effects: [...effects, { kind: 'domain', domain, type: EV.sync, payload: record }] };
    },
  });

  const engineSnapshot = defineCapability<z.infer<typeof SnapArgs>>({
    id: 'engine-snapshot',
    label: 'Snapshot',
    undoable: false,
    card: false,
    argsSchema: SnapArgs,
    source: SOURCE,
    execute: (ctx) => ({ effects: [{ kind: 'domain', domain, type: EV.snapshot, payload: SnapshotEventSchema.parse({ tick: ctx.args.tick, hash: ctx.args.hash, snapshot: ctx.args.data }) }] }),
  });

  return [startSkirmish, pause, resume, setSpeed, resign, engineSync, engineSnapshot];
}

const SyncArgs = EngineSyncArgsSchema.extend({ data: SyncSummarySchema.optional() });
const SnapArgs = EngineSyncArgsSchema.extend({ data: SnapshotSchema });
