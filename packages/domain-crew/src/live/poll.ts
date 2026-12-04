/**
 * One poll of the bridge: fetch the snapshot, look up pending approvals, and journal what changed (if anything) as a quiet engine record
 * whose job hands the observation to core. Nothing here runs on replay or reload; only the mounted live bar calls it.
 */
import type { DispatchResult, StateView } from '@directorcraft/core';
import { liveOf } from '../model';
import type { Approval } from './protocol';
import { SOURCE, diffSnapshot, hashPayload, syncObservation } from './sync';
import { dropObservation, getClient, noteFailure, noteRecovered, setSnapshot, stashObservation } from './store';

export interface SyncDeps {
  readonly view: () => StateView;
  /** `api.engine.commit` of the surface: a command through the dispatcher that stays out of the result line, redo stack and Queue. */
  readonly commit: (c: { tick: number; hash: string }) => DispatchResult;
  readonly now?: () => number;
}

export type SyncOutcome = 'not-connected' | 'unchanged' | 'applied' | 'failed';

/** The next sequence number: always above anything already applied from this source, even after a reload or a restart of the bridge. */
export const nextSeq = (view: StateView, now: number): number => Math.max(now, (view.state.ledger.lastSeq[SOURCE] ?? 0) + 1);

export async function syncOnce(deps: SyncDeps): Promise<SyncOutcome> {
  const client = getClient();
  if (!client) return 'not-connected';
  let snap;
  try {
    snap = await client.snapshot();
  } catch (e) {
    noteFailure(e);
    return 'failed';
  }
  noteRecovered();
  // Approvals are not in the snapshot: ask for the pending one of each session that waits for an answer.
  const approvals = new Map<string, Approval>();
  for (const s of snap.sessions) {
    if (s.status !== 'waiting-approval') continue;
    try {
      const a = (await client.transcript('sessions', s.id)).pendingApproval;
      if (a) approvals.set(s.id, a);
    } catch {
      /* the terminal and the next poll try again */
    }
  }
  setSnapshot(snap, approvals);

  const view = deps.view();
  const live = liveOf(view.state);
  if (!live || live.mode !== 'live') return 'unchanged';
  const payload = diffSnapshot(view, live.agents, snap);
  if (!payload) return 'unchanged';
  const seq = nextSeq(view, (deps.now ?? Date.now)());
  stashObservation(syncObservation(seq, payload));
  const res = deps.commit({ tick: seq, hash: hashPayload(payload) });
  if (!res.ok) {
    dropObservation(seq);
    return 'failed';
  }
  return 'applied';
}
