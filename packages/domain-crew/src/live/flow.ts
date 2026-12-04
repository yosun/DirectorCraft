/**
 * The guided, automatic connect flow (contract v2 section 5): look for the helper, pair with it, connect, and keep a key for later visits.
 *
 *   looking -> not-found | blocked | problem      (nothing answers, the browser holds the request back, or the helper says what is wrong)
 *   looking -> pairing -> connected | denied | expired
 *   looking -> connected                          (a saved key still works: a silent reconnect)
 *
 * It runs only while Live mode is shown (`startFlow` from the mode bar) and stops once connected. Nothing here is journaled. The person
 * sees "helper", never "bridge", "CORS" or "token". Which step is shown is decided by what the helper answered, nothing more: a step is
 * never "connected" before the helper's `/v1/status` has answered, and the label next to the mode switch still says "not verified"
 * until that answer says `verified` (store.ts).
 */
import { useSyncExternalStore } from 'react';
import { BridgeError, createHelperClient } from './client';
import type { Hello, PairStart } from './protocol';
import { connect, defaultBridgeUrl, disconnect, dropClient, forgetToken, getClient, liveStatus, saveBridgeUrl, storedToken } from './store';

// ------------------------------------------------------------------ install commands
export type Os = 'macos' | 'linux' | 'windows';
export const OS_LABEL: Record<Os, string> = { macos: 'macOS', linux: 'Linux', windows: 'Windows' };
/** The file the site publishes (contract v2 section 4). */
export const HELPER_FILE_URL = 'https://directorcraft.tech/crew-bridge.mjs';
export const INSTALL_COMMANDS: Record<Os, string> = {
  macos: `mkdir -p ~/.directorcraft && curl -fsSL ${HELPER_FILE_URL} -o ~/.directorcraft/crew-bridge.mjs && node ~/.directorcraft/crew-bridge.mjs install`,
  linux: `mkdir -p ~/.directorcraft && curl -fsSL ${HELPER_FILE_URL} -o ~/.directorcraft/crew-bridge.mjs && node ~/.directorcraft/crew-bridge.mjs install`,
  windows: `New-Item -ItemType Directory -Force $HOME\\.directorcraft | Out-Null; iwr ${HELPER_FILE_URL} -OutFile $HOME\\.directorcraft\\crew-bridge.mjs; node $HOME\\.directorcraft\\crew-bridge.mjs install`,
};
/**
 * A message the person can paste into their own Kiro Crew chat (or any agent that can run a command) so the agent does the install.
 * It says what will be installed and where, keeps the one human step (the Allow click) with the person, and never asks the agent to read the helper's files.
 */
export function agentInstructions(os: Os): string {
  const status = os === 'windows' ? 'node $HOME\\.directorcraft\\crew-bridge.mjs status' : 'node ~/.directorcraft/crew-bridge.mjs status';
  return [
    'Please set up the CrewCraft helper on this computer so the website https://directorcraft.tech can show my Kiro Crew sessions.',
    '',
    `1. Run this one command in a terminal. It needs Node.js 18 or newer, does not need administrator rights, and installs a small background program in ${os === 'windows' ? '$HOME\\.directorcraft' : '~/.directorcraft'} that starts when I sign in:`,
    INSTALL_COMMANDS[os],
    '2. If Node.js is missing or too old, stop and tell me. Do not install anything else.',
    `3. When it finishes, run: ${status} and tell me what it says.`,
    '4. Then tell me to open https://directorcraft.tech/?domain=crew and pick "Kiro Crew (live)". A window opens on my computer with a 4-digit code. I check that it matches the code on the website and press Allow myself.',
    '',
    'Do not press Allow for me and do not read the helper\'s settings files.',
  ].join('\n');
}
export function detectOs(nav: { platform?: string; userAgent?: string } | undefined = typeof navigator === 'undefined' ? undefined : navigator): Os {
  const text = `${nav?.platform ?? ''} ${nav?.userAgent ?? ''}`;
  if (/win/i.test(text) && !/darwin/i.test(text)) return 'windows';
  if (/mac|iphone|ipad/i.test(text)) return 'macos';
  return 'linux';
}

// ------------------------------------------------------------------ plain-words copy
/** Shown when the first look timed out, the page's policy refused it, or the helper was seen before and now cannot be reached. */
export const BLOCKED_COPY =
  'Your browser may be asking, or may have blocked, this site from talking to the helper on your computer. Allow it in the prompt or in site settings (Local network access), then press Retry.';
export const BROWSER_NOTE = 'Chrome, Edge and Firefox are expected to work; Safari is untested. If the helper is simply not running, start it again or run the install command.';
export const KIROCREW_MISSING = 'The helper is running, but it cannot find Kiro Crew on this computer. Install or open Kiro Crew, then press Retry.';

