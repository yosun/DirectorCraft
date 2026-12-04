import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// 3D objects on the FilmCraft stage: double-click the floor, then add a shape, import a mesh or a Gaussian splat, place from the library,
// or generate one from words or a picture. Real pointer and keyboard input; controls found by visible text and role; window.__dc is read
// only. fal.ai is MOCKED at the network layer for the Generate path (no key, no credit): it proves what the page sends and how the
// returned files are placed, not the quality of a live Hunyuan 3D or SAM 3D result.

type Obj = { id: string; name: string; x: number; y: number; size: number; rotation: number; asset: { kind: string; format?: string }; render: { state: string; reason?: string } | null };
const objects = (page: Page) => page.evaluate(() => (window as unknown as { __dc: { filmObjects: () => Obj[] } }).__dc.filmObjects());

async function open(page: Page) {
  await page.goto('/?domain=film');
  await page.waitForFunction(() => (window as unknown as { __dc?: { stageReady?: () => boolean } }).__dc?.stageReady?.() === true, null, { timeout: 60_000 });
}

/** Double-click empty floor (tries a few spots away from the cast) until the "Add a 3D object" popover opens. */
async function openAdder(page: Page, spots: readonly [number, number][] = [[0.2, 0.8], [0.78, 0.78], [0.6, 0.85], [0.85, 0.6], [0.3, 0.9], [0.15, 0.7]]) {
  const box = (await page.getByTestId('film-stage').boundingBox())!;
  const inset = await page.getByTestId('director-preview').boundingBox();
  for (const [fx, fy] of spots) {
    const x = box.x + box.width * fx;
    const y = box.y + box.height * fy;
    if (inset && x >= inset.x - 8 && x <= inset.x + inset.width + 8 && y >= inset.y - 8 && y <= inset.y + inset.height + 8) continue; // not on the director camera
    await page.mouse.dblclick(x, y);
    if (await page.getByRole('dialog', { name: 'Add a 3D object' }).isVisible().catch(() => false)) return;
  }
  await page.screenshot({ path: '.tmp/objects-adder-fail.png' });
  throw new Error(`the popover did not open (stage ${JSON.stringify(box)}, inset ${JSON.stringify(inset)})`);
}

/** A floor spot on the stage that the director-camera inset does not cover. */
async function clearSpot(page: Page): Promise<[number, number]> {
  const stage = (await page.getByTestId('film-stage').boundingBox())!;
  const inset = await page.getByTestId('director-preview').boundingBox();
  const left = !inset || inset.x > stage.x + stage.width / 2;
  return [left ? stage.x + stage.width * 0.3 : stage.x + stage.width * 0.75, stage.y + stage.height * 0.72];
}

/** A binary 3DGS PLY: `n` splats on a small sphere, coloured by height. */
function gaussianPly(n: number): Buffer {
  const props = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];
  const head = Buffer.from(`ply\nformat binary_little_endian 1.0\nelement vertex ${n}\n${props.map((p) => `property float ${p}`).join('\n')}\nend_header\n`);
  const body = Buffer.alloc(n * props.length * 4);
  for (let i = 0; i < n; i++) {
    const t = Math.acos(1 - (2 * (i + 0.5)) / n);
    const p = Math.PI * (1 + Math.sqrt(5)) * i;
    const v = [Math.sin(t) * Math.cos(p) * 0.5, Math.cos(t) * 0.5, Math.sin(t) * Math.sin(p) * 0.5, Math.cos(t) * 2, -1, 1 - Math.cos(t), 3, Math.log(0.04), Math.log(0.04), Math.log(0.04), 1, 0, 0, 0];
    v.forEach((x, k) => body.writeFloatLE(x, (i * props.length + k) * 4));
  }
  return Buffer.concat([head, body]);
}
/** An 8x8 PNG: enough for the browser to open as a picture. */
const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGM4YaOBFTEMLQkAdntLARs7+acAAAAASUVORK5CYII=', 'base64');
const PICTURE2 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGPQqDiBFTEMLQkAAtVaAcSRe60AAAAASUVORK5CYII=', 'base64');
const GLB = readFileSync(new URL('../packages/domain-film/assets/woman-casual.glb', import.meta.url));

