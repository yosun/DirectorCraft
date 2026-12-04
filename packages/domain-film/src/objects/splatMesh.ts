/**
 * A Gaussian splat renderer for three's WebGLRenderer (three's own `GaussianSplat` needs the WebGPU renderer; drei's `Splat` uses
 * integer textures that crashed software-rendered Chromium). Each splat is a screen-aligned quad shaped by its projected 2D covariance
 * (EWA splatting, as in the original 3DGS viewer), drawn back to front with premultiplied alpha. Data sits in float textures; only the
 * per-instance draw order changes when the camera turns, so a re-sort uploads one float per splat.
 *
 * Input is the 32-byte `.splat` layout (see `gaussianPlyToSplat` in @directorcraft/shared).
 */
import {
  CustomBlending,
  DataTexture,
  FloatType,
  GLSL3,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Matrix4,
  Mesh,
  NearestFilter,
  OneFactor,
  OneMinusSrcAlphaFactor,
  RGBAFormat,
  ShaderMaterial,
  UnsignedByteType,
  Vector2,
  Vector4,
  BufferAttribute,
  type Camera,
  type WebGLRenderer,
} from 'three';

const ROW = 32;

/** Unpacked splats: centre, the six unique entries of the 3D covariance, and RGBA (0-255). Pure. */
export interface SplatData {
  readonly count: number;
  readonly centers: Float32Array; // 3 per splat
  readonly covariances: Float32Array; // 6 per splat: xx, xy, xz, yy, yz, zz
  readonly colors: Uint8Array; // 4 per splat
}

export function unpackSplats(buf: Uint8Array): SplatData {
  const count = Math.floor(buf.length / ROW);
  const dv = new DataView(buf.buffer, buf.byteOffset, count * ROW);
  const centers = new Float32Array(count * 3);
  const covariances = new Float32Array(count * 6);
  const colors = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    const o = i * ROW;
    centers[i * 3] = dv.getFloat32(o, true);
    centers[i * 3 + 1] = dv.getFloat32(o + 4, true);
    centers[i * 3 + 2] = dv.getFloat32(o + 8, true);
    const sx = dv.getFloat32(o + 12, true);
    const sy = dv.getFloat32(o + 16, true);
    const sz = dv.getFloat32(o + 20, true);
    colors.set(buf.subarray(o + 24, o + 28), i * 4);
    let w = (buf[o + 28]! - 128) / 128;
    let x = (buf[o + 29]! - 128) / 128;
    let y = (buf[o + 30]! - 128) / 128;
    let z = (buf[o + 31]! - 128) / 128;
    const n = Math.hypot(w, x, y, z) || 1;
    w /= n;
    x /= n;
    y /= n;
    z /= n;
    // Rotation matrix of the quaternion (w, x, y, z), times the scale: M = R * S. Covariance = M * M^T.
    const r00 = 1 - 2 * (y * y + z * z), r01 = 2 * (x * y - w * z), r02 = 2 * (x * z + w * y);
    const r10 = 2 * (x * y + w * z), r11 = 1 - 2 * (x * x + z * z), r12 = 2 * (y * z - w * x);
    const r20 = 2 * (x * z - w * y), r21 = 2 * (y * z + w * x), r22 = 1 - 2 * (x * x + y * y);
    const m00 = r00 * sx, m01 = r01 * sy, m02 = r02 * sz;
    const m10 = r10 * sx, m11 = r11 * sy, m12 = r12 * sz;
    const m20 = r20 * sx, m21 = r21 * sy, m22 = r22 * sz;
    const c = i * 6;
    covariances[c] = m00 * m00 + m01 * m01 + m02 * m02;
    covariances[c + 1] = m00 * m10 + m01 * m11 + m02 * m12;
    covariances[c + 2] = m00 * m20 + m01 * m21 + m02 * m22;
    covariances[c + 3] = m10 * m10 + m11 * m11 + m12 * m12;
    covariances[c + 4] = m10 * m20 + m11 * m21 + m12 * m22;
    covariances[c + 5] = m20 * m20 + m21 * m21 + m22 * m22;
  }
  return { count, centers, covariances, colors };
}

/**
 * Draw order, farthest first, for a model-view matrix (column-major `elements`). Counting sort on a 16-bit depth key. Pure; writes `out`.
 */
