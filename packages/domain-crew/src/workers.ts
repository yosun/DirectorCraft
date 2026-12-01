import type { CoreState, StateView } from '@directorcraft/core';
import { OBJECTIVE_HALF, OBJECTIVE_POS, workerPos } from './map';
import { crewOf, isCurrent, isEffective, selectCrew } from './model';

/** The map has room for this many workers. */
export const MAX_WORKERS = 16;

type StateOnly = Pick<StateView, 'state'>;

/** Creation number and short name of a worker. W1..W4 come from the id; added workers from the domain state. */
export function workerInfo(view: StateOnly, id: string): { ref: string; order: number } {
  const added = crewOf(view.state).workers[id];
  if (added) return { ref: added.ref, order: added.order };
  const m = /^W(\d+)$/.exec(id);
  return { ref: id, order: m ? Number(m[1]) : Number.POSITIVE_INFINITY };
}

/** Workers in creation order, so W2 comes before W10 (R-r). Core sorts entityIds as strings; this restores the human order. */
export function orderWorkers(ids: readonly string[], view: StateOnly): string[] {
  return [...ids].sort((a, b) => workerInfo(view, a).order - workerInfo(view, b).order || (a < b ? -1 : a > b ? 1 : 0));
}

/** Short worker name (W5), else the id. */
export const workerRefOf = (view: StateOnly, id: string): string => workerInfo(view, id).ref;

/** Pairs worker -> document in the order the AssignDocuments `documents` list expects (creation order of the workers). */
export function assignArgs(view: StateOnly, pairs: readonly { workerId: string; documentId: string }[]): { entityIds: string[]; args: { documents: string[] } } {
  const order = orderWorkers(pairs.map((p) => p.workerId), view);
  return { entityIds: order, args: { documents: order.map((w) => pairs.find((p) => p.workerId === w)!.documentId) } };
}

const COLS = [14, 22, 30, 38, 46, 54, 62, 70];
const ROWS = [12, 22, 32, 42, 52, 62, 70];
const GAP = 7;

/** First free map slot for a new worker, or undefined when the map is full. Pure and deterministic. */
export function nextWorkerSlot(view: Pick<StateView, 'entities' | 'state'>): { x: number; y: number } | undefined {
  const taken = view.entities({ archetype: 'worker', domain: 'crew' }).flatMap((e) => workerPos(view, e.id) ?? []);
  for (const y of ROWS) {
    for (const x of COLS) {
      const clash = taken.some((t) => Math.hypot(t.x - x, t.y - y) < GAP);
      const onObjective = Math.abs(x - OBJECTIVE_POS.x) < OBJECTIVE_HALF.w + 4 && Math.abs(y - OBJECTIVE_POS.y) < OBJECTIVE_HALF.h + 4;
      if (!clash && !onObjective) return { x, y };
    }
  }
  return undefined;
}

/**
 * Default document for each worker (in the order given): the first one it does not already hold this round, starting at its position in
 * the live document list and cycling, so more workers than documents never name a document that does not exist (RA1 M-1).
 */
export function defaultDocuments(state: CoreState, workers: readonly string[]): string[] {
  const docs = selectCrew(state).documents;
  if (!docs.length) return [];
  const held = (w: string, d: string) => crewOf(state).assignments.some((a) => a.workerId === w && a.documentId === d && isCurrent(a) && isEffective(a));
  return workers.map((w, i) => {
    for (let k = 0; k < docs.length; k++) {
      const d = docs[(i + k) % docs.length]!;
      if (!held(w, d.id)) return d.id;
    }
    return docs[i % docs.length]!.id;
  });
}

/**
 * What an assign command with no document list gets: the i-th worker takes the i-th live document (D1, D2, ... as before), and past the
 * last document it starts again, so the command never names a document that does not exist (RA1 M-1). It does not skip a document the
 * worker already holds: that stays a plain "already queued" rejection.
 */
export function cycleDocuments(state: CoreState, count: number): string[] {
  const docs = selectCrew(state).documents;
  return docs.length ? Array.from({ length: count }, (_, i) => docs[i % docs.length]!.id) : [];
}
