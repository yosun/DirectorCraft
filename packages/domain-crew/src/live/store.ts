/**
 * What this browser tab knows about the helper (the bridge) right now. It is runtime state of one tab: the client (and with it the access key), the
 * connection status, the latest snapshot (previews and times), pending approvals and the open terminals. Nothing here is journaled and
 * nothing is replayed, which is why replay and reload cannot reach the bridge through it.
 *
 * `verified` is true only after the bridge itself said so (`/v1/status` returned `verified: true`, meaning the gateway answered an
 * authenticated read). A fake bridge in a test never makes the UI copy say so outside that test.
 */
import { useSyncExternalStore } from 'react';
import { BridgeError, DEFAULT_BRIDGE_URL, createBridgeClient, type BridgeClient } from './client';
import type { Approval, Line, Snapshot } from './protocol';
import type { Observation } from '@directorcraft/core';

/** The key the helper gave this browser, kept across visits so the next one connects silently (contract v2 section 5). */
export const TOKEN_KEY = 'dc:crew-bridge';
export const URL_KEY = 'dc:crew-bridge-url';

export type Phase = 'not-connected' | 'connecting' | 'connected' | 'failed';
export interface LiveStatus {
  readonly phase: Phase;
  /** The bridge said the gateway answered an authenticated read in its process. */
  readonly verified: boolean;
  readonly gatewayVersion: string | null;
  readonly readOnly: boolean;
  /** One line saying why Live is not verified (or what failed). Empty when verified. */
  readonly reason: string;
  readonly code?: BridgeError['code'];
}
const NOT_CONNECTED: LiveStatus = { phase: 'not-connected', verified: false, gatewayVersion: null, readOnly: false, reason: 'Not connected to the helper yet.' };

/** The label beside the mode switch (X12). */
export function statusLabel(s: LiveStatus): string {
  return s.verified ? `Live Kiro Crew: connected${s.gatewayVersion ? ` (gateway ${s.gatewayVersion})` : ''}` : 'Live Kiro: not verified';
}

export interface Terminal {
  readonly key: string;
  readonly kind: 'sessions' | 'subagents';
  /** Remote id. */
  readonly id: string;
  readonly title: string;
}
export interface TerminalData {
  readonly lines: readonly Line[];
  readonly cursor: string | undefined;
  /** Set when the last fetch failed (plain words). */
  readonly error: string;
}

export const MAX_LINES = 2000;

interface Store {
  client: BridgeClient | null;
  status: LiveStatus;
  snapshot: Snapshot | null;
  /** Pending approvals by remote session id. */
  approvals: Map<string, Approval>;
  terminals: Terminal[];
  active: string | null;
  data: Map<string, TerminalData>;
  /** Observations built by the poller and handed to the adapter, by seq. */
  pending: Map<number, Observation>;
  version: number;
}
const fresh = (): Store => ({ client: null, status: NOT_CONNECTED, snapshot: null, approvals: new Map(), terminals: [], active: null, data: new Map(), pending: new Map(), version: 0 });
let s: Store = fresh();
const listeners = new Set<() => void>();
const emit = (): void => {
  s = { ...s, version: s.version + 1 };
  for (const l of listeners) l();
};
export const subscribeLive = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
/** Re-render a component whenever anything in the live store changes. */
export function useLiveStore(): number {
  return useSyncExternalStore(subscribeLive, () => s.version);
}
/** For tests: forget everything (the next test starts as a new tab). */
export function resetLive(): void {
  s = fresh();
  emit();
}

// ------------------------------------------------------------------ reads
export const getClient = (): BridgeClient | null => s.client;
export const liveStatus = (): LiveStatus => s.status;
export const getSnapshot = (): Snapshot | null => s.snapshot;
export const approvalOf = (remoteSessionId: string): Approval | undefined => s.approvals.get(remoteSessionId);
export const terminals = (): readonly Terminal[] => s.terminals;
export const activeTerminal = (): string | null => s.active;
export const terminalData = (key: string): TerminalData | undefined => s.data.get(key);

/** True (ready) or the plain reason this tab cannot reach the owner's Kiro Crew now. Used by every Live capability. */
export function connectionReason(): true | string {
  if (s.status.phase === 'failed') return `Not connected to your Kiro Crew: ${s.status.reason}`;
  if (!s.client || s.status.phase === 'not-connected') return 'Not connected to your Kiro Crew. Open the Connect panel and follow the steps there.';
  if (s.status.readOnly) return 'The helper was started read-only, so it can show your sessions but not change them. Start it again without --read-only.';
  return true;
}

