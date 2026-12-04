import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * T-219 / plan X8: renderers and panels read colour through theme CSS variables only.
 * Flags hex, rgb()/hsl() and quoted CSS colour names in source files, except
 *  - lines that name a theme token (a `--dc-*` or Crew `--crew-*` fallback such as `var(--dc-ink, #000)` or `v('--dc-text', '#e8eaed')`),
 *  - the token files themselves (surface.css, theme.ts),
 *  - the documented exceptions below.
 */
const FIXED_PACKAGES = ['surface', 'widget-timeline'];
/** Packages that are scanned: the fixed ones plus every `packages/domain-*` found on disk, so a new domain is checked without editing this file. */
const packagesOf = (repo) => [...FIXED_PACKAGES, ...readdirSync(join(repo, 'packages')).filter((n) => /^domain-/.test(n) && statSync(join(repo, 'packages', n)).isDirectory()).sort()];

/** file (repo-relative) -> why it may hold literal colours. Add a row only with a reason. */
export const EXCEPTIONS = {
  'packages/surface/src/theme.ts': 'theme token file',
  'packages/domain-rts/src/ruleset/data/rts-fantasy.ts': 'ruleset data: "gold" is a resource name and "Crown Hall" a building name, not a colour',
  'packages/domain-film/src/shot.ts': 'shot data: each performer has an identity shirt colour (data, not renderer styling)',
  'packages/domain-film/src/cast.ts': 'look data: skin, hair and clothing swatches and their colour names, and the fixed colours of what is drawn into a picture or onto a figure (numbered boxes sent to the image model, the fitting-room backdrop, a hat, glasses). Not UI styling.',
  'packages/domain-film/src/objects/model.ts': '3D object data: the colour swatches a built-in shape can be placed in (stored in the journal), and the plain material of a file that has no colours of its own. Not UI styling.',
  'packages/domain-aws/src/render/art.ts': 'art file: original placeholder icon palette (service-category colours)',
  'packages/domain-crew/src/art.ts': 'art file: SVG mask luminance values (#fff keeps, #000 cuts the ghost eyes out); the ghost itself paints with currentColor',
  'packages/domain-aws/src/render/svgArt.ts': 'art file: original placeholder isometric block SVG',
  'packages/domain-aws/src/render/color.ts': 'colour maths: formats rgb() from a parsed theme token',
  'packages/domain-aws/src/render/terrain.ts': 'AWSCraft terrain tints: derived from theme tokens, plus fixed water blues and ripple rgba (follow-up for G: derive from tokens)',
  'packages/domain-aws/src/render/AwsIsoView.tsx': 'AWSCraft typed-edge colour legend: fixed hues per edge type (follow-up for G: derive from tokens)',
  'packages/domain-aws/src/render/sprites.ts': 'AWS sprite renderer: the 2014 artwork keeps its own colours; status tints (degraded red, provisioning amber, stopped grey) and the ground pad are fixed service-status hues',
  'packages/domain-aws/src/render/overlays.ts': 'AWSCraft map overlays: legend plate and edge-label plate backdrops are fixed dark glass; relationship colours come from tokens (render/tokens.ts), the boundary stroke from the asset registry',
  'packages/domain-aws/src/render/AcceptanceScene.tsx': 'acceptance scene backdrop (dev and e2e build only)',
  'packages/domain-aws/src/render/minimap.ts': 'AWSCraft minimap dot hues per resource kind (follow-up for G: derive from tokens)',
};

const NAMED = 'black|white|red|green|blue|gray|grey|yellow|orange|purple|pink|cyan|magenta|brown|gold|silver|navy|teal';
const PATTERNS = [
  [/#[0-9a-fA-F]{3,8}\b/, 'hex colour'],
  [/\b(?:rgba?|hsla?)\(/, 'rgb()/hsl() colour'],
  [new RegExp(`['"\`](?:${NAMED})['"\`]`), 'named colour'],
];

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === 'assets') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|d)\.tsx?$/.test(name)) yield p;
  }
}

/** @returns {string[]} violations as `file:line kind: text` */
export function check(repo) {
  const out = [];
  for (const pkg of packagesOf(repo)) {
    for (const file of walk(join(repo, 'packages', pkg, 'src'))) {
      const rel = relative(repo, file).split('\\').join('/');
      if (rel in EXCEPTIONS) continue;
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        const code = line.replace(/(^|\s)\/\/.*$/, '').replace(/^\s*\*.*$/, '');
        if (/--(?:dc|crew)-/.test(code)) return; // token fallback (--dc-* surface tokens, --crew-* the Crew domain's own tokens defined in crew.css)
        for (const [re, kind] of PATTERNS) if (re.test(code)) out.push(`${rel}:${i + 1} ${kind}: ${line.trim().slice(0, 100)}`);
      });
    }
  }
  return out;
}
