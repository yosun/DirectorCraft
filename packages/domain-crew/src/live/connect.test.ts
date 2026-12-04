// @vitest-environment jsdom
/**
 * The guided connect flow (flow.ts) against the FAKE helper in testkit.ts, on fake timers: every state transition of contract v2 section 5.
 * The fake is not a real helper and not a Kiro Crew gateway; "connected" here means the fake answered.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POLICY_MESSAGE, resetPolicyFlag } from './client';
import { BLOCKED_COPY, INSTALL_COMMANDS, agentInstructions, KIROCREW_MISSING, detectOs, disconnectFromHelper, flowState, resetFlow, retryFlow, startFlow, type FlowStep } from './flow';
import { TOKEN_KEY, getClient, liveStatus, refreshStatus, resetLive, statusLabel, storedToken } from './store';
import { createFakeBridge, type FakeBridge } from './testkit';

let fake: FakeBridge;
let stop: () => void;
const URL_ = 'http://127.0.0.1:1337';

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  resetLive();
  resetFlow();
  resetPolicyFlag();
  fake = createFakeBridge();
  stop = () => {};
});
afterEach(() => {
  stop();
  resetFlow();
  vi.useRealTimers();
});

const begin = (fetchImpl: typeof fetch = fake.fetch) => void (stop = startFlow({ baseUrl: URL_, fetch: fetchImpl }));
/** Let the timers run (a quarter second at a time) until the flow shows `step`. */
async function until(step: FlowStep, maxMs = 30_000): Promise<void> {
  for (let t = 0; t < maxMs && flowState().step !== step; t += 250) await vi.advanceTimersByTimeAsync(250);
  expect(flowState().step).toBe(step);
}
const count = (call: string) => fake.calls.filter((c) => c === call).length;

describe('the way in: helper not found -> found -> pairing -> approved -> connected', () => {
  it('walks every step on its own and keeps the label honest until the helper says verified', async () => {
    fake.state.helperUp = false;
    begin();
    await until('not-found');
    expect(flowState().maybeBlocked).toBe(true); // a refused connection and a browser block look the same to a page
    expect(fake.calls.every((c) => c === 'GET /v1/hello')).toBe(true);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(count('GET /v1/hello')).toBeGreaterThanOrEqual(3); // it keeps looking every 3 seconds

    fake.state.helperUp = true; // the person ran the command
    await until('pairing');
    expect(flowState().code).toBe('4821');
    expect(count('POST /v1/pair/start')).toBe(1);
    expect(getClient()).toBeNull();
    expect(statusLabel(liveStatus())).toBe('Live Kiro: not verified');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(flowState().step).toBe('pairing'); // still pending: polls, no new request
    expect(count('POST /v1/pair/start')).toBe(1);
    expect(fake.calls.filter((c) => c.startsWith('GET /v1/pair/')).length).toBeGreaterThanOrEqual(2);

    const pair = fake.lastPair()!;
    fake.approve();
    await until('connected');
    expect(getClient()).not.toBeNull();
    expect(storedToken()).toBe(pair.token);
    expect(statusLabel(liveStatus())).toBe('Live Kiro Crew: connected (gateway 0.0-test)');
    expect(fake.pairs.size).toBe(0); // the key was handed out once
  });

  it('shows "not verified" after connecting while the helper has not had an answer from Kiro Crew, until /v1/status says verified', async () => {
    fake = createFakeBridge({ verified: false });
    begin();
    await until('pairing');
    fake.approve();
    await until('connected');
    expect(statusLabel(liveStatus())).toBe('Live Kiro: not verified');
    expect(liveStatus().reason).not.toBe('');
    fake.state.verified = true;
    await refreshStatus();
    expect(statusLabel(liveStatus())).toBe('Live Kiro Crew: connected (gateway 0.0-test)');
  });
});

