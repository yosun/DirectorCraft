import type { Core, DispatchResult, EngineHandle } from '@directorcraft/core';
import { getRuleset, type Ruleset, type RulesetId } from './ruleset';
import type { EngineView } from './render/engineView';
import { simVisibility } from './render/engineView';
import { rtsStateOf, DEFAULT_CLOCK, type ClockRecord, type RtsState, type SkirmishRecord } from './runtime-state';
import { advance, createDriverState, createEngine, hash, restore, runUntil, setHidden, setPaused, setSpeed, snapshot, snapshotIntervalTicks, stepInPlace, syncInPlace, syncIntervalTicks, TICK_UNIT } from './sim';
import type { DriverState, EngineCommand, EngineEvent, EngineState } from './sim';
import { rulesetHash } from './sim';
import { reasonWords } from './reasons-ui';
import { exportSave, saveText } from './save';
import { ensureSkirmishHooks, previewState } from './skirmish';

/**
 * The engine runtime of one RTS domain (R3). It owns the engine instance and the fixed-step driver, journals exactly what plan
 * section 3 asks for, and implements `EngineView` for the renderer and the panels.
 *
 *  - Nothing starts at import. `start()` asks the injected `Scheduler` for frames; the real `requestAnimationFrame` lives only in
 *    `runtime-browser.ts`. Tests give a fake scheduler and call `frame(now)` or `stepTicks(n)`.
 *  - The journal gets: the `start-skirmish` command (by the player), every player order stamped with its sim tick (through the core
 *    `tick` stamp, as a normal capability), one sync every 2 s of game time (`core.engine(domain).commit`, quiet system origin), and a
 *    snapshot every 60 s of game time. A game over is committed as a final sync.
 *  - Reload (`attach`) folds nothing itself: the core already folded the journal. The runtime loads the last snapshot (or builds the
 *    start state from the recorded setup), queues the orders recorded after it and fast-forwards to the last recorded mark, checking
 *    each recorded hash. It makes no adapter call and submits no job. A mismatch is reported through core engine health and kept
 *    on screen as a status flag; it never throws.
 *  - A failed commit (storage) pauses the game and says why. The same commit is retried by `retry()` (same tick, same id).
 */

/** Timer seam: the only thing that ever calls `requestAnimationFrame` is the browser adapter that implements it. */
export interface Scheduler {
  /** Milliseconds on a monotonic clock. */
  now(): number;
  /** Calls `cb` once, soon, with the time of that frame. Returns a handle for `cancel`. */
  request(cb: (nowMs: number) => void): number;
  cancel(handle: number): void;
}

export type RuntimeKind = 'idle' | 'running' | 'ended' | 'storage-failed' | 'unavailable';

export interface RuntimeStatus {
  readonly kind: RuntimeKind;
  /** Plain-words line for the player, when there is one to say. */
  readonly message?: string;
  /** Paused by the player's clock choice, an open overlay, or a hidden tab. */
  readonly paused: boolean;
  readonly speedPermille: number;
  /** The journal and the engine disagreed at a recorded sync (see core engine health). */
  readonly diverged: boolean;
  readonly tick: number;
}

export interface RtsProbe {
  readonly ruleset: string;
  readonly status: RuntimeKind;
  readonly tick: number;
  readonly hash: string | null;
  readonly paused: boolean;
  readonly speedPermille: number;
  readonly local: number;
  readonly players: ReadonlyArray<{ readonly id: number; readonly name: string; readonly faction: string; readonly alive: boolean; readonly resources: Readonly<Record<string, number>>; readonly supply: { readonly used: number; readonly cap: number }; readonly units: number; readonly buildings: number }>;
  readonly entities: { readonly units: number; readonly buildings: number; readonly nodes: number };
  readonly gameOver: { readonly winners: readonly number[]; readonly reason: string; readonly tick: number } | null;
  readonly diverged: boolean;
}

export interface RtsRuntimeOptions {
  readonly rulesetId: RulesetId;
  readonly scheduler?: Scheduler;
}

