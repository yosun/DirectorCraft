#!/usr/bin/env node
/**
 * Build the world sprites for every registry asset that names a 2014 AWS Simple Icons v2.4 image.
 *
 *   node packages/domain-aws/assets/pipeline/build-sprites.mjs        (needs ImageMagick 7: `magick`)
 *
 * Input : .tmp/aws-simple-icons-2014/(ppt/)media/<image>   (the deck's own pictures; never edited in place)
 * Output: assets/sprites/h2014-<image>.png      the artwork, scaled up, edge-smoothed, 2 px dark outline for RTS readability
 *         assets/sprites/h2014-<image>.sil.png  black silhouette (the renderer shears it into a cast shadow)
 *         assets/sprites/index.json             size and ground anchor (bottom centre) of each sprite
 *
 * The drawing is not changed: no recolouring, no reshaping. Steps are scale (Lanczos), alpha edge clean-up, outline.
 * Every sprite in the library is scaled by the same factor of its source frame, so proportions between services hold.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../../..');
const work = join(repo, '.tmp/aws-simple-icons-2014');
const mediaDir = [join(work, 'ppt/media'), join(work, 'media')].find(existsSync);
if (!mediaDir) throw new Error('run index-historical.mjs first (it unpacks the deck)');
const outDir = join(here, '../sprites');
mkdirSync(outDir, { recursive: true });

const registry = JSON.parse(readFileSync(join(here, '../registry/aws-assets.json'), 'utf8'));
const images = [...new Set(registry.assets.map((a) => a.historical?.image).filter(Boolean))];
const FRAME = 240; // px an original 225 px icon frame becomes
const magick = (...args) => execFileSync('magick', args, { stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim();

const index = {};
for (const image of images) {
  const src = join(mediaDir, image);
  const stem = `h2014-${image.replace(/\.png$/, '')}`;
  const frameW = Number(magick(src, '-format', '%w', 'info:'));
  const pct = (FRAME / frameW) * 100;
  const png = join(outDir, `${stem}.png`);
  // 1 scale, 2 smooth the alpha edge (needed for the 100 px Lambda source), 3 trim to the drawing, 4 dark outline underneath
  magick(
    src, '-background', 'none', '-filter', 'Lanczos', '-resize', `${pct}%`,
    '-channel', 'A', '-blur', '0x0.9', '-level', '38%,62%', '+channel',
    '-trim', '+repage', '-bordercolor', 'none', '-border', '4',
    '(', '+clone', '-channel', 'A', '-morphology', 'Dilate', 'Disk:2.2', '-blur', '0x0.7', '+channel', '-fill', '#0a0e14', '-colorize', '100', ')',
    '+swap', '-compose', 'over', '-composite', png,
  );
  magick(png, '-channel', 'RGB', '-evaluate', 'set', '0', '+channel', join(outDir, `${stem}.sil.png`));
  const [w, h] = magick(png, '-format', '%w %h', 'info:').split(' ').map(Number);
  index[image] = { file: `${stem}.png`, shadow: `${stem}.sil.png`, w, h, anchor: { x: w / 2, y: h - 4 } };
}
writeFileSync(join(outDir, 'index.json'), JSON.stringify({ source: 'AWS Simple Icons v2.4 (2014-01-28), see assets/LICENSE-NOTE.md', sprites: index }, null, 1) + '\n');
console.log(`built ${images.length} sprites ->`, outDir);