describe('the person says no, or does not answer', () => {
  it('denied: nothing is stored, and Try again asks again with a new request', async () => {
    begin();
    await until('pairing');
    const first = flowState().pairId;
    fake.deny();
    await until('denied');
    expect(storedToken()).toBeNull();
    expect(getClient()).toBeNull();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(flowState().step).toBe('denied'); // waits for the person, no automatic re-ask
    expect(count('POST /v1/pair/start')).toBe(1);
    retryFlow();
    await until('pairing');
    expect(flowState().pairId).not.toBe(first);
  });

  it('expired: the helper says so', async () => {
    begin();
    await until('pairing');
    fake.expire();
    await until('expired');
    expect(storedToken()).toBeNull();
    retryFlow();
    await until('pairing');
  });

  it('expired: the page stops waiting by itself a little after the two minutes', async () => {
    begin();
    await until('pairing');
    await vi.advanceTimersByTimeAsync(110_000);
    expect(flowState().step).toBe('pairing');
    await until('expired', 30_000);
  });

  it('expired: the helper no longer knows the request (it restarted)', async () => {
    begin();
    await until('pairing');
    fake.pairs.clear();
    await until('expired');
  });
});

describe('the browser blocks local access', () => {
  it('a fetch that fails with a TypeError after the helper was seen is shown as "browser may be blocking it"', async () => {
    begin();
    await until('pairing'); // the helper answered, so it is known to exist on this computer
    fake.state.helperUp = false; // fetch now rejects with TypeError, as when the browser blocks local access
    await until('blocked');
    expect(flowState().message).toBe(BLOCKED_COPY);
    expect(BLOCKED_COPY).toMatch(/Local network access/);
    expect(BLOCKED_COPY).not.toMatch(/bridge|CORS|token/i);
    fake.state.helperUp = true;
    retryFlow();
    await until('pairing');
  });

  it('a first look that hangs (a permission prompt nobody answered) is the same state, never "not found"', async () => {
    fake.state.hang = true;
    begin();
    await until('blocked');
    expect(flowState().message).toBe(BLOCKED_COPY);
    fake.state.hang = false;
    await until('pairing');
  });

  it("a page whose security policy refuses the connection gets the policy's own words", async () => {
    fake.state.helperUp = false;
    document.dispatchEvent(Object.assign(new Event('securitypolicyviolation'), { violatedDirective: "connect-src 'self'" }));
    begin();
    await until('blocked');
    expect(flowState().message).toBe(POLICY_MESSAGE);
  });
});

describe('a key kept from an earlier visit', () => {
  it('reconnects silently: no pairing request, no window', async () => {
    localStorage.setItem(TOKEN_KEY, fake.token);
    begin();
    await until('connected');
    expect(count('POST /v1/pair/start')).toBe(0);
    expect(count('GET /v1/hello')).toBe(1);
    expect(count('GET /v1/status')).toBe(1);
    expect(statusLabel(liveStatus())).toBe('Live Kiro Crew: connected (gateway 0.0-test)');
  });

  it('sends the kept key on hello, and a helper that says paired:false sends the person back to pairing with the key cleared', async () => {
    localStorage.setItem(TOKEN_KEY, 'stale-key');
    const seen: (string | null)[] = [];
    begin(((input, init) => {
      if (String(input).endsWith('/v1/hello')) seen.push(new Headers(init?.headers).get('authorization'));
      return fake.fetch(input, init);
    }) as typeof fetch);
    await until('pairing');
    expect(seen[0]).toBe('Bearer stale-key');
    expect(storedToken()).toBeNull();
    expect(getClient()).toBeNull();
    expect(count('GET /v1/status')).toBe(0); // never tried to use it
    fake.approve();
    await until('connected');
    expect(storedToken()).toMatch(/^grant-/);
  });

  it('a 401 on a key the helper said it knew falls back to pairing and clears the key', async () => {
    localStorage.setItem(TOKEN_KEY, fake.token);
    const real = fake.fetch;
    let first = true;
    begin(((input, init) => {
      // hello vouches for the key, then the helper refuses it (revoked in between)
      if (String(input).endsWith('/v1/status') && first) {
        first = false;
        fake.grants.clear();
      }
      return real(input, init);
    }) as typeof fetch);
    await until('pairing');
    expect(storedToken()).toBeNull();
    expect(getClient()).toBeNull();
    expect(count('GET /v1/status')).toBe(1); // the one that was refused
    fake.approve();
    await until('connected');
    expect(storedToken()).toMatch(/^grant-/);
  });

  it('a key that stops working while connected sends the person back through the steps', async () => {
    localStorage.setItem(TOKEN_KEY, fake.token);
    begin();
    await until('connected');
    fake.grants.clear(); // the helper took this browser's permission back
    await refreshStatus();
    expect(storedToken()).toBeNull();
    expect(getClient()).toBeNull();
    await until('pairing');
  });

  it('the helper is not running: it is looked for, and the key is kept for when it comes back', async () => {
    localStorage.setItem(TOKEN_KEY, fake.token);
    fake.state.helperUp = false;
    begin();
    await until('not-found');
    expect(storedToken()).toBe(fake.token);
    fake.state.helperUp = true;
    await until('connected');
    expect(count('POST /v1/pair/start')).toBe(0);
  });
});

