import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readProbe } from './user-helpers';

// CrewCraft Live mode (task 4.2, Live; connect flow of .crew/crew-live-contract-v2.md section 5). Real pointer and keyboard input; controls found by visible text, role or label.
// The helper here is a FAKE implementing .crew/crew-live-contract.md and its v2 amendments (hello, pairing, an approval page, revoke) with canned sessions,
// folders and subagents and transcripts that advance. It is not a Kiro Crew gateway and not the real helper: nothing in this file proves anything about
// either, and the UI copy "Live Kiro Crew: connected" only means that this fake answered `verified: true`.
// The fake listens on a private random port; the page is pointed at it through the saved address (the same value the Advanced field writes), so
// a real helper on 1337 on this computer cannot interfere. One test checks the default address the app proposes.

const TOKEN = 'e2e-pairing-token-0123456789';
const TOKEN_KEY = 'dc:crew-bridge';

interface FSession { id: string; title: string; folderId: string | null; agent: string | null; model: string | null; status: string; activity: string | null; lastActivityAt: string | null; preview: string | null }
interface FLine { id: string; at: string | null; kind: string; text: string; tool?: string; state?: string }

class FakeBridge {
  seq = 1;
  next = 100;
  folders = [{ id: 'f-work', name: 'Work', parentId: null }];
  sessions: FSession[] = [
    { id: 's-login', title: 'Fix login', folderId: 'f-work', agent: 'default', model: 'fast', status: 'running', activity: 'Running execute_bash', lastActivityAt: null, preview: 'Looking at the auth module.' },
    { id: 's-docs', title: 'Write docs', folderId: 'f-work', agent: 'default', model: 'fast', status: 'idle', activity: null, lastActivityAt: null, preview: 'Done with the intro.' },
    { id: 's-gate', title: 'Needs you', folderId: null, agent: 'default', model: null, status: 'waiting-approval', activity: 'Waiting for approval', lastActivityAt: null, preview: null },
  ];
  subagents = [{ id: 'a-1', parentSessionId: 's-login', label: 'Researcher', agent: null, status: 'running', startedAt: null }];
  agents = [{ name: 'default', description: 'The default agent' }, { name: 'reviewer', description: null }];
  lines = new Map<string, FLine[]>();
  approval: { id: string; tool: string; summary: string } | null = { id: 'ap-1', tool: 'execute_bash', summary: 'rm -rf build/' };
  requests: string[] = [];
  /** false: connections are cut at once (nothing is installed, or the browser blocks it: the page cannot tell). */
  up = true;
  /** true: requests are held without an answer (a permission prompt nobody answered). */
  hang = false;
  kirocrewFound = true;
  grants = new Set<string>([TOKEN]);
  pairs = new Map<string, { id: string; code: string; status: 'pending' | 'approved' | 'denied' | 'expired'; token: string | null }>();
  timer: NodeJS.Timeout | undefined;
  server: Server | undefined;
  port = 0;

  constructor() {
    this.say('s-login', 'user', 'Please fix the login bug.');
    this.say('s-login', 'tool', 'ls src', { tool: 'execute_bash', state: 'ok' });
    this.say('s-login', 'assistant', 'Looking at the auth module.');
    this.say('a-1', 'status', 'Researcher started.');
    this.say('s-gate', 'approval', 'Wants to run execute_bash');
  }

  say(id: string, kind: string, text: string, extra: Partial<FLine> = {}) {
    const list = this.lines.get(id) ?? [];
    list.push({ id: `${id}-${list.length + 1}`, at: null, kind, text, ...extra });
    this.lines.set(id, list);
    this.seq++;
  }

  /** The running session writes a new line every 700 ms, so the terminal visibly advances. */
  start() {
    this.timer = setInterval(() => {
      const s = this.sessions.find((x) => x.id === 's-login');
      if (s?.status === 'running') this.say('s-login', 'assistant', `Working on step ${(this.lines.get('s-login')?.length ?? 0) - 2}.`);
    }, 700);
  }

