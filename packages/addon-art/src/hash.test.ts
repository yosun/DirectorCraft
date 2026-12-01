import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { base64ToBytes, bytesToBase64, canonicalJson, hash32, sha256Hex, toDataUrl } from './hash';

describe('sha256', () => {
  it('matches the published vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  });
  it('property: agrees with node crypto for any bytes, including block-boundary lengths', () => {
    fc.assert(fc.property(fc.uint8Array({ maxLength: 300 }), (b) => {
      expect(sha256Hex(b)).toBe(createHash('sha256').update(b).digest('hex'));
    }));
    for (const n of [54, 55, 56, 57, 63, 64, 65, 119, 120]) {
      const b = new Uint8Array(n).fill(7);
      expect(sha256Hex(b)).toBe(createHash('sha256').update(b).digest('hex'));
    }
  });
});

describe('helpers', () => {
  it('canonical JSON sorts keys and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: [undefined, { d: 1, c: 2 }], z: undefined })).toBe('{"a":[null,{"c":2,"d":1}],"b":1}');
    expect(canonicalJson(undefined)).toBe('null');
  });
  it('hash32 is stable and in range', () => {
    expect(hash32('a')).toBe(hash32('a'));
    expect(hash32('a')).not.toBe(hash32('b'));
    expect(hash32('abc')).toBe(parseInt('ba7816bf', 16));
  });
  it('property: base64 round trips, including large arrays', () => {
    fc.assert(fc.property(fc.uint8Array({ maxLength: 200 }), (b) => {
      expect([...base64ToBytes(bytesToBase64(b))]).toEqual([...b]);
    }));
    const big = new Uint8Array(100_000).map((_, i) => i % 251);
    expect([...base64ToBytes(bytesToBase64(big))]).toEqual([...big]);
    expect(toDataUrl(new Uint8Array([1, 2, 3]))).toBe('data:image/png;base64,AQID');
  });
});
