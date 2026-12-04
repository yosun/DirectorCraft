#!/usr/bin/env node
/**
 * Index the current official AWS Architecture Icons package (Icon-package_07312026) into a canonical, de-duplicated registry.
 *
 *   AWS_ICONS_2026_DIR="/path/to/Icon-package_07312026..." node packages/domain-aws/assets/pipeline/index-modern.mjs
 *
 * Kinds (taken from the package's own folders, never guessed):
 *   service   Architecture-Service-Icons/Arch_<Category>/<size>/Arch_<Service>_<size>.svg
 *   resource  Resource-Icons/Res_<Category>/Res_<Service>_<Resource>_48.svg   (a deployable thing inside a service)
 *   category  Category-Icons/Arch-Category_<Category>_<size>.svg
 *   group     Architecture-Group-Icons/<Group>_32.svg                          (spatial grouping: VPC, subnet, region, ASG...)
 *
 * De-duplication collapses ONLY the formatting axes: size (16/32/48/64), @5x, png vs svg, and the Dark/Light theme copy.
 * Names are never merged, so "Application Load Balancer" and "Network Load Balancer" stay distinct, and an
 * "...-Alternate" icon is kept as a variant of its base icon (variantOf), not dropped.
 * Nothing is copied: the registry stores the relative path of the preferred SVG inside the original package.
 */
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root =
  process.env.AWS_ICONS_2026_DIR ??
  readdirSync(join(homedir(), 'Downloads'))
    .filter((n) => n.startsWith('Icon-package_') && !n.endsWith('.zip'))
    .map((n) => join(homedir(), 'Downloads', n))[0];
if (!root || !existsSync(root)) throw new Error('official icon package not found (set AWS_ICONS_2026_DIR)');

const walk = (d) =>
  readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
const human = (s) => s.replace(/-/g, ' ').replace(/\s+/g, ' ').trim();

/** key -> { ...entry, files: Set<string> } */
const table = new Map();
function add(kind, category, rawName, file) {
  if (!file.endsWith('.svg')) return; // png and @5x are renderings of the same drawing
  let name = rawName.replace(/_(16|32|48|64)(_Dark|_Light)?$/, '');
  const theme = /_Dark$/.test(rawName) ? 'dark' : /_Light$/.test(rawName) ? 'light' : null;
  const size = Number(/_(16|32|48|64)(?:_(?:Dark|Light))?$/.exec(rawName)?.[1] ?? 0);
  const alt = /-Alternat|Aternate/i.test(name);
  const base = alt ? name.replace(/[-_]?(Alternate|Alternative|Aternate)/i, '') : null;
  const key = `${kind}:${category}:${name}`;
  const e = table.get(key) ?? { kind, category, name, base, themes: new Set(), best: null };
  if (theme) e.themes.add(theme);
  if (!e.best || size > e.best.size || (size === e.best.size && !theme)) e.best = { size, path: relative(root, file) };
  table.set(key, e);
}

for (const f of walk(root)) {
  const rel = relative(root, f).split('/');
  const file = rel.at(-1);
  if (file.startsWith('.')) continue;
  const stem = file.replace(/\.(svg|png)$/, '').replace(/@5x$/, '');
  if (rel[0].startsWith('Architecture-Service-Icons')) add('service', rel[1].replace(/^Arch_/, ''), stem.replace(/^Arch_/, ''), f);
  else if (rel[0].startsWith('Resource-Icons')) add('resource', rel[1].replace(/^Res_/, ''), stem.replace(/^Res_/, ''), f);
  else if (rel[0].startsWith('Category-Icons')) add('category', 'Category', stem.replace(/^Arch-Category_/, ''), f);
  else if (rel[0].startsWith('Architecture-Group-Icons')) add('group', 'Group', stem, f);
}

const entries = [...table.values()]
  .map((e) => {
    const [service, ...rest] = e.kind === 'resource' ? e.name.replace(/^(AWS|Amazon)-/, '$1~').split('_') : [e.name];
    return {
      id: `${e.kind}/${e.category}/${e.name}`,
      kind: e.kind,
      category: e.category,
      // "Amazon-EC2_Instance" -> service "Amazon EC2", resource "Instance"; a service-less resource keeps its whole name
      service: e.kind === 'resource' && rest.length ? human(service.replace('~', '-')) : e.kind === 'service' ? human(e.name) : undefined,
      name: human(e.kind === 'resource' && rest.length ? rest.join(' ') : e.name),
      ...(e.base ? { variantOf: `${e.kind}/${e.category}/${e.base}` } : {}),
      ...(e.themes.size ? { themes: [...e.themes].sort() } : {}),
      svg: e.best.path,
      sizeAvailable: e.best.size,
    };
  })
  .sort((a, b) => a.id.localeCompare(b.id));

const counts = Object.fromEntries(['service', 'resource', 'category', 'group'].map((k) => [k, entries.filter((e) => e.kind === k).length]));
const files = walk(root).filter((f) => /\.(svg|png)$/.test(f)).length;
const out = {
  source: { package: root.split('/').at(-1).replace(/ \(\d+\)$/, ''), release: '24-2026.07.31', url: 'https://aws.amazon.com/architecture/icons/', terms: 'diagram use; see assets/LICENSE-NOTE.md' },
  filesInPackage: files,
  counts,
  entries,
};
const dest = join(here, '../registry/modern-2026.generated.json');
mkdirSync(dirname(dest), { recursive: true });
writeFileSync(dest, JSON.stringify(out, null, 1) + '\n');
console.log(`modern index: ${files} files -> ${entries.length} canonical entries`, counts, '->', resolve(dest));