export class RtsRuntime {
  readonly rulesetId: RulesetId;
  readonly ruleset: Ruleset;
  private scheduler: Scheduler | undefined;
  private core: Core | null = null;
  private handle: EngineHandle | undefined;
  private unsub: (() => void) | null = null;
  private engine: EngineState | null = null;
  private preview: EngineState | null = null;
  private driver: DriverState;
  private clock: ClockRecord = DEFAULT_CLOCK;
  private clockSeen: ClockRecord | null = null;
  private skirmishSeen: SkirmishRecord | null = null;
  private hold = false;
  private kind: RuntimeKind = 'idle';
  private message: string | undefined;
  private diverged = false;
  /** After a diverged reload: the last tick the journal had a mark for. The first tick past it is journaled as a fresh snapshot (re-baseline). */
  private rebaseAfter: number | null = null;
  private committing = false;
  private pendingCommit: { kind: 'sync' | 'snapshot'; tick: number; hash: string; data: unknown; thenSnapshot?: boolean } | null = null;
  private orderCursor = 0;
  private readonly queued = new Map<number, EngineCommand[]>();
  private frameHandle: number | null = null;
  private lastFrame: number | null = null;
  private delivered = 0;
  private readonly listeners = new Set<() => void>();
  private readonly eventListeners = new Set<(e: EngineEvent) => void>();
  private readonly statusListeners = new Set<() => void>();
  private cachedStatus: RuntimeStatus | null = null;
  readonly view: EngineView;

  constructor(opts: RtsRuntimeOptions) {
    ensureSkirmishHooks();
    this.rulesetId = opts.rulesetId;
    this.ruleset = getRuleset(opts.rulesetId);
    this.scheduler = opts.scheduler;
    this.driver = createDriverState(this.ruleset.ticksPerSecond);
    const vis = simVisibility(
      () => this.state(),
      () => this.localPlayer(),
    );
    this.view = {
      ruleset: this.ruleset,
      state: () => this.state(),
      tick: () => this.state().tick,
      alpha: () => this.alpha(),
      subscribe: (l) => {
        this.listeners.add(l);
        return () => void this.listeners.delete(l);
      },
      subscribeEvents: (l) => {
        this.eventListeners.add(l);
        return () => void this.eventListeners.delete(l);
      },
      localPlayer: () => this.localPlayer(),
      clock: () => ({ paused: this.effectivePaused(), speedPermille: this.driver.speedPermille }),
      tileVisibility: vis.tileVisibility,
      entityVisibility: vis.entityVisibility,
    };
  }

  // ---------------------------------------------------------------------------------------------------------------- reads

  get domain(): string {
    return this.rulesetId;
  }

  /** Current engine state, or a map-only preview while no game exists (so the renderer has a map before the first skirmish, G-RTS-112). */
  state(): EngineState {
    if (this.engine) return this.engine;
    return (this.preview ??= previewState(this.ruleset));
  }

  hasGame(): boolean {
    return this.engine !== null;
  }

  /** Engine tick for the surface `tick` prop: undefined while there is no game, so no order is stamped. */
  tick(): number | undefined {
    return this.engine?.tick;
  }

  localPlayer(): number {
    if (!this.engine) return -1;
    return this.skirmish()?.local ?? 0;
  }

  /** The engine's own state hash, or null without a game. Not the core hash: engine state between syncs is not in core state. */
  engineHash(): string | null {
    return this.engine ? hash(this.engine) : null;
  }

  private alpha(): number {
    return this.engine && !this.effectivePaused() ? Math.min(0.999, this.driver.acc / TICK_UNIT) : 0;
  }

  private effectivePaused(): boolean {
    return this.clock.paused || this.hold || this.kind !== 'running';
  }

  status(): RuntimeStatus {
    const s: RuntimeStatus = { kind: this.kind, ...(this.message ? { message: this.message } : {}), paused: this.clock.paused || this.hold || this.driver.hidden, speedPermille: this.driver.speedPermille, diverged: this.diverged, tick: this.engine?.tick ?? 0 };
    const c = this.cachedStatus;
    if (c && c.kind === s.kind && c.message === s.message && c.paused === s.paused && c.speedPermille === s.speedPermille && c.diverged === s.diverged && c.tick === s.tick) return c;
    return (this.cachedStatus = s);
  }

