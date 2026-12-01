import { createCounterIds, type EventStore, type IdGenerator } from '@directorcraft/core';

/**
 * Reload-safe command ids (INV-011/014). The counter restarts at 1 on every page load, so seed it above the highest
 * `<prefix>-<n>` already in the journal. Injected from the host; core never reads time or randomness.
 * shortcut: scans each journal event's JSON for commandId/undoId, fine for demo-sized journals; keep an index if journals grow.
 */
export function seededIds(store: EventStore): IdGenerator {
  let max = 0;
  for (const e of store.load()) {
    for (const m of JSON.stringify(e).matchAll(/"(?:commandId|undoId)":"[A-Za-z]+-(\d+)"/g)) max = Math.max(max, Number(m[1]));
  }
  return createCounterIds(max + 1);
}
