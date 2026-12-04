import { expect, type Page } from '@playwright/test';
import { shotPath } from './screenshot-path';

export type Probe = {
  selection(): string[];
  groups(): Record<string, string[]>;
  stats(): { jobsSubmitted: number; adapterCalls: number; commandsAccepted: number };
  state(): { entities: Record<string, { id: string; archetype: string; props: Record<string, unknown> }>; edges: Record<string, { type: string; from: string; to: string }> };
  placement(): unknown;
  hash(): string;
  aws(): { requested: number | null; observedDesired: number; inService: string[]; healthy: string[]; ready: string[]; objective: string; converged: boolean; jobState: string | null };
};
export const dc = <T>(page: Page, f: (p: Probe) => T): Promise<T> =>
  page.evaluate((src) => new Function('p', `return (${src})(p)`)((window as unknown as { __dc: Probe }).__dc) as T, f.toString());

export const shot = (page: Page, name: string) => page.screenshot({ path: shotPath(name) });

export async function openAws(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('switch-aws').click();
  await expect(page.getByTestId('aws-battlefield')).toBeVisible();
  await expect(page.getByTestId('aws-body-ec2-1')).toHaveCount(1);
}

/** Page coordinates of a body: its ground anchor, or `lift` px above it (body centre). */
export async function bodyPoint(page: Page, id: string, lift = 0) {
  const root = (await page.getByTestId('aws-battlefield').boundingBox())!;
  const el = page.getByTestId(`aws-body-${id}`);
  const ax = Number(await el.getAttribute('data-anchor-x'));
  const ay = Number(await el.getAttribute('data-anchor-y'));
  return { x: root.x + ax, y: root.y + ay - lift };
}

export async function dragBox(page: Page, a: { x: number; y: number }, b: { x: number; y: number }) {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 5 });
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.mouse.up();
}

/** Box-select exactly the two original EC2 instances (RTS rule: body centre of mass inside the box). */
export async function boxSelectOriginals(page: Page) {
  const a = await bodyPoint(page, 'ec2-1', 18);
  const b = await bodyPoint(page, 'ec2-2', 18);
  await dragBox(page, { x: Math.min(a.x, b.x) - 40, y: Math.min(a.y, b.y) - 20 }, { x: Math.max(a.x, b.x) + 40, y: Math.max(a.y, b.y) + 24 });
}

/** Page coordinates of a tile centre on the ground (height 0: the shore). Mirrors render/iso.ts (tile 64x32). */
export async function tilePoint(page: Page, tx: number, ty: number, z = 0) {
  const root = page.getByTestId('aws-battlefield');
  const box = (await root.boundingBox())!;
  const [scale, ox, oy] = (await root.getAttribute('data-cam'))!.split(',').map(Number) as [number, number, number];
  return { x: box.x + ox! + (tx - ty) * 32 * scale!, y: box.y + oy! + ((tx + ty) * 16 - z) * scale! };
}
