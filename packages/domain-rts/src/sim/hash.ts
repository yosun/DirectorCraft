/**
 * Stable hashing and byte codecs. Integer maths only (Math.imul), so a hash is identical on every JS engine and every run.
 * The hash walks a value in a canonical order: object keys sorted, `undefined` skipped, typed arrays by byte. A non-integer
 * number throws on purpose: a float in engine state is a determinism bug and must not hash quietly.
 */

const P1 = 0x01000193;
const P2 = 0x85ebca6b;
const TWO32 = 4294967296;

export class Hasher {
  private a = 0x811c9dc5 | 0;
  private b = 0x9e3779b9 | 0;

  u32(v: number): void {
    this.a = Math.imul(this.a ^ v, P1);
    this.a ^= this.a >>> 15;
    this.b = Math.imul(this.b + (v ^ 0x5bd1e995), P2);
    this.b ^= this.b >>> 13;
  }

  int(v: number): void {
    if (!Number.isInteger(v)) throw new Error(`hash: non-integer number ${String(v)} in engine state`);
    if (v >= -0x40000000 && v < 0x40000000) {
      this.u32(1);
      this.u32(v | 0);
      return;
    }
    const hi = Math.floor(v / TWO32);
    this.u32(2);
    this.u32(v - hi * TWO32);
    this.u32(hi | 0);
  }

  str(s: string): void {
    this.u32(3);
    this.u32(s.length);
    for (let i = 0; i < s.length; i++) this.u32(s.charCodeAt(i));
  }

  bytes(u: Uint8Array | Uint16Array): void {
    this.u32(u instanceof Uint8Array ? 8 : 9);
    this.u32(u.length);
    for (let i = 0; i < u.length; i++) this.u32(u[i] as number);
  }

  value(v: unknown): void {
    if (v === null) return this.u32(7);
    switch (typeof v) {
      case 'number':
        return this.int(v);
      case 'string':
        return this.str(v);
      case 'boolean':
        return this.u32(v ? 6 : 10);
      case 'object': {
        if (v instanceof Uint8Array || v instanceof Uint16Array) return this.bytes(v);
        if (Array.isArray(v)) {
          this.u32(5);
          this.u32(v.length);
          for (const x of v) this.value(x);
          return;
        }
        const o = v as Record<string, unknown>;
        const keys: string[] = [];
        for (const k in o) if (o[k] !== undefined) keys.push(k);
        keys.sort();
        this.u32(4);
        this.u32(keys.length);
        for (const k of keys) {
          this.str(k);
          this.value(o[k]);
        }
        return;
      }
      default:
        throw new Error(`hash: unsupported value of type ${typeof v}`);
    }
  }

  /** 16 lower-case hex characters (64 bits). */
  digest(): string {
    let a = this.a;
    let b = this.b;
    a = Math.imul(a ^ (a >>> 16), 0x85ebca6b);
    a = Math.imul(a ^ (a >>> 13), 0xc2b2ae35);
    a ^= a >>> 16;
    b = Math.imul(b ^ (b >>> 16), 0x85ebca6b);
    b = Math.imul(b ^ (b >>> 13), 0xc2b2ae35);
    b ^= b >>> 16;
    return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
  }
}

export function hashValue(v: unknown): string {
  const h = new Hasher();
  h.value(v);
  return h.digest();
}

/** Cheap content signature of a byte array (used to key path caches on terrain content). */
export function hashBytes(...arrays: Array<Uint8Array>): number {
  let a = 0x811c9dc5 | 0;
  for (const u of arrays) {
    a = Math.imul(a ^ u.length, P1);
    for (let i = 0; i < u.length; i++) a = Math.imul(a ^ (u[i] as number), P1);
  }
  return a >>> 0;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_REV: Record<string, number> = {};
for (let i = 0; i < B64.length; i++) B64_REV[B64.charAt(i)] = i;

export function toBase64(u: Uint8Array): string {
  let out = '';
  for (let i = 0; i < u.length; i += 3) {
    const n = ((u[i] as number) << 16) | (((u[i + 1] ?? 0) as number) << 8) | ((u[i + 2] ?? 0) as number);
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63) + (i + 1 < u.length ? B64.charAt((n >> 6) & 63) : '=') + (i + 2 < u.length ? B64.charAt(n & 63) : '=');
  }
  return out;
}

export function fromBase64(s: string): Uint8Array {
  if (s.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) throw new Error('base64: malformed');
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((s.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const n = ((B64_REV[s.charAt(i)] as number) << 18) | ((B64_REV[s.charAt(i + 1)] as number) << 12) | ((B64_REV[s.charAt(i + 2)] ?? 0) << 6) | (B64_REV[s.charAt(i + 3)] ?? 0);
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/** Run-length encodes bytes as (run 1..255, value) pairs, then base64. Terrain and fog bytes compress to a few hundred characters. */
export function encodeBytes(u: Uint8Array): string {
  const out: number[] = [];
  for (let i = 0; i < u.length; ) {
    const v = u[i] as number;
    let n = 1;
    while (n < 255 && i + n < u.length && u[i + n] === v) n++;
    out.push(n, v);
    i += n;
  }
  return toBase64(Uint8Array.from(out));
}

/** Inverse of `encodeBytes`. Throws unless the decoded length is exactly `length`. */
export function decodeBytes(s: string, length: number): Uint8Array {
  const raw = fromBase64(s);
  if (raw.length % 2 !== 0) throw new Error('bytes: odd run data');
  const out = new Uint8Array(length);
  let o = 0;
  for (let i = 0; i < raw.length; i += 2) {
    const n = raw[i] as number;
    const v = raw[i + 1] as number;
    if (n === 0 || o + n > length) throw new Error('bytes: run overflows the expected length');
    out.fill(v, o, o + n);
    o += n;
  }
  if (o !== length) throw new Error(`bytes: decoded ${o} bytes, expected ${length}`);
  return out;
}
