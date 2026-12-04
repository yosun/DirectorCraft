/**
 * Bridge snapshot -> observation -> entities. Pure functions, no I/O.
 *
 * The journal keeps only what a person sees change: title, folder, agent, model, status and activity. Previews and timestamps change
 * every few seconds and are read from the live session store instead (store.ts), so a busy session does not fill the journal.
 * Each observation carries a DIFFERENCE against the entities the app holds now, so reload (which restores those entities) starts from
 * the right place and a snapshot that changes nothing journals nothing.
 */
import type { Effect, Entity, Observation, StateView } from '@directorcraft/core';
import type { Agent, Snapshot, SyncFolder, SyncPayload, SyncSession, SyncSubagent } from './protocol';
import { SyncPayloadSchema } from './protocol';

export const SOURCE = 'kiro-crew-bridge';
export const SYNC_KIND = 'crew.live-sync';
export const DOMAIN_ID = 'crew';

export const ARCH = { session: 'crew-session', folder: 'crew-folder', subagent: 'crew-subagent' } as const;
export const LIVE_ARCHETYPES: readonly string[] = [ARCH.session, ARCH.folder, ARCH.subagent];
export const entityId = {
  session: (remote: string) => `crew-s:${remote}`,
  folder: (remote: string) => `crew-f:${remote}`,
  subagent: (remote: string) => `crew-a:${remote}`,
};
/** The map zone for sessions that are in no folder. Also the target id of "move to unfiled". */
export const UNFILED = 'crew-unfiled';

export const STATUS_WORD: Readonly<Record<string, string>> = { idle: 'idle', running: 'running', 'waiting-approval': 'needs approval', error: 'error', stopped: 'stopped' };

const clip = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
export const sessionLabel = (s: Pick<SyncSession, 'title' | 'status'>): string => `${clip(s.title.trim() || 'Untitled session', 60)} (${STATUS_WORD[s.status] ?? s.status})`;
export const subagentLabel = (s: Pick<SyncSubagent, 'label' | 'status'>): string => `${clip(s.label.trim() || 'Subagent', 60)} (${s.status})`;

// ------------------------------------------------------------------ reading entities back
export const propsOfSession = (s: SyncSession): Record<string, unknown> => ({ remoteId: s.id, title: s.title, folderId: s.folderId, agent: s.agent, model: s.model, status: s.status, activity: s.activity });
export const propsOfFolder = (f: SyncFolder): Record<string, unknown> => ({ remoteId: f.id, name: f.name, parentId: f.parentId });
export const propsOfSubagent = (a: SyncSubagent): Record<string, unknown> => ({ remoteId: a.id, parentSessionId: a.parentSessionId, label: a.label, agent: a.agent, status: a.status });

interface Held {
  readonly folders: Map<string, SyncFolder>;
  readonly sessions: Map<string, SyncSession>;
  readonly subagents: Map<string, SyncSubagent>;
}
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** The live entities the app holds now, as the same shapes a snapshot reduces to. */
export function heldFromView(view: Pick<StateView, 'entities'>): Held {
  const held: Held = { folders: new Map(), sessions: new Map(), subagents: new Map() };
  for (const e of view.entities({ domain: DOMAIN_ID })) {
    const p = e.props;
    const id = str(p.remoteId);
    if (!id) continue;
    if (e.archetype === ARCH.session) held.sessions.set(id, { id, title: str(p.title), folderId: strOrNull(p.folderId), agent: strOrNull(p.agent), model: strOrNull(p.model), status: p.status as SyncSession['status'], activity: strOrNull(p.activity) });
    else if (e.archetype === ARCH.folder) held.folders.set(id, { id, name: str(p.name), parentId: strOrNull(p.parentId) });
    else if (e.archetype === ARCH.subagent) held.subagents.set(id, { id, parentSessionId: strOrNull(p.parentSessionId), label: str(p.label), agent: strOrNull(p.agent), status: p.status as SyncSubagent['status'] });
  }
  return held;
}

const same = (a: object, b: object): boolean => JSON.stringify(a) === JSON.stringify(b);

function diffMap<T extends { id: string }>(held: Map<string, T>, next: readonly T[]): { upserts: T[]; removed: string[] } {
  const seen = new Set<string>();
  const upserts: T[] = [];
  for (const n of next) {
    seen.add(n.id);
    const h = held.get(n.id);
    if (!h || !same(h, n)) upserts.push(n);
  }
  return { upserts, removed: [...held.keys()].filter((id) => !seen.has(id)) };
}

