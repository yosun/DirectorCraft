import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mix, shade, type RGB } from '../render/color';
import { tokensKey } from '../render/tokens';
import type { Layer3d, Layer3dContext, LayerFactory } from './frame';
import { chunkBuildOrder, chunkCountX, chunkCountY, changedChunks, makeModel, TerrainField, withNeighbours, type GroundPalette } from './terrain3d-field';
import { chunkRect } from './terrain3d-field';
import { DETAIL_SIZE, paintDetail } from './terrain3d-detail';
import { buildApron, buildGroundChunk, buildWaterChunk, srgbToLinear } from './terrain3d-mesh';
import { scatterChunk, type Prop } from './terrain3d-props';

/** Milliseconds of chunk building allowed per frame (the first frames get more, so the ground is there when the game opens). */
const BUDGET_MS = 10;
const FIRST_BUDGET_MS = 90;

interface Uniform<T> {
  value: T;
}

// ------------------------------------------------------------------------------------------------------------- materials
/** Wind sway for instanced plants: the top of the mesh moves, the foot stays. `reach` is the mesh height that gets the full sway. */
function addSway(mat: THREE.Material, time: Uniform<number>, reach: number, amount: number, key: string): void {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = time;
    shader.vertexShader = `uniform float uTime;\n${shader.vertexShader}`.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      float swH = clamp(position.y / ${reach.toFixed(3)}, 0.0, 1.0);
      vec2 swP = vec2(0.0);
      #ifdef USE_INSTANCING
        swP = vec2(instanceMatrix[3].x, instanceMatrix[3].z);
      #endif
      float swPh = uTime * 1.5 + swP.x * 0.85 + swP.y * 0.63;
      transformed.x += sin(swPh) * ${amount.toFixed(4)} * swH * swH;
      transformed.z += cos(swPh * 0.83 + 1.3) * ${(amount * 0.6).toFixed(4)} * swH * swH;`,
    );
  };
  mat.customProgramCacheKey = () => key;
}

function makeWaterMaterial(time: Uniform<number>, foam: Uniform<THREE.Color>): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, transparent: true, depthWrite: false, roughness: 0.18, metalness: 0.05 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = time;
    shader.uniforms.uFoamCol = foam;
    shader.vertexShader = `attribute float aFoam;\nvarying float vFoam;\nvarying vec3 vWorld;\n${shader.vertexShader}`.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      vFoam = aFoam;
      vWorld = position;`,
    );
    shader.fragmentShader = `uniform float uTime;
uniform vec3 uFoamCol;
varying float vFoam;
varying vec3 vWorld;
vec2 rtsWaveGrad(vec2 p, float t) {
  vec2 g = vec2(0.0);
  g += vec2(0.8, 0.6) * cos(dot(p, vec2(0.8, 0.6)) * 3.1 + t * 0.9) * 0.45;
  g += vec2(-0.5, 0.85) * cos(dot(p, vec2(-0.5, 0.85)) * 4.7 - t * 1.15) * 0.3;
  g += vec2(0.95, -0.3) * cos(dot(p, vec2(0.95, -0.3)) * 7.3 + t * 1.6) * 0.18;
  return g;
}
${shader.fragmentShader}`
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec2 rtsG0 = rtsWaveGrad(vWorld.xz, uTime);
        float rtsGlint = smoothstep(0.55, 0.95, length(rtsG0) * 1.1) * 0.5;
        float rtsFoam = clamp(vFoam * (0.62 + 0.38 * sin(uTime * 1.3 + vWorld.x * 3.1 + vWorld.z * 2.3)), 0.0, 1.0);
        diffuseColor.rgb += rtsGlint * 0.07 * (1.0 - vFoam);
        diffuseColor.rgb = mix(diffuseColor.rgb, uFoamCol, rtsFoam * 0.85);
        diffuseColor.a = max(diffuseColor.a, rtsFoam * 0.8);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        vec2 rtsG = rtsWaveGrad(vWorld.xz, uTime);
        normal = normalize(normal + (viewMatrix * vec4(rtsG.x * 0.1, 0.0, rtsG.y * 0.1, 0.0)).xyz);`,
      );
  };
  mat.customProgramCacheKey = () => 'rts3d-water';
  return mat;
}

/** The tileable ground detail texture (see terrain3d-detail.ts) and the mean of each channel, so the shader can centre it. */
function makeDetailTexture(): { tex: THREE.DataTexture; mean: THREE.Vector4 } {
  const data = paintDetail();
  const mean = [0, 0, 0, 0];
  for (let i = 0; i < data.length; i++) mean[i & 3] = (mean[i & 3] as number) + (data[i] as number);
  const n = DETAIL_SIZE * DETAIL_SIZE * 255;
  const tex = new THREE.DataTexture(data, DETAIL_SIZE, DETAIL_SIZE, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return { tex, mean: new THREE.Vector4((mean[0] as number) / n, (mean[1] as number) / n, (mean[2] as number) / n, (mean[3] as number) / n) };
}

/** Soft round alpha for contact shadows. */
function makeBlobTexture(): THREE.DataTexture {
  const size = 32;
  const data = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const r = Math.hypot((i + 0.5) / size - 0.5, (j + 0.5) / size - 0.5) * 2;
      const t = Math.max(0, Math.min(1, 1 - r));
      const a = Math.round(255 * t * t * (3 - 2 * t));
      data.set([a, a, a, 255], (j * size + i) * 4);
    }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** Ground material: vertex colours (relief, occlusion, large patches) with the fine detail texture painted over, by the look weights. */
function makeGroundMaterial(detail: { tex: THREE.DataTexture; mean: THREE.Vector4 }, panel: Uniform<number>): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uDetail = { value: detail.tex };
    shader.uniforms.uMean = { value: detail.mean };
    shader.uniforms.uPanel = panel;
    shader.vertexShader = `attribute vec4 aDetail;\nvarying vec4 vDetail;\nvarying vec2 vDP;\n${shader.vertexShader}`.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      vDetail = aDetail;
      vDP = position.xz;`,
    );
    shader.fragmentShader = `uniform sampler2D uDetail;
uniform vec4 uMean;
uniform float uPanel;
varying vec4 vDetail;
varying vec2 vDP;
${shader.fragmentShader}`.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      {
        vec2 dp = vDP;
        vec4 t1 = texture2D(uDetail, dp * 0.125);
        vec2 dq = vec2(dp.x * 0.8 - dp.y * 0.6, dp.x * 0.6 + dp.y * 0.8) * 0.0463 + vec2(0.37, 0.11);
        vec4 t2 = texture2D(uDetail, dq);
        vec4 tm = (t1 + t2) * 0.5;
        float grassV = (tm.r - uMean.r);
        float grainV = (tm.g - uMean.g);
        float crack = max(t1.b, t2.b * 0.8);
        float rip = (t1.a - uMean.a);
        float panelV = 0.0;
        if (uPanel > 0.5) {
          vec2 pp = dp * 0.5;
          vec2 cell = floor(pp);
          vec2 fr = fract(pp);
          float aa = fwidth(pp.x) + fwidth(pp.y);
          float edge = min(min(fr.x, 1.0 - fr.x), min(fr.y, 1.0 - fr.y));
          float seam = 1.0 - smoothstep(0.006, 0.022 + aa, edge);
          float ph = fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453);
          panelV = -seam * 0.2 + (ph - 0.5) * 0.07 + grainV * 0.5;
        }
        float lum = 0.0;
        lum += vDetail.x * (uPanel > 0.5 ? panelV : grassV * 1.05);
        lum += vDetail.y * grainV * 0.9;
        lum += vDetail.z * (grainV * 0.45 - crack * 0.5);
        lum += vDetail.w * (rip * 0.32 + grainV * 0.35);
        diffuseColor.rgb *= max(0.0, 1.0 + lum);
        diffuseColor.rgb += vec3(0.04, 0.06, 0.0) * max(0.0, tm.r - 0.62) * vDetail.x * (1.0 - uPanel);
      }`,
    );
  };
  mat.customProgramCacheKey = () => 'rts3d-ground';
  return mat;
}

// ---------------------------------------------------------------------------------------------------------------- prop meshes
function paint(geo: THREE.BufferGeometry, colourAtY: (y: number) => RGB): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const c = colourAtY(pos.getY(i));
    col[i * 3] = srgbToLinear(c[0]);
    col[i * 3 + 1] = srgbToLinear(c[1]);
    col[i * 3 + 2] = srgbToLinear(c[2]);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

const flat = (g: THREE.BufferGeometry): THREE.BufferGeometry => (g.index ? g.toNonIndexed() : g);

function plain(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  // merging needs the same attribute set on every part
  geo.deleteAttribute('uv');
  return geo;
}

interface PropGeometries {
  readonly tree: THREE.BufferGeometry;
  readonly tuft: THREE.BufferGeometry;
  readonly rock: THREE.BufferGeometry;
  readonly flower: THREE.BufferGeometry;
}

function makePropGeometries(pal: GroundPalette, openColour: RGB): PropGeometries {
  const trunk = plain(new THREE.CylinderGeometry(0.03, 0.05, 0.24, 5, 1).translate(0, 0.12, 0));
  paint(trunk, () => pal.trunk);
  const tiers: Array<readonly [number, number, number]> = [[0.31, 0.44, 0.14], [0.24, 0.4, 0.34], [0.16, 0.36, 0.56]];
  const parts: THREE.BufferGeometry[] = [trunk];
  tiers.forEach(([r, h, base], k) => {
    const cone = plain(new THREE.ConeGeometry(r, h, 7, 1, true).translate(0, base + h / 2, 0));
    const dark = k === 0 ? pal.leafDark : mix(pal.leafDark, pal.leaf, 0.35 * k);
    const light = mix(pal.leaf, pal.leafLight, 0.3 + 0.35 * k);
    paint(cone, (y) => mix(dark, light, Math.max(0, Math.min(1, (y - base) / h))));
    parts.push(cone);
  });
  const tree = mergeGeometries(parts.map(flat), false) as THREE.BufferGeometry;
  parts.forEach((g) => g.dispose());

  // grass tuft: three thin blades fanned out, leaning a little
  const blades: number[] = [];
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + 0.4;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const w = 0.032;
    const h = 0.1 + 0.03 * k;
    const lean = 0.05;
    const pts: Array<[number, number, number]> = [[-w, 0, 0], [w, 0, 0], [0, h, lean]];
    const at = (q: [number, number, number]): [number, number, number] => [q[0] * ca + q[2] * sa, q[1], -q[0] * sa + q[2] * ca];
    // both windings, so a blade is lit from either side (a double-sided material would flip the normal and leave its back black)
    for (const q of pts) blades.push(...at(q));
    for (const q of [pts[1], pts[0], pts[2]] as Array<[number, number, number]>) blades.push(...at(q));
  }
  const tuftGeo = new THREE.BufferGeometry();
  tuftGeo.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(blades), 3));
  const up = new Float32Array(blades.length);
  for (let i = 1; i < up.length; i += 3) up[i] = 1;
  tuftGeo.setAttribute('normal', new THREE.BufferAttribute(up, 3));
  const tuftBase = shade(openColour, -0.1);
  const tuftTip = shade(mix(openColour, pal.leafLight, pal.grassy ? 0.5 : 0.05), 0.22);
  paint(tuftGeo, (y) => mix(tuftBase, tuftTip, Math.min(1, y / 0.12)));

  const rock = new THREE.IcosahedronGeometry(1, 0);
  rock.deleteAttribute('uv');
  rock.scale(1.15, 0.7, 0.95).translate(0, 0.28, 0);
  paint(rock, (y) => mix(shade(pal.stone, -0.18), shade(pal.stone, 0.08), Math.max(0, Math.min(1, (y + 0.4) / 1.4))));

  const stem = plain(new THREE.CylinderGeometry(0.006, 0.008, 0.1, 3, 1).translate(0, 0.05, 0));
  paint(stem, () => pal.leaf);
  const bud = plain(new THREE.IcosahedronGeometry(0.03, 0).translate(0, 0.11, 0));
  paint(bud, () => pal.flower);
  const flower = mergeGeometries([flat(stem), flat(bud)], false) as THREE.BufferGeometry;
  stem.dispose();
  bud.dispose();
  return { tree, tuft: tuftGeo, rock, flower };
}

/** Writes the instance matrices and per-instance colour multipliers of a prop list into a new InstancedMesh. */
function instanced(geo: THREE.BufferGeometry, mat: THREE.Material, props: readonly Prop[], tintFn: (tint: number, out: number[]) => void): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geo, mat, props.length);
  const m = mesh.instanceMatrix.array as Float32Array;
  const colours = new Float32Array(props.length * 3);
  const t = [1, 1, 1];
  for (let i = 0; i < props.length; i++) {
    const p = props[i] as Prop;
    const c = Math.cos(p.rot) * p.scale;
    const s = Math.sin(p.rot) * p.scale;
    const o = i * 16;
    m[o] = c; m[o + 1] = 0; m[o + 2] = -s; m[o + 3] = 0;
    m[o + 4] = 0; m[o + 5] = p.scale; m[o + 6] = 0; m[o + 7] = 0;
    m[o + 8] = s; m[o + 9] = 0; m[o + 10] = c; m[o + 11] = 0;
    m[o + 12] = p.x; m[o + 13] = p.y; m[o + 14] = p.z; m[o + 15] = 1;
    tintFn(p.tint, t);
    colours[i * 3] = t[0] as number;
    colours[i * 3 + 1] = t[1] as number;
    colours[i * 3 + 2] = t[2] as number;
  }
  mesh.instanceColor = new THREE.InstancedBufferAttribute(colours, 3);
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

// ------------------------------------------------------------------------------------------------------------------ layer
interface ChunkObjects {
  readonly group: THREE.Group;
  readonly geometries: THREE.BufferGeometry[];
  readonly instances: THREE.InstancedMesh[];
}

interface World {
  readonly field: TerrainField;
  readonly tilesRef: unknown;
  readonly rulesetRef: unknown;
  readonly checksums: Int32Array;
  readonly chunks: Map<number, ChunkObjects>;
  readonly dirty: Set<number>;
  tkey: string;
  tick: number;
  apron: ChunkObjects | null;
  apronDirty: boolean;
}

export const createTerrainLayer: LayerFactory = (ctx: Layer3dContext): Layer3d => {
  const root = new THREE.Group();
  root.name = 'terrain3d';
  ctx.scene.add(root);

  const time: Uniform<number> = { value: 0 };
  const foamColour: Uniform<THREE.Color> = { value: new THREE.Color() };
  const detail = makeDetailTexture();
  const panel: Uniform<number> = { value: 0 };
  const groundMat = makeGroundMaterial(detail, panel);
  const blobTex = makeBlobTexture();
  const blobMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0), transparent: true, opacity: 0.55, alphaMap: blobTex, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const waterMat = makeWaterMaterial(time, foamColour);
  const treeMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  addSway(treeMat, time, 1.0, 0.045, 'rts3d-tree');
  const tuftMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  addSway(tuftMat, time, 0.16, 0.05, 'rts3d-tuft');
  const rockMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const flowerMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  addSway(flowerMat, time, 0.14, 0.03, 'rts3d-flower');
  const blobGeo = new THREE.CircleGeometry(1, 14).rotateX(-Math.PI / 2);
  let props: PropGeometries | null = null;
  const retired: THREE.BufferGeometry[] = [];
  let world: World | null = null;
  let heightChanged = false;

  const disposeChunk = (c: ChunkObjects): void => {
    root.remove(c.group);
    for (const g of c.geometries) g.dispose();
    for (const i of c.instances) i.dispose();
  };

  const install = (w: World): void => ctx.height.install((x, y) => w.field.standAt(x, y));

  const open = (): void => {
    if (world) {
      if (world.apron) disposeChunk(world.apron);
      for (const c of world.chunks.values()) disposeChunk(c);
      world.chunks.clear();
    }
    world = null;
  };

  /** Builds the field for the current tiles and installs the ground sampler. No GL objects are made here. */
  const init = (): World => {
    const s = ctx.engine.state();
    const tk = ctx.tokens();
    const model = makeModel(ctx.engine.ruleset, tk, s.tiles, s.map?.starts ?? []);
    const field = new TerrainField(model);
    const nx = chunkCountX(model.w);
    const ny = chunkCountY(model.h);
    const checksums = new Int32Array(nx * ny);
    changedChunks(checksums, s.tiles);
    const w: World = { field, tilesRef: s.tiles, rulesetRef: ctx.engine.ruleset, checksums, chunks: new Map(), dirty: new Set(Array.from({ length: nx * ny }, (_, i) => i)), tkey: tokensKey(tk), tick: s.tick, apron: null, apronDirty: true };
    install(w);
    return w;
  };

  const resetProps = (): void => {
    if (props) retired.push(props.tree, props.tuft, props.rock, props.flower);
    props = null;
  };

  const refreshProps = (w: World): void => {
    resetProps();
    const openIdx = w.field.model.look.findIndex((l) => l === 'open');
    const openColour = (openIdx >= 0 ? w.field.model.colour[openIdx] : w.field.model.colour[0]) as RGB;
    props = makePropGeometries(w.field.model.pal, openColour);
    const f = w.field.model.pal.foam;
    panel.value = w.field.model.pal.grassy ? 0 : 1;
    const sh = shade(w.field.model.pal.edge, -0.7);
    blobMat.color.setRGB(srgbToLinear(sh[0]), srgbToLinear(sh[1]), srgbToLinear(sh[2]), THREE.LinearSRGBColorSpace);
    foamColour.value.setRGB(srgbToLinear(f[0]), srgbToLinear(f[1]), srgbToLinear(f[2]), THREE.LinearSRGBColorSpace);
  };

  const tint = (v: number, out: number[]): void => {
    const f = 0.8 + 0.4 * v;
    out[0] = f * (1 + 0.1 * (v - 0.5));
    out[1] = f;
    out[2] = f * (1 - 0.12 * (v - 0.5));
  };
  const flowerTint = (v: number, out: number[]): void => {
    // a few colours from one palette entry: warm, pale, and a pinker one
    if (v < 0.45) { out[0] = 1; out[1] = 1; out[2] = 1; }
    else if (v < 0.8) { out[0] = 1.1; out[1] = 1.1; out[2] = 2.6; }
    else { out[0] = 1.1; out[1] = 0.55; out[2] = 1.6; }
  };

  const buildApronMesh = (w: World): void => {
    if (w.apron) disposeChunk(w.apron);
    const pal = w.field.model.pal;
    const a = buildApron(w.field, pal.shallow, pal.deep);
    const group = new THREE.Group();
    const geometries: THREE.BufferGeometry[] = [];
    const make = (b: { positions: Float32Array; normals: Float32Array; colours: Float32Array; indices: Uint16Array | Uint32Array }, mat: THREE.Material, rgba: boolean, foam?: Float32Array, detailBuf?: Float32Array): THREE.Mesh => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(b.positions, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(b.normals, 3));
      g.setAttribute('color', new THREE.BufferAttribute(b.colours, rgba ? 4 : 3));
      if (foam) g.setAttribute('aFoam', new THREE.BufferAttribute(foam, 1));
      if (detailBuf) g.setAttribute('aDetail', new THREE.BufferAttribute(detailBuf, 4));
      g.setIndex(new THREE.BufferAttribute(b.indices, 1));
      g.computeBoundingSphere();
      geometries.push(g);
      return new THREE.Mesh(g, mat);
    };
    const ground = make(a.ground, groundMat, false, undefined, a.ground.detail);
    ground.receiveShadow = true;
    ground.name = 'terrain-apron';
    group.add(ground);
    if (a.water) {
      const water = make(a.water, waterMat, true, a.water.foam);
      water.renderOrder = -5;
      water.name = 'terrain-apron-water';
      group.add(water);
    }
    root.add(group);
    w.apron = { group, geometries, instances: [] };
    w.apronDirty = false;
  };

  const buildChunk = (w: World, ci: number): void => {
    const old = w.chunks.get(ci);
    if (old) disposeChunk(old);
    if (!props) refreshProps(w);
    const p = props as PropGeometries;
    const group = new THREE.Group();
    const geometries: THREE.BufferGeometry[] = [];
    const instances: THREE.InstancedMesh[] = [];

    const gb = buildGroundChunk(w.field, ci);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(gb.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(gb.normals, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(gb.colours, 3));
    geo.setAttribute('aDetail', new THREE.BufferAttribute(gb.detail, 4));
    geo.setIndex(new THREE.BufferAttribute(gb.indices, 1));
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    const ground = new THREE.Mesh(geo, groundMat);
    ground.receiveShadow = true;
    ground.castShadow = true;
    ground.name = 'terrain-ground';
    group.add(ground);
    geometries.push(geo);

    const pal = w.field.model.pal;
    const wb = buildWaterChunk(w.field, ci, pal.shallow, pal.deep);
    if (wb) {
      const wg = new THREE.BufferGeometry();
      wg.setAttribute('position', new THREE.BufferAttribute(wb.positions, 3));
      wg.setAttribute('normal', new THREE.BufferAttribute(wb.normals, 3));
      wg.setAttribute('color', new THREE.BufferAttribute(wb.colours, 4));
      wg.setAttribute('aFoam', new THREE.BufferAttribute(wb.foam, 1));
      wg.setIndex(new THREE.BufferAttribute(wb.indices, 1));
      wg.computeBoundingSphere();
      wg.computeBoundingBox();
      const water = new THREE.Mesh(wg, waterMat);
      water.renderOrder = -5;
      water.name = 'terrain-water';
      group.add(water);
      geometries.push(wg);
    }

    const sc = scatterChunk(w.field, ci);
    const add = (list: readonly Prop[], geoP: THREE.BufferGeometry, mat: THREE.Material, fn: (t: number, o: number[]) => void, name: string, cast: boolean, receive: boolean): void => {
      if (list.length === 0) return;
      const mesh = instanced(geoP, mat, list, fn);
      mesh.name = name;
      mesh.castShadow = cast;
      mesh.receiveShadow = receive;
      group.add(mesh);
      instances.push(mesh);
    };
    add(sc.trees, p.tree, treeMat, tint, 'terrain-trees', true, true);
    add(sc.tufts, p.tuft, tuftMat, tint, 'terrain-tufts', false, false);
    add(sc.rocks, p.rock, rockMat, tint, 'terrain-rocks', true, true);
    add(sc.flowers, p.flower, flowerMat, flowerTint, 'terrain-flowers', false, false);
    if (sc.blobs.length > 0) {
      const blobs = instanced(blobGeo, blobMat, sc.blobs.map((b) => ({ ...b, y: b.y + 0.02 })), (_t, o) => { o[0] = 1; o[1] = 1; o[2] = 1; });
      blobs.name = 'terrain-contact-shadows';
      blobs.renderOrder = -4;
      group.add(blobs);
      instances.push(blobs);
    }

    root.add(group);
    w.chunks.set(ci, { group, geometries, instances });
  };

  // The ground sampler must exist as soon as possible: the entity and overlay layers stand on it.
  try {
    world = init();
  } catch {
    world = null;
  }

  return {
    update(frame) {
      const s = ctx.engine.state();
      const tk = ctx.tokens();
      const tkey = tokensKey(tk);
      if (!world || world.tilesRef !== s.tiles || world.rulesetRef !== ctx.engine.ruleset || world.field.model.w !== s.tiles.w || world.field.model.h !== s.tiles.h) {
        open();
        resetProps();
        world = init();
      } else if (tkey !== world.tkey) {
        // new theme: heights stay, colours and prop colours change, so every chunk is rebuilt (nearest first)
        const model = makeModel(ctx.engine.ruleset, tk, s.tiles, s.map?.starts ?? []);
        world.field.model = model;
        world.field.recompute(0, 0, world.field.vw - 1, world.field.vh - 1);
        world.tkey = tkey;
        world.apronDirty = true;
        resetProps();
        for (let i = 0; i < world.checksums.length; i++) world.dirty.add(i);
      } else if (frame.tick !== world.tick) {
        world.tick = frame.tick;
        const changed = changedChunks(world.checksums, s.tiles);
        if (changed.length > 0) {
          const m = world.field.model;
          heightChanged = false;
          for (const ci of changed) {
            const r = chunkRect(m.w, m.h, ci);
            if (world.field.recomputeTiles(r.tx0, r.ty0, r.tx1, r.ty1)) heightChanged = true;
          }
          for (const ci of withNeighbours(changed, m.w, m.h)) world.dirty.add(ci);
          if (heightChanged) install(world);
          world.apronDirty = true;
        }
      }

      const w = world;
      if (w.dirty.size > 0) {
        const t0 = performance.now();
        const budget = w.chunks.size === 0 ? FIRST_BUDGET_MS : BUDGET_MS;
        const order = chunkBuildOrder(w.dirty, w.field.model.w, w.field.model.h, frame.camera.x, frame.camera.y);
        for (const ci of order) {
          buildChunk(w, ci);
          w.dirty.delete(ci);
          if (performance.now() - t0 > budget) break;
        }
        if (w.dirty.size === 0 && retired.length > 0) {
          for (const g of retired) g.dispose();
          retired.length = 0;
        }
      }
      if (w.dirty.size === 0 && w.apronDirty) buildApronMesh(w);
      // Reduced motion: the clock stays at 0, so water, sway and foam stand still.
      time.value = ctx.reduced() ? 0 : (frame.now / 1000) % 10000;
    },
    dispose() {
      open();
      ctx.scene.remove(root);
      for (const m of [groundMat, waterMat, treeMat, tuftMat, rockMat, flowerMat, blobMat]) m.dispose();
      detail.tex.dispose();
      blobTex.dispose();
      blobGeo.dispose();
      if (props) {
        props.tree.dispose();
        props.tuft.dispose();
        props.rock.dispose();
        props.flower.dispose();
      }
      for (const g of retired) g.dispose();
      retired.length = 0;
    },
  };
};