// ------------------------------------------------------------------ connection
const storage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};
export const storedToken = (): string | null => storage()?.getItem(TOKEN_KEY) || null;
export const forgetToken = (): void => void storage()?.removeItem(TOKEN_KEY);
const isDefaultOrigin = (o: string): boolean => /^https?:\/\/(127\.0\.0\.1|localhost):1337$/.test(o);

/** Where the helper is: the page's own origin when the helper serves this page, else the address saved by the person (Advanced), else the default. */
export function defaultBridgeUrl(): string {
  if (typeof location !== 'undefined' && isDefaultOrigin(location.origin)) return location.origin;
  return storage()?.getItem(URL_KEY) || DEFAULT_BRIDGE_URL;
}
/** Remember an address typed under Advanced. The default address is stored as "nothing" so a later default change reaches everyone. */
export function saveBridgeUrl(url: string): void {
  const u = url.trim().replace(/\/+$/, '');
  if (!u || u === DEFAULT_BRIDGE_URL) storage()?.removeItem(URL_KEY);
  else storage()?.setItem(URL_KEY, u);
}

/**
 * Dev route: take an access key from the address (`#kc-bridge=<token>`), keep it (localStorage, like the keys the helper hands out) and remove it from the address bar.
 * Returns the token that is now stored, if any.
 */
