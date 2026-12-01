import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * T-219 / plan X8: renderers and panels read colour through theme CSS variables only.
 * Flags hex, rgb()/hsl() and quoted CSS colour names in source files, except
 *  - lines that name a theme token (a `--dc-*` fallback such as `var(--dc-ink, #000)` or `v('--dc-text', '#e8eaed')`),
 *  - the token files themselves (surface.css, theme.ts),
 *  - the documented exceptions below.
 */
const PACKAGES = ['surface', 'domain-film', 'domain-crew', 'domain-aws', 'widget-timeline'];

/** file (repo-relative) -> why it may hold literal colours. Add a row only with a reason. */
export const EXCEPTIONS = {
  'packages/surface/src/theme.ts': 'theme token file',
  'packages/domain-film/src/shot.ts': 'shot data: each performer has an identity shirt colour (data, not renderer styling)',
  'packages/domain-aws/src/render/art.ts': 'art file: original placeholder icon palette (service-category colours)',
  'packages/domain-aws/src/render/svgArt.ts': 'art file: original placeholder isometric block SVG',
  'packages/domain-aws/src/render/color.ts': 'colour maths: formats rgb() from a parsed theme token',
  'packages/domain-aws/src/render/terrain.ts': 'AWSCraft terrain tints: derived from theme tokens, plus fixed water blues and ripple rgba (follow-up for G: derive from tokens)',
  'packages/domain-aws/src/render/AwsIsoView.tsx': 'AWSCraft typed-edge colour legend: fixed hues per edge type (follow-up for G: derive from tokens)',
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
  for (const pkg of PACKAGES) {
    for (const file of walk(join(repo, 'packages', pkg, 'src'))) {
      const rel = relative(repo, file).split('\\').join('/');
      if (rel in EXCEPTIONS) continue;
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        const code = line.replace(/(^|\s)\/\/.*$/, '').replace(/^\s*\*.*$/, '');
        if (/--dc-/.test(code)) return; // token fallback
        for (const [re, kind] of PATTERNS) if (re.test(code)) out.push(`${rel}:${i + 1} ${kind}: ${line.trim().slice(0, 100)}`);
      });
    }
  }
  return out;
}
