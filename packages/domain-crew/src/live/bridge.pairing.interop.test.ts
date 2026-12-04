// @vitest-environment jsdom
/**
 * The connect flow (flow.ts) against the REAL `scripts/crew-bridge.mjs` request handler: hello, pair start, the approval page, Allow, the
 * one-time key, and a silent reconnect on the next visit. The Kiro Crew gateway behind it is a FAKE `fetch`; the browser, the opened window
 * and the grants file are simulated (the grants go to a folder under .tmp). Proves the two sides agree on contract v2; proves nothing about
 * a real browser, a real gateway or the installed service.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flowState, resetFlow, startFlow, type FlowStep } from './flow';
import { getClient, liveStatus, resetLive, statusLabel, storedToken } from './store';

// jsdom makes import.meta.url an http address, so the script is found from the repo root (vitest runs there).
const BRIDGE_URL = pathToFileURL(resolve(process.cwd(), 'scripts/crew-bridge.mjs')).href;
const SITE = 'https://directorcraft.tech';
const OWN = 'http://127.0.0.1:1337';

type Handled = { status: number; headers: Record<string, string>; body?: string };
let home: string;
let opened: string[];
let handle: (r: Record<string, unknown>) => Promise<Handled>;
let browserFetch: typeof fetch;
let stop = () => {};

function gateway(): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
    if (url.pathname === '/api/health') return send(200, { status: 'ok' });
    const cookie = new Headers(init?.headers).get('cookie') ?? '';
    const signedIn: Record<string, string> = url.searchParams.get('token') ? { 'set-cookie': 'mc_token_5476=SESSION000000000000xyz; HttpOnly; Path=/' } : {};
    if (!url.searchParams.get('token') && !cookie.includes('SESSION000000000000xyz')) return send(401, { error: 'Token required' });
    if (url.pathname === '/api/version') return send(200, { version: '1.2.3' }, signedIn);
    return send(404, { error: 'no such route' });
  }) as typeof fetch;
}

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  resetLive();
  resetFlow();
  mkdirSync(join(process.cwd(), '.tmp'), { recursive: true });
  home = mkdtempSync(join(process.cwd(), '.tmp', 'pair-interop-'));
  opened = [];
  const { createBridge } = (await import(/* @vite-ignore */ BRIDGE_URL)) as { createBridge: (o: Record<string, unknown>) => { handle: typeof handle } };
  const bridge = createBridge({
    gatewayUrl: 'http://127.0.0.1:5476', port: 1337, fetch: gateway(), log: () => {}, announce: () => {}, home,
    opener: async (url: string) => void opened.push(url),
    discover: () => '/usr/local/bin/kirocrew',
    runner: async () => ({ stdout: 'http://localhost:5476?token=LINK000000000001.abcdefgh\n', stderr: '', code: 0 }),
  });
  handle = bridge.handle;
  // The page at SITE calls the helper: the browser adds Origin; the helper answers with its own handler.
  browserFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    const h = new Headers(init?.headers);
    const r = await handle({ method: init?.method ?? 'GET', url: u.pathname + u.search, headers: { host: '127.0.0.1:1337', origin: SITE, authorization: h.get('authorization') ?? '', 'content-type': h.get('content-type') ?? '' }, body: init?.body ? String(init.body) : '' });
    return new Response(r.body ?? null, { status: r.status, headers: r.headers });
  }) as typeof fetch;
});
afterEach(() => {
  stop();
  resetFlow();
  vi.useRealTimers();
  rmSync(home, { recursive: true, force: true });
});

async function until(step: FlowStep, maxMs = 20_000): Promise<void> {
  for (let t = 0; t < maxMs && flowState().step !== step; t += 250) await vi.advanceTimersByTimeAsync(250);
  expect(flowState().step).toBe(step);
}
/** The person in the window the helper opened: read the page, press Allow. */
async function allowInWindow(): Promise<string> {
  const win = new URL(opened.at(-1)!);
  const page = await handle({ method: 'GET', url: win.pathname + win.search, headers: { host: '127.0.0.1:1337', authorization: '' }, body: '' });
  expect(page.status).toBe(200);
  const code = /\b(\d{4})\b/.exec(String(page.body))![1]!;
  const done = await handle({
    method: 'POST', url: '/approve',
    headers: { host: '127.0.0.1:1337', origin: OWN, authorization: '', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ pair: win.searchParams.get('pair')!, n: win.searchParams.get('n')!, decision: 'allow' }).toString(),
  });
  expect(String(done.body)).toContain('Allowed');
  return code;
}

describe('the flow and the real helper agree on contract v2', () => {
  it('hello, pairing with a matching code, a one-time key, and a silent reconnect on the next visit', async () => {
    stop = startFlow({ baseUrl: OWN, fetch: browserFetch });
    await until('pairing');
    expect(opened).toHaveLength(1);
    expect(flowState().code).toMatch(/^\d{4}$/);
    expect(await allowInWindow()).toBe(flowState().code); // the code on the site is the code in the approval window
    await until('connected');
    expect(getClient()).not.toBeNull();
    expect(storedToken()).toMatch(/^[A-Za-z0-9_-]{32}$/);
    // Connected to the helper is not "verified": the real helper says verified only after an authenticated read of Kiro Crew (the first snapshot).
    expect(liveStatus()).toMatchObject({ phase: 'connected', verified: false });
    expect(statusLabel(liveStatus())).toBe('Live Kiro: not verified');

    // Next visit: a fresh page, the kept key. hello vouches for it (paired: true), nothing is asked, no window opens.
    stop();
    resetFlow();
    resetLive();
    stop = startFlow({ baseUrl: OWN, fetch: browserFetch });
    await until('connected');
    expect(opened).toHaveLength(1);
    expect(liveStatus().phase).toBe('connected');
  });

  it('a key the helper does not know (paired: false) is dropped and the person is asked again', async () => {
    localStorage.setItem('dc:crew-bridge', 'a-key-from-another-profile-0123456789');
    stop = startFlow({ baseUrl: OWN, fetch: browserFetch });
    await until('pairing');
    expect(storedToken()).toBeNull();
    expect(opened).toHaveLength(1);
  });
});
