import { expect, test, type Page } from '@playwright/test';
import { shotPath } from './screenshot-path';

/**
 * AWSCraft acceptance gate 2 (sandbox account, simulated). One test per gate step plus one continuous test that does steps 1 to 8 in a
 * single page session. Real pointer and keyboard input only: controls are found by visible text, role or label, `window.__dc` is read to
 * assert and never to drive (scripts/check-no-driving.mjs). Every test starts on a clean profile (empty storage), so the first-run help is
 * what a new person sees first.
 */
test.use({ storageState: { cookies: [], origins: [] } });

type Dc = {
  stats(): { jobsSubmitted: number; adapterCalls: number; commandsAccepted: number };
  state(): { entities: Record<string, { id: string; archetype: string; label?: string; props: Record<string, unknown> }>; edges: Record<string, { type: string; from: string; to: string }>; jobs: Record<string, { state: string; reason?: string; operation?: string }> };
  selection(): string[];
  hash(): string;
  last(): { ok: boolean; reason?: string; label?: string } | null;
  aws(): { requested: number | null; observedDesired: number; inService: string[]; ready: string[]; objective: string; converged: boolean };
};
const read = <T,>(page: Page, f: (dc: Dc) => T): Promise<T> => page.evaluate((src) => new Function('dc', `return (${src})(dc)`)((window as unknown as { __dc: Dc }).__dc) as T, f.toString());
let shotPrefix = 'aws-gate-';
const shot = (page: Page, name: string) => page.screenshot({ path: shotPath(`${shotPrefix}${name}`) });

const VIEW = { width: 1440, height: 900 };
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const marker = (page: Page, label: string) => page.getByRole('img', { name: new RegExp(`: ${esc(label)}$`) });

// Panels, found by role and name.
const account = (page: Page) => page.getByRole('region', { name: 'Account' });
const changeSets = (page: Page) => page.getByRole('region', { name: 'Change sets' });
const operations = (page: Page) => page.getByRole('region', { name: 'Operations' });
const filters = (page: Page) => page.getByRole('region', { name: 'Filters' });
const selected = (page: Page) => page.getByRole('region', { name: 'Selected resource' });
const modeBar = (page: Page) => page.getByRole('group', { name: 'Mode' });
const stepButton = (page: Page) => page.getByRole('button', { name: 'Step', exact: true });

/** Clean profile: open the app, pick AWSCraft, read the first-run help and close it with its own button. */
async function openClean(page: Page, size = VIEW) {
  await page.setViewportSize(size);
  await page.goto('/');
  await page.getByRole('button', { name: 'AWSCraft', exact: true }).click();
  const help = page.getByRole('dialog', { name: 'How to direct' });
  await expect(help).toBeVisible();
  await expect(help).toContainText('Select an Auto Scaling group and press Set desired capacity');
  await page.getByRole('button', { name: 'Got it' }).click();
  await expect(help).toHaveCount(0);
  await expect(marker(page, 'storefront-web-1')).toBeVisible({ timeout: 20_000 });
}

async function discover(page: Page) {
  await account(page).getByRole('button', { name: 'Discover account' }).click();
  await expect(account(page)).toContainText(/\d+ resources in 2 regions and the global services, \$[\d,.]+ per month/);
}

