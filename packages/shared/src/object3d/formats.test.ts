import { describe, expect, it } from 'vitest';
import { gaussianPlyToSplat, parsePlyHeader, sniffObject, splatBounds, SPLAT_ROW, MAX_OBJECT_BYTES, formatBytes } from './formats';

const enc = (s: string) => new TextEncoder().encode(s);
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

/** A binary little-endian 3DGS PLY with `n` splats on a line along x. */
export function gaussianPly(n: number, extra = ''): Uint8Array {
  const props = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];
  const head = enc(`ply\nformat binary_little_endian 1.0\n${extra}element vertex ${n}\n${props.map((p) => `property float ${p}`).join('\n')}\nend_header\n`);
  const body = new Uint8Array(n * props.length * 4);
  const dv = new DataView(body.buffer);
  for (let i = 0; i < n; i++) {
    const v = [i, 2, -1, 0, 1, -1, 0, Math.log(0.1), Math.log(0.2), Math.log(0.3), 2, 0, 0, 0];
    v.forEach((x, k) => dv.setFloat32((i * props.length + k) * 4, x, true));
  }
  return cat(head, body);
}

function glb(json: object): Uint8Array {
  let text = JSON.stringify(json);
  while (text.length % 4) text += ' ';
  const j = enc(text);
  const out = new Uint8Array(20 + j.length);
  const dv = new DataView(out.buffer);
  out.set(enc('glTF'), 0);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, j.length, true);
  out.set(enc('JSON'), 16);
  out.set(j, 20);
  return out;
}

describe('sniffObject', () => {
  it('names each supported format from its bytes', () => {
    expect(sniffObject(glb({ asset: { version: '2.0' } }), 'a.bin')).toEqual({ ok: true, kind: 'mesh', format: 'glb' });
    expect(sniffObject(enc(JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'data:application/octet-stream;base64,AA==' }] })), 'x.gltf')).toMatchObject({ ok: true, format: 'gltf' });
    expect(sniffObject(gaussianPly(3), 's.ply')).toEqual({ ok: true, kind: 'splat', format: 'ply-splat' });
    expect(sniffObject(enc('ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n1 0 0\n0 1 0\n3 0 1 2\n'), 'm.ply')).toMatchObject({ ok: true, kind: 'mesh', format: 'ply-mesh' });
    expect(sniffObject(enc('ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n'), 'p.ply')).toMatchObject({ ok: true, format: 'ply-points' });
    expect(sniffObject(new Uint8Array(SPLAT_ROW * 4), 'a.splat')).toEqual({ ok: true, kind: 'splat', format: 'splat' });
    expect(sniffObject(enc('# cube\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'), 'c.obj')).toMatchObject({ ok: true, format: 'obj' });
    expect(sniffObject(enc('solid x\n facet normal 0 0 1\n outer loop\n'), 'a.stl')).toMatchObject({ ok: true, format: 'stl' });
    const stl = new Uint8Array(84 + 50);
    new DataView(stl.buffer).setUint32(80, 1, true);
    expect(sniffObject(stl, 'b.stl')).toMatchObject({ ok: true, format: 'stl' });
  });

  it('refuses what it cannot open, in plain words', () => {
    const say = (b: Uint8Array, n: string) => {
      const r = sniffObject(b, n);
      if (r.ok) throw new Error('expected a problem');
      return r.problem;
    };
    expect(say(new Uint8Array(0), 'a.glb')).toBe('The file is empty.');
    expect(say(enc('hello there'), 'a.txt')).toMatch(/not a 3D format/);
    expect(say(glb({ asset: {}, extensionsRequired: ['KHR_draco_mesh_compression'] }), 'a.glb')).toMatch(/Draco/);
    expect(say(enc(JSON.stringify({ asset: {}, buffers: [{ uri: 'scene.bin' }] })), 'a.gltf')).toMatch(/one \.glb file/);
    expect(say(new Uint8Array(SPLAT_ROW * 2 + 3), 'a.splat')).toMatch(/damaged/);
    expect(say(enc('ply\nformat ascii 1.0\nelement vertex 0\nend_header\n'), 'a.ply')).toMatch(/no points/);
    expect(say({ length: MAX_OBJECT_BYTES + 1 } as Uint8Array, 'a.glb')).toMatch(/up to 150 MB/);
  });
});

describe('gaussianPlyToSplat', () => {
  it('converts every splat to the 32-byte layout', () => {
    const { splat, count, bounds } = gaussianPlyToSplat(gaussianPly(4));
    expect(count).toBe(4);
    expect(splat.length).toBe(4 * SPLAT_ROW);
    const dv = new DataView(splat.buffer);
    const row = 2 * SPLAT_ROW;
    expect([dv.getFloat32(row, true), dv.getFloat32(row + 4, true), dv.getFloat32(row + 8, true)]).toEqual([2, 2, -1]);
    expect(dv.getFloat32(row + 12, true)).toBeCloseTo(0.1, 5);
    expect(dv.getFloat32(row + 20, true)).toBeCloseTo(0.3, 5);
    // f_dc 0 -> 0.5 grey; +1 -> brighter; -1 -> darker; opacity logit 0 -> 50 %
    expect([...splat.subarray(row + 24, row + 28)]).toEqual([128, 199, 56, 128]);
    // rotation (2,0,0,0) normalises to (1,0,0,0) -> 255,128,128,128
    expect([...splat.subarray(row + 28, row + 32)]).toEqual([255, 128, 128, 128]);
    expect(bounds).toEqual({ min: [0, 2, -1], max: [3, 2, -1], count: 4 });
  });

  it('skips fixed-size elements before the vertices and rejects cut-off or non-splat files', () => {
    expect(gaussianPlyToSplat(gaussianPly(2, '')).count).toBe(2);
    const full = gaussianPly(5);
    const cut = full.subarray(0, full.length - 20);
    expect(() => gaussianPlyToSplat(cut)).toThrow(/shorter than its header/);
    expect(() => gaussianPlyToSplat(enc('ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float x\nend_header\n0000'))).toThrow(/not a Gaussian splat/);
  });
});

describe('splatBounds', () => {
  it('ignores a few stray splats far away', () => {
    const n = 200;
    const buf = new Uint8Array(n * SPLAT_ROW);
    const dv = new DataView(buf.buffer);
    for (let i = 0; i < n; i++) dv.setFloat32(i * SPLAT_ROW, i === 0 ? -1000 : i === 1 ? 1000 : (i % 10) / 10, true);
    const b = splatBounds(buf);
    expect(b.min[0]).toBeGreaterThan(-1);
    expect(b.max[0]).toBeLessThan(1);
    expect(b.count).toBe(n);
  });
});

describe('parsePlyHeader / formatBytes', () => {
  it('reads list properties and sizes', () => {
    const h = parsePlyHeader(enc('ply\nformat binary_little_endian 1.0\nelement face 2\nproperty list uchar int vertex_indices\nend_header\n'));
    expect(typeof h === 'string' ? h : h.elements[0]?.properties[0]).toEqual({ name: 'vertex_indices', type: 'int32', countType: 'uint8' });
    expect(formatBytes(35833072)).toBe('34 MB');
    expect(formatBytes(2048)).toBe('2 KB');
  });
});