  subscribeStatus(l: () => void): () => void {
    this.statusListeners.add(l);
    return () => void this.statusListeners.delete(l);
  }

  probe(): RtsProbe {
    const s = this.engine;
    const players = (s?.players ?? []).map((p) => {
      let units = 0;
      let buildings = 0;
      for (const k in s!.entities) {
        const e = s!.entities[k]!;
        if (e.owner !== p.id) continue;
        if (e.kind === 'unit') units++;
        else if (e.kind === 'building') buildings++;
      }
      return { id: p.id, name: p.name, faction: p.faction, alive: p.alive, resources: { ...p.resources }, supply: { ...p.supply }, units, buildings };
    });
    let nodes = 0;
    if (s) for (const k in s.entities) if (s.entities[k]!.kind === 'resource') nodes++;
    return {
      ruleset: this.rulesetId,
      status: this.kind,
      tick: s?.tick ?? 0,
      hash: s ? hash(s) : null,
      paused: this.clock.paused || this.hold || this.kind === 'storage-failed',
      speedPermille: this.driver.speedPermille,
      local: this.localPlayer(),
      players,
      entities: { units: players.reduce((n, p) => n + p.units, 0), buildings: players.reduce((n, p) => n + p.buildings, 0), nodes },
      gameOver: s?.gameOver ? { winners: s.gameOver.winners, reason: s.gameOver.reason, tick: s.gameOver.tick } : null,
      diverged: this.diverged,
    };
  }

  // ------------------------------------------------------------------------------------------------------------ attach / reload

  /** Binds the runtime to a core of this domain and loads the game found in its journal (reload). Safe to call once per core. */
  attach(core: Core): void {
    this.detach();
    const handle = core.engine(this.rulesetId);
    if (!handle) throw new Error(`domain ${this.rulesetId} is not registered with an engine`);
    this.core = core;
    this.handle = handle;
    this.unsub = core.subscribe(() => this.onCoreChange());
    this.resume();
  }

  detach(): void {
    this.stop();
    this.unsub?.();
    this.unsub = null;
    this.core = null;
    this.handle = undefined;
    this.engine = null;
    this.queued.clear();
    this.pendingCommit = null;
    this.kind = 'idle';
    this.message = undefined;
    this.diverged = false;
    this.rebaseAfter = null;
    this.skirmishSeen = null;
    this.clockSeen = null;
    this.orderCursor = 0;
    this.delivered = 0;
  }

  private rts(): RtsState {
    return rtsStateOf(this.core!.view(), this.rulesetId);
  }

  private skirmish(): SkirmishRecord | null {
    return this.core ? this.rts().skirmish : null;
  }

