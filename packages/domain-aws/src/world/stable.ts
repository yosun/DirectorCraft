/** Deterministic id material for the sandbox: the same seed always gives the same text. No clock, no Math.random. */

/** 32-bit FNV-1a with a final avalanche. */
function h32(seed: string, salt: number): number {
  let h = (0x811c9dc5 ^ salt) >>> 0;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** `len` lowercase hex characters derived from `seed`. */
export function stableHex(seed: string, len: number): string {
  let out = '';
  for (let i = 0; out.length < len; i += 1) out += h32(seed, i + 1).toString(16).padStart(8, '0');
  return out.slice(0, len);
}

/** A number in [0, 1) derived from `seed`. */
export const stableUnit = (seed: string): number => h32(seed, 977) / 4294967296;

/** An EC2-style id: "i-" + 17 hex characters. */
export const awsId = (prefix: string, seed: string): string => `${prefix}-${stableHex(`${prefix}|${seed}`, 17)}`;
