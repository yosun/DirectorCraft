/**
 * Reading 3D object files (pure: bytes in, facts out; no DOM, no three.js, no network).
 *
 * - `sniffObject` names the format of a file from its bytes (and its name as a tie-breaker), or says in plain words why it cannot be opened.
 * - `gaussianPlyToSplat` turns a 3D Gaussian splat PLY (the format 3DGS tools and SAM 3D write) into the 32-byte-per-splat `.splat` layout
 *   the stage's splat renderer reads: position (3 float32), scale (3 float32), colour RGBA (4 uint8), rotation quaternion w,x,y,z (4 uint8).
 * - `splatBounds` measures a `.splat` buffer, ignoring the few stray splats at the edges, so a splat can be sized and stood on the floor.
 */
import type { ObjectFormat, ObjectKind } from './service';
import { KIND_OF_FORMAT } from './service';

/** Largest object file the stage opens (a 500k-face textured GLB is about 35 MB). */
export const MAX_OBJECT_BYTES = 150 * 1024 * 1024;
/** File types offered by the file picker. */
export const OBJECT_ACCEPT = '.glb,.gltf,.obj,.stl,.ply,.splat';
export const OBJECT_FORMATS_WORDS = 'GLB, glTF, OBJ, STL, PLY (mesh, points or Gaussian splat) or .splat';

export type Sniffed = { readonly ok: true; readonly kind: ObjectKind; readonly format: ObjectFormat } | { readonly ok: false; readonly problem: string };

const ascii = (b: Uint8Array, start: number, end: number): string => {
  let s = '';
  for (let i = start; i < Math.min(end, b.length); i++) s += String.fromCharCode(b[i] as number);
  return s;
};
const extOf = (name: string): string => (/\.([a-z0-9]+)$/i.exec(name.trim())?.[1] ?? '').toLowerCase();
const ok = (format: ObjectFormat): Sniffed => ({ ok: true, kind: KIND_OF_FORMAT[format], format });
const bad = (problem: string): Sniffed => ({ ok: false, problem });

// ------------------------------------------------------------------ glTF

/** Extensions the stage cannot decode without a decoder fetched from elsewhere (none is bundled). */
const UNSUPPORTED_GLTF_EXT: Readonly<Record<string, string>> = {
  KHR_draco_mesh_compression: 'Draco-compressed meshes',
  KHR_texture_basisu: 'KTX2 (Basis) textures',
};