  /**
   * Reload: the last snapshot (or the recorded start), the orders after it by tick, fast-forward to the last recorded mark,
   * then on to the last order's tick. Zero adapter calls, zero jobs: only the engine runs.
   */
  private resume(): void {
    const st = this.rts();
    this.clockSeen = st.clock;
    this.clock = st.clock;
    // the journal's pause (or an open overlay) holds the game from the first frame after a reload or a domain switch
    this.driver = setSpeed(setPaused(this.driver, st.clock.paused || this.hold), st.clock.speedPermille);
    this.skirmishSeen = st.skirmish;
    this.diverged = false;
    this.rebaseAfter = null;
    if (!st.skirmish) return this.setKind('idle');
    let state: EngineState;
    try {
      state = st.snapshot ? restore(st.snapshot.data, this.ruleset) : createEngine(this.ruleset, { ...st.skirmish.setup, rulesetHash: rulesetHash(this.ruleset) });
    } catch (err) {
      this.engine = null;
      return this.setKind('unavailable', `This saved game cannot be loaded: ${err instanceof Error ? err.message : 'unreadable record'}. The journal is untouched; export it from the game menu.`);
    }
    this.queued.clear();
    const byTick: Record<number, EngineCommand[]> = {};
    for (const o of st.orders) if (o.tick >= state.tick) (byTick[o.tick] ??= []).push(o.cmd);
    this.orderCursor = st.orderCount;
    let lastOrder = state.tick;
    for (const t of Object.keys(byTick)) lastOrder = Math.max(lastOrder, Number(t));
    let lastMark = -1;
    try {
      for (const mark of this.handle!.recorded()) {
        lastMark = Math.max(lastMark, mark.tick);
        if (mark.tick < state.tick) continue;
        runUntil(state, byTick, mark.tick);
        if (this.handle!.verify(mark.tick, hash(state)) === 'mismatch') this.diverged = true;
        if (mark.kind === 'sync') syncInPlace(state);
      }
      // a game paused by the player stands at the tick of the pause, not at the last sync (G-RTS-171)
      const pausedAt = st.clock.paused ? (st.clock.tick ?? 0) : 0;
      const stand = Math.max(lastOrder, pausedAt);
      if (stand > state.tick) runUntil(state, byTick, stand);
    } catch (err) {
      this.engine = null;
      return this.setKind('unavailable', `This saved game stopped replaying: ${err instanceof Error ? err.message : 'unknown problem'}. The journal is untouched; export it from the game menu.`);
    }
    if (this.diverged) this.rebaseAfter = lastMark;
    for (const t of Object.keys(byTick)) if (Number(t) >= state.tick) this.queued.set(Number(t), byTick[Number(t)]!.slice());
    this.engine = state;
    this.delivered = state.events.length;
    this.setKind(state.match.status === 'ended' ? 'ended' : 'running', this.diverged ? 'The game and its saved record disagree. The record is kept as it is.' : undefined);
    this.notify();
  }

  // ------------------------------------------------------------------------------------------------------------- core changes

  private onCoreChange(): void {
    if (this.committing || !this.core) return;
    const st = this.rts();
    if (st.clock !== this.clockSeen) {
      this.clockSeen = st.clock;
      this.setClock(st.clock);
    }
    if (st.skirmish && st.skirmish !== this.skirmishSeen && !this.engine) {
      this.skirmishSeen = st.skirmish;
      this.boot(st.skirmish);
    }
    if (this.engine) this.drainOrders(st);
  }

  /** A new game: build the start state from the recorded setup and put it in the journal (sync and snapshot at tick 0). */
  private boot(sk: SkirmishRecord): void {
    try {
      this.engine = createEngine(this.ruleset, { ...sk.setup, rulesetHash: rulesetHash(this.ruleset) });
    } catch (err) {
      this.engine = null;
      return this.setKind('unavailable', `The game could not start: ${err instanceof Error ? err.message : 'unknown problem'}.`);
    }
    this.queued.clear();
    this.orderCursor = 0;
    this.delivered = 0;
    this.driver = createDriverState(this.ruleset.ticksPerSecond);
    // a new game stands still while something holds the clock (the first-run help, a menu), exactly as a reload does (F-10)
    this.driver = setPaused(setSpeed(this.driver, this.clock.speedPermille), this.clock.paused || this.hold);
    this.setKind('running');
    this.commitMarks(true);
    this.notify();
  }

  private drainOrders(st: RtsState): void {
    const e = this.engine!;
    const base = st.orderCount - st.orders.length;
    for (let i = Math.max(this.orderCursor, base); i < st.orderCount; i++) {
      const rec = st.orders[i - base]!;
      if (rec.tick < e.tick) {
        // An order stamped for a tick that has passed cannot be applied at that tick without breaking replay: say so instead of hiding it.
        this.emitLocal({ type: 'rejected', tick: e.tick, player: rec.cmd.player, command: rec.cmd.type, reason: 'wrong-tick' });
        continue;
      }
      const list = this.queued.get(rec.tick) ?? [];
      list.push(rec.cmd);
      this.queued.set(rec.tick, list);
    }
    this.orderCursor = st.orderCount;
  }