/** The reduced form of a snapshot, in a stable key order so comparisons are exact. */
export function reduceSnapshot(snap: Snapshot): { folders: SyncFolder[]; sessions: SyncSession[]; subagents: SyncSubagent[]; agents: Agent[] } {
  return {
    folders: snap.folders.map((f) => ({ id: f.id, name: f.name, parentId: f.parentId })),
    sessions: snap.sessions.map((s) => ({ id: s.id, title: s.title, folderId: s.folderId, agent: s.agent, model: s.model, status: s.status, activity: s.activity })),
    subagents: snap.subagents.map((a) => ({ id: a.id, parentSessionId: a.parentSessionId, label: a.label, agent: a.agent, status: a.status })),
    agents: snap.agents.map((a) => ({ name: a.name, description: a.description })),
  };
}

/** What changed between the entities held in `view` and `snap`, or null when nothing a person can see changed. */
export function diffSnapshot(view: Pick<StateView, 'entities'>, heldAgents: readonly Agent[], snap: Snapshot): SyncPayload | null {
  const held = heldFromView(view);
  const next = reduceSnapshot(snap);
  const f = diffMap(held.folders, next.folders);
  const s = diffMap(held.sessions, next.sessions);
  const a = diffMap(held.subagents, next.subagents);
  const agentsChanged = !same(heldAgents, next.agents);
  if (!f.upserts.length && !s.upserts.length && !a.upserts.length && !f.removed.length && !s.removed.length && !a.removed.length && !agentsChanged) return null;
  return {
    bridgeSeq: snap.seq,
    ...(agentsChanged ? { agents: next.agents } : {}),
    folders: f.upserts,
    sessions: s.upserts,
    subagents: a.upserts,
    removed: { folders: f.removed, sessions: s.removed, subagents: a.removed },
  };
}

/** A short stable hash of a payload, used as the engine record hash. */
export function hashPayload(p: SyncPayload): string {
  const text = JSON.stringify(p);
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `sync-${(h >>> 0).toString(16)}-${text.length}`;
}

export const syncObservation = (seq: number, payload: SyncPayload): Observation => ({ source: SOURCE, eventId: `sync-${seq}`, seq, kind: SYNC_KIND, payload });

// ------------------------------------------------------------------ projection (pure)
function upsert(view: StateView, id: string, archetype: string, label: string, props: Record<string, unknown>, out: Effect[]): void {
  const have: Entity | undefined = view.entity(id);
  const entity = { id, archetype, domain: DOMAIN_ID, label, props };
  if (!have) return void out.push({ kind: 'entity.created', entity });
  // The label carries the status shown in the entity list, and an entity's label never changes in place: replace it.
  if (have.label !== label) return void out.push({ kind: 'entity.removed', entityId: id }, { kind: 'entity.created', entity });
  if (!same(have.props, props)) out.push({ kind: 'entity.updated', entityId: id, props });
}

export function projectSync(o: Observation, payload: unknown, view: StateView): Effect[] {
  const p = SyncPayloadSchema.parse(payload);
  const out: Effect[] = [];
  const gone = new Set<string>();
  const drop = (id: string) => {
    if (!gone.has(id) && view.entity(id)) {
      gone.add(id);
      out.push({ kind: 'entity.removed', entityId: id });
    }
  };
  for (const id of p.removed.subagents) drop(entityId.subagent(id));
  for (const id of p.removed.sessions) drop(entityId.session(id));
  for (const id of p.removed.folders) drop(entityId.folder(id));
  for (const f of p.folders) upsert(view, entityId.folder(f.id), ARCH.folder, f.name.trim() || 'Folder', propsOfFolder(f), out);
  for (const s of p.sessions) upsert(view, entityId.session(s.id), ARCH.session, sessionLabel(s), propsOfSession(s), out);
  for (const a of p.subagents) upsert(view, entityId.subagent(a.id), ARCH.subagent, subagentLabel(a), propsOfSubagent(a), out);
  out.push({ kind: 'domain', domain: DOMAIN_ID, type: 'live-synced', payload: { seq: o.seq, ...(p.agents ? { agents: p.agents } : {}) } });
  return out;
}
