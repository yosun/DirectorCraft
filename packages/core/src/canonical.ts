/** Canonical JSON: sorted keys, undefined dropped, -0 -> 0. Throws on non-finite numbers and non-JSON values. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canon(value, ''));
}

function canon(v: unknown, path: string): unknown {
  if (v === null) return null;
  switch (typeof v) {
    case 'string':
    case 'boolean':
      return v;
    case 'number':
      if (!Number.isFinite(v)) throw new Error(`non-finite number at ${path || '<root>'}`);
      return v === 0 ? 0 : v;
    case 'undefined':
      return undefined;
    case 'object': {
      if (Array.isArray(v)) return v.map((x, i) => canon(x, `${path}[${i}]`) ?? null);
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as object).sort()) {
        const c = canon((v as Record<string, unknown>)[k], `${path}.${k}`);
        if (c !== undefined) out[k] = c;
      }
      return out;
    }
    default:
      throw new Error(`non-JSON value (${typeof v}) at ${path || '<root>'}`);
  }
}

/** Stable 53-bit string hash (cyrb53). Not cryptographic; used for state fingerprints in tests/probes. */
export function hashString(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

export const hashValue = (v: unknown): string => hashString(canonicalJson(v));

export function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v as object)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
}

/** Deep clone of JSON-like data (so captured payloads cannot alias caller objects). */
export function cloneJson<T>(v: T): T {
  return v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);
}