// ------------------------------------------------------------------ state
export type FlowStep = 'idle' | 'looking' | 'not-found' | 'blocked' | 'problem' | 'pairing' | 'denied' | 'expired' | 'connected';
export type Problem = 'kirocrew-missing' | 'wrong-helper' | 'origin' | 'other';
export interface FlowState {
  readonly step: FlowStep;
  /** The helper's or the browser's plain-words explanation for blocked and problem. */
  readonly message: string;
  readonly problem?: Problem;
  /** Four digits, shown here and in the approval window. */
  readonly code: string;
  readonly pairId: string;
  /** Epoch ms after which a request nobody answered counts as expired. */
  readonly expiresAt: number;
  /** Nothing answered: the helper is not installed, or the browser is holding the request back (it cannot tell which). */
  readonly maybeBlocked: boolean;
}
const INITIAL: FlowState = { step: 'idle', message: '', code: '', pairId: '', expiresAt: 0, maybeBlocked: false };

export interface FlowOptions {
  /** Defaults to the saved address, else http://127.0.0.1:1337. */
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
}

let flow: FlowState = INITIAL;
let opts: FlowOptions = {};
let running = 0;
/** Bumped by retry, stop and disconnect: an answer that arrives for an older epoch is dropped. */
let epoch = 0;
let inFlight = -1;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
function set(next: Partial<FlowState> & { step: FlowStep }): void {
  const merged: FlowState = { ...INITIAL, ...next };
  if ((Object.keys(merged) as (keyof FlowState)[]).every((k) => merged[k] === flow[k])) return;
  flow = merged;
  for (const l of listeners) l();
}
export const flowState = (): FlowState => flow;
export function useFlow(): FlowState {
  return useSyncExternalStore(subscribe, () => flow);
}

const SEEN_KEY = 'dc:crew-helper-seen';
const seenBefore = (): boolean => {
  try {
    return localStorage.getItem(SEEN_KEY) === '1';
  } catch {
    return false;
  }
};
const markSeen = (): void => {
  try {
    localStorage.setItem(SEEN_KEY, '1');
  } catch {
    /* only the wording of a later failure depends on it */
  }
};

const address = (): string => opts.baseUrl ?? defaultBridgeUrl();
const helper = (token?: string) => createHelperClient({ baseUrl: address(), ...(token ? { token } : {}), ...(opts.fetch ? { fetch: opts.fetch } : {}) });
const link = () => ({ baseUrl: address(), ...(opts.fetch ? { fetch: opts.fetch } : {}) });

/** What a failed look at the helper means for the person. */
function classify(e: unknown): FlowState {
  const err = e instanceof BridgeError ? e : null;
  const fail = (message: string, problem: Problem): FlowState => ({ ...INITIAL, step: 'problem', problem, message });
  if (!err) return fail(e instanceof Error ? e.message : 'Something went wrong while talking to the helper.', 'other');
  switch (err.code) {
    case 'blocked-by-policy':
      return { ...INITIAL, step: 'blocked', message: err.message };
    case 'timeout':
      return { ...INITIAL, step: 'blocked', message: BLOCKED_COPY };
    case 'unreachable':
      // A refused connection and a browser block look the same to a page. If the helper answered before, it is probably the browser.
      return seenBefore() ? { ...INITIAL, step: 'blocked', message: BLOCKED_COPY } : { ...INITIAL, step: 'not-found', maybeBlocked: true };
    case 'origin':
      return fail(err.message, 'origin');
    case 'not-helper':
      return fail(err.message, 'wrong-helper');
    default:
      return fail(err.message, 'other');
  }
}

// ------------------------------------------------------------------ steps
async function probe(ep: number): Promise<void> {
  let hello: Hello;
  const key = storedToken();
  try {
    hello = await helper(key ?? undefined).hello();
  } catch (e) {
    if (ep === epoch) set(classify(e));
    return;
  }
  if (ep !== epoch) return;
  markSeen();
  if (getClient()) return set({ step: 'connected' });
  // A key from an earlier visit: reconnect without asking anything, if the helper still knows this browser.
  // `paired` is true only for a request that carried a key the helper accepts; otherwise the key is stale and pairing starts again.
  if (key && !hello.paired) forgetToken();
  else if (key) {
    await connect({ token: key, ...link() });
    if (ep !== epoch) return;
    if (getClient()) {
      const st = liveStatus();
      if (st.phase === 'failed' && (st.code === 'unreachable' || st.code === 'timeout' || st.code === 'blocked-by-policy')) {
        dropClient();
        return set(classify(new BridgeError(st.code, st.reason)));
      }
      return set({ step: 'connected' });
    }
    // The helper refused the key (the store has forgotten it): fall through and ask again.
  }
  if (!hello.kirocrewFound) return set({ step: 'problem', problem: 'kirocrew-missing', message: KIROCREW_MISSING });
  await startPairing(ep);
}