  async listen(port: number): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((ok, bad) => {
      this.server!.once('error', bad);
      this.server!.listen(port, '127.0.0.1', () => ok());
    });
    this.port = (this.server.address() as { port: number }).port;
    this.start();
  }
  async close() {
    if (this.timer) clearInterval(this.timer);
    this.server?.closeAllConnections();
    await new Promise<void>((ok) => (this.server ? this.server.close(() => ok()) : ok()));
  }
  get url() {
    return `http://127.0.0.1:${this.port}`;
  }
  lastPair() {
    return [...this.pairs.values()].at(-1);
  }

  private cors(req: IncomingMessage, res: ServerResponse) {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('access-control-allow-headers', 'authorization, content-type');
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
      res.setHeader('access-control-allow-private-network', 'true');
      res.setHeader('vary', 'Origin');
    }
  }
  private reply(res: ServerResponse, status: number, body: unknown) {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
  }

  /** The page the real helper opens on this computer: says who asks, shows the code, Allow and Deny. */
  private approvePage(res: ServerResponse, pair: { id: string; code: string }) {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Allow CrewCraft?</title></head><body><main>
<h1>Allow CrewCraft to connect?</h1><p>This browser page wants to connect to your Kiro Crew on this computer.</p>
<p>Code: <strong id="code">${pair.code}</strong></p>
<button id="allow">Allow</button> <button id="deny">Deny</button><p id="done" role="status"></p></main>
<script>for (const [id, decision] of [['allow','allow'],['deny','deny']]) document.getElementById(id).onclick = async () => { await fetch('/approve?pair=${pair.id}', { method: 'POST', body: JSON.stringify({ decision }) }); document.getElementById('done').textContent = decision === 'allow' ? 'Allowed. You can close this window.' : 'Denied. You can close this window.'; };</script></body></html>`);
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    if (!this.up) return void req.socket.destroy();
    this.cors(req, res);
    if (this.hang) return;
    if (req.method === 'OPTIONS') return void ((res.statusCode = 204), res.end());
    const url = new URL(req.url ?? '/', 'http://x');
    this.requests.push(`${req.method} ${url.pathname}`);
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const p = url.pathname;
    // The approval page and its answer (same origin as the helper, never the app).
    if (p === '/approve') {
      const pair = this.pairs.get(url.searchParams.get('pair') ?? '');
      if (!pair) return this.reply(res, 404, { error: { code: 'not-found', message: 'No such request.' } });
      if (req.method === 'GET') return this.approvePage(res, pair);
      if (pair.status === 'pending') {
        pair.status = body.decision === 'allow' ? 'approved' : 'denied';
        if (pair.status === 'approved') {
          pair.token = `e2e-grant-${this.next++}`;
          this.grants.add(pair.token);
        }
      }
      return this.reply(res, 200, { ok: true });
    }
    // Endpoints that need no key.
    if (req.method === 'GET' && p === '/v1/hello') return this.reply(res, 200, { name: 'directorcraft-crew-bridge', version: '2.0.0-fake', port: this.port, gatewayReachable: true, kirocrewFound: this.kirocrewFound, paired: this.grants.has(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '') });
    if (req.method === 'POST' && p === '/v1/pair/start') {
      const id = `pair-${this.next++}`;
      const code = String(1000 + ((this.next * 7919) % 9000));
      this.pairs.set(id, { id, code, status: 'pending', token: null });
      return this.reply(res, 200, { pairId: id, code, expiresInSecs: 120 });
    }
    const pairPoll = /^\/v1\/pair\/([^/]+)$/.exec(p);
    if (req.method === 'GET' && pairPoll) {
      const pair = this.pairs.get(decodeURIComponent(pairPoll[1]!));
      if (!pair) return this.reply(res, 404, { error: { code: 'not-found', message: 'No such pairing request.' } });
      if (pair.status === 'approved') this.pairs.delete(pair.id); // the key is handed out once
      return this.reply(res, 200, pair.status === 'approved' ? { status: 'approved', token: pair.token } : { status: pair.status });
    }
    const key = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    if (!this.grants.has(key)) return this.reply(res, 401, { error: { code: 'unauthorized', message: 'Missing or wrong key.' } });
    if (req.method === 'POST' && p === '/v1/revoke') {
      this.grants.delete(key);
      return this.reply(res, 200, { ok: true });
    }
    if (req.method === 'GET' && p === '/v1/status') return this.reply(res, 200, { bridge: { version: '1' }, gateway: { url: 'http://127.0.0.1:5476', reachable: true, version: '9.9.9-fake' }, verified: true, readOnly: false });
    if (req.method === 'GET' && p === '/v1/snapshot') {
      const count = (id: string) => this.sessions.filter((s) => s.folderId === id).length;
      return this.reply(res, 200, { seq: this.seq, at: new Date().toISOString(), folders: this.folders.map((f) => ({ ...f, sessionCount: count(f.id) })), sessions: this.sessions, subagents: this.subagents, agents: this.agents });
    }
    const t = /^\/v1\/(sessions|subagents)\/([^/]+)\/transcript$/.exec(p);
    if (req.method === 'GET' && t) {
      const id = decodeURIComponent(t[2]!);
      const all = this.lines.get(id) ?? [];
      const after = url.searchParams.get('after');
      const from = after === null ? Math.max(0, all.length - 200) : Number(after);
      const pending = t[1] === 'sessions' && id === 's-gate' ? this.approval : null;
      return this.reply(res, 200, { cursor: String(all.length), lines: all.slice(from), pendingApproval: pending });
    }
    if (req.method !== 'POST') return this.reply(res, 404, { error: { code: 'not-found', message: 'No such route.' } });
    if (p === '/v1/folders') {
      const id = `f-${this.next++}`;
      this.folders.push({ id, name: String(body.name), parentId: null });
      this.seq++;
      return this.reply(res, 201, { id });
    }
    if (p === '/v1/sessions') {
      const id = `s-${this.next++}`;
      this.sessions.push({ id, title: String(body.title || 'New session'), folderId: (body.folderId as string) ?? null, agent: (body.agent as string) ?? 'default', model: null, status: 'idle', activity: null, lastActivityAt: null, preview: null });
      if (body.prompt) this.say(id, 'user', String(body.prompt));
      this.seq++;
      return this.reply(res, 201, { id });
    }
    const m = /^\/v1\/sessions\/([^/]+)\/(messages|stop|folder|title|approval|archive)$/.exec(p);
    const s = m ? this.sessions.find((x) => x.id === decodeURIComponent(m[1]!)) : undefined;
    if (!m || !s) return this.reply(res, 404, { error: { code: 'not-found', message: 'That session does not exist.' } });
    this.seq++;
    switch (m[2]) {
      case 'messages':
        this.say(s.id, 'user', String(body.text));
        return this.reply(res, 202, { accepted: true });
      case 'stop': {
        const was = s.status === 'running';
        if (was) Object.assign(s, { status: 'stopped', activity: null });
        return this.reply(res, 200, { stopped: was });
      }
      case 'folder':
        s.folderId = (body.folderId as string | null) ?? null;
        return this.reply(res, 200, { ok: true });
      case 'title':
        s.title = String(body.title);
        return this.reply(res, 200, { ok: true });
      case 'approval':
        if (!this.approval || body.approvalId !== this.approval.id) return this.reply(res, 400, { error: { code: 'bad-request', message: 'That approval is not pending.' } });
        this.approval = null;
        Object.assign(s, { status: body.decision === 'approve' ? 'running' : 'idle', activity: body.decision === 'approve' ? 'Running execute_bash' : null });
        this.say(s.id, 'status', body.decision === 'approve' ? 'Approved by the owner.' : 'Denied by the owner.');
        return this.reply(res, 200, { ok: true });
      default:
        this.sessions = this.sessions.filter((x) => x.id !== s.id);
        return this.reply(res, 200, { ok: true });
    }
  }
}

const mapSvg = (page: Page) => page.getByRole('img', { name: 'Project map' });
/** A ghost on the map, found by its entity id attribute (not a test id), and the pixel centre of its body. */
const ghost = (page: Page, remote: string) => page.locator(`g[data-entity-id="crew-s:${remote}"]`);
async function centre(l: Locator) {
  const b = (await l.locator('path').first().boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
async function clickGhost(page: Page, remote: string, button: 'left' | 'right' = 'left') {
  const c = await centre(ghost(page, remote));
  await page.mouse.click(c.x, c.y, { button });
}
const terminal = (page: Page) => page.locator('[data-terminal]');
const log = (page: Page, title: string) => page.getByRole('log', { name: `Terminal for ${title}` });

let bridge: FakeBridge;
test.beforeEach(async ({ page }) => {
  bridge = new FakeBridge();
  await bridge.listen(0);
  // A real helper on this computer must never answer a test: the default address is cut off in every test.
  await page.route('http://127.0.0.1:1337/**', (r) => r.abort('connectionrefused'));
});
test.afterEach(async () => {
  await bridge.close();
});

/** The page calls the usual address (127.0.0.1:1337) as it does for a person; the browser sends those requests to the fake instead. */
const pointAtFake = (page: Page) =>
  page.route('http://127.0.0.1:1337/**', (r) => {
    const u = new URL(r.request().url());
    return r.continue({ url: `${bridge.url}${u.pathname}${u.search}` });
  });
/** The four-digit code the site shows while it waits for the person to allow. */
const pairCode = (page: Page) => page.locator('.crew-code');
const panelOf = (page: Page) => page.getByRole('region', { name: 'Connect' });
/** What the person does in the window the helper opens: read the code, press Allow or Deny. A second page, real clicks. */
async function answerRequest(page: Page, decision: 'Allow' | 'Deny') {
  const code = (await pairCode(page).textContent())!;
  const pair = bridge.lastPair()!;
  expect(pair.code).toBe(code); // the code on the site is the code of the request the helper holds
  const win = await page.context().newPage();
  await win.goto(`${bridge.url}/approve?pair=${pair.id}`);
  await expect(win.locator('#code')).toHaveText(code);
  await win.getByRole('button', { name: decision }).click();
  await expect(win.getByRole('status')).toContainText(decision === 'Allow' ? 'Allowed' : 'Denied');
  await win.close();
}

test.describe('CrewCraft Live (fake bridge)', () => {
  test('connect by itself (find the helper, allow it in its own window), see folders and sessions with their status, open a terminal, send, make a folder and a session, move, approve', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await pointAtFake(page);
    // 1. Connect: switching to Live finds the helper, asks it to open the approval window, shows the code, and connects once it is allowed there.
    await page.goto('/?domain=crew');
    await page.getByRole('button', { name: 'Kiro Crew (live)' }).click();
    await expect(pairCode(page)).toBeVisible({ timeout: 15_000 });
    await expect(panelOf(page)).toContainText('A window opened on this computer asking you to allow');
    await expect(page.getByText('Live Kiro: not verified').first()).toBeVisible(); // nothing is verified before the helper says so
    await page.screenshot({ path: '../.crew/screenshots/crew-connect-02-pairing.png' });
    await answerRequest(page, 'Allow');
    await expect(page.getByText('Live Kiro Crew: connected (gateway 9.9.9-fake)').first()).toBeVisible({ timeout: 20_000 });
    expect(bridge.requests.filter((r) => r === 'POST /v1/pair/start')).toHaveLength(1);
    const kept = await page.evaluate((k) => localStorage.getItem(k), TOKEN_KEY);
    expect(kept).toMatch(/^e2e-grant-/); // the key the helper handed out, kept for the next visit
    await expect(page.getByRole('button', { name: 'Kiro Crew (live)' })).toHaveAttribute('aria-pressed', 'true');
    // The host footer agrees with the mode bar (X12), and a simulator command explains why it is off in Live mode (X3).
    await expect(page.getByText('Live Kiro Crew: connected (gateway 9.9.9-fake)').last()).toBeVisible();
    await expect(page.getByText('This is a simulator command.').first()).toBeVisible();

    // 2. Everything is on the map: a zone per folder, a ghost per session, a small ghost for the subagent, with status at a glance.
    await expect(mapSvg(page).getByText('Work (2)')).toBeVisible();
    await expect(mapSvg(page).getByText('No folder (1)')).toBeVisible();
    await expect(ghost(page, 's-login')).toHaveAttribute('data-status', 'running');
    await expect(ghost(page, 's-gate')).toHaveAttribute('data-status', 'waiting-approval');
    await expect(page.locator('g[data-badge="waiting-approval"]')).toContainText('!');
    await page.screenshot({ path: '../.crew/screenshots/crew-live-01.png' });
    await expect(mapSvg(page).getByText('Running execute_bash')).toBeVisible();
    await expect(page.locator('g[data-entity-id="crew-a:a-1"]')).toHaveAttribute('data-kind', 'subagent');
    // The generic entity list says the same, in words.
    await page.getByRole('button', { name: /^Entities/ }).click();
    const list = page.getByRole('listbox', { name: 'Entities' });
    await expect(list.getByText('Fix login (running)')).toBeVisible();
    await expect(list.getByText('Needs you (needs approval)')).toBeVisible();
    await page.screenshot({ path: '../.crew/screenshots/crew-live-01.png' });

    // 3. Tap a ghost: its terminal opens and new lines keep arriving.
    await clickGhost(page, 's-login');
    await expect(log(page, 'Fix login')).toBeVisible();
    await expect(log(page, 'Fix login').getByText('Please fix the login bug.')).toBeVisible();
    await expect(log(page, 'Fix login').getByText('[ok]')).toBeVisible();
    const before = await log(page, 'Fix login').locator('.crew-line').count();
    await expect.poll(() => log(page, 'Fix login').locator('.crew-line').count(), { timeout: 15_000 }).toBeGreaterThan(before + 1);
    // The header says the turn is running before its text lands.
    await expect(terminal(page).getByRole('status').first()).toContainText('running');
    await expect(terminal(page).getByText('the reply appears here when it is complete')).toBeVisible();
    await page.screenshot({ path: '../.crew/screenshots/crew-live-02.png' });
    // Live mode with a terminal open has no serious or critical accessibility problem (both the map and the terminal).
    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();
    expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(' ')).slice(0, 3) }))).toEqual([]);

    // 4. Send a message from the terminal's box.
    const box = page.getByRole('textbox', { name: 'Message to Fix login' });
    await box.click();
    await page.keyboard.type('Please also add a test.');
    await page.keyboard.press('Enter');
    await expect(log(page, 'Fix login').getByText('Please also add a test.')).toBeVisible({ timeout: 10_000 });
    expect(bridge.requests).toContain('POST /v1/sessions/s-login/messages');

    // 5. A new folder through the Build palette, then a new session into it.
    await page.getByRole('button', { name: 'Build', exact: true }).click();
    await page.getByRole('button', { name: 'Folder', exact: true }).click();
    await page.getByRole('textbox', { name: 'Folder name' }).click();
    await page.keyboard.type('Ideas');
    await page.getByRole('button', { name: 'Create Folder' }).click();
    await expect(mapSvg(page).getByText('Ideas (0)')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Build', exact: true }).click();
    await page.getByRole('button', { name: 'Session', exact: true }).click();
    await page.getByRole('textbox', { name: 'Title (optional)' }).click();
    await page.keyboard.type('Plan the launch');
    await page.getByRole('textbox', { name: 'Folder name (optional, must exist)' }).click();
    await page.keyboard.type('Ideas');
    await page.getByRole('button', { name: 'Create Session' }).click();
    await expect(mapSvg(page).getByText('Ideas (1)')).toBeVisible({ timeout: 15_000 });
    expect(bridge.sessions.find((s) => s.title === 'Plan the launch')?.folderId).toBe(bridge.folders.find((f) => f.name === 'Ideas')!.id);

    // 6. Move "Write docs" into Ideas: select its ghost, right-click the Ideas zone.
    await clickGhost(page, 's-docs');
    const zone = page.locator('g[data-zone-name="Ideas"] rect').first();
    const zb = (await zone.boundingBox())!;
    await page.mouse.click(zb.x + zb.width - 14, zb.y + zb.height - 14, { button: 'right' });
    await expect(mapSvg(page).getByText('Ideas (2)')).toBeVisible({ timeout: 15_000 });
    await expect(mapSvg(page).getByText('Work (1)')).toBeVisible();
    expect(bridge.requests).toContain('POST /v1/sessions/s-docs/folder');
    await expect(page.getByText('Ideas', { exact: true }).first()).toBeVisible();

    // 7. Approve the pending approval from the session's terminal.
    await clickGhost(page, 's-gate');
    const strip = page.getByRole('group', { name: 'Pending approval' }).first();
    await expect(strip).toContainText('execute_bash');
    await expect(strip).toContainText('rm -rf build/');
    await strip.getByRole('button', { name: 'Approve' }).click();
    await expect(ghost(page, 's-gate')).toHaveAttribute('data-status', 'running', { timeout: 15_000 });
    expect(bridge.requests).toContain('POST /v1/sessions/s-gate/approval');

    // 8. Esc closes the terminal.
    const tabs = page.getByRole('button', { name: /^Close terminal / });
    const open = await tabs.count();
    expect(open).toBeGreaterThan(1);
    await page.keyboard.press('Escape');
    await expect(tabs).toHaveCount(open - 1);
    for (let i = open - 1; i > 0; i--) await page.keyboard.press('Escape');
    await expect(terminal(page)).toHaveCount(0);

    // The queue holds only what the person did, not the quiet updates.
    const stats = await readProbe<{ stats(): { adapterCalls: number } }, number>(page, (p) => p.stats().adapterCalls);
    expect(stats).toBeGreaterThan(3);
  });

  test('dev fragment link: #kc-bridge= connects, switches to Live, is removed from the address and kept for the next visit', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await pointAtFake(page);
    await page.goto(`/?domain=crew#kc-bridge=${TOKEN}`);
    await expect(page.getByText('Live Kiro Crew: connected (gateway 9.9.9-fake)').first()).toBeVisible({ timeout: 20_000 });
    expect(page.url()).not.toContain('kc-bridge');
    await expect(page.getByRole('button', { name: 'Kiro Crew (live)' })).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate((k) => localStorage.getItem(k), TOKEN_KEY)).toBe(TOKEN);
    expect(bridge.requests).not.toContain('POST /v1/pair/start'); // a key was given, so nobody is asked
    await expect(mapSvg(page).getByText('Work (2)')).toBeVisible({ timeout: 10_000 });
  });

  test('the next visit connects silently with the kept key, and Disconnect forgets it here and in the helper', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await pointAtFake(page);
    await page.goto('/?domain=crew');
    await page.getByRole('button', { name: 'Kiro Crew (live)' }).click();
    await expect(pairCode(page)).toBeVisible({ timeout: 15_000 });
    await answerRequest(page, 'Allow');
    await expect(page.getByText('Live Kiro Crew: connected (gateway 9.9.9-fake)').first()).toBeVisible({ timeout: 20_000 });
    const key = await page.evaluate((k) => localStorage.getItem(k), TOKEN_KEY);
    // Later visit: the mode is Live again from the journal, the key is there, no window opens.
    await page.reload();
    await expect(page.getByText('Live Kiro Crew: connected (gateway 9.9.9-fake)').first()).toBeVisible({ timeout: 20_000 });
    expect(bridge.requests.filter((r) => r === 'POST /v1/pair/start')).toHaveLength(1);
    // Disconnect.
    await panelOf(page).getByRole('button', { name: 'Disconnect' }).click();
    await expect(panelOf(page).getByRole('button', { name: 'Connect to the helper' })).toBeVisible();
    await expect(page.getByText('Live Kiro: not verified').first()).toBeVisible();
    expect(await page.evaluate((k) => localStorage.getItem(k), TOKEN_KEY)).toBeNull();
    await expect.poll(() => bridge.grants.has(key!)).toBe(false);
    expect(bridge.requests).toContain('POST /v1/revoke');
  });

  test('the helper is not installed: the install step, the system switch, Copy, and it moves on by itself when the helper starts; denied and Try again', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await pointAtFake(page);
    bridge.up = false;
    await page.goto('/?domain=crew');
    await page.getByRole('button', { name: 'Kiro Crew (live)' }).click();
    const panel = panelOf(page);
    await expect(panel.getByText('Install the CrewCraft helper')).toBeVisible({ timeout: 15_000 });
    await expect(panel.getByText('Waiting for the helper…')).toBeVisible();
    await expect(panel.getByText('Live Kiro: not verified')).toBeVisible();
    const cmd = panel.locator('pre code');
    // The person-facing text says "helper", never "bridge", "CORS" or "token" (the command itself names the published file crew-bridge.mjs).
    expect((await panel.innerText()).replace(await cmd.innerText(), '')).not.toMatch(/bridge|CORS|token/i);
    await page.screenshot({ path: '../.crew/screenshots/crew-connect-01-install.png' });
    // The system switch changes the command, and Copy puts exactly that command on the clipboard.
    await panel.getByRole('button', { name: 'I use Windows' }).click();
    await expect(cmd).toContainText('iwr https://directorcraft.tech/crew-bridge.mjs');
    await panel.getByRole('button', { name: 'I use Linux' }).click();
    await expect(cmd).toContainText('curl -fsSL https://directorcraft.tech/crew-bridge.mjs');
    await expect(panel.getByRole('button', { name: 'I use Linux' })).toHaveAttribute('aria-pressed', 'true');
    await panel.getByRole('button', { name: 'I use macOS' }).click();
    await panel.getByRole('button', { name: 'Copy setup command', exact: true }).click();
    await expect(panel.getByText('Copied.')).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe(await cmd.innerText());
    expect(copied).toMatch(/^mkdir -p ~\/\.directorcraft && curl -fsSL https:\/\/directorcraft\.tech\/crew-bridge\.mjs .* install$/);
    // The helper starts: the page notices by itself and asks to pair.
    bridge.up = true;
    await expect(pairCode(page)).toBeVisible({ timeout: 15_000 });
    // The person presses Deny: plain words, nothing connected, and Try again asks anew.
    await answerRequest(page, 'Deny');
    await expect(panel.getByText('You chose not to allow this site, so nothing was connected.')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Live Kiro Crew: connected')).toHaveCount(0);
    expect(await page.evaluate((k) => localStorage.getItem(k), TOKEN_KEY)).toBeNull();
    await panel.getByRole('button', { name: 'Try again' }).click();
    await expect(pairCode(page)).toBeVisible({ timeout: 10_000 });
    await answerRequest(page, 'Allow');
    await expect(page.getByText('Live Kiro Crew: connected (gateway 9.9.9-fake)').first()).toBeVisible({ timeout: 20_000 });
  });

  test('Advanced: the default address is shown, a different one is used, and a pasted key still connects (a wrong one is explained)', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/?domain=crew');
    await page.getByRole('button', { name: 'Kiro Crew (live)' }).click();
    await expect(page.getByText('Live Kiro: not verified').first()).toBeVisible();
    const panel = panelOf(page);
    await panel.getByText('Advanced: address').click();
    await expect(panel.getByRole('textbox', { name: 'Helper address' })).toHaveValue('http://127.0.0.1:1337');
    await panel.getByRole('textbox', { name: 'Helper address' }).click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type(bridge.url);
    await panel.getByRole('button', { name: 'Look here' }).click();
    await expect(pairCode(page)).toBeVisible({ timeout: 15_000 }); // found at the other address
    // A key pasted by hand (a helper started on purpose): the wrong one is explained, the right one connects.
    const key = panel.getByLabel('Access key (for a helper you started yourself)');
    await expect(panel.getByRole('button', { name: 'Connect with key' })).toBeDisabled();
    await key.click();
    await page.keyboard.type('wrong-key');
    await panel.getByRole('button', { name: 'Connect with key' }).click();
    await expect(panel.getByText(/does not accept this browser any more/)).toBeVisible();
    await expect(page.getByText('Live Kiro Crew: connected')).toHaveCount(0);
    await key.click();
    await page.keyboard.type(TOKEN);
    await panel.getByRole('button', { name: 'Connect with key' }).click();
    await expect(page.getByText('Live Kiro Crew: connected (gateway 9.9.9-fake)').first()).toBeVisible({ timeout: 15_000 });
    await expect(mapSvg(page).getByText('Work (2)')).toBeVisible({ timeout: 10_000 });
  });

  test('a browser that holds the request back, and Kiro Crew missing on the computer, are explained honestly', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await pointAtFake(page);
    bridge.hang = true; // a permission prompt nobody answered: the request never returns
    await page.goto('/?domain=crew');
    await page.getByRole('button', { name: 'Kiro Crew (live)' }).click();
    const panel = panelOf(page);
    await expect(panel.getByText(/may be asking, or may have blocked, this site/)).toBeVisible({ timeout: 15_000 });
    await expect(panel.getByText(/Chrome, Edge and Firefox are expected to work; Safari is untested/)).toBeVisible();
    expect(await panel.innerText()).not.toMatch(/bridge|CORS|token/i);
    bridge.hang = false;
    bridge.kirocrewFound = false;
    await panel.getByRole('button', { name: 'Retry' }).click();
    await expect(panel.getByText(/cannot find Kiro Crew on this computer/)).toBeVisible({ timeout: 15_000 });
    expect(bridge.requests).not.toContain('POST /v1/pair/start');
    bridge.kirocrewFound = true;
    await expect(pairCode(page)).toBeVisible({ timeout: 15_000 });
  });

  for (const theme of [{ id: 'skeleton-crew', label: 'Skeleton Crew' }, { id: 'neutral', label: 'Neutral' }] as const) {
    test(`axe: every Connect panel state, and Live mode connected, is clean (${theme.id})`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await pointAtFake(page);
      const clean = async (what: string) => {
        const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();
        expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => ({ what, id: v.id, nodes: v.nodes.map((n) => n.target.join(' ')).slice(0, 3) })), what).toEqual([]);
      };
      bridge.up = false;
      await page.goto('/?domain=crew');
      await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: theme.label }).click();
      await expect(page.locator('.dc-surface')).toHaveAttribute('data-theme', theme.id);
      await page.getByRole('button', { name: 'Kiro Crew (live)' }).click();
      const panel = panelOf(page);
      await expect(panel.getByText('Install the CrewCraft helper')).toBeVisible({ timeout: 15_000 });
      await panel.getByText('Advanced: address').click();
      await clean('install step with Advanced open');
      bridge.up = true;
      bridge.kirocrewFound = false;
      await expect(panel.getByText(/cannot find Kiro Crew on this computer/)).toBeVisible({ timeout: 15_000 });
      await clean('Kiro Crew missing');
      bridge.kirocrewFound = true;
      await expect(pairCode(page)).toBeVisible({ timeout: 15_000 });
      await clean('pairing');
      await answerRequest(page, 'Deny');
      await expect(panel.getByText('You chose not to allow this site')).toBeVisible({ timeout: 10_000 });
      await clean('denied');
      await panel.getByRole('button', { name: 'Try again' }).click();
      await expect(pairCode(page)).toBeVisible({ timeout: 10_000 });
      await answerRequest(page, 'Allow');
      await expect(page.getByText('Live Kiro Crew: connected (gateway 9.9.9-fake)').first()).toBeVisible({ timeout: 20_000 });
      await expect(mapSvg(page).getByText('Work (2)')).toBeVisible({ timeout: 10_000 });
      await clean('connected');
      bridge.hang = true;
      await page.getByRole('button', { name: 'Disconnect' }).click();
      await expect(panel.getByRole('button', { name: 'Connect to the helper' })).toBeVisible();
      await panel.getByRole('button', { name: 'Connect to the helper' }).click();
      await expect(panel.getByText(/may be asking, or may have blocked, this site/)).toBeVisible({ timeout: 15_000 });
      await clean('browser may be blocking it');
    });
  }

  test('without a connection every action says why it cannot run, and Local simulator is still the default', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/?domain=crew');
    await expect(page.getByRole('button', { name: 'Local simulator' })).toHaveAttribute('aria-pressed', 'true');
    await expect(mapSvg(page)).toBeVisible();
    await expect(page.getByRole('region', { name: 'Connect' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Kiro Crew (live)' }).click();
    await page.getByRole('button', { name: 'Build', exact: true }).click();
    await expect(page.getByText(/Not available: Not connected to your Kiro Crew/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).first().click();
    await page.getByRole('button', { name: 'Local simulator' }).click();
    await expect(page.getByRole('button', { name: 'Local simulator' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('region', { name: 'Crew work' })).toBeVisible();
  });
});
