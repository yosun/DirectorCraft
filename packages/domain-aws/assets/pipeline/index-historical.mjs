#!/usr/bin/env node
/**
 * Index the 2014 "AWS Simple Icons" v2.4 deck (AWS_Simple_Icons_ppt.pptx, "last updated 1/28/2014 (v2.4)").
 * Reads the deck's slides, finds every picture and the caption under it, hashes the image bytes to find duplicates,
 * and writes assets/registry/historical-2014.generated.json. No image is copied by this script.
 *
 *   AWS_ICONS_2014_PPTX=/path/to/AWS_Simple_Icons_ppt.pptx node packages/domain-aws/assets/pipeline/index-historical.mjs
 *
 * Source of the deck (AWS's own URL, retrieved through the Internet Archive because AWS no longer serves it):
 *   http://media.amazonwebservices.com/architecturecenter/icons/AWS_Simple_Icons_ppt.pptx  (capture 2015-08-10)
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../../..');
const work = join(repo, '.tmp/aws-simple-icons-2014');
const pptx = process.env.AWS_ICONS_2014_PPTX ?? join(work, 'AWS_Simple_Icons_ppt_v2.4.pptx');
if (!existsSync(pptx)) throw new Error(`2014 deck not found: ${pptx} (set AWS_ICONS_2014_PPTX)`);
if (!existsSync(join(work, 'ppt/media')) && !existsSync(join(work, 'media'))) {
  mkdirSync(work, { recursive: true });
  execFileSync('unzip', ['-q', '-o', pptx, 'ppt/media/*', 'ppt/slides/*', '-d', work]);
}
const media = join(work, 'ppt/media');
const slidesDir = join(work, 'ppt/slides');
const mediaDir = existsSync(media) ? media : join(work, 'media');
const slidesDirX = existsSync(slidesDir) ? slidesDir : join(work, 'slides');

const text = (xml) => [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1].replace(/&amp;/g, '&'));
const off = (s) => {
  const o = /<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"/.exec(s);
  return o ? { x: +o[1], y: +o[2], w: +o[3], h: +o[4] } : null;
};

const entries = [];
/** Section names as printed in the deck's slide footers (the deck has no machine-readable category). */
const CATEGORY_OF_SLIDE = (n) =>
  n === 1 ? 'Introduction' : n <= 4 ? 'Compute & Networking' : n <= 6 ? 'Storage & Content Delivery' : n <= 8 ? 'Database' : n === 9 ? 'Enterprise Applications'
  : n <= 11 ? 'Administration & Security' : n <= 14 ? 'Deployment & Management' : n <= 16 ? 'Application Services' : n === 17 ? 'Analytics'
  : n === 18 ? 'Mobile Services' : n === 19 ? 'Non-Service Specific' : n === 20 ? 'On-Demand Workforce' : n === 21 ? 'SDKs' : n <= 23 ? 'Groups' : 'Example architecture';
const slideTitles = {};
const nSlides = readdirSync(slidesDirX).filter((f) => /^slide\d+\.xml$/.test(f)).length;
for (let n = 1; n <= nSlides; n++) {
  const xml = readFileSync(join(slidesDirX, `slide${n}.xml`), 'utf8');
  const rel = readFileSync(join(slidesDirX, `_rels/slide${n}.xml.rels`), 'utf8');
  const rmap = {};
  for (const m of rel.matchAll(/<Relationship [^>]*>/g)) {
    const id = /Id="(rId\d+)"/.exec(m[0])?.[1];
    const t = /Target="\.\.\/media\/([^"]+)"/.exec(m[0])?.[1];
    if (id && t) rmap[id] = t;
  }
  slideTitles[n] = text(xml).slice(0, 2).join(' ').replace(/\s+/g, ' ').trim();
  const caps = [...xml.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)]
    .map((m) => ({ box: off(m[0]), t: text(m[0]).join('').replace(/\s+/g, ' ').trim() }))
    .filter((c) => c.box && c.t);
  for (const m of xml.matchAll(/<p:pic>[\s\S]*?<\/p:pic>/g)) {
    const emb = /r:embed="(rId\d+)"/.exec(m[0])?.[1];
    const box = off(m[0]);
    if (!emb || !box || !rmap[emb]) continue;
    const cx = box.x + box.w / 2;
    let best = null;
    for (const c of caps) {
      if (c.box.y < box.y + box.h * 0.5) continue;
      const d = Math.abs(c.box.x + c.box.w / 2 - cx) + (c.box.y - box.y) * 0.4;
      if (!best || d < best.d) best = { d, t: c.t };
    }
    entries.push({ slide: n, image: rmap[emb], caption: best?.t ?? null, order: entries.length });
  }
}

const sha = (f) => createHash('sha1').update(readFileSync(join(mediaDir, f))).digest('hex').slice(0, 12);
const bySha = new Map();
for (const e of entries) {
  e.sha = sha(e.image);
  e.format = e.image.split('.').pop();
  e.category = CATEGORY_OF_SLIDE(e.slide);
  const first = bySha.get(e.sha);
  if (first) e.duplicateOf = first;
  else bySha.set(e.sha, e.image);
}

const out = {
  source: {
    set: 'AWS Simple Icons',
    version: 'v2.4',
    lastUpdated: '2014-01-28',
    deck: 'AWS_Simple_Icons_ppt.pptx',
    url: 'http://media.amazonwebservices.com/architecturecenter/icons/AWS_Simple_Icons_ppt.pptx',
    retrievedFrom: 'https://web.archive.org/web/20150810234212/http://media.amazonwebservices.com/architecturecenter/icons/AWS_Simple_Icons_ppt.pptx',
  },
  slides: slideTitles,
  total: entries.length,
  unique: bySha.size,
  entries,
};
const dest = join(here, '../registry/historical-2014.generated.json');
mkdirSync(dirname(dest), { recursive: true });
writeFileSync(dest, JSON.stringify(out, null, 1) + '\n');
console.log(`historical index: ${entries.length} picture placements, ${bySha.size} unique images -> ${dest}`);