  // ------------------------------------------------------------------------------------------------------------------ clock

  private setClock(c: ClockRecord): void {
    this.clock = c;
    this.driver = setSpeed(setPaused(this.driver, c.paused || this.hold), c.speedPermille);
    this.changed();
  }

  /** An overlay (menu, result screen) holds the game while it is open. Not journaled: it is view state. */
  setHold(held: boolean): void {
    if (this.hold === held) return;
    this.hold = held;
    this.driver = setPaused(this.driver, this.clock.paused || held);
    this.changed();
  }

  /** A hidden tab pauses instead of catching up (driver rule). */
  setHidden(hidden: boolean): void {
    this.driver = setHidden(this.driver, hidden);
    this.lastFrame = null;
    this.changed();
  }

  private setKind(kind: RuntimeKind, message?: string): void {
    this.kind = kind;
    this.message = message;
    this.changed();
  }

  private changed(): void {
    for (const l of [...this.statusListeners]) l();
  }

  private notify(): void {
    for (const l of [...this.listeners]) l();
  }

  // ----------------------------------------------------------------------------------------------------------------- scheduler

  /** Sets the scheduler after construction (the host's browser adapter does). */
  useScheduler(s: Scheduler): void {
    this.stop();
    this.scheduler = s;
  }

  /** Asks the scheduler for frames. Nothing runs before this call; nothing runs without a scheduler. */
  start(): void {
    if (!this.scheduler) throw new Error('RtsRuntime.start needs a scheduler (use runtime-browser.ts in the browser)');
    if (this.frameHandle !== null) return;
    this.lastFrame = null;
    const loop = (now: number): void => {
      this.frameHandle = null;
      this.frame(now);
      if (this.scheduler && this.core) this.frameHandle = this.scheduler.request(loop);
    };
    this.frameHandle = this.scheduler.request(loop);
  }

  stop(): void {
    if (this.frameHandle !== null) this.scheduler?.cancel(this.frameHandle);
    this.frameHandle = null;
    this.lastFrame = null;
  }

  /** One scheduler frame at time `nowMs`: the driver says how many ticks are due, the engine runs them. Public so tests can drive it. */
  frame(nowMs: number): number {
    const dt = this.lastFrame === null ? 0 : nowMs - this.lastFrame;
    this.lastFrame = nowMs;
    if (!this.engine || this.kind !== 'running') return 0;
    // A failed write is known to the store before the page banner polls it: stop on that frame, not at the next commit (G-RTS-172).
    if (this.core?.storageHealth().readOnly) {
      this.setKind('storage-failed', `${reasonWords('storage-failed')} ${this.core.storageHealth().message ?? ''}`.trim());
      this.notify();
      return 0;
    }
    const r = advance(this.driver, dt);
    this.driver = r.state;
    const ran = this.runTicks(r.ticks);
    this.notify();
    return ran;
  }

  /** Headless stepping for tests and tools: `n` ticks now, ignoring the clock and the driver, with the same journaling. */
  stepTicks(n: number): number {
    const ran = this.runTicks(n);
    this.notify();
    return ran;
  }

  private runTicks(n: number): number {
    let ran = 0;
    for (let i = 0; i < n && this.engine && this.kind === 'running'; i++) {
      if (!this.stepOnce()) break;
      ran++;
    }
    return ran;
  }

  /** One tick: apply the orders queued for it, step, deliver events, then journal what is due. False when the game cannot continue. */
  private stepOnce(): boolean {
    const e = this.engine!;
    if (this.core) this.drainOrders(this.rts());
    const cmds = this.queued.get(e.tick) ?? [];
    this.queued.delete(e.tick);
    stepInPlace(e, cmds);
    this.deliver();
    const ended = e.match.status === 'ended';
    // A game whose record disagreed on reload (usually: the game was updated since it was saved) continues from the state shown. The first
    // tick past the old marks is journaled with a snapshot, so the next reload starts from it and agrees with the record.
    let marked = false;
    if (this.rebaseAfter !== null && e.tick > this.rebaseAfter && !ended) {
      this.rebaseAfter = null;
      marked = true;
      if (!this.commitMarks(true)) return false;
    }
    const syncEvery = syncIntervalTicks(e.ticksPerSecond);
    const snapEvery = snapshotIntervalTicks(e.ticksPerSecond);
    if (!marked && (ended || e.tick % syncEvery === 0)) {
      const snap = ended || e.tick % snapEvery === 0;
      if (!this.commitMarks(snap)) return false;
    }
    if (ended) {
      this.setKind('ended');
      return false;
    }
    return true;
  }

