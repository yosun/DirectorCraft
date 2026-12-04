import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

/**
 * Publishes the CrewCraft helper with the site: `crew-bridge.mjs` and `crew-bridge.mjs.sha256` at the site root, so the Connect panel's install command
 * (`curl https://directorcraft.tech/crew-bridge.mjs ...`) has something to download. Both are generated from `scripts/crew-bridge.mjs` on every build
 * (one read, so the checksum always names the bytes that ship); there is no committed copy. `infra/deploy/validate-site.mjs` fails a build whose
 * checksum does not match, and `infra/deploy/site-files.mjs` gives both files their content type and `Cache-Control: no-cache`. Build only: `vite dev` is untouched.
 */
export const HELPER_SOURCE = fileURLToPath(new URL('../../../scripts/crew-bridge.mjs', import.meta.url));

export function helperFilePlugin(source: string = HELPER_SOURCE): Plugin {
  return {
    name: 'dc-crew-helper-file',
    apply: 'build',
    generateBundle() {
      const bytes = readFileSync(source);
      this.emitFile({ type: 'asset', fileName: 'crew-bridge.mjs', source: bytes });
      // `sha256sum` format ("<hex>  <name>"), so `sha256sum -c` works on the downloaded pair.
      this.emitFile({ type: 'asset', fileName: 'crew-bridge.mjs.sha256', source: `${createHash('sha256').update(bytes).digest('hex')}  crew-bridge.mjs\n` });
    },
  };
}