export function sortBackToFront(centers: Float32Array, mv: ArrayLike<number>, out: Float32Array, scratch?: { keys: Uint16Array; counts: Uint32Array; depth: Float32Array }): void {
  const n = out.length;
  const depth = scratch?.depth ?? new Float32Array(n);
  const keys = scratch?.keys ?? new Uint16Array(n);
  const counts = scratch?.counts ?? new Uint32Array(65536);
  const a = mv[2]!, b = mv[6]!, c = mv[10]!, d = mv[14]!;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < n; i++) {
    const z = a * centers[i * 3]! + b * centers[i * 3 + 1]! + c * centers[i * 3 + 2]! + d;
    depth[i] = z;
    if (z < lo) lo = z;
    if (z > hi) hi = z;
  }
  const k = hi > lo ? 65535 / (hi - lo) : 0;
  counts.fill(0);
  // Camera looks down -z: the most negative z is farthest and is drawn first.
  for (let i = 0; i < n; i++) {
    const key = Math.min(65535, Math.max(0, Math.floor((depth[i]! - lo) * k)));
    keys[i] = key;
    counts[key]!++;
  }
  let sum = 0;
  for (let i = 0; i < 65536; i++) {
    const t = counts[i]!;
    counts[i] = sum;
    sum += t;
  }
  for (let i = 0; i < n; i++) out[counts[keys[i]!]!++] = i;
}

const VERT = /* glsl */ `
precision highp float;
precision highp int;
uniform highp sampler2D tCenter;
uniform highp sampler2D tCovA;
uniform highp sampler2D tCovB;
uniform highp sampler2D tColor;
uniform int texWidth;
uniform vec2 viewport;
uniform vec2 focal;
in float splatIndex;
out vec4 vColor;
out vec2 vPos;
void main() {
  int i = int(splatIndex + 0.5);
  ivec2 uv = ivec2(i % texWidth, i / texWidth);
  vec3 center = texelFetch(tCenter, uv, 0).xyz;
  vec4 ca = texelFetch(tCovA, uv, 0);
  vec4 cb = texelFetch(tCovB, uv, 0);
  vec4 cam = modelViewMatrix * vec4(center, 1.0);
  vec4 clip = projectionMatrix * cam;
  float bound = 1.2 * clip.w;
  float d = -cam.z;
  if (d <= 0.01 || clip.x < -bound || clip.x > bound || clip.y < -bound || clip.y > bound) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  mat3 V = mat3(ca.x, ca.y, ca.z, ca.y, ca.w, cb.x, ca.z, cb.x, cb.y);
  mat3 J = mat3(focal.x / d, 0.0, 0.0, 0.0, focal.y / d, 0.0, focal.x * cam.x / (d * d), focal.y * cam.y / (d * d), 0.0);
  mat3 T = J * mat3(modelViewMatrix);
  mat3 cov = T * V * transpose(T);
  float a = cov[0][0] + 0.3;
  float b = cov[0][1];
  float c = cov[1][1] + 0.3;
  float mid = 0.5 * (a + c);
  float rad = length(vec2(0.5 * (a - c), b));
  float l1 = mid + rad;
  float l2 = mid - rad;
  if (l2 <= 0.0) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  vec2 dir = vec2(b, l1 - a);
  float dl = length(dir);
  dir = dl > 1e-12 ? dir / dl : vec2(1.0, 0.0);
  vec2 major = min(sqrt(l1), 1024.0) * dir;
  vec2 minor = min(sqrt(l2), 1024.0) * vec2(-dir.y, dir.x);
  vPos = position.xy;
  vColor = texelFetch(tColor, uv, 0);
  vec2 px = position.x * major + position.y * minor;
  gl_Position = vec4(clip.xy / clip.w + px * 2.0 / viewport, clip.z / clip.w, 1.0);
}
`;

const FRAG = /* glsl */ `
precision highp float;
in vec4 vColor;
in vec2 vPos;
layout(location = 0) out highp vec4 splatColor;
void main() {
  float r2 = dot(vPos, vPos);
  if (r2 > 9.0) discard;
  float alpha = vColor.a * exp(-0.5 * r2);
  if (alpha < 0.004) discard;
  splatColor = vec4(vColor.rgb * alpha, alpha);
}
`;