describe('the helper says what is wrong', () => {
  it('Kiro Crew not found: its own words, no pairing request until it is found', async () => {
    fake = createFakeBridge({ kirocrewFound: false });
    begin();
    await until('problem');
    expect(flowState()).toMatchObject({ problem: 'kirocrew-missing', message: KIROCREW_MISSING });
    expect(count('POST /v1/pair/start')).toBe(0);
    fake.state.kirocrewFound = true;
    await until('pairing');
  });

  it('the Kiro Crew gateway not answering after connecting shows the helper\'s plain-words message in the status', async () => {
    localStorage.setItem(TOKEN_KEY, fake.token);
    begin();
    await until('connected');
    fake.failNext(502, 'gateway-unreachable', 'Connection refused.');
    const { syncOnce } = await import('./poll');
    await syncOnce({ view: () => ({}) as never, commit: () => ({}) as never });
    expect(liveStatus()).toMatchObject({ phase: 'failed', code: 'gateway', verified: false });
    expect(liveStatus().reason).toMatch(/Kiro Crew gateway did not answer/);
    expect(liveStatus().reason).not.toMatch(/bridge|CORS|token/i);
  });

  it('something else answers on the address, or an older helper: says so and keeps looking', async () => {
    begin(async () => new Response('{"error":{"code":"not-found","message":"nope"}}', { status: 404, headers: { 'content-type': 'application/json' } }));
    await until('problem');
    expect(flowState().problem).toBe('wrong-helper');
    expect(flowState().message).not.toMatch(/bridge|CORS|token/i);
  });

  it("this page's address not allowed by the helper: names the fix", async () => {
    begin(async () => new Response('{"error":{"code":"forbidden-origin","message":"no"}}', { status: 403, headers: { 'content-type': 'application/json' } }));
    await until('problem');
    expect(flowState().problem).toBe('origin');
    expect(flowState().message).toMatch(/--origin/);
  });
});

describe('Disconnect', () => {
  it('forgets the key here, asks the helper to forget this browser, and then stays quiet', async () => {
    begin();
    await until('pairing');
    fake.approve();
    await until('connected');
    const key = storedToken()!;
    await disconnectFromHelper();
    expect(count('POST /v1/revoke')).toBe(1);
    expect(fake.grants.has(key)).toBe(false);
    expect(storedToken()).toBeNull();
    expect(getClient()).toBeNull();
    expect(flowState().step).toBe('idle');
    const before = fake.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fake.calls).toHaveLength(before); // no looking, no pairing window
    retryFlow();
    await until('pairing');
  });
});

describe('install command', () => {
  it('has a one-liner per system that fetches the published file and runs its install', () => {
    for (const cmd of Object.values(INSTALL_COMMANDS)) {
      expect(cmd).toContain('https://directorcraft.tech/crew-bridge.mjs');
      expect(cmd).toMatch(/crew-bridge\.mjs install$/);
      expect(cmd).not.toMatch(/token|CORS/i);
    }
    expect(INSTALL_COMMANDS.macos).toMatch(/^mkdir -p ~\/\.directorcraft && curl -fsSL /);
    expect(INSTALL_COMMANDS.windows).toMatch(/iwr .* -OutFile /);
  });
  it('picks the system from the browser', () => {
    expect(detectOs({ platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' })).toBe('macos');
    expect(detectOs({ platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })).toBe('windows');
    expect(detectOs({ platform: 'Linux x86_64', userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })).toBe('linux');
    expect(detectOs(undefined)).toBe('linux');
  });
});

describe('agent instructions', () => {
  it('contain the install command for the system, keep the Allow click with the person, and never mention a token', () => {
    for (const os of ['macos', 'linux', 'windows'] as const) {
      const t = agentInstructions(os);
      expect(t).toContain(INSTALL_COMMANDS[os]);
      expect(t).toContain('press Allow myself');
      expect(t).toContain('Do not press Allow for me');
      expect(t.replace(INSTALL_COMMANDS[os], '').replace(/crew-bridge\.mjs/g, '')).not.toMatch(/token|bridge|CORS/i);
    }
  });
});
