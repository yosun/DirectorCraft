import { describe, expect, it } from 'vitest';
import { sortBackToFront, unpackSplats } from './splatMesh';

function splat(rows: { p: [number, number, number]; s: [number, number, number]; q?: [number, number, number, number] }[]): Uint8Array {
  const b = new Uint8Array(rows.length * 32);
  const dv = new DataView(b.buffer);
  rows.forEach((r, i) => {
    const o = i * 32;
    r.p.forEach((v, k) => dv.setFloat32(o + k * 4, v, true));
    r.s.forEach((v, k) => dv.setFloat32(o + 12 + k * 4, v, true));
    b.set([10, 20, 30, 200], o + 24);
    b.set(r.q ?? [255, 128, 128, 128], o + 28);
  });
  return b;
}

describe('splat drawing data', () => {
  it('turns scale and rotation into a 3D covariance', () => {
    const d = unpackSplats(splat([{ p: [1, 2, 3], s: [0.1, 0.2, 0.3] }, { p: [0, 0, 0], s: [0.1, 0.2, 0.3], q: [218, 128, 128, 218] }]));
    expect(d.count).toBe(2);
    expect([...d.centers.subarray(0, 3)]).toEqual([1, 2, 3]);
    const c = [...d.covariances.subarray(0, 6)].map((v) => Math.round(v * 1e4) / 1e4);
    expect(c).toEqual([0.01, 0, 0, 0.04, 0, 0.09]); // identity rotation: diag(s^2)
    // 90 degrees about z swaps the x and y variances.
    const r = [...d.covariances.subarray(6, 12)].map((v) => Math.round(v * 1e3) / 1e3);
    expect(r[0]).toBeCloseTo(0.04, 2);
    expect(r[3]).toBeCloseTo(0.01, 2);
    expect([...d.colors.subarray(0, 4)]).toEqual([10, 20, 30, 200]);
  });

  it('sorts farthest first for the camera looking down -z', () => {
    const centers = new Float32Array([0, 0, -1, 0, 0, -9, 0, 0, -5]);
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const out = new Float32Array(3);
    sortBackToFront(centers, identity, out);
    expect([...out]).toEqual([1, 2, 0]);
  });
});