function texture(data: Float32Array | Uint8Array, w: number, h: number): DataTexture {
  const t = new DataTexture(data, w, h, RGBAFormat, data instanceof Float32Array ? FloatType : UnsignedByteType);
  t.minFilter = NearestFilter;
  t.magFilter = NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

/** GPU-ready textures of one splat file, shared by every mesh (and every canvas) that draws it. */
export interface SplatTextures {
  readonly count: number;
  readonly width: number;
  readonly centers: Float32Array;
  readonly center: DataTexture;
  readonly covA: DataTexture;
  readonly covB: DataTexture;
  readonly color: DataTexture;
}

export function splatTextures(d: SplatData): SplatTextures {
  const width = Math.max(1, Math.min(d.count, 2048));
  const height = Math.max(1, Math.ceil(d.count / width));
  const cells = width * height;
  const c = new Float32Array(cells * 4);
  const a = new Float32Array(cells * 4);
  const b = new Float32Array(cells * 4);
  const col = new Uint8Array(cells * 4);
  for (let i = 0; i < d.count; i++) {
    c[i * 4] = d.centers[i * 3]!;
    c[i * 4 + 1] = d.centers[i * 3 + 1]!;
    c[i * 4 + 2] = d.centers[i * 3 + 2]!;
    a[i * 4] = d.covariances[i * 6]!;
    a[i * 4 + 1] = d.covariances[i * 6 + 1]!;
    a[i * 4 + 2] = d.covariances[i * 6 + 2]!;
    a[i * 4 + 3] = d.covariances[i * 6 + 3]!;
    b[i * 4] = d.covariances[i * 6 + 4]!;
    b[i * 4 + 1] = d.covariances[i * 6 + 5]!;
  }
  col.set(d.colors);
  return { count: d.count, width, centers: d.centers, center: texture(c, width, height), covA: texture(a, width, height), covB: texture(b, width, height), color: texture(col, width, height) };
}

const _mv = new Matrix4();
const _vp = new Vector4();

/** One drawable splat object. Re-sorts itself before a render when the view has turned or moved enough. */
export class SplatMesh extends Mesh<InstancedBufferGeometry, ShaderMaterial> {
  private readonly order: Float32Array;
  private readonly orderAttr: InstancedBufferAttribute;
  private readonly lastView = new Float32Array(4).fill(NaN);
  private readonly scratch: { keys: Uint16Array; counts: Uint32Array; depth: Float32Array };
  private readonly src: SplatTextures;

  constructor(t: SplatTextures) {
    const geo = new InstancedBufferGeometry();
    geo.setAttribute('position', new BufferAttribute(new Float32Array([-3, -3, 0, 3, -3, 0, 3, 3, 0, -3, 3, 0]), 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    const order = new Float32Array(t.count);
    for (let i = 0; i < t.count; i++) order[i] = i;
    const orderAttr = new InstancedBufferAttribute(order, 1);
    orderAttr.setUsage(35048); // DYNAMIC_DRAW
    geo.setAttribute('splatIndex', orderAttr);
    geo.instanceCount = t.count;
    const mat = new ShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        tCenter: { value: t.center },
        tCovA: { value: t.covA },
        tCovB: { value: t.covB },
        tColor: { value: t.color },
        texWidth: { value: t.width },
        viewport: { value: new Vector2(1, 1) },
        focal: { value: new Vector2(1, 1) },
      },
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
      blendSrcAlpha: OneFactor,
      blendDstAlpha: OneMinusSrcAlphaFactor,
    });
    super(geo, mat);
    this.frustumCulled = false;
    this.order = order;
    this.orderAttr = orderAttr;
    this.src = t;
    this.scratch = { keys: new Uint16Array(t.count), counts: new Uint32Array(65536), depth: new Float32Array(t.count) };
    this.onBeforeRender = (renderer: WebGLRenderer, _scene, camera: Camera) => this.prepare(renderer, camera);
  }

  private prepare(renderer: WebGLRenderer, camera: Camera): void {
    renderer.getCurrentViewport(_vp);
    const u = this.material.uniforms as { viewport: { value: Vector2 }; focal: { value: Vector2 } };
    u.viewport.value.set(_vp.z, _vp.w);
    const p = camera.projectionMatrix.elements;
    u.focal.value.set((p[0]! * _vp.z) / 2, (p[5]! * _vp.w) / 2);
    _mv.multiplyMatrices(camera.matrixWorldInverse, this.matrixWorld);
    const e = _mv.elements;
    const lv = this.lastView;
    const len = Math.hypot(e[2]!, e[6]!, e[10]!) || 1;
    const turned = !(Math.abs(e[2]! / len - lv[0]!) < 0.002 && Math.abs(e[6]! / len - lv[1]!) < 0.002 && Math.abs(e[10]! / len - lv[2]!) < 0.002 && Math.abs(e[14]! - lv[3]!) < 0.05);
    if (!turned) return;
    lv[0] = e[2]! / len;
    lv[1] = e[6]! / len;
    lv[2] = e[10]! / len;
    lv[3] = e[14]!;
    sortBackToFront(this.src.centers, e, this.order, this.scratch);
    this.orderAttr.needsUpdate = true;
  }

  override dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
