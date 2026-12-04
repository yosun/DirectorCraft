/**
 * What this browser session knows about the bridge: which client (token) is configured, whether it answered, and whether Live is verified.
 *
 * `verified` stays false until BOTH hold: the bridge returned an identity (`sts get-caller-identity`), and the owner ran a first discovery
 * whose account matches that identity. It is runtime state of one session; nothing persists it, so every new session starts unverified.
 * This is deliberate: "verified" means a real account answered in front of its owner, not that the code compiles. In this build no
 * real AWS account has answered, so no session has ever been verified.
 */
import type { BridgeClient } from './client';
import { BridgeError } from './client';
import type { IdentityResponse, PlanResponse } from './protocol';

export const LIVE_STATES = ['not-configured', 'connected', 'unreachable', 'read-only', 'writable'] as const;
export type LiveState = (typeof LIVE_STATES)[number];
export interface LiveStatus {
  readonly state: LiveState;
  /** Account id masked to its last four digits ("********9012"), as the bridge reports it. */
  readonly accountMasked?: string;
  readonly verified: boolean;
  /** Plain-English reason when the state is `unreachable`. */
  readonly message?: string;
}

interface Session {
  client: BridgeClient | null;
  state: LiveState;
  identityMasked?: string;
  /** Full account id from the last discovery or refresh; entity ids need it. */
  account?: string;
  discoveryMasked?: string;
  message?: string;
  plans: Map<string, PlanResponse>;
}
const fresh = (client: BridgeClient | null = null): Session => ({ client, state: client ? 'connected' : 'not-configured', plans: new Map() });
let s: Session = fresh();
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

const mask = (account: string): string => `********${account.slice(-4)}`;
const isVerified = (): boolean => s.identityMasked !== undefined && s.discoveryMasked !== undefined && s.identityMasked === s.discoveryMasked;

/** Configure the session with a client (the owner pasted the bridge token). Starts as `connected` (configured, not yet checked) and unverified. */
export function setLiveClient(client: BridgeClient): void {
  s = fresh(client);
  emit();
}
export function clearLiveClient(): void {
  s = fresh();
  emit();
}
export const getLiveClient = (): BridgeClient | null => s.client;
/** True only when a client is configured in this session. WORLD-B's mode check reads this. */
export const liveBackendAvailable = (): boolean => s.client !== null;

export function liveStatus(): LiveStatus {
  return { state: s.state, ...(s.identityMasked ? { accountMasked: s.identityMasked } : {}), verified: isVerified(), ...(s.message ? { message: s.message } : {}) };
}
export function subscribeLiveStatus(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

// ------------------------------------------------------------------ notes from the backend (internal)
export function noteIdentity(id: IdentityResponse): void {
  s.identityMasked = id.accountMasked;
  s.state = id.writable ? 'writable' : 'read-only';
  delete s.message;
  // A different account than the one a discovery already ran against: that discovery no longer proves anything.
  if (s.discoveryMasked !== undefined && s.discoveryMasked !== id.accountMasked) delete s.discoveryMasked;
  emit();
}
export function noteDiscovery(account: string): void {
  s.account = account;
  s.discoveryMasked = mask(account);
  emit();
}
export function noteAccount(account: string): void { s.account = account; }
export function noteFailure(e: unknown): void {
  if (e instanceof BridgeError && (e.code === 'unreachable' || e.code === 'timeout' || e.code === 'unauthorized' || e.code === 'origin')) {
    s.state = 'unreachable';
    s.message = e.message;
    emit();
  }
}
export const sessionAccount = (): string | undefined => s.account;
export const rememberPlan = (p: PlanResponse): void => { s.plans.set(p.planHash, p); };
export const recallPlan = (hash: string): PlanResponse | undefined => s.plans.get(hash);

/** Ask the bridge who it is and update the status. Never throws: a failure becomes `unreachable` with the reason. */
export async function refreshLiveStatus(): Promise<LiveStatus> {
  const c = s.client;
  if (!c) return liveStatus();
  try {
    noteIdentity(await c.identity());
  } catch (e) {
    noteFailure(e);
    // Reachable but refused (bad credentials, rate limit): keep the state, show why.
    if (e instanceof BridgeError && s.state !== 'unreachable') { s.message = e.message; emit(); }
  }
  return liveStatus();
}
