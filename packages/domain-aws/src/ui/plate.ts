/**
 * The picture of a resource type outside the map: the portrait of the selection, the inspector header and the Build palette.
 * The active resource sprite is used wherever available, with a labelled plate for unknown types.
 * The plate uses theme variables only; it is inline SVG, so the variables resolve in the surface.
 */
import { assetById } from '../assets/registry';
import { spriteUrl } from '../render/sprites';

/** Registry row ids for the art keys the seeded archetypes use (model.ts), so a seeded resource and a discovered one look alike. */
const KEY_ALIAS: Readonly<Record<string, string>> = {
  ec2: 'ec2:instance',
  asg: 'autoscaling:group',
  'launch-template': 'ec2:launch-template',
  alb: 'elb:application-load-balancer',
  listener: 'elb:listener',
  'target-group': 'elb:target-group',
  route53: 'route53:alias-record',
  rds: 'rds:db-instance',
  's3-bucket': 's3:bucket',
  lambda: 'lambda:function',
  cloudfront: 'cloudfront:distribution',
};
/** `ec2-instance` (model.ts writes ids with a dash) or `ec2:instance` or an alias -> the registry row id, if there is one. */
export function assetIdOf(key: string): string | undefined {
  for (const c of [key, KEY_ALIAS[key], key.replace('-', ':')]) if (c && assetById(c)) return c;
  return undefined;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
export const shortOf = (label: string): string => {
  const w = label.replace(/^Amazon |^AWS /, '').split(/[\s:-]+/).filter(Boolean);
  const first = w[0] ?? '';
  return (first.length <= 6 ? first : first.slice(0, 5)).toUpperCase();
};

/** A neutral plate: the service short name and the type name, in theme colours. */
export function plateSvg(opts: { short: string; noun: string }): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="${esc(opts.noun)}" data-plate="true">` +
    `<rect x="1.5" y="1.5" width="61" height="61" rx="6" fill="var(--dc-world-bg)" stroke="var(--dc-panel-edge)" stroke-width="2"/>` +
    `<rect x="9" y="12" width="46" height="26" rx="4" fill="var(--dc-panel)" stroke="var(--dc-accent)" stroke-width="2"/>` +
    `<text x="32" y="30" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="${opts.short.length > 4 ? 11 : 14}" fill="var(--dc-text)">${esc(opts.short)}</text>` +
    `<text x="32" y="51" text-anchor="middle" font-family="sans-serif" font-size="7.5" fill="var(--dc-text-dim)">${esc(opts.noun.length > 18 ? `${opts.noun.slice(0, 17)}…` : opts.noun)}</text>` +
    `</svg>`
  );
}

/** Plate for an art key: names come from the registry row when there is one, else from the key itself. */
export function plateFor(key: string): string {
  const id = assetIdOf(key);
  const row = id ? assetById(id) : undefined;
  const noun = row?.terms.singular ?? key.replace(/[-:]/g, ' ');
  const svc = row ? row.service : key.split(/[-:]/)[0] ?? key;
  return plateSvg({ short: shortOf(svc), noun: noun.charAt(0).toUpperCase() + noun.slice(1) });
}

/** The sprite on a plate-sized canvas, as inline SVG (works wherever an inline SVG is accepted). */
export function spriteSvg(url: string, noun: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="${esc(noun)}" data-sprite="true"><rect x="1.5" y="1.5" width="61" height="61" rx="6" fill="var(--dc-world-bg)" stroke="var(--dc-panel-edge)" stroke-width="2"/><image href="${esc(url)}" x="6" y="4" width="52" height="56" preserveAspectRatio="xMidYMid meet"/></svg>`;
}

/** What the portrait and the inspector header show right now for an art key. */
export function pictureFor(key: string): string {
  const id = assetIdOf(key);
  const url = spriteUrl(id);
  if (url) return spriteSvg(url, (id && assetById(id)?.terms.singular) || key);
  return plateFor(key);
}
