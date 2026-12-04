/**
 * Observations the live backend produces. Kinds and payloads are the ones WORLD defines (`resource.discovered`, `resource.lifecycle`,
 * `resource.reconciled`); this file only builds them. Live observations come from the observer source, which never receives jobs.
 */
import type { Observation } from '@directorcraft/core';
import type { Lifecycle, ResourceRecord } from '../world/contract';
import { resourceEntityId } from '../world/contract';

export const LIVE_SRC = { live: 'aws-live', observed: 'aws-live-observed' } as const;
export const LIVE_KIND = { discovered: 'resource.discovered', lifecycle: 'resource.lifecycle', reconciled: 'resource.reconciled' } as const;
export const LIVE_LABEL_UNVERIFIED = 'Live AWS: not verified';
export const LIVE_LABEL_VERIFIED = 'Live AWS';

export const entityIdOfRecord = (r: Pick<ResourceRecord, 'account' | 'region' | 'cfnType' | 'resourceId'>): string => resourceEntityId(r.account, r.region, r.cfnType, r.resourceId);

/** Scope of a drift pass: one type in one region of one account. */
export const reconcileScope = (account: string, region: string, cfnType: string): string => `${account}|${region}|${cfnType}`;

export interface ObservationSource {
  discovered(record: ResourceRecord, link?: Link): Observation;
  lifecycle(entityId: string, lifecycle: Lifecycle, link?: Link): Observation;
  reconciled(scope: string, seen: readonly string[]): Observation;
}
export interface Link { readonly linkedJobId?: string; readonly linkedCommandId?: string }

/**
 * Per-source sequence numbers must grow across sessions, so the default start is the wall clock in milliseconds. That is fine here:
 * this code runs in the adapter layer, never in a reducer or projection. Tests pass `seqStart`.
 */
export function createObservationSource(seqStart: number = Date.now()): ObservationSource {
  let seq = seqStart;
  const make = (kind: string, payload: unknown, link: Link = {}): Observation => {
    seq += 1;
    return { source: LIVE_SRC.observed, eventId: `live-${seq}`, seq, kind, payload, ...(link.linkedJobId ? { linkedJobId: link.linkedJobId } : {}), ...(link.linkedCommandId ? { linkedCommandId: link.linkedCommandId } : {}) };
  };
  return {
    discovered: (record, link) => make(LIVE_KIND.discovered, record, link),
    lifecycle: (entityId, lifecycle, link) => make(LIVE_KIND.lifecycle, { entityId, lifecycle }, link),
    reconciled: (scope, seen) => make(LIVE_KIND.reconciled, { scope, seen: [...seen] }),
  };
}
