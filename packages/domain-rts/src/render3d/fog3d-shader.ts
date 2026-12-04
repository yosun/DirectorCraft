import * as THREE from 'three';

/**
 * The fog sheet: a mesh draped on the height field, textured with the painted fog (`FogPainter`). Several copies of it are
 * stacked a little above the ground (the "curtain"), each carrying a share of the darkness, so a tree or a cliff that sticks out
 * of the fog is darkened by the sheets below its top while the ground gets all of them. The shader also animates the slow
 * mottle of the unexplored ground and melts the outer rim of the map into the background colour.
 */

/** Alpha one of `n` stacked sheets needs so that the stack, composited, gives total alpha `a`. */
export const sheetAlpha = (a: number, n: number): number => 1 - Math.pow(1 - Math.min(1, Math.max(0, a)), 1 / n);

/** How far outside the map edge (tiles) the melt into the background ends. */
export const EDGE_OUTER = 13;

/** How far into the map (tiles) the edge melt starts. */
export const edgeWidth = (w: number, h: number): number => Math.min(14, Math.max(5, Math.min(w, h) * 0.12));

/** 0 well inside the map, rising to 1 `EDGE_OUTER` tiles outside its border: the share of the background colour laid over the terrain. */
export function edgeMelt(wx: number, wy: number, w: number, h: number, inner: number, outer = EDGE_OUTER): number {
  const d = Math.min(wx, wy, w - wx, h - wy);
  const t = Math.min(1, Math.max(0, (inner - d) / (inner + outer)));
  const s = t * t * (3 - 2 * t);
  return s * s;
}

const VERT = /* glsl */ `
uniform float uLift;
uniform vec2 uMap;
varying vec2 vUv;
varying vec2 vWorld;
#include <fog_pars_vertex>
void main() {
  vWorld = position.xz;
  vUv = position.xz / uMap;
  vec4 mvPosition = modelViewMatrix * vec4(position + vec3(0.0, uLift, 0.0), 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const FRAG = /* glsl */ `
uniform sampler2D uFog;
uniform sampler2D uMottle;
uniform float uTime;
uniform float uBias;
uniform float uShare;
uniform float uCurtain;
uniform float uEdgeInner;
uniform float uEdgeOuter;
uniform vec2 uMap;
uniform vec3 uBg;
uniform vec3 uTint;
varying vec2 vUv;
varying vec2 vWorld;
#include <common>
#include <fog_pars_fragment>
void main() {
  vec4 f = texture2D(uFog, vUv, uBias);
  float a = f.a;
  // the curtain sheets (above the ground) only darken what is surely unseen, so a visible unit at the edge of vision is never half dark
  if (uCurtain > 0.5) a = smoothstep(0.62, 0.98, a);
  if (a < 0.004 && vWorld.x > 0.0 && vWorld.y > 0.0 && vWorld.x < uMap.x && vWorld.y < uMap.y) discard;
  // slow cloud mottle on the never-seen ground only: two drifting octaves, brightness only so the dark stays dark
  float unseen = smoothstep(0.6, 1.0, a);
  float n = 0.5;
  if (unseen > 0.0) {
  float n1 = texture2D(uMottle, vWorld * 0.031 + vec2(uTime * 0.0061, uTime * 0.0032)).r;
  float n2 = texture2D(uMottle, vWorld * 0.083 + vec2(-uTime * 0.0094, uTime * 0.0051)).r;
  n = n1 * 0.6 + n2 * 0.4;
  }
  vec3 col = f.rgb * (1.0 + (n - 0.5) * 0.4 * unseen) + uTint * max(0.0, n - 0.4) * unseen;
  // the outer rim of the map melts into the background
  float d = min(min(vWorld.x, vWorld.y), min(uMap.x - vWorld.x, uMap.y - vWorld.y));
  float t = clamp((uEdgeInner - d) / (uEdgeInner + uEdgeOuter), 0.0, 1.0);
  float e = t * t * (3.0 - 2.0 * t);
  e *= e;
  float total = 1.0 - (1.0 - a) * (1.0 - e);
  col = (col * a * (1.0 - e) + uBg * e) / max(total, 0.0001);
  float alpha = 1.0 - pow(1.0 - total, uShare);
  gl_FragColor = vec4(col, alpha);
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

export interface FogSheetUniforms {
  uFog: { value: THREE.Texture };
  uMottle: { value: THREE.Texture };
  uTime: { value: number };
  uLift: { value: number };
  uEdgeInner: { value: number };
  uEdgeOuter: { value: number };
  uMap: { value: THREE.Vector2 };
  uBg: { value: THREE.Color };
  uTint: { value: THREE.Color };
}

/** `bias` blurs the fog texture (mip levels) for the higher sheets, so their copies of the edge, shifted up the screen by perspective, read as a soft haze and not as stairs. */
export function createFogMaterial(u: Omit<FogSheetUniforms, 'uLift' | 'uBias' | 'uShare' | 'uCurtain'>, lift: number, bias = 0, share = 1, curtain = false): THREE.ShaderMaterial {
  const mat = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { ...u, uLift: { value: lift }, uBias: { value: bias }, uShare: { value: share }, uCurtain: { value: curtain ? 1 : 0 } }]),
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    // the sheets are darkness, not mist: far unexplored ground stays dark instead of turning to haze
    fog: false,
  });
  // the stacked sheets share these uniform objects: one write moves them all
  for (const k of Object.keys(u) as Array<keyof typeof u>) (mat.uniforms as Record<string, unknown>)[k] = u[k];
  return mat;
}
