import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The domains the host shows, read from `apps/host/src/domains.ts` so a spec that loops over "every domain" picks up a new one
 * without an edit. `rts` marks a real-time ruleset (those have their own `*-rts.spec.ts` files).
 */
export interface HostDomain {
  readonly id: string;
  readonly label: string;
  readonly rts: boolean;
}

const SRC = readFileSync(resolve(import.meta.dirname, '../apps/host/src/domains.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
export const HOST_DOMAINS: readonly HostDomain[] = [...SRC.matchAll(/\bid:\s*'([^']+)',\s*label:\s*'([^']+)'(,\s*rts:\s*true)?/g)].map((m) => ({ id: m[1]!, label: m[2]!, rts: !!m[3] }));
/** Every domain that is not a real-time ruleset. */
export const PLAIN_DOMAINS: readonly HostDomain[] = HOST_DOMAINS.filter((d) => !d.rts);