async function centreOf(page: Page, label: string) {
  const m = marker(page, label);
  await m.scrollIntoViewIfNeeded();
  const box = await m.boundingBox();
  if (!box) throw new Error(`no marker for ${label}`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
async function clickBody(page: Page, label: string) {
  const c = await centreOf(page, label);
  await page.mouse.click(c.x, c.y);
}

/** Search box: "/" focuses it, type, Enter selects the top hit and flies the camera there. */
async function search(page: Page, text: string, viaSlash = false) {
  const box = page.getByRole('combobox', { name: /search resources/i });
  if (viaSlash) await page.keyboard.press('/'); // the shortcut works only when no field has focus
  else await box.click();
  await expect(box).toBeFocused();
  await box.fill(text);
  await page.keyboard.press('Enter');
}

/** Open the Filters section if it is collapsed (it remembers its state, so a click would otherwise toggle it shut). */
async function openFilters(page: Page) {
  const toggle = filters(page).getByRole('button', { name: /Filters/ });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(filters(page).getByLabel('Query')).toBeVisible();
}

/** Where every body stands on screen right now (data-anchor-x/y of the layout markers), keyed by entity id. */
const anchors = (page: Page) =>
  page.locator('[data-entity-id]').evaluateAll((els) => Object.fromEntries(els.map((e) => [e.getAttribute('data-entity-id')!, `${e.getAttribute('data-anchor-x')},${e.getAttribute('data-anchor-y')}`])));

/** Page point of a map tile on the ground, from the renderer's camera (iso 64x32 tiles; the VPC is a 10 px plateau). */
async function tileAt(page: Page, tx: number, ty: number) {
  const root = page.locator('[data-renderer="aws-iso"]');
  const box = (await root.boundingBox())!;
  const [scale, ox, oy] = (await root.getAttribute('data-cam'))!.split(',').map(Number) as [number, number, number];
  const elev = tx >= 2 && tx < 14 && ty >= 1 && ty < 11 ? 10 : 0;
  return { x: box.x + ox + (tx - ty) * 32 * scale, y: box.y + oy + ((tx + ty) * 16 - elev) * scale };
}
/** The map's own placement line: what the pointer would do here. */
const placementStatus = (page: Page) => page.locator('[data-renderer="aws-iso"]').getByRole('status');
async function hoverTile(page: Page, tx: number, ty: number) {
  const p = await tileAt(page, tx, ty);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  return p;
}
/** Hover candidate tiles until the placement line says Valid; return that point. The shore is crowded after a discovery, so a free tile is looked for. */
async function hoverFreeTile(page: Page, tiles: [number, number][]) {
  for (const [tx, ty] of tiles) {
    const p = await hoverTile(page, tx, ty);
    await page.waitForTimeout(120);
    const text = (await placementStatus(page).textContent().catch(() => '')) ?? '';
    if (/^Valid:/.test(text)) return p;
  }
  throw new Error('no free tile among the candidates');
}
async function openPalette(page: Page, query: string, item: string) {
  await page.getByRole('button', { name: 'Build' }).click();
  await page.getByLabel('Search archetypes').fill(query);
  await page.getByRole('list').getByText(item, { exact: true }).click();
}
const inProgress = (page: Page) => operations(page).getByRole('list', { name: 'In progress' }).getByRole('listitem');
const finished = (page: Page) => operations(page).getByRole('list', { name: 'Finished operations' });
/** Press Step until nothing is in progress (at most `max` presses). */
async function stepUntilIdle(page: Page, max = 12) {
  for (let i = 0; i < max && (await inProgress(page).count()) > 0; i++) {
    if (!(await stepButton(page).isEnabled())) break; // Auto-advance is on: the clock steps itself
    await stepButton(page).click();
  }
  await expect(inProgress(page)).toHaveCount(0);
}

/** Step 3: create an EC2 instance from the Build palette, watch it become available. Leaves it selected and available. */
async function createInstance(page: Page, name: string, settle = true) {
  await openPalette(page, 'ec2', 'EC2 Instance');
  const nameBox = page.getByLabel('Name', { exact: true });
  await nameBox.fill('x');
  await nameBox.fill(''); // typed and deleted: a required field says what is missing
  await expect(page.getByText('Enter a name for the instance').first()).toBeVisible();
  await nameBox.fill(name);
  await page.getByLabel(/^AMI ID/).fill('not-an-ami');
  await expect(page.getByText(/Enter an AMI ID such as ami-/).first()).toBeVisible();
  await page.getByLabel(/^AMI ID/).fill('ami-0abcdef1234567890');
  await hoverTile(page, 18, 5); // the region's shore: an instance runs in a subnet
  await expect(placementStatus(page)).toContainText(/subnet/i);
  await shot(page, '03-placement-refused');
  const subnet = await hoverFreeTile(page, [[3, 3], [5, 5], [7, 3], [4, 8], [8, 8], [10, 4], [6, 9], [12, 6]]);
  await expect(placementStatus(page)).toContainText(/^Valid:/);
  await page.mouse.click(subnet.x, subnet.y);
  await expect(marker(page, name)).toBeVisible();
  await expect(inProgress(page).filter({ hasText: name })).toHaveCount(1);
  await expect(inProgress(page).filter({ hasText: name })).toContainText(/Waiting for the next simulator step/);
  if (!settle) return;
  await stepUntilIdle(page);
  await expect(finished(page)).toContainText(`Created ${name}`);
  await search(page, name); // the map is dense: bodies overlap, so the name is the reliable way to put one in the inspector
  await expect(selected(page)).toContainText(name);
  await expect(selected(page)).toContainText('Available');
}

const fleet = (page: Page) => page.getByRole('region', { name: /^Fleet of Auto Scaling group/ });
/** Ids of the instances that belong to the Auto Scaling group with this name, read from the world's edges. */
const membersOf = (page: Page, group: string): Promise<string[]> =>
  page.evaluate(
    ([name, src]) =>
      new Function('dc', 'name', `return (${src})(dc, name)`)((window as unknown as { __dc: Dc }).__dc, name) as string[],
    [group, ((dc: Dc, name: string) => {
      const g = Object.values(dc.state().entities).find((e) => e.label === name);
      return Object.values(dc.state().edges).filter((e) => e.to === g?.id && e.type === 'member-of').map((e) => e.from).sort();
    }).toString()] as [string, string],
  );

/** Step 4: select an Auto Scaling group by search and set its desired capacity from the command card's options. */
async function setDesiredCapacity(page: Page, group: string, size: number) {
  await search(page, group);
  await expect(selected(page)).toContainText(group);
  await expect(fleet(page)).toContainText(`Auto Scaling group ${group}`);
  await page.getByRole('button', { name: /^Options for Set desired capacity/ }).click();
  await page.getByLabel(/^Desired capacity/).fill(String(size));
  await page.getByRole('button', { name: /^Run Set desired capacity/ }).click();
}
/** Press Step until the fleet panel reads `text` (at most 14 presses). */
async function stepUntilFleetReads(page: Page, text: string | RegExp) {
  const reads = () => fleet(page).getByText(text).first().isVisible().catch(() => false);
  for (let i = 0; i < 14 && !(await reads()); i++) {
    if (!(await stepButton(page).isEnabled())) break;
    await stepButton(page).click();
  }
  await expect(fleet(page).getByText(text).first()).toBeVisible();
}

/** Step 5: create a Lambda function on the region shore (a VPC plateau refuses it), then configure it from the inspector and test-invoke it. */
async function createLambda(page: Page, name: string, tiles: [number, number][] = [[17, 9], [16, 9], [19, 9], [21, 8], [16, 7], [20, 3], [18, 2]]) {
  await openPalette(page, 'lambda', 'Lambda Function');
  const nameBox = page.getByLabel(/^Function name/);
  await nameBox.fill('bad name!');
  await expect(page.getByText(/Use 1 to 64 letters, numbers, hyphens or underscores/).first()).toBeVisible();
  await nameBox.fill(name);
  await hoverTile(page, 3, 3); // inside the VPC plateau: a function without VPC configuration is region-scoped
  await expect(placementStatus(page)).toContainText(/Invalid|cannot|region/i);
  await shot(page, '05-lambda-vpc-refused');
  const shore = await hoverFreeTile(page, tiles);
  await expect(placementStatus(page)).toContainText(/^Valid:/);
  await page.mouse.click(shore.x, shore.y);
  await expect(marker(page, name)).toBeVisible({ timeout: 15_000 });
  await stepUntilIdle(page);
  await expect(finished(page)).toContainText(`Created ${name}`);
}
async function configureLambda(page: Page, name: string) {
  await search(page, name);
  await expect(selected(page)).toContainText(name);
  await selected(page).getByRole('tab', { name: 'Configuration' }).click();
  await selected(page).getByRole('button', { name: 'Edit settings' }).click();
  await selected(page).getByLabel('Memory (MB)').fill('64');
  await expect(selected(page).getByRole('alert')).toContainText('Memory is at least 128 MB');
  await expect(selected(page).getByRole('button', { name: 'Save changes' })).toHaveAttribute('aria-disabled', 'true');
  await selected(page).getByLabel('Memory (MB)').fill('512');
  await selected(page).getByLabel('Timeout (seconds)').fill('20');
  await selected(page).getByLabel('Environment variables').fill('STAGE=dev');
  await selected(page).getByRole('button', { name: 'Save changes' }).click();
  await expect(selected(page)).toContainText('Saved');
  await stepUntilIdle(page);
  await expect(selected(page).getByRole('tabpanel')).toContainText('512');
  await expect(selected(page).getByRole('tabpanel')).toContainText('STAGE=dev');
}

async function createBucket(page: Page, name: string, tx: number, ty: number) {
  await openPalette(page, 's3', 'S3 Bucket');
  await page.getByLabel('Bucket name').fill(name);
  const p = await hoverFreeTile(page, [[tx, ty], [20, 2], [20, 4], [16, 2], [19, 8], [16, 5], [20, 9], [18, 6]]);
  await page.mouse.click(p.x, p.y);
  await expect(marker(page, name)).toBeVisible();
  await stepUntilIdle(page);
}
/** Shift-click two bodies and run "Connect bucket to function" from the command card. */
async function connectBucketToFunction(page: Page, bucket: string, fn: string) {
  await search(page, bucket);
  await expect(selected(page)).toContainText(bucket);
  await page.keyboard.down('Shift');
  await clickBody(page, fn);
  await page.keyboard.up('Shift');
  await expect(selected(page)).toContainText('2 selected');
  await expect(selected(page)).toContainText('1 S3 bucket, 1 Lambda function');
  expect(await read(page, (dc) => dc.selection()).then((ids) => ids.length)).toBe(2);
  const picked = await page.evaluate(() => (window as unknown as { __dc: Dc }).__dc.selection().map((id) => (window as unknown as { __dc: Dc }).__dc.state().entities[id]?.label));
  expect(picked.sort(), 'the two bodies that were meant (bodies overlap on a dense shore)').toEqual([bucket, fn].sort());
  await page.getByRole('button', { name: /^Connect bucket to function/ }).click();
  expect(await read(page, (dc) => dc.last()), 'the command was accepted').toMatchObject({ ok: true });
  await stepUntilIdle(page);
  expect(await read(page, (dc) => Object.values(dc.state().jobs).filter((j) => j.state === 'failed').map((j) => j.reason)), 'no job failed').toEqual([]);
}
const preview = (page: Page) => page.getByRole('region', { name: /^Preview of change set/ });
/** Select a resource by search and propose its deletion from the Operations tab. */
async function proposeDelete(page: Page, name: string) {
  await search(page, name);
  await expect(selected(page)).toContainText(name);
  await selected(page).getByRole('tab', { name: 'Operations' }).click();
  await selected(page).getByRole('button', { name: /^Delete/ }).click();
  // the preview of an older change set can still be showing: wait for this one
  await expect(preview(page)).toContainText(`"${name}"`);
  await expect(preview(page)).toContainText('Waiting for approval');
  await expect(preview(page)).toContainText('Cannot be undone');
}

async function flowDiscover(page: Page) {
  await expect(account(page)).toContainText('Discover the account to draw its resources');
  expect(await read(page, (dc) => dc.stats().jobsSubmitted)).toBe(0);
  const before = await read(page, (dc) => Object.keys(dc.state().entities).length);
  await shot(page, '01-first-view');
  await discover(page);
  await expect(account(page)).toContainText(/\$[\d,.]+ per month \(estimated\)/);
  await expect(account(page).getByText(/^us-east-1: \d+ resources/)).toBeVisible();
  await expect(account(page).getByText(/^us-west-2: \d+ resources/)).toBeVisible();
  await expect(account(page).getByText(/^global: \d+ resources/)).toBeVisible();
  await expect(account(page).getByText(/^Skipped and why/)).toBeVisible();
  const after = await read(page, (dc) => Object.keys(dc.state().entities).length);
  expect(after).toBeGreaterThan(before + 90);
  await shot(page, '01-discovered');
}

async function flowSearchAndFilter(page: Page) {
  await search(page, 'image-resizer', true);
  await expect.poll(() => read(page, (dc) => dc.selection().length)).toBe(1);
  await expect(selected(page)).toContainText('storefront-image-resizer');
  await expect(selected(page)).toContainText('AWS Lambda');
  await shot(page, '02-search');

  const before = await anchors(page);
  await openFilters(page);
  await filters(page).getByLabel('Query').fill('env:prod health:critical');
  await expect(filters(page)).toContainText(/\d+ ghosted by filter/);
  await shot(page, '02-filter');
  expect(await anchors(page)).toEqual(before);
  // the selected resource is not critical and still stands at full strength; a critical one is shown as well; a healthy one is ghosted (not an image any more)
  await expect(marker(page, 'storefront-image-resizer')).toBeVisible();
  await expect(marker(page, 'legacy-reports')).toBeVisible();
  await expect(marker(page, 'storefront-web-1')).toHaveCount(0);
  await filters(page).getByRole('button', { name: 'Show all' }).click();
  await expect(filters(page)).toContainText('No filter');
  await expect(marker(page, 'storefront-web-1')).toBeVisible();
  expect(await anchors(page)).toEqual(before);
  // a preset does the same through one button
  await filters(page).getByRole('button', { name: 'Critical or degraded' }).click();
  await expect(filters(page)).toContainText(/\d+ ghosted by filter/);
  expect(await anchors(page)).toEqual(before);
  await filters(page).getByRole('button', { name: 'Show all' }).click();
  await expect(filters(page)).not.toContainText('ghosted by filter');
}

async function flowTagSearch(page: Page) {
  await page.keyboard.press('/');
  const box = page.getByRole('combobox', { name: /search resources/i });
  await box.fill('internal-tools');
  const hits = page.getByRole('listbox', { name: 'Search results' }).getByRole('option');
  await expect.poll(() => hits.count()).toBeGreaterThan(3);
  await page.keyboard.press('Escape');
}

async function flowBoxSelect(page: Page) {
  const a = await centreOf(page, 'storefront-dr-web-1');
  const b = await centreOf(page, 'storefront-db-replica');
  await page.mouse.move(Math.min(a.x, b.x) - 30, Math.min(a.y, b.y) - 30);
  await page.mouse.down();
  await page.mouse.move(Math.max(a.x, b.x) + 30, Math.max(a.y, b.y) + 20, { steps: 8 });
  await page.mouse.up();
  await expect(selected(page)).toContainText('2 selected');
  await expect(selected(page)).toContainText('1 EC2 instance, 1 DB instance');
  const valid = selected(page).getByRole('list', { name: 'Commands valid for the whole selection' });
  await expect(valid).toContainText('Add tag');
  await expect(valid).not.toContainText('Stop instance');
  await shot(page, '02-box-select');
  const ids = await read(page, (dc) => dc.selection());
  expect(ids).toHaveLength(2);
  await page.keyboard.press('Control+1');
  // change the filter, drop the selection by clicking open water, recall with 1
  await openFilters(page);
  await filters(page).getByLabel('Query').fill('env:dev');
  await expect(filters(page)).toContainText(/\d+ ghosted by filter/);
  await page.mouse.click(30, 560);
  await expect.poll(() => read(page, (dc) => dc.selection().length)).toBe(0);
  await page.keyboard.press('1');
  await expect.poll(() => read(page, (dc) => dc.selection().slice().sort())).toEqual(ids.slice().sort());
  await expect(selected(page)).toContainText('2 selected');
  await filters(page).getByRole('button', { name: 'Show all' }).click();
}

async function flowCreateInstance(page: Page) {
  await createInstance(page, 'gate-instance');
  await shot(page, '03-instance-created');
  const rel = selected(page).getByRole('tab', { name: 'Relationships' });
  await rel.click();
  await expect(selected(page).getByRole('tabpanel')).not.toContainText(/Auto Scaling group|target group/i);
  await expect(selected(page).getByRole('tabpanel')).toContainText(/subnet|security group|VPC/i);
  const groupEdges = await read(page, (dc) => {
    const id = Object.values(dc.state().entities).find((e) => e.label === 'gate-instance')?.id;
    return Object.values(dc.state().edges).filter((e) => (e.from === id || e.to === id) && /member-of|registers-with|launched-from/.test(e.type)).length;
  });
  expect(groupEdges).toBe(0);
}

async function flowAsg(page: Page) {
  // a group the starter world does not have: analytics-workers-asg, 4 in service, limits 2 to 6
  const before = await membersOf(page, 'analytics-workers-asg');
  expect(before.length).toBe(4);
  await setDesiredCapacity(page, 'analytics-workers-asg', 5);
  await expect(fleet(page)).toContainText('4 healthy of 5 requested, 4 in service');
  await expect(fleet(page)).not.toContainText('4 of 5 ready'); // nothing is "ready" until 5 are in service
  await shot(page, '04-asg-requested');
  await stepUntilFleetReads(page, '5 of 5 ready');
  const after = await membersOf(page, 'analytics-workers-asg');
  expect(after.length).toBe(5);
  // the new instance stands inside the group's boundary on the map
  const added = after.filter((id) => !before.includes(id));
  expect(added).toHaveLength(1);
  // the boundary is drawn around the members: the new one stands within the span of the group's other members (one tile of margin)
  const all = await anchors(page);
  const at = (id: string) => all[id]!.split(',').map(Number) as [number, number];
  const old = before.map(at);
  const [nx, ny] = at(added[0]!);
  const margin = 70;
  expect(nx, 'new instance inside the group boundary (x)').toBeGreaterThanOrEqual(Math.min(...old.map((p) => p[0])) - margin);
  expect(nx).toBeLessThanOrEqual(Math.max(...old.map((p) => p[0])) + margin);
  expect(ny, 'new instance inside the group boundary (y)').toBeGreaterThanOrEqual(Math.min(...old.map((p) => p[1])) - margin);
  expect(ny).toBeLessThanOrEqual(Math.max(...old.map((p) => p[1])) + margin);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await shot(page, '04-asg-boundary');
  await shot(page, '04-asg-five-of-five');
  await page.getByRole('button', { name: 'Reset view' }).click();
  // the seeded group: size 2 to 3
  await setDesiredCapacity(page, 'storefront-asg', 3);
  await expect(fleet(page)).toContainText('2 healthy of 3 requested, 2 in service');
  await stepUntilFleetReads(page, '2 of 3 ready');
  await stepUntilFleetReads(page, '3 of 3 ready');
  expect(await read(page, (dc) => dc.aws())).toMatchObject({ observedDesired: 3, converged: true });
}

async function flowLambda(page: Page) {
  await createLambda(page, 'thumbnailer');
  await configureLambda(page, 'thumbnailer');
  expect(await read(page, (dc) => Object.values(dc.state().entities).find((e) => e.label === 'thumbnailer')?.props['config'])).toMatchObject({ MemorySize: 512, Timeout: 20 });
  await shot(page, '05-lambda-configured');
  await selected(page).getByRole('tab', { name: 'Operations' }).click();
  await selected(page).getByRole('button', { name: /^Test invoke/ }).click();
  await stepUntilIdle(page);
  await expect(finished(page)).toContainText(/Invoked thumbnailer|thumbnailer/);
  await expect(page.getByText(/Test invoke succeeded: status 200/).first()).toBeVisible();
  await shot(page, '05-lambda-invoked');
}

async function flowRelations(page: Page) {
  await search(page, 'storefront-image-resizer');
  await expect(selected(page)).toContainText('storefront-image-resizer');
  await selected(page).getByRole('tab', { name: 'Relationships' }).click();
  const panel = selected(page).getByRole('tabpanel');
  await expect(panel).toContainText(/runs as IAM role storefront-lambda-role/);
  await expect(panel.getByRole('button', { name: /S3 bucket storefront-uploads-prod triggers Lambda function storefront-image-resizer/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: /reads from S3 bucket storefront-uploads-prod/ })).toBeVisible();
  await expect(panel.getByText('crosses services').first()).toBeVisible();
  await shot(page, '06-relationships');
  // overlays: toggling a layer changes what is drawn and never where anything stands
  const map = page.locator('[data-renderer="aws-iso"]');
  const layerChip = page.getByRole('group', { name: 'Map layers' }).getByRole('button', { name: /^Network/ });
  const standing = await anchors(page);
  const layersBefore = await map.getAttribute('data-layers');
  await layerChip.click();
  await expect.poll(() => map.getAttribute('data-layers')).not.toBe(layersBefore);
  expect(await anchors(page)).toEqual(standing);
  await layerChip.click();
  await expect.poll(() => map.getAttribute('data-layers')).toBe(layersBefore);
  // a relation is a button: it flies to the other end and selects it
  await panel.getByRole('button', { name: /reads from S3 bucket storefront-uploads-prod/ }).click();
  await expect(selected(page)).toContainText('storefront-uploads-prod');
  await expect.poll(() => read(page, (dc) => dc.selection().length)).toBe(1);
  await selected(page).getByRole('tab', { name: 'Relationships' }).click();
  await expect(selected(page).getByRole('tabpanel').getByRole('button', { name: /triggers Lambda function storefront-image-resizer/ })).toBeVisible();
}

async function flowDeleteWithDependents(page: Page) {
  await createBucket(page, 'gate-trigger-bucket', 20, 6);
  await createLambda(page, 'gate-consumer', [[21, 9], [20, 2], [16, 2], [21, 3]]);
  await connectBucketToFunction(page, 'gate-trigger-bucket', 'gate-consumer');
  await search(page, 'gate-consumer');
  await selected(page).getByRole('tab', { name: 'Relationships' }).click();
  await expect(selected(page).getByRole('tabpanel')).toContainText('S3 bucket gate-trigger-bucket triggers Lambda function gate-consumer');

  // propose: nothing is deleted yet
  await proposeDelete(page, 'gate-trigger-bucket');
  await expect(preview(page)).toContainText('gate-consumer'); // the dependent
  await expect(preview(page)).toContainText(/Monthly cost: -?\$/);
  await expect(preview(page)).toContainText('Runs in: Local simulator');
  await expect(marker(page, 'gate-trigger-bucket')).toBeVisible();
  await expect(changeSets(page).getByRole('button', { name: 'Approve', exact: true })).toHaveAttribute('aria-disabled', 'true');
  await shot(page, '07-change-set-preview');
  // reject: everything stays
  await changeSets(page).getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(changeSets(page)).toContainText('Rejected');
  await expect(marker(page, 'gate-trigger-bucket')).toBeVisible();
  // propose again and approve: deleting, then gone
  await proposeDelete(page, 'gate-trigger-bucket');
  await changeSets(page).getByLabel('I understand this cannot be undone').check();
  await changeSets(page).getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(operations(page)).toContainText('gate-trigger-bucket');
  await stepUntilIdle(page);
  await expect(marker(page, 'gate-trigger-bucket')).toHaveCount(0);
  await expect(changeSets(page)).toContainText('Applied');
  await shot(page, '07-bucket-deleted');
  await search(page, 'gate-consumer');
  await selected(page).getByRole('tab', { name: 'Relationships' }).click();
  await expect(selected(page).getByRole('region', { name: 'Broken relationships' })).toContainText('S3 bucket gate-trigger-bucket was deleted');
  await expect(selected(page).getByRole('region', { name: 'Broken relationships' })).toContainText('gate-consumer is triggered by gate-trigger-bucket');
  await shot(page, '07-broken-relationship');
}

async function flowBucketNotEmpty(page: Page) {
  await proposeDelete(page, 'storefront-uploads-prod');
  await changeSets(page).getByLabel('I understand this cannot be undone').check();
  await changeSets(page).getByRole('button', { name: 'Approve', exact: true }).click();
  await stepUntilIdle(page);
  await expect(changeSets(page)).toContainText(/BucketNotEmpty: The bucket you tried to delete is not empty/);
  await expect(changeSets(page).getByText('Failed', { exact: true }).first()).toBeVisible();
  await expect(marker(page, 'storefront-uploads-prod')).toBeVisible();
  await search(page, 'storefront-uploads-prod');
  await expect(selected(page)).toContainText('storefront-uploads-prod');
  await expect(selected(page)).toContainText('Available');
  await shot(page, '07-bucket-not-empty');
}

async function flowPlanning(page: Page) {
  await modeBar(page).getByRole('button', { name: 'Planning' }).click();
  await expect(modeBar(page).getByRole('button', { name: 'Planning' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Nothing is applied', { exact: true }).first()).toBeVisible();
  const jobsBefore = await read(page, (dc) => dc.stats().jobsSubmitted);
  await proposeDelete(page, 'dev-scratch');
  await expect(changeSets(page)).toContainText('proposed in planning mode');
  await expect(changeSets(page).getByRole('button', { name: 'Approve', exact: true })).toHaveAttribute('aria-disabled', 'true');
  await expect(changeSets(page)).toContainText(/Planning/);
  await expect(marker(page, 'dev-scratch')).toBeVisible();
  expect(await read(page, (dc) => dc.stats().jobsSubmitted)).toBe(jobsBefore);
  await shot(page, '07-planning-mode');
  await changeSets(page).getByRole('button', { name: 'Reject', exact: true }).click();
  await modeBar(page).getByRole('button', { name: 'Sandbox' }).click();
  await expect(modeBar(page).getByRole('button', { name: 'Sandbox' })).toHaveAttribute('aria-pressed', 'true');
}

async function flowAgent(page: Page) {
  await page.getByRole('button', { name: /^Ask the cost agent for savings/ }).click();
  await expect(changeSets(page)).toContainText(/Agent/);
  await expect(changeSets(page)).toContainText('Nothing happens until you approve it');
  await expect(changeSets(page).getByText('Waiting for approval').first()).toBeVisible();
  await shot(page, '07-agent-proposal');
  const stopped = await read(page, (dc) => Object.values(dc.state().entities).filter((e) => e.props['lifecycle'] === 'stopping' || e.props['lifecycle'] === 'stopped').length);
  await changeSets(page).getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(changeSets(page).getByText('Rejected').first()).toBeVisible();
  expect(await read(page, (dc) => Object.values(dc.state().entities).filter((e) => e.props['lifecycle'] === 'stopping' || e.props['lifecycle'] === 'stopped').length)).toBe(stopped);
  // ask again and approve: the instances stop
  await page.getByRole('button', { name: /^Ask the cost agent for savings/ }).click();
  await expect(changeSets(page).getByText('Waiting for approval').first()).toBeVisible();
  const box = changeSets(page).getByLabel('I understand this cannot be undone');
  if (await box.count()) await box.check();
  await changeSets(page).getByRole('button', { name: 'Approve', exact: true }).click();
  await stepUntilIdle(page);
  await expect(changeSets(page).getByText('Applied').first()).toBeVisible();
  expect(await read(page, (dc) => Object.values(dc.state().entities).filter((e) => e.props['lifecycle'] === 'stopped').length)).toBeGreaterThan(stopped);
}

async function flowAsync(page: Page) {
  await createInstance(page, 'gate-async', false);
  await search(page, 'gate-async');
  await expect(selected(page)).toContainText('Creating');
  await expect(operations(page).getByRole('progressbar', { name: /gate-async/ })).toBeVisible();
  await shot(page, '08-creating');
  await stepButton(page).click(); // one press moves it one step: pressing is the only thing that advances the simulator
  await page.getByLabel('Auto-advance').check();
  await expect(finished(page)).toContainText('Created gate-async', { timeout: 20_000 });
  await expect(selected(page)).toContainText('Available');
  await shot(page, '08-available');
  // a second change, observed: stopping an instance goes stopping, then stopped
  await selected(page).getByRole('tab', { name: 'Operations' }).click();
  await selected(page).getByRole('button', { name: /^Stop instance/ }).click();
  await expect(finished(page)).toContainText(/Stopped gate-async|stopped/i, { timeout: 20_000 });
  await expect(selected(page)).toContainText('Stopped');
  await page.getByLabel('Auto-advance').uncheck();
}

async function flowModes(page: Page) {
  await expect(modeBar(page).getByRole('button', { name: 'Sandbox' })).toHaveAttribute('aria-pressed', 'true');
  await modeBar(page).getByRole('button', { name: 'Live' }).hover();
  await expect(page.getByRole('tooltip')).toContainText('not verified');
  await modeBar(page).getByRole('button', { name: 'Live' }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect to Live AWS' });
  await expect(dialog).toContainText('Live AWS: not verified');
  await expect(dialog).toContainText('Why Live is unavailable');
  await expect(dialog.getByRole('button', { name: 'Switch to Live mode' })).toBeDisabled();
  await shot(page, '09-live-dialog');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(modeBar(page).getByRole('button', { name: 'Sandbox' })).toHaveAttribute('aria-pressed', 'true');
  await expect(modeBar(page).getByRole('button', { name: 'Live' })).toHaveAttribute('aria-pressed', 'false');
}

async function flowReload(page: Page) {
  await createInstance(page, 'gate-reload');
  await modeBar(page).getByRole('button', { name: 'Planning' }).click();
  await proposeDelete(page, 'dev-scratch');
  await openFilters(page);
  await filters(page).getByLabel('Query').fill('env:prod');
  await expect(filters(page)).toContainText(/\d+ ghosted by filter/);
  await search(page, 'storefront-image-resizer');
  await expect(selected(page)).toContainText('storefront-image-resizer');
  const entities = await read(page, (dc) => Object.keys(dc.state().entities).length);
  const selection = await read(page, (dc) => dc.selection());
  const hash = await read(page, (dc) => dc.hash());
  await page.reload();
  await expect(marker(page, 'storefront-image-resizer')).toBeVisible({ timeout: 20_000 }); // selected, so not ghosted by env:prod
  await expect(marker(page, 'gate-reload')).toHaveCount(0); // ghosted: it has no environment tag, and a ghost is not an image
  expect(await read(page, (dc) => Object.values(dc.state().entities).some((e) => e.label === 'gate-reload'))).toBe(true);
  expect(await read(page, (dc) => Object.keys(dc.state().entities).length)).toBe(entities);
  expect(await read(page, (dc) => dc.hash()), 'the replayed world is the same world').toBe(hash);
  expect(await read(page, (dc) => dc.selection())).toEqual(selection);
  await expect(modeBar(page).getByRole('button', { name: 'Planning' })).toHaveAttribute('aria-pressed', 'true');
  await expect(filters(page)).toContainText('Filter: env:prod');
  await expect(filters(page)).toContainText(/\d+ ghosted by filter/);
  await expect(changeSets(page)).toContainText('Waiting for approval');
  await expect(changeSets(page)).toContainText('Delete S3 bucket "dev-scratch"');
  await expect(account(page)).toContainText(/\d+ resources in 2 regions/);
  expect(await read(page, (dc) => dc.stats())).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
  await shot(page, '09-after-reload');
}

/** Page errors and requests to another origin, per page: every test ends with both lists empty. */
const problems = new WeakMap<Page, { errors: string[]; foreign: string[] }>();

test.describe('AWSCraft acceptance gate 2', () => {
  test.beforeEach(({ page, baseURL }) => {
    const seen = { errors: [] as string[], foreign: [] as string[] };
    problems.set(page, seen);
    page.on('pageerror', (e) => seen.errors.push(e.message));
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (u.protocol.startsWith('http') && u.origin !== new URL(baseURL!).origin) seen.foreign.push(r.url());
    });
  });
  test.afterEach(({ page }) => {
    const seen = problems.get(page)!;
    expect(seen.errors, 'page errors').toEqual([]);
    expect(seen.foreign, 'requests to another origin').toEqual([]);
  });
  test('1 discover an existing environment: the first view says what to do, discovery summarises the account', async ({ page }) => {
    await openClean(page);
    await flowDiscover(page);
  });

  test('2 locate resources: search flies and selects, a filter ghosts without moving anything', async ({ page }) => {
    await openClean(page);
    await discover(page);
    await flowSearchAndFilter(page);
  });

  test('2 locate resources: a tag value lists every match', async ({ page }) => {
    await openClean(page);
    await discover(page);
    await flowTagSearch(page);
  });

  test('2 box-select two kinds of resource: only commands valid for both are offered, and a control group recalls them after the filter changed', async ({ page }) => {
    await openClean(page);
    await discover(page);
    await flowBoxSelect(page);
  });

  test('3 create an EC2 instance: validation text, a placement the shore refuses, creating then available, and a standalone instance', async ({ page }) => {
    await openClean(page);
    await discover(page);
    await flowCreateInstance(page);
  });

  test('4 set an Auto Scaling group\'s desired capacity: a group that is not the seeded one, then the seeded one', async ({ page }) => {
    await openClean(page);
    await discover(page);
    await flowAsg(page);
  });

  test('5 create and configure a Lambda function, then test-invoke it', async ({ page }) => {
    await openClean(page);
    await discover(page);
    await flowLambda(page);
  });

  test('6 inspect relationships across service boundaries: a function lists its role, trigger bucket and data targets; a relation flies to the other end; layers move nothing', async ({ page }) => {
    await openClean(page);
    await discover(page);
    await flowRelations(page);
  });

  test('7 preview and approve a destructive operation: impact, cost and irreversibility first; Reject leaves everything; Approve runs it; dependents show the broken relationship', async ({ page }) => {
    await openClean(page);
    await discover(page);
    await flowDeleteWithDependents(page);
  });

  test('7 a bucket that still holds objects fails with the AWS reason and stays', async ({ page }) => {
    await openClean(page);
    await discover(page);
    await flowBucketNotEmpty(page);
  });

  test('7 Planning mode: the same Delete only proposes, nothing runs, and the mode bar says so', async ({ page }) => {
    await openClean(page);
    await discover(page);
    await flowPlanning(page);
  });

  test('7 the cost agent proposes stopping idle instances: it waits for a person, who can approve or reject it', async ({ page }) => {
    await openClean(page);
    await discover(page);
    await flowAgent(page);
  });

  test('8 observe asynchronous state changes: creating, a progress bar in the operations feed, then available, with and without pressing Step', async ({ page }) => {
    await openClean(page);
    await discover(page);
    await flowAsync(page);
  });

  test('9 modes: Live cannot be entered here and says why in plain words; "Live AWS: not verified" is on screen wherever Live is mentioned', async ({ page }) => {
    await openClean(page);
    await flowModes(page);
  });

  test('9 reload mid-session: the world, selection, filter, mode and open change sets come back, and the reload makes no new jobs', async ({ page }) => {
    await openClean(page);
    await discover(page);
    await flowReload(page);
  });

  test('1 to 9 in one continuous session: discover, locate, create an instance, set capacity, create a Lambda function, inspect, delete with approval, observe, reload (one page, no navigation after the first)', async ({ page }) => {
    test.setTimeout(480_000); // fifteen flows in one page, each rendering a dense map on a software rasteriser: about two minutes when the machine is quiet
    shotPrefix = 'aws-gate-seq-';
    try {
      await openClean(page);
      await flowDiscover(page);
      await flowSearchAndFilter(page);
      await flowBoxSelect(page);
      await flowCreateInstance(page);
      await flowAsg(page);
      await flowLambda(page);
      await flowRelations(page);
      await flowDeleteWithDependents(page);
      await flowBucketNotEmpty(page);
      await flowPlanning(page);
      await flowAgent(page);
      await flowAsync(page);
      await flowModes(page);
      await flowReload(page);
      expect(page.url()).toBe(new URL('/', page.url()).href); // the same address all along: nothing navigated away from the board
    } finally {
      shotPrefix = 'aws-gate-';
    }
  });

  for (const size of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }, { width: 1024, height: 768 }]) {
    test(`10 window ${size.width}x${size.height}: a busy screen (discovered account, a selection, a proposal) has no horizontal overflow and no panel over another`, async ({ page }) => {
      await openClean(page, size);
      await discover(page);
      await modeBar(page).getByRole('button', { name: 'Planning' }).click();
      await proposeDelete(page, 'dev-scratch');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      // The controls a person needs are each in the window and not under anything else (the side column and the bottom row scroll inside themselves).
      const controls = {
        Sandbox: modeBar(page).getByRole('button', { name: 'Sandbox' }),
        Planning: modeBar(page).getByRole('button', { name: 'Planning' }),
        Live: modeBar(page).getByRole('button', { name: 'Live' }),
        Build: page.getByRole('button', { name: 'Build', exact: true }),
        Search: page.getByRole('combobox', { name: /search resources/i }),
        Step: stepButton(page),
        'Discover account': account(page).getByRole('button', { name: 'Discover account' }),
        Approve: changeSets(page).getByRole('button', { name: 'Approve', exact: true }),
        Reject: changeSets(page).getByRole('button', { name: 'Reject', exact: true }),
        'Inspector tab': selected(page).getByRole('tab', { name: 'Operations' }),
      };
      for (const [name, loc] of Object.entries(controls)) {
        await loc.scrollIntoViewIfNeeded();
        const covered = await loc.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return { covered: !(top && (el === top || el.contains(top))), by: top ? `${top.tagName.toLowerCase()}.${String(top.className).slice(0, 40)}` : 'nothing' };
        });
        expect(covered.covered, `${name} is covered by ${covered.by}`).toBe(false);
      }
      const map = (await page.locator('[data-renderer="aws-iso"]').boundingBox())!;
      expect(map.height / size.height, 'map share of the window height').toBeGreaterThan(size.height === 900 ? 0.5 : 0.35);
      await shot(page, `10-window-${size.width}x${size.height}`);
    });
  }
});