  private deliver(): void {
    const e = this.engine!;
    if (e.events.length < this.delivered) this.delivered = 0;
    for (; this.delivered < e.events.length; this.delivered++) for (const l of [...this.eventListeners]) l(e.events[this.delivered]!);
  }

  private emitLocal(ev: EngineEvent): void {
    for (const l of [...this.eventListeners]) l(ev);
  }

  // ---------------------------------------------------------------------------------------------------------------- journaling

  /** Journals a sync (and a snapshot when asked) for the current tick. False when the store refused: the game is then paused. */
  private commitMarks(withSnapshot: boolean): boolean {
    const e = this.engine!;
    if (!this.pendingCommit) {
      const summary = syncInPlace(e);
      this.delivered = 0;
      this.pendingCommit = { kind: 'sync', tick: summary.tick, hash: summary.hash, data: summary, ...(withSnapshot ? { thenSnapshot: true } : {}) };
    }
    return this.flushPending();
  }

  private flushPending(): boolean {
    for (;;) {
      const p = this.pendingCommit;
      if (!p || !this.handle) return true;
      const r = this.commit(p);
      if (!r.ok) return false;
      if (p.kind === 'sync' && p.thenSnapshot) {
        const e = this.engine!;
        this.pendingCommit = { kind: 'snapshot', tick: p.tick, hash: p.hash, data: snapshot(e) };
        continue;
      }
      this.pendingCommit = null;
      return true;
    }
  }

  private commit(p: { kind: 'sync' | 'snapshot'; tick: number; hash: string; data: unknown }): DispatchResult {
    this.committing = true;
    let r: DispatchResult;
    try {
      r = this.handle!.commit({ kind: p.kind, tick: p.tick, hash: p.hash, data: p.data });
    } finally {
      this.committing = false;
    }
    if (!r.ok) {
      const storage = r.rejection.code === 'storage_failed';
      this.setKind(storage ? 'storage-failed' : 'unavailable', storage ? `${reasonWords('storage-failed')} ${r.rejection.reason}` : `The saved record refused an update at tick ${p.tick}: ${r.rejection.reason}`);
    } else if (this.kind === 'storage-failed') this.setKind('running');
    return r;
  }

  /** After a storage failure: try the same commit again (same tick, same id). The game resumes when it is saved. */
  retry(): boolean {
    if (this.kind !== 'storage-failed' || !this.engine) return false;
    if (this.core?.storageHealth().readOnly) return false;
    const ok = this.flushPending();
    if (ok) {
      this.lastFrame = null;
      this.setKind('running');
      this.notify();
    }
    return ok;
  }

  /** Hash check against the journal at the last recorded mark, for tests and the status line: 'match', 'mismatch' or 'unknown'. */
  verifyNow(): 'match' | 'mismatch' | 'unknown' {
    return this.engine && this.handle ? this.handle.verify(this.engine.tick, hash(this.engine)) : 'unknown';
  }

  /** The game as a save file (the whole journal), or null before there is a game. */
  exportSave(): string | null {
    return this.core && this.engine ? saveText(exportSave(this.core, this.rulesetId, rulesetHash(this.ruleset))) : null;
  }

  /** Orders waiting for their tick (for tests). */
  pendingOrders(): number {
    let n = 0;
    for (const l of this.queued.values()) n += l.length;
    return n;
  }
}

export function createRtsRuntime(opts: RtsRuntimeOptions): RtsRuntime {
  return new RtsRuntime(opts);
}