/** The JSON part of a GLB, or null when the file is not a well-formed GLB. */
export function glbJson(b: Uint8Array): Record<string, unknown> | null {
  if (b.length < 20 || ascii(b, 0, 4) !== 'glTF') return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const len = dv.getUint32(12, true);
  if (ascii(b, 16, 20) !== 'JSON' || 20 + len > b.length) return null;
  try {
    return JSON.parse(new TextDecoder().decode(b.subarray(20, 20 + len))) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Plain words when a glTF document needs something the stage cannot do, else null. */
export function gltfProblem(doc: Record<string, unknown>, standalone: boolean): string | null {
  const required = Array.isArray(doc['extensionsRequired']) ? (doc['extensionsRequired'] as unknown[]).map(String) : [];
  const missing = required.filter((e) => UNSUPPORTED_GLTF_EXT[e]).map((e) => UNSUPPORTED_GLTF_EXT[e]);
  if (missing.length) return `This file uses ${missing.join(' and ')}, which this site does not decode. Export it again without compression (in Blender: glTF export, untick Compression).`;
  if (standalone) {
    const uris = [...((doc['buffers'] as { uri?: unknown }[] | undefined) ?? []), ...((doc['images'] as { uri?: unknown }[] | undefined) ?? [])]
      .map((x) => x?.uri)
      .filter((u): u is string => typeof u === 'string' && !u.startsWith('data:'));
    if (uris.length) return `This glTF file needs other files next to it (${uris.slice(0, 2).join(', ')}${uris.length > 2 ? ', …' : ''}). Export it as one .glb file instead.`;
  }
  return null;
}

// ------------------------------------------------------------------ PLY

export type PlyType = 'int8' | 'uint8' | 'int16' | 'uint16' | 'int32' | 'uint32' | 'float32' | 'float64';
const PLY_TYPES: Readonly<Record<string, PlyType>> = {
  char: 'int8', int8: 'int8', uchar: 'uint8', uint8: 'uint8', short: 'int16', int16: 'int16', ushort: 'uint16', uint16: 'uint16',
  int: 'int32', int32: 'int32', uint: 'uint32', uint32: 'uint32', float: 'float32', float32: 'float32', double: 'float64', float64: 'float64',
};
const TYPE_SIZE: Readonly<Record<PlyType, number>> = { int8: 1, uint8: 1, int16: 2, uint16: 2, int32: 4, uint32: 4, float32: 4, float64: 8 };

export interface PlyProperty {
  readonly name: string;
  readonly type: PlyType;
  /** Set for list properties (`property list uchar int vertex_indices`): the type of the count. */
  readonly countType?: PlyType;
}
export interface PlyElement {
  readonly name: string;
  readonly count: number;
  readonly properties: readonly PlyProperty[];
}
export interface PlyHeader {
  readonly format: 'ascii' | 'binary_little_endian' | 'binary_big_endian';
  readonly elements: readonly PlyElement[];
  /** Bytes up to and including the `end_header` line. */
  readonly headerBytes: number;
}

/** Parse a PLY header, or return plain words saying why it is not one. */
export function parsePlyHeader(b: Uint8Array): PlyHeader | string {
  if (ascii(b, 0, 3) !== 'ply') return 'This is not a PLY file.';
  const head = ascii(b, 0, Math.min(b.length, 64 * 1024));
  const end = head.indexOf('end_header');
  if (end < 0) return 'The PLY header is incomplete.';
  const nl = head.indexOf('\n', end);
  const headerBytes = nl < 0 ? head.length : nl + 1;
  let format: PlyHeader['format'] | null = null;
  const elements: { name: string; count: number; properties: PlyProperty[] }[] = [];
  for (const raw of head.slice(0, end).split(/\r?\n/)) {
    const p = raw.trim().split(/\s+/);
    if (p[0] === 'format') {
      if (p[1] === 'ascii' || p[1] === 'binary_little_endian' || p[1] === 'binary_big_endian') format = p[1];
      else return 'This PLY file uses a format this site does not read.';
    } else if (p[0] === 'element') {
      const count = Number(p[2]);
      if (!p[1] || !Number.isInteger(count) || count < 0) return 'The PLY header has an unreadable element line.';
      elements.push({ name: p[1], count, properties: [] });
    } else if (p[0] === 'property') {
      const el = elements[elements.length - 1];
      if (!el) return 'The PLY header lists a property before any element.';
      if (p[1] === 'list') {
        const countType = PLY_TYPES[p[2] ?? ''];
        const type = PLY_TYPES[p[3] ?? ''];
        if (!countType || !type || !p[4]) return 'The PLY header has an unreadable property line.';
        el.properties.push({ name: p[4], type, countType });
      } else {
        const type = PLY_TYPES[p[1] ?? ''];
        if (!type || !p[2]) return 'The PLY header has an unreadable property line.';
        el.properties.push({ name: p[2], type });
      }
    }
  }
  if (!format) return 'The PLY header does not say its format.';
  return { format, elements, headerBytes };
}

const SPLAT_FIELDS = ['x', 'y', 'z', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'] as const;

/** Which object a PLY holds: Gaussian splats, a mesh (has faces) or a point cloud. */
export function classifyPly(h: PlyHeader): 'ply-splat' | 'ply-mesh' | 'ply-points' {
  const vertex = h.elements.find((e) => e.name === 'vertex');
  const names = new Set(vertex?.properties.map((p) => p.name));
  if (SPLAT_FIELDS.every((f) => names.has(f))) return 'ply-splat';
  if (h.elements.some((e) => e.name === 'face' && e.count > 0)) return 'ply-mesh';
  return 'ply-points';
}

// ------------------------------------------------------------------ sniff

export function sniffObject(b: Uint8Array, fileName: string): Sniffed {
  if (b.length === 0) return bad('The file is empty.');
  if (b.length > MAX_OBJECT_BYTES) return bad(`The file is ${Math.round(b.length / 1048576)} MB; the stage opens files up to ${MAX_OBJECT_BYTES / 1048576} MB.`);
  const ext = extOf(fileName);
  if (ascii(b, 0, 4) === 'glTF') {
    const doc = glbJson(b);
    if (!doc) return bad('This GLB file is damaged or incomplete.');
    const p = gltfProblem(doc, false);
    return p ? bad(p) : ok('glb');
  }
  if (ascii(b, 0, 3) === 'ply' && (b[3] === 10 || b[3] === 13)) {
    const h = parsePlyHeader(b);
    if (typeof h === 'string') return bad(h);
    const vertex = h.elements.find((e) => e.name === 'vertex');
    if (!vertex || vertex.count === 0) return bad('This PLY file has no points in it.');
    const kind = classifyPly(h);
    if (kind === 'ply-splat' && h.format !== 'binary_little_endian') return bad('This splat PLY is not in the usual binary layout. Save it as binary little-endian PLY.');
    return ok(kind);
  }
  if (ext === 'splat') {
    if (b.length % SPLAT_ROW !== 0) return bad('This .splat file is damaged (its size is not a whole number of splats).');
    return ok('splat');
  }
  // Binary STL: an 80-byte header, a triangle count, 50 bytes per triangle.
  if (b.length >= 84) {
    const n = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(80, true);
    if (84 + n * 50 === b.length && n > 0) return ok('stl');
  }
  const start = ascii(b, 0, 2048).replace(/^\uFEFF/, '').trimStart();
  if (start.startsWith('{')) {
    let doc: Record<string, unknown>;
    try {
      doc = JSON.parse(new TextDecoder().decode(b)) as Record<string, unknown>;
    } catch {
      return bad('This glTF file is not valid JSON.');
    }
    if (!doc || typeof doc !== 'object' || !('asset' in doc)) return bad(`This JSON file is not a glTF model. Use ${OBJECT_FORMATS_WORDS}.`);
    const p = gltfProblem(doc, true);
    return p ? bad(p) : ok('gltf');
  }
  if (/^solid\b/.test(start) && /facet\s+normal/.test(ascii(b, 0, 4096))) return ok('stl');
  if (ext === 'obj' || /^(#.*\n|\s*\n)*(o|g|v|mtllib|usemtl)\s/m.test(start.slice(0, 1024))) {
    if (/^v\s+-?[\d.]/m.test(ascii(b, 0, Math.min(b.length, 1 << 20)))) return ok('obj');
    return bad('This OBJ file has no vertices.');
  }
  return bad(`This file is not a 3D format the stage can open. Use ${OBJECT_FORMATS_WORDS}.`);
}

// ------------------------------------------------------------------ splats

/** Bytes per splat in the `.splat` layout. */
export const SPLAT_ROW = 32;
const SH_C0 = 0.28209479177387814;

export interface SplatBounds {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly count: number;
}

const clampByte = (v: number): number => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

function reader(dv: DataView, type: PlyType, little: boolean): (offset: number) => number {
  switch (type) {
    case 'int8': return (o) => dv.getInt8(o);
    case 'uint8': return (o) => dv.getUint8(o);
    case 'int16': return (o) => dv.getInt16(o, little);
    case 'uint16': return (o) => dv.getUint16(o, little);
    case 'int32': return (o) => dv.getInt32(o, little);
    case 'uint32': return (o) => dv.getUint32(o, little);
    case 'float32': return (o) => dv.getFloat32(o, little);
    case 'float64': return (o) => dv.getFloat64(o, little);
  }
}

/**
 * Convert a binary 3D Gaussian splat PLY into `.splat` rows. Colours come from the first spherical-harmonic band (f_dc_0..2), or from
 * red/green/blue when a tool wrote plain colours; opacity is a logit (sigmoid applied); scales are logs (exp applied). Throws an Error with
 * plain words when the file is not one.
 */
export function gaussianPlyToSplat(b: Uint8Array): { splat: Uint8Array; count: number; bounds: SplatBounds } {
  const h = parsePlyHeader(b);
  if (typeof h === 'string') throw new Error(h);
  if (h.format === 'ascii') throw new Error('This splat PLY is text, not binary. Save it as binary little-endian PLY.');
  const little = h.format === 'binary_little_endian';
  const vi = h.elements.findIndex((e) => e.name === 'vertex');
  const vertex = h.elements[vi];
  if (!vertex || classifyPly(h) !== 'ply-splat') throw new Error('This PLY file is not a Gaussian splat.');
  // Elements before the vertex block (rare) must have fixed-size rows to be skipped.
  let offset = h.headerBytes;
  for (const e of h.elements.slice(0, vi)) {
    if (e.properties.some((p) => p.countType)) throw new Error('This PLY file has a layout this site does not read.');
    offset += e.count * e.properties.reduce((n, p) => n + TYPE_SIZE[p.type], 0);
  }
  if (vertex.properties.some((p) => p.countType)) throw new Error('This PLY file has a layout this site does not read.');
  const stride = vertex.properties.reduce((n, p) => n + TYPE_SIZE[p.type], 0);
  const count = vertex.count;
  if (offset + stride * count > b.length) throw new Error('This splat PLY is shorter than its header says; it may be damaged or cut off.');
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const field = new Map<string, { at: number; read: (o: number) => number }>();
  let at = 0;
  for (const p of vertex.properties) {
    field.set(p.name, { at, read: reader(dv, p.type, little) });
    at += TYPE_SIZE[p.type];
  }
  const get = (name: string) => field.get(name);
  const f = (name: string) => get(name) as { at: number; read: (o: number) => number };
  const [px, py, pz, s0, s1, s2, r0, r1, r2, r3] = SPLAT_FIELDS.map(f) as { at: number; read: (o: number) => number }[];
  const dc = [get('f_dc_0'), get('f_dc_1'), get('f_dc_2')];
  const rgb = [get('red'), get('green'), get('blue')];
  const opacity = get('opacity');
  const out = new Uint8Array(count * SPLAT_ROW);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < count; i++) {
    const row = offset + i * stride;
    const o = i * SPLAT_ROW;
    ov.setFloat32(o, px!.read(row + px!.at), true);
    ov.setFloat32(o + 4, py!.read(row + py!.at), true);
    ov.setFloat32(o + 8, pz!.read(row + pz!.at), true);
    ov.setFloat32(o + 12, Math.exp(s0!.read(row + s0!.at)), true);
    ov.setFloat32(o + 16, Math.exp(s1!.read(row + s1!.at)), true);
    ov.setFloat32(o + 20, Math.exp(s2!.read(row + s2!.at)), true);
    for (let c = 0; c < 3; c++) {
      const d = dc[c];
      const plain = rgb[c];
      out[o + 24 + c] = d ? clampByte((0.5 + SH_C0 * d.read(row + d.at)) * 255) : plain ? clampByte(plain.read(row + plain.at)) : 200;
    }
    out[o + 27] = opacity ? clampByte((1 / (1 + Math.exp(-opacity.read(row + opacity.at)))) * 255) : 255;
    const q = [r0!.read(row + r0!.at), r1!.read(row + r1!.at), r2!.read(row + r2!.at), r3!.read(row + r3!.at)];
    const n = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!) || 1;
    for (let c = 0; c < 4; c++) out[o + 28 + c] = clampByte((q[c]! / n) * 128 + 128);
  }
  return { splat: out, count, bounds: splatBounds(out) };
}

/**
 * Bounds of a `.splat` buffer on each axis, from the 2nd to the 98th percentile of positions (a sample of at most 50 000 splats),
 * so a few stray splats far away do not shrink the object to a dot when it is sized.
 */
export function splatBounds(splat: Uint8Array): SplatBounds {
  const count = Math.floor(splat.length / SPLAT_ROW);
  if (count === 0) return { min: [0, 0, 0], max: [0, 0, 0], count: 0 };
  const dv = new DataView(splat.buffer, splat.byteOffset, count * SPLAT_ROW);
  const step = Math.max(1, Math.floor(count / 50_000));
  const axes: number[][] = [[], [], []];
  for (let i = 0; i < count; i += step) for (let a = 0; a < 3; a++) {
    const v = dv.getFloat32(i * SPLAT_ROW + a * 4, true);
    if (Number.isFinite(v)) axes[a]!.push(v);
  }
  const pick = (a: number[], q: number) => a[Math.min(a.length - 1, Math.max(0, Math.round(q * (a.length - 1))))] ?? 0;
  const lo: number[] = [];
  const hi: number[] = [];
  for (const a of axes) {
    a.sort((x, y) => x - y);
    const trim = a.length >= 50;
    lo.push(trim ? pick(a, 0.02) : (a[0] ?? 0));
    hi.push(trim ? pick(a, 0.98) : (a[a.length - 1] ?? 0));
  }
  return { min: lo as unknown as [number, number, number], max: hi as unknown as [number, number, number], count };
}

/** "12.3 MB", "640 KB". */
export function formatBytes(n: number): string {
  if (n >= 1048576) return `${(n / 1048576).toFixed(n >= 10 * 1048576 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}