test.describe('3D objects on the film stage', () => {
  for (const theme of ['Skeleton Crew', 'Neutral'] as const) {
    test(`axe: the Add a 3D object popover and the 3D Objects widget have no serious or critical issues (${theme})`, async ({ page }) => {
      await open(page);
      await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: theme }).click();
      await openAdder(page);
      const scan = async (sel: string) => {
        const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).include(sel).analyze();
        return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => String(n.target)).join(', ')}`);
      };
      for (const tab of ['Shapes', 'Import', 'Library', 'Generate']) {
        await page.getByRole('dialog', { name: 'Add a 3D object' }).getByRole('tab', { name: tab }).click();
        expect(await scan('[data-testid="object-popover"]'), tab).toEqual([]);
      }
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: 'Add a 3D object' })).toBeHidden();
      await page.getByRole('button', { name: '3D Objects', exact: true }).click();
      expect(await scan('[data-testid="objects-widget"]')).toEqual([]);
    });
  }

  test('keyboard path: the 3D Objects widget places a splat at the camera aim point, and it shows in the viewport', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (m) => void (m.type() === 'error' && errors.push(m.text())));
    await open(page);
    await page.getByRole('button', { name: '3D Objects', exact: true }).click();
    const widget = page.getByTestId('objects-widget');
    await expect(widget.getByText('No 3D objects yet.')).toBeVisible();
    await widget.getByRole('tab', { name: 'Import' }).click();
    const chooser = page.waitForEvent('filechooser');
    await widget.getByRole('button', { name: 'Choose a 3D file…' }).click();
    await (await chooser).setFiles({ name: 'ball.ply', mimeType: 'application/octet-stream', buffer: gaussianPly(6000) });
    await expect.poll(async () => (await objects(page)).map((o) => [o.name, o.x, o.y, o.render?.state]), { timeout: 20_000 }).toEqual([['ball', 2.4, 0.55, 'ready']]);
    await expect(widget.getByText(/Splat at \(2\.4, 0\.55\), 1\.5 m/)).toBeVisible();
    await expect(widget.getByText('Drawn with: Built-in splat renderer')).toBeVisible();
    await page.getByRole('button', { name: '3D Objects', exact: true }).click();
    await page.waitForTimeout(500);
    const stage = (await page.getByTestId('film-stage').boundingBox())!;
    await page.screenshot({ path: '.crew/screenshots/film-objects-splat.png', clip: { x: stage.x + stage.width * 0.25, y: stage.y + stage.height * 0.15, width: stage.width * 0.5, height: stage.height * 0.7 } });
    expect(errors.filter((e) => /Shader|WebGL/.test(e))).toEqual([]);
  });

  test('double-click the floor, add a shape, move it, size it, undo, reload', async ({ page }) => {
    await open(page);
    await openAdder(page);
    const dialog = page.getByRole('dialog', { name: 'Add a 3D object' });
    await expect(dialog.getByText(/^Place at \(/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Add box' }).click();
    await expect(dialog.getByText(/Box placed at/)).toBeVisible();
    await expect(dialog).toBeHidden({ timeout: 3000 });
    await expect.poll(async () => (await objects(page)).map((o) => [o.name, o.render?.state])).toEqual([['Box', 'ready']]);
    const [box0] = await objects(page);

    // Select it from the 3D Objects widget (keyboard-friendly path), then right-click the floor to move it.
    await page.getByRole('button', { name: '3D Objects', exact: true }).click();
    await page.getByRole('button', { name: 'Select Box' }).click();
    await page.getByRole('button', { name: '3D Objects', exact: true }).click(); // close the widget: the stage gets its height back
    await expect(page.getByTestId('objects-widget')).toBeHidden();
    const stage = (await page.getByTestId('film-stage').boundingBox())!;
    await page.mouse.click(...(await clearSpot(page)), { button: 'right' });
    await expect.poll(async () => (await objects(page))[0]?.x).not.toBe(box0!.x);

    // Size and turn from the Commands box.
    await page.getByRole('button', { name: /^Size and turn/ }).first().click();
    await page.getByLabel(/^Size: the longest side/).fill('2');
    await page.getByLabel(/^Turn, in degrees/).fill('45');
    await page.getByRole('button', { name: 'Run Size and turn' }).click();
    await expect.poll(async () => (await objects(page))[0]).toMatchObject({ size: 2, rotation: 45 });

    // Undo the turn, then reload: the object is still there, where it was.
    await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
    await expect.poll(async () => (await objects(page))[0]).toMatchObject({ size: 1, rotation: 0 });
    const kept = (await objects(page))[0]!;
    await page.reload();
    await page.waitForFunction(() => (window as unknown as { __dc?: { stageReady?: () => boolean } }).__dc?.stageReady?.() === true, null, { timeout: 60_000 });
    await expect.poll(async () => (await objects(page)).map((o) => [o.name, o.x, o.y, o.render?.state])).toEqual([['Box', kept.x, kept.y, 'ready']]);
  });

  test('import a GLB mesh and a Gaussian splat PLY; both draw; the library places them again after reload', async ({ page }) => {
    await open(page);
    await openAdder(page);
    let dialog = page.getByRole('dialog', { name: 'Add a 3D object' });
    await dialog.getByRole('tab', { name: 'Import' }).click();
    const chooser = page.waitForEvent('filechooser');
    await dialog.getByRole('button', { name: 'Choose a 3D file…' }).click();
    await (await chooser).setFiles({ name: 'dancer.glb', mimeType: 'model/gltf-binary', buffer: GLB });
    await expect.poll(async () => (await objects(page)).map((o) => [o.name, o.asset.kind, o.render?.state]), { timeout: 20_000 }).toEqual([['dancer', 'mesh', 'ready']]);
    await expect(dialog).toBeHidden({ timeout: 3000 });

    await openAdder(page, [[0.3, 0.9], [0.15, 0.7], [0.6, 0.85], [0.85, 0.6]]);
    dialog = page.getByRole('dialog', { name: 'Add a 3D object' });
    await dialog.getByRole('tab', { name: 'Import' }).click();
    const chooser2 = page.waitForEvent('filechooser');
    await dialog.getByRole('button', { name: 'Choose a 3D file…' }).click();
    await (await chooser2).setFiles({ name: 'ball.ply', mimeType: 'application/octet-stream', buffer: gaussianPly(3000) });
    await expect.poll(async () => (await objects(page)).map((o) => [o.name, o.asset.kind, o.asset.format, o.render?.state]), { timeout: 20_000 }).toEqual([
      ['dancer', 'mesh', 'glb', 'ready'],
      ['ball', 'splat', 'ply-splat', 'ready'],
    ]);
    await expect(dialog).toBeHidden({ timeout: 3000 });
    await page.screenshot({ path: '.crew/screenshots/film-objects-mesh-and-splat.png' });

    // A file that is not 3D is refused in plain words, and nothing is placed.
    await openAdder(page, [[0.45, 0.8], [0.6, 0.85], [0.85, 0.6], [0.15, 0.9]]);
    dialog = page.getByRole('dialog', { name: 'Add a 3D object' });
    await dialog.getByRole('tab', { name: 'Import' }).click();
    const chooser3 = page.waitForEvent('filechooser');
    await dialog.getByRole('button', { name: 'Choose a 3D file…' }).click();
    await (await chooser3).setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await expect(dialog.getByRole('alert')).toHaveText(/not a 3D format/);
    expect(await objects(page)).toHaveLength(2);

    // After a reload the files come from the browser's library: place the splat again from the Library tab.
    await page.reload();
    await page.waitForFunction(() => (window as unknown as { __dc?: { stageReady?: () => boolean } }).__dc?.stageReady?.() === true, null, { timeout: 60_000 });
    await expect.poll(async () => (await objects(page)).map((o) => o.render?.state), { timeout: 20_000 }).toEqual(['ready', 'ready']);
    await openAdder(page, [[0.45, 0.8], [0.6, 0.85], [0.85, 0.6], [0.15, 0.9]]);
    dialog = page.getByRole('dialog', { name: 'Add a 3D object' });
    await dialog.getByRole('tab', { name: 'Library' }).click();
    await dialog.getByRole('button', { name: 'Place ball' }).click();
    await expect.poll(async () => (await objects(page)).map((o) => o.name)).toEqual(['dancer', 'ball', 'ball']);
    await page.screenshot({ path: '.crew/screenshots/film-objects-imported.png' });
  });

  /** fal's queue and media hosts answered locally: FLUX draws, Idol and SAM 3D return splats (and SAM a mesh). */
  async function mockFal(page: Page) {
    const calls: { endpoint: string; body: Record<string, unknown> }[] = [];
    const ply = gaussianPly(2000);
    await page.route(
      (url) => /(^|\.)fal\.(ai|run|media)$/.test(url.hostname),
      async (route) => {
        const r = route.request();
        const u = r.url();
        const submit = /^https:\/\/queue\.fal\.run\/(.+)$/.exec(u);
        if (r.method() === 'POST' && submit) {
          calls.push({ endpoint: submit[1] as string, body: JSON.parse(r.postData() as string) });
          const base = `https://queue.fal.run/mock/requests/r${calls.length}`;
          return route.fulfill({ json: { request_id: `r${calls.length}`, response_url: base, status_url: `${base}/status`, cancel_url: `${base}/cancel` } });
        }
        if (u.endsWith('/status')) return route.fulfill({ json: { status: 'COMPLETED' } });
        const m = /requests\/r(\d+)$/.exec(u);
        if (m) {
          const call = calls[Number(m[1]) - 1]!;
          if (call.endpoint === 'fal-ai/flux-2-pro') return route.fulfill({ json: { images: [{ url: 'https://v3b.fal.media/files/picture.png' }] } });
          if (call.endpoint === 'speridlabs/idol')
            return route.fulfill({ json: { model_mesh: { url: 'https://v3b.fal.media/files/splat.ply' }, model_glb: { url: 'https://v3b.fal.media/files/points.glb' }, preprocessed_image: { url: 'https://v3b.fal.media/files/picture.png' }, num_gaussians: 2000, seed: 1, camera: {}, timings: {} } });
          return route.fulfill({ json: { gaussian_splat: { url: 'https://v3b.fal.media/files/splat.ply' }, model_glb: { url: 'https://v3b.fal.media/files/mesh.glb' }, metadata: [{ object_index: 0, rotation: [[0, 0, 0, 1]] }] } });
        }
        if (u.endsWith('/picture.png')) return route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('89504e470d0a1a0a', 'hex') });
        if (u.endsWith('/splat.ply')) return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: ply });
        if (u.endsWith('/mesh.glb')) return route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: GLB });
        return route.fulfill({ status: 404, body: 'not mocked' });
      },
    );
    return calls;
  }
  /**
   * AI3D behind the page's /ai3d path, and Meta Model API (check and Muse Image), answered locally. `checks` are the checker's replies in
   * order. Every call is recorded so the test can prove nothing 3D was asked for before the approval.
   */
  async function mockAi3d(page: Page, o: { checks?: string[]; tripoPricing?: boolean } = {}) {
    const calls: { what: string; body: Record<string, unknown> | null }[] = [];
    const ply = gaussianPly(2000);
    const checks = [...(o.checks ?? ['{"ok": true, "problems": []}'])];
    let job = 0;
    await page.route('**/ai3d/**', async (route) => {
      const r = route.request();
      const path = new URL(r.url()).pathname.replace(/^\/ai3d/, '');
      if (path === '/v2/uploads') {
        calls.push({ what: 'upload', body: null });
        return route.fulfill({ json: { image_url: 'https://signed.example/pic.png' } });
      }
      if (path === '/v2/jobs' && r.method() === 'POST') {
        const body = JSON.parse(r.postData() as string) as Record<string, unknown>;
        calls.push({ what: `job:${String(body['model'])}`, body });
        if (o.tripoPricing && body['model'] === 'triposplat') return route.fulfill({ status: 503, json: { detail: 'model pricing is temporarily unavailable; retry shortly' } });
        return route.fulfill({ status: 202, json: { id: `j${++job}-${String(body['model'])}`, status: 'queued' } });
      }
      const m = /^\/v2\/jobs\/(j\d+-([a-z0-9-]+))$/.exec(path);
      if (m) {
        const splat = m[2] === 'idol' || m[2] === 'triposplat';
        const name = splat ? 'idol.ply' : 'picture.png';
        return route.fulfill({ json: { id: m[1], status: 'succeeded', artifacts: [{ name, role: splat ? 'splat' : 'image', content_type: splat ? 'application/octet-stream' : 'image/png', download_url: `https://api.ai3d.dev/v2/jobs/${m[1]}/artifacts/${name}` }] } });
      }
      if (path.endsWith('/idol.ply')) return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: ply });
      if (path.endsWith('/picture.png')) return route.fulfill({ status: 200, contentType: 'image/png', body: PICTURE });
      return route.fulfill({ status: 404, body: 'not mocked' });
    });
    await page.route('https://api.meta.ai/**', async (route) => {
      const r = route.request();
      const body = JSON.parse(r.postData() ?? '{}') as Record<string, unknown>;
      if (r.url().endsWith('/chat/completions')) {
        calls.push({ what: 'check', body });
        return route.fulfill({ json: { choices: [{ message: { content: checks.shift() ?? '{"ok": true, "problems": []}' } }] } });
      }
      calls.push({ what: 'fix:muse', body });
      return route.fulfill({ json: { data: [{ b64_json: PICTURE2.toString('base64') }] } });
    });
    return calls;
  }
  async function addKey(scope: ReturnType<Page['getByRole']>, label: string, value: string) {
    await scope.getByLabel(new RegExp(`^Your ${label}`)).fill(value);
    await scope.getByRole('button', { name: `Save the ${label}` }).click();
    await expect(scope.getByText(`Using your ${label}.`)).toBeVisible();
  }

  test('text to 3D splat: the drawn picture is checked, fixed and approved before any 3D work, then placed', async ({ page }) => {
    const calls = await mockAi3d(page, { checks: ['{"ok": false, "problems": ["The legs are cut off at the bottom."], "fix": "Show the whole armchair, legs included."}', '{"ok": true, "problems": []}'] });
    await open(page);
    await openAdder(page);
    const dialog = page.getByRole('dialog', { name: 'Add a 3D object' });
    const where = await dialog.getByTestId('object-adder-where').innerText();
    await dialog.getByRole('tab', { name: 'Generate' }).click();
    await expect(dialog.getByRole('radio', { name: /^Text to 3D splat/ })).toBeChecked();
    await expect(dialog.getByRole('radio', { name: /^Idol, fast/ })).toBeChecked();
    await dialog.getByLabel(/^Describe the object/).fill('a red velvet armchair');
    await dialog.getByRole('button', { name: /^Draw the picture/ }).click();
    await expect(dialog.getByRole('alert')).toHaveText('Add your AI3D key first.');
    await addKey(dialog, 'AI3D key', 'ai3d-test-key-0123456789');
    await dialog.getByText(/^Optional keys: picture check and fixes/).click();
    await addKey(dialog, 'Meta Model API key', 'LLM_1234567890_test');
    await dialog.getByRole('button', { name: 'Draw the picture (about $0.005)' }).click();

    const approval = page.getByRole('dialog', { name: 'Approve the picture' });
    await expect(approval.getByRole('img', { name: /^Version 1 of "a red velvet armchair": Drawn, by Sana Sprint \(AI3D\)/ })).toBeVisible();
    await expect(approval.getByText('The legs are cut off at the bottom.')).toBeVisible();
    await expect(approval.getByLabel(/^Fix it: what should change/)).toHaveValue('Show the whole armchair, legs included.');
    expect(calls.map((c) => c.what)).toEqual(['job:sana-sprint', 'check']); // no 3D yet
    await expect(approval.getByRole('button', { name: /^Fix with GPT Image 2\.6/ })).toBeDisabled();
    await expect(approval.getByText('Add your OpenAI key to use GPT Image 2.6.')).toBeVisible();

    await approval.getByRole('button', { name: /^Fix with Muse Image/ }).click();
    await expect(approval.getByRole('img', { name: /^Version 2 .*Fixed with Muse Image: Show the whole armchair, legs included, by Muse Image \(Meta\)/ })).toBeVisible();
    await expect(approval.getByText('Looks good for 3D')).toBeVisible();
    // Earlier versions stay: look at version 1 again, then pick version 2.
    await approval.getByRole('button', { name: /^Show version 1/ }).click();
    await expect(approval.getByText('The legs are cut off at the bottom.')).toBeVisible();
    await approval.getByRole('button', { name: /^Show version 2/ }).click();
    await expect(approval.getByTestId('picture-spent')).toHaveText(/about \$0\.0[12]/);
    expect(calls.map((c) => c.what)).toEqual(['job:sana-sprint', 'check', 'fix:muse', 'check']);
    expect(String((calls[2]!.body as { prompt: string }).prompt)).toMatch(/^Show the whole armchair, legs included\. Keep it the same a red velvet armchair\./);
    await page.screenshot({ path: '.crew/screenshots/film-objects-approval.png' });

    await approval.getByRole('button', { name: 'Approve and make the 3D splat (about $0.01)' }).click();
    await expect.poll(async () => (await objects(page)).map((o) => [o.name, o.asset.kind, o.render?.state]), { timeout: 30_000 }).toEqual([['a red velvet armchair', 'splat', 'ready']]);
    expect(calls.map((c) => c.what)).toEqual(['job:sana-sprint', 'check', 'fix:muse', 'check', 'upload', 'job:idol']);
    expect(calls[5]!.body).toEqual({ model: 'idol', image_url: 'https://signed.example/pic.png', input: { mode: 'Real photo' } });
    const [o] = await objects(page);
    expect(where).toContain(`(${o!.x}, ${o!.y})`);
    await page.screenshot({ path: '.crew/screenshots/film-objects-generated.png' });
  });

  test('the picture waits for approval when the popover is closed; the 3D Objects widget shows it again', async ({ page }) => {
    const calls = await mockAi3d(page);
    await open(page);
    await openAdder(page);
    const dialog = page.getByRole('dialog', { name: 'Add a 3D object' });
    await dialog.getByRole('tab', { name: 'Generate' }).click();
    await dialog.getByLabel(/^Describe the object/).fill('a brass lamp');
    await addKey(dialog, 'AI3D key', 'ai3d-test-key-0123456789');
    await dialog.getByRole('button', { name: /^Draw the picture/ }).click();
    const approval = page.getByRole('dialog', { name: 'Approve the picture' });
    await expect(approval.getByRole('img', { name: /^Version 1 of "a brass lamp"/ })).toBeVisible();
    await expect(approval.getByText(/^Not checked: add a Meta Model API key below/)).toBeVisible();
    await page.keyboard.press('Escape'); // closes the approval dialog, keeps the picture
    await expect(approval).toHaveCount(0);
    await expect(dialog.getByText('A picture is waiting for your approval.')).toBeVisible();
    await page.keyboard.press('Escape'); // closes the popover
    await page.getByRole('button', { name: '3D Objects', exact: true }).click();
    const widget = page.getByTestId('objects-widget');
    await widget.getByRole('tab', { name: 'Generate' }).click();
    await expect(page.getByRole('img', { name: /^Version 1 of "a brass lamp"/ })).toBeVisible();
    await page.getByRole('dialog', { name: 'Approve the picture' }).getByRole('button', { name: 'Discard' }).click();
    await expect(page.getByRole('dialog', { name: 'Approve the picture' })).toHaveCount(0);
    expect(calls.map((c) => c.what)).toEqual(['job:sana-sprint']);
    expect(await objects(page)).toEqual([]);
  });

  test('picture to splat: TripoSplat that AI3D cannot price is explained; Idol makes it', async ({ page }) => {
    const calls = await mockAi3d(page, { tripoPricing: true });
    await open(page);
    await openAdder(page);
    const dialog = page.getByRole('dialog', { name: 'Add a 3D object' });
    await dialog.getByRole('tab', { name: 'Generate' }).click();
    await dialog.getByRole('radio', { name: /^Picture to 3D splat/ }).check();
    await dialog.getByLabel('Picture of one object', { exact: true }).setInputFiles({ name: 'desk-lamp.png', mimeType: 'image/png', buffer: PICTURE });
    await addKey(dialog, 'AI3D key', 'ai3d-test-key-0123456789');
    await dialog.getByRole('radio', { name: /^TripoSplat/ }).check();
    await dialog.getByRole('button', { name: 'Picture to 3D splat (about $0.30)' }).click();
    await expect(dialog.getByTestId('object-jobs')).toContainText('AI3D cannot price the 3D splat right now, so it did not start. Try again shortly, or pick another model.');
    await dialog.getByRole('radio', { name: /^Idol, fast/ }).check();
    await dialog.getByRole('button', { name: 'Picture to 3D splat (about $0.01)' }).click();
    await expect.poll(async () => (await objects(page)).map((o) => [o.name, o.asset.kind, o.render?.state]), { timeout: 30_000 }).toEqual([['desk lamp', 'splat', 'ready']]);
    expect(calls.map((c) => c.what)).toEqual(['upload', 'job:triposplat', 'upload', 'job:idol']);
  });

  test('picking an object out of a busy picture stays on fal (SAM 3D, splat and mesh)', async ({ page }) => {
    const calls = await mockFal(page);
    await open(page);
    await openAdder(page);
    const dialog = page.getByRole('dialog', { name: 'Add a 3D object' });
    await dialog.getByRole('tab', { name: 'Generate' }).click();
    await dialog.getByRole('radio', { name: /^Pick an object out of a picture/ }).check();
    await dialog.getByLabel('Picture', { exact: true }).setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: PICTURE });
    await addKey(dialog, 'fal key', 'test-key-0123456789');
    await dialog.getByRole('button', { name: /^Pick an object out of a picture/ }).click();
    await expect(dialog.getByRole('alert')).toHaveText(/Say which object to pick out/);
    await dialog.getByLabel(/^Which object to pick out/).fill('chair');
    await dialog.getByRole('radio', { name: 'The mesh' }).check();
    await dialog.getByRole('button', { name: /^Pick an object out of a picture/ }).click();
    await expect.poll(async () => (await objects(page)).map((o) => [o.name, o.asset.kind]), { timeout: 30_000 }).toEqual([['chair', 'mesh']]);
    expect(calls.map((c) => c.endpoint)).toEqual(['fal-ai/sam-3/3d-objects']);
    expect(calls[0]!.body).toMatchObject({ prompt: 'chair', export_textured_glb: true });
  });

  test('on the live site the server holds the keys: no key fields, a notice, and the same approval flow through /api/gen', async ({ page }) => {
    const calls: string[] = [];
    const ply = gaussianPly(2000);
    let polls = 0;
    await page.route('**/api/gen/**', async (route) => {
      const r = route.request();
      const path = new URL(r.url()).pathname;
      calls.push(`${r.method()} ${path}`);
      expect(r.headers()['authorization']).toBeUndefined();
      if (path === '/api/gen/status') return route.fulfill({ json: { ok: true, services: { ai3d: true, meta: true, openai: true }, dailyBudgetUsd: 10, visitorDailyUsd: 1, spentTodayUsd: 0 } });
      if (path === '/api/gen/draw' || path === '/api/gen/splat') return route.fulfill({ status: 202, json: { job: path.endsWith('draw') ? 'tdraw' : 'tsplat' } });
      if (path === '/api/gen/check') return route.fulfill({ json: { ok: true, problems: [] } });
      if (path.startsWith('/api/gen/jobs/')) {
        const splat = path.endsWith('tsplat');
        return route.fulfill({ json: ++polls % 2 ? { status: 'running', files: [] } : { status: 'succeeded', files: [{ name: splat ? 'idol.ply' : 'p.png', role: splat ? 'splat' : 'image', content_type: splat ? 'application/octet-stream' : 'image/png', token: splat ? 'fs' : 'fi' }] } });
      }
      if (path === '/api/gen/files/fi') return route.fulfill({ status: 200, contentType: 'image/png', body: PICTURE });
      if (path === '/api/gen/files/fs') return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: ply });
      return route.fulfill({ status: 404, json: { error: { message: 'no' } } });
    });
    await open(page);
    await openAdder(page);
    const dialog = page.getByRole('dialog', { name: 'Add a 3D object' });
    await dialog.getByRole('tab', { name: 'Generate' }).click();
    await expect(dialog.getByTestId('object-notice')).toHaveText('Free to try: this site pays, up to $1 a day for each visitor and $10 a day in all. No key needed.');
    await expect(dialog.getByLabel(/^Your AI3D key/)).toHaveCount(0);
    await expect(dialog.getByText(/^Optional keys/)).toHaveCount(0);
    await dialog.getByLabel(/^Describe the object/).fill('a brass lamp');
    await dialog.getByRole('button', { name: /^Draw the picture/ }).click();
    const approval = page.getByRole('dialog', { name: 'Approve the picture' });
    await expect(approval.getByText('Looks good for 3D')).toBeVisible();
    await expect(approval.getByRole('button', { name: /^Fix with GPT Image 2\.6/ })).toBeEnabled();
    await approval.getByRole('button', { name: /^Approve and make the 3D splat/ }).click();
    await expect.poll(async () => (await objects(page)).map((o) => [o.name, o.asset.kind, o.render?.state]), { timeout: 30_000 }).toEqual([['a brass lamp', 'splat', 'ready']]);
    expect(calls.filter((c) => c.startsWith('POST'))).toEqual(['POST /api/gen/draw', 'POST /api/gen/check', 'POST /api/gen/splat']);
  });
});
