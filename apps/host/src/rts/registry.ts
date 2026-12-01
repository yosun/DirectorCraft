import type { Core, DomainRegistration, EventStore, IndexedDbStore } from '@directorcraft/core';
import type { MountedRts, RtsHandle, SaveFile } from '@directorcraft/domain-rts';

/**
 * What the host knows about one running RTS domain. Kept apart from `session.ts` (which pulls in the game package) so the page shell
 * can read it without loading the game: this file imports types only.
 */
export interface RtsSession {
  readonly id: string;
  readonly core: Core;
  readonly registration: DomainRegistration;
  readonly handle: RtsHandle;
  readonly store: EventStore;
  readonly storeKind: 'indexeddb' | 'localstorage' | 'memory';
  /** Present when the journal is in IndexedDB. */
  readonly idb?: IndexedDbStore;
  /** Plain words about how storage was opened (a fallback, a migration), shown once by the shell. */
  readonly notice?: string;
  /** Hash of the ruleset's rules data, written into every save file. */
  readonly rulesetHash: string;
  /** The running game loop, or null while the domain is hidden or being reset. */
  mounted: MountedRts | null;
}

export const sessions = new Map<string, RtsSession>();

/** Requests that come from inside the game (its menu) and need the page shell. */
export type RtsRequest =
  | { readonly type: 'session-opened'; readonly domain: string }
  | { readonly type: 'new-skirmish'; readonly domain: string }
  | { readonly type: 'load-save'; readonly domain: string; readonly save: SaveFile };

const listeners = new Set<(r: RtsRequest) => void>();
export const onRtsRequest = (fn: (r: RtsRequest) => void): (() => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const requestRts = (r: RtsRequest): void => listeners.forEach((f) => f(r));

/** A save written under other rules data is loaded only if the player says so; the engine then reports the game as unavailable and leaves the journal as it is. */
export const hashWarning = (save: Pick<SaveFile, 'rulesetHash'>, s: Pick<RtsSession, 'rulesetHash'>): string | undefined =>
  save.rulesetHash !== s.rulesetHash ? 'This game was saved with different rules data. It may not replay exactly; the saved record is kept as it is.' : undefined;
