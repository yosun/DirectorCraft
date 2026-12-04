import { z } from 'zod';
import type { DispatchResult } from './core';

/**
 * Engine-driver contract (G-RTS-50, 51). Design: `.crew/rts/core-driver.md`.
 *
 * A real-time domain runs a deterministic engine OUTSIDE the journal, driven by a timer that lives in the host (core stays timer-free).
 * The driver records what the platform must keep through `core.engine(domain)`: a sync (discrete outcomes plus the engine state hash)
 * every second or two of game time and a snapshot now and then. Both go through the normal dispatcher as commands of the domain's
 * registered `engine.sync` / `engine.snapshot` capabilities, with origin `system`, so they are validated, authorised, journaled and
 * replayed like any other command and make no Queue noise (the ledger record carries `origin: 'system'`).
 */

/** The argument envelope of an engine capability. A domain extends it (`EngineSyncArgsSchema.extend({ data: ... })`) to type `data`. */
export const EngineSyncArgsSchema = z.object({
  /** Engine tick the record describes. */
  tick: z.number().int().nonnegative(),
  /** Hash of the engine state at `tick`. Checked on replay by `EngineHandle.verify`. */
  hash: z.string().min(1),
  /** Domain payload: discrete outcomes for a sync, the full engine state for a snapshot. */
  data: z.unknown().optional(),
});
export type EngineSyncArgs = z.infer<typeof EngineSyncArgsSchema>;

export type EngineRecordKind = 'sync' | 'snapshot';

export interface EngineCommit {
  /** Default `sync`. */
  readonly kind?: EngineRecordKind;
  readonly tick: number;
  readonly hash: string;
  readonly data?: unknown;
}

/** A journaled sync or snapshot, as found again after a reload. */
export interface EngineMark {
  readonly kind: EngineRecordKind;
  readonly tick: number;
  readonly hash: string;
}

/** The engine disagreed with the journal at `tick`. Reported, never thrown; the journal and the domain state are left as recorded. */
export interface EngineMismatch {
  readonly kind: EngineRecordKind;
  readonly tick: number;
  readonly recorded: string;
  readonly actual: string;
}

export interface EngineHealth {
  readonly domain: string;
  readonly status: 'ok' | 'mismatch';
  readonly syncs: number;
  readonly snapshots: number;
  readonly lastSyncTick?: number;
  readonly lastSnapshotTick?: number;
  /** Newest last, at most 20. */
  readonly mismatches: readonly EngineMismatch[];
  /** Plain-words line for a banner when `status` is `mismatch`. */
  readonly message?: string;
}

export interface EngineHandle {
  readonly domain: string;
  /**
   * Journal a sync or snapshot (origin `system`, command id `engine:<domain>:<kind>:<tick>`, so a repeat is a recorded replay).
   * Refuses without journaling when the journal already holds a different hash for that tick (and flags it in `health()`).
   * A store failure returns `storage_failed` like any dispatch; the driver should pause.
   */
  commit(c: EngineCommit): DispatchResult;
  /**
   * Compare the engine's hash at `tick` with what the journal recorded. `unknown` when no sync or snapshot exists for that tick.
   * A mismatch is added to `health()` and subscribers are notified. It never throws and never changes state.
   */
  verify(tick: number, hash: string): 'match' | 'mismatch' | 'unknown';
  /** Syncs and snapshots found in the journal (rebuilt on load and replay), oldest first. */
  recorded(): readonly EngineMark[];
  health(): EngineHealth;
}