export function adoptFragmentToken(): string | null {
  if (typeof location === 'undefined') return storage()?.getItem(TOKEN_KEY) ?? null;
  const m = /(?:^#|&)kc-bridge=([^&]+)/.exec(location.hash);
  if (m) {
    const token = decodeURIComponent(m[1]!);
    storage()?.setItem(TOKEN_KEY, token);
    const rest = location.hash.replace(/^#/, '').split('&').filter((p) => p && !p.startsWith('kc-bridge='));
    try {
      history.replaceState(history.state, '', `${location.pathname}${location.search}${rest.length ? `#${rest.join('&')}` : ''}`);
    } catch {
      /* the address stays as it is; the token is stored anyway */
    }
    return token;
  }
  return storage()?.getItem(TOKEN_KEY) ?? null;
}

const failure = (e: unknown): LiveStatus => {
  const err = e instanceof BridgeError ? e : new BridgeError('bridge', e instanceof Error ? e.message : 'The helper call failed.');
  return { phase: 'failed', verified: false, gatewayVersion: null, readOnly: false, reason: err.message, code: err.code };
};

/** Configure a client and ask the bridge who it is. Never throws: a failure becomes status `failed` with the reason. */
export async function connect(o: { token: string; baseUrl?: string; fetch?: typeof fetch }): Promise<LiveStatus> {
  const token = o.token.trim();
  if (!token) {
    s = { ...s, client: null, status: { ...NOT_CONNECTED, reason: 'Paste the access key first.' } };
    emit();
    return s.status;
  }
  const baseUrl = (o.baseUrl ?? defaultBridgeUrl()).trim();
  try {
    new URL(baseUrl);
  } catch {
    s = { ...s, client: null, status: { ...NOT_CONNECTED, phase: 'failed', reason: `The helper address is not a valid URL. The default is ${DEFAULT_BRIDGE_URL}.` } };
    emit();
    return s.status;
  }
  storage()?.setItem(TOKEN_KEY, token);
  saveBridgeUrl(baseUrl);
  const client = createBridgeClient({ baseUrl, token, ...(o.fetch ? { fetch: o.fetch } : {}) });
  s = { ...s, client, status: { ...NOT_CONNECTED, phase: 'connecting', reason: 'Asking the helper…' } };
  emit();
  return refreshStatus();
}

/** The helper refused the key: it is no good any more (revoked, or the helper forgot it). Forget it and drop the client so the connect steps start again. */
function refuse(e: unknown): void {
  forgetToken();
  s = { ...s, client: null, status: failure(e) };
}

/** Ask the helper for its status again (also called every few polls, so a gateway that stops answering shows up). */
export async function refreshStatus(): Promise<LiveStatus> {
  const client = s.client;
  if (!client) return s.status;
  try {
    const st = await client.status();
    if (client !== s.client) return s.status;
    const reason = st.verified ? '' : !st.gateway.reachable ? 'The helper is running but your Kiro Crew gateway did not answer. Make sure Kiro Crew is running.' : 'The helper has not yet had an answer from your Kiro Crew.';
    s = { ...s, status: { phase: 'connected', verified: st.verified, gatewayVersion: st.gateway.version, readOnly: st.readOnly, reason } };
  } catch (e) {
    if (client !== s.client) return s.status;
    if (e instanceof BridgeError && e.code === 'unauthorized') refuse(e);
    else s = { ...s, status: failure(e) };
  }
  emit();
  return s.status;
}

/** A poll failed: show why, keep the client so the next poll can recover. */
export function noteFailure(e: unknown): void {
  if (e instanceof BridgeError && e.code === 'unauthorized') refuse(e);
  else s = { ...s, status: failure(e) };
  emit();
}
export function noteRecovered(): void {
  if (s.status.phase === 'failed' && s.client) void refreshStatus();
}

/** Stop using the client but keep the saved key, for a helper that stopped answering: the connect steps probe again and reconnect silently when it returns. */
export function dropClient(): void {
  s = { ...s, client: null, status: NOT_CONNECTED };
  emit();
}

export function disconnect(): void {
  forgetToken();
  s = { ...fresh(), version: s.version };
  emit();
}

// ------------------------------------------------------------------ snapshot, approvals, hand-off to the adapter
export function setSnapshot(snap: Snapshot, approvals: ReadonlyMap<string, Approval>): void {
  s = { ...s, snapshot: snap, approvals: new Map(approvals) };
  emit();
}
export const stashObservation = (o: Observation): void => void s.pending.set(o.seq, o);
export const dropObservation = (seq: number): void => void s.pending.delete(seq);
export function takeObservation(seq: number): Observation | undefined {
  const o = s.pending.get(seq);
  s.pending.delete(seq);
  return o;
}

// ------------------------------------------------------------------ terminals
export const terminalKey = (kind: Terminal['kind'], id: string): string => `${kind === 'sessions' ? 's' : 'a'}:${id}`;

export function openTerminal(kind: Terminal['kind'], id: string, title: string): string {
  const key = terminalKey(kind, id);
  const have = s.terminals.find((t) => t.key === key);
  s = { ...s, terminals: have ? s.terminals.map((t) => (t.key === key ? { ...t, title } : t)) : [...s.terminals, { key, kind, id, title }], active: key };
  emit();
  return key;
}
export function closeTerminal(key: string): void {
  const rest = s.terminals.filter((t) => t.key !== key);
  const data = new Map(s.data);
  data.delete(key);
  s = { ...s, terminals: rest, data, active: s.active === key ? (rest.at(-1)?.key ?? null) : s.active };
  emit();
}
export function setActiveTerminal(key: string): void {
  if (s.active === key || !s.terminals.some((t) => t.key === key)) return;
  s = { ...s, active: key };
  emit();
}
/**
 * Merge lines fetched after `cursor`. The bridge may send a line again with the same id when it changed (a tool going running -> ok or
 * failed, a sub-agent's text): a line whose id is already held REPLACES the old one in place, never a second copy. Only the newest
 * MAX_LINES are kept.
 *
 * `replace` is for a sub-agent transcript, which the bridge sends whole each time it changes: the held lines become exactly what came
 * (a line that is gone, such as a finished "running" tool line, goes too). An empty answer means "unchanged" and keeps what is held.
 */
export function appendLines(key: string, lines: readonly Line[], cursor: string | undefined, replace = false): void {
  const have = s.data.get(key);
  let merged: Line[];
  if (replace && lines.length) merged = [...lines];
  else {
    merged = [...(have?.lines ?? [])];
    const at = new Map(merged.map((l, i) => [l.id, i] as const));
    for (const l of lines) {
      const i = at.get(l.id);
      if (i === undefined) {
        at.set(l.id, merged.length);
        merged.push(l);
      } else merged[i] = l;
    }
  }
  if (merged.length > MAX_LINES) merged = merged.slice(merged.length - MAX_LINES);
  const data = new Map(s.data);
  data.set(key, { lines: merged, cursor: cursor ?? have?.cursor, error: '' });
  s = { ...s, data };
  emit();
}
export function noteTerminalError(key: string, error: string): void {
  const have = s.data.get(key);
  const data = new Map(s.data);
  data.set(key, { lines: have?.lines ?? [], cursor: have?.cursor, error });
  s = { ...s, data };
  emit();
}

// ------------------------------------------------------------------ "look again now" after an action
const pokes = new Set<() => void>();
/** The poll loop listens here, so a message or a new folder shows up without waiting for the next tick. */
export const onPoke = (fn: () => void): (() => void) => {
  pokes.add(fn);
  return () => void pokes.delete(fn);
};
export const poke = (): void => {
  for (const f of pokes) f();
};