async function startPairing(ep: number): Promise<void> {
  let r: PairStart;
  try {
    r = await helper().pairStart();
  } catch (e) {
    if (ep === epoch) set(classify(e));
    return;
  }
  if (ep !== epoch) return;
  set({ step: 'pairing', code: r.code, pairId: r.pairId, expiresAt: Date.now() + r.expiresInSecs * 1000 });
}

/** The helper forgets a request after this long, so the page stops waiting a little later even if the helper never says "expired". */
const EXPIRY_GRACE_MS = 5_000;
async function pollPairing(ep: number): Promise<void> {
  const was = flow;
  let r;
  try {
    r = await helper().pairPoll(was.pairId);
  } catch (e) {
    if (ep !== epoch) return;
    // The helper no longer knows this request (it restarted): ask again.
    if (e instanceof BridgeError && e.bridgeCode === 'not-found') return set({ step: 'expired' });
    return set(classify(e));
  }
  if (ep !== epoch) return;
  switch (r.status) {
    case 'pending':
      if (Date.now() > was.expiresAt + EXPIRY_GRACE_MS) set({ step: 'expired' });
      return;
    case 'denied':
      return set({ step: 'denied' });
    case 'expired':
      return set({ step: 'expired' });
    case 'approved': {
      // The key arrives once. Without it this request is used up and the person has to allow it again.
      if (!r.token) return set({ step: 'expired' });
      await connect({ token: r.token, ...link() });
      if (ep !== epoch) return;
      if (getClient()) return set({ step: 'connected' });
      return set({ step: 'problem', problem: 'other', message: liveStatus().reason });
    }
  }
}

/** One step of the flow for whatever the current step is. The timer calls this; tests may call it directly. */
export async function tick(): Promise<void> {
  const ep = epoch;
  if (inFlight === ep) return;
  inFlight = ep;
  try {
    switch (flow.step) {
      case 'idle':
      case 'denied':
      case 'expired':
        return;
      case 'connected':
        if (getClient()) return;
        set({ step: 'looking' }); // the helper dropped this browser's key: start again
        return await probe(ep);
      case 'pairing':
        if (getClient()) return set({ step: 'connected' });
        return await pollPairing(ep);
      default:
        return await probe(ep);
    }
  } finally {
    if (inFlight === ep) inFlight = -1;
    if (running > 0 && ep === epoch) schedule();
  }
}

const DELAY_MS: Partial<Record<FlowStep, number>> = { looking: 3000, 'not-found': 3000, blocked: 3000, problem: 3000, connected: 3000, pairing: 1000 };
function schedule(ms?: number): void {
  if (timer) clearTimeout(timer);
  timer = undefined;
  const delay = ms ?? DELAY_MS[flow.step];
  if (delay === undefined || running <= 0) return;
  timer = setTimeout(() => void tick(), delay);
}

const onVisible = (): void => {
  if (typeof document !== 'undefined' && document.visibilityState === 'visible' && running > 0) schedule(0);
};

/**
 * Run the flow while Live mode is shown. Returns the function that stops it. Starting again with no connection begins from the first
 * step (what a person expects when they switch to Live again).
 */
export function startFlow(o: FlowOptions = {}): () => void {
  opts = o;
  running += 1;
  epoch += 1;
  set(getClient() ? { step: 'connected' } : { step: 'looking' });
  if (running === 1 && typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  schedule(0);
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    running = Math.max(0, running - 1);
    if (running === 0) {
      epoch += 1;
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    }
  };
}

/** "Retry" and "Try again": start from the first step now. */
export function retryFlow(): void {
  epoch += 1;
  set({ step: 'looking' });
  schedule(0);
}

/** After a new address under Advanced: remember it and look there. */
export function changeAddress(url: string): void {
  saveBridgeUrl(url);
  retryFlow();
}

/** "Disconnect": forget the key here, ask the helper to forget this browser, and stay quiet until the person asks to connect again. */
export async function disconnectFromHelper(): Promise<void> {
  const client = getClient();
  epoch += 1;
  if (timer) clearTimeout(timer);
  timer = undefined;
  set({ step: 'idle' });
  disconnect();
  try {
    await client?.revoke({ timeoutMs: 3000 });
  } catch {
    /* the key is already gone from this browser; the helper keeps a grant nobody can use */
  }
}

/** For tests: back to a fresh page. */
export function resetFlow(): void {
  running = 0;
  epoch += 1;
  inFlight = -1;
  if (timer) clearTimeout(timer);
  timer = undefined;
  opts = {};
  flow = INITIAL;
  for (const l of listeners) l();
}
