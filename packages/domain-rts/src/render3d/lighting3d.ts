import * as THREE from 'three';
import { fromHsl, mix, shade, toHsl, luminance, type RGB } from '../render/color';
import type { ArtStyle } from '../render/placeholderArt';
import type { RtsTokens } from '../render/tokens';

/**
 * The light rig and the atmosphere of the 3D map: one shadow-casting sun, a cool hemisphere fill, an optional faint rim light
 * (sci-fi), and the colour the map edge melts into. Everything is a pure function of the theme tokens and the ruleset style
 * (`lightParams`), so it can be tested without WebGL; `createLightRig` is the thin part that touches three.js.
 *
 * Exposure: three.js (r155+) lights are physical, a white surface facing straight up under a directional light of intensity I
 * and elevation e returns I * sin(e) / PI. `lightParams` scales the intensities so a white, up-facing surface returns
 * `EXPOSURE` in total, so vertex colours the terrain bakes keep the brightness they were designed with.
 */

export type Vec3 = readonly [number, number, number];

/** What a flat white up-facing surface returns, sun plus fill. 1 = the vertex colour as authored. */
export const EXPOSURE = 1.32;
/** Share of that exposure which comes from the sun (the rest is the hemisphere fill). */
const SUN_SHARE = 0.66;

export interface LightParams {
  readonly style: ArtStyle;
  readonly sunColour: RGB;
  readonly sunIntensity: number;
  /** Unit vector from the ground toward the sun. Slightly toward the camera side so upright faces catch light. */
  readonly sunDir: Vec3;
  readonly skyColour: RGB;
  readonly groundColour: RGB;
  readonly hemiIntensity: number;
  /** Sci-fi only: a faint cool light from low on the camera side that rims upright shapes. */
  readonly rim: { readonly colour: RGB; readonly intensity: number; readonly dir: Vec3 } | null;
  /** scene.background: the theme's world background. */
  readonly background: RGB;
  /** scene.fog: the background with a breath of the sun in it, so the haze and the edge of the map read as one. */
  readonly haze: RGB;
}

const normalize = (v: Vec3): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const avg = (c: RGB): number => (c[0] + c[1] + c[2]) / (3 * 255);

/** Light parameters for the theme and ruleset style. No colour literal: hues are numbers fed through the colour helpers. */
export function lightParams(tk: RtsTokens, style: ArtStyle): LightParams {
  const white = shade(tk.bg, 1);
  const scifi = style === 'scifi';
  // fantasy: the theme's warm token pushed to a pale gold; sci-fi: a neutral cool white (barely blue, so it does not tint the ground teal) whatever the theme's accent is
  const sunColour = scifi ? fromHsl(214, 0.14, 0.95) : mix(fromHsl(toHsl(tk.warn)[0], 0.85, 0.74), white, 0.28);
  const skyColour = scifi ? fromHsl(212, 0.2, 0.86) : fromHsl(218, 0.4, 0.84);
  // light bounced up from the ground: the theme's ground colour warmed by the sun, never black
  const groundColour = mix(shade(tk.ground, -0.1), sunColour, 0.28);
  const sunDir = normalize(scifi ? [-0.52, 0.74, 0.42] : [-0.6, 0.72, 0.36]);
  // a darker theme reads as dusk: a touch less sun, a touch more fill
  const dusk = 1 - Math.min(1, Math.max(0, luminance(tk.worldBg)));
  const exposure = EXPOSURE - 0.04 * dusk;
  const share = SUN_SHARE - 0.05 * dusk;
  const sunIntensity = (Math.PI * exposure * share) / (sunDir[1] * Math.max(0.2, avg(sunColour)));
  const hemiIntensity = (Math.PI * exposure * (1 - share)) / Math.max(0.2, avg(skyColour));
  return {
    style,
    sunColour,
    sunIntensity,
    sunDir,
    skyColour,
    groundColour,
    hemiIntensity,
    rim: scifi ? { colour: mix(fromHsl(190, 0.7, 0.8), tk.accent, 0.25), intensity: 0.5, dir: normalize([0.55, 0.3, 0.8]) } : null,
    background: tk.worldBg,
    haze: mix(tk.worldBg, sunColour, 0.06),
  };
}

/** What a white surface facing straight up returns under these lights (the sun and the fill; the rim lights only upright faces). */
export function upwardExposure(p: LightParams): number {
  return (p.sunIntensity * p.sunDir[1] * avg(p.sunColour) + p.hemiIntensity * avg(p.skyColour)) / Math.PI;
}

// ---------------------------------------------------------------------------------------------------------------------
// the ground the camera sees

export interface Footprint {
  /** Centre of the visible ground (world x, z) and the radius of a circle around it that holds the visible ground. */
  readonly cx: number;
  readonly cz: number;
  readonly radius: number;
  /** Camera distance to the centre, to the nearest and to the farthest visible ground point. */
  readonly dCentre: number;
  readonly dNear: number;
  readonly dFar: number;
}

const _ndc: ReadonlyArray<readonly [number, number]> = [
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
  [0, 1],
  [0, -1],
];

/**
 * The patch of the ground plane (y = 0) the camera looks at, from rays through the corners and the top and bottom middle of
 * the viewport. A ray that never reaches the ground stops `reach` tiles out. The camera's matrices must be current.
 */
export function groundFootprint(camera: THREE.PerspectiveCamera, reach = 80): Footprint {
  camera.updateMatrixWorld();
  const o = camera.getWorldPosition(new THREE.Vector3());
  const pts: Array<[number, number, number]> = [];
  const v = new THREE.Vector3();
  for (const [nx, ny] of _ndc) {
    v.set(nx, ny, 0.5).unproject(camera).sub(o).normalize();
    let t = v.y < -1e-4 ? -o.y / v.y : Infinity;
    const h = Math.hypot(v.x * t, v.z * t);
    if (!Number.isFinite(t) || h > reach) t = reach / Math.max(1e-4, Math.hypot(v.x, v.z));
    pts.push([o.x + v.x * t, o.z + v.z * t, t]);
  }
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p[0]);
    x1 = Math.max(x1, p[0]);
    z0 = Math.min(z0, p[1]);
    z1 = Math.max(z1, p[1]);
  }
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  let radius = 0;
  for (const p of pts) radius = Math.max(radius, Math.hypot(p[0] - cx, p[1] - cz));
  const dist = (x: number, z: number): number => Math.hypot(x - o.x, o.y, z - o.z);
  return { cx, cz, radius, dCentre: dist(cx, cz), dNear: Math.min(...pts.map((p) => dist(p[0], p[1]))), dFar: Math.max(...pts.map((p) => dist(p[0], p[1]))) };
}

/** Radius of the shadow box: the visible ground plus a margin, in steps so the shadow map does not shimmer while zooming. */
export const shadowRadius = (footprintRadius: number): number => Math.min(72, Math.max(16, Math.ceil((footprintRadius * 1.08) / 4) * 4));

/**
 * Moves a point to the nearest texel centre of the sun's shadow map (in light space) so shadows do not crawl while the camera
 * pans. `dir` is the unit vector toward the sun, `texel` the world size of one shadow texel.
 */
export function snapToTexel(p: Vec3, dir: Vec3, texel: number): Vec3 {
  const right = normalize([dir[2], 0, -dir[0]]); // cross(up, dir), up = (0, 1, 0)
  const up: Vec3 = [dir[1] * right[2] - dir[2] * right[1], dir[2] * right[0] - dir[0] * right[2], dir[0] * right[1] - dir[1] * right[0]];
  const a = p[0] * right[0] + p[1] * right[1] + p[2] * right[2];
  const b = p[0] * up[0] + p[1] * up[1] + p[2] * up[2];
  const da = Math.round(a / texel) * texel - a;
  const db = Math.round(b / texel) * texel - b;
  return [p[0] + da * right[0] + db * up[0], p[1] + da * right[1] + db * up[1], p[2] + da * right[2] + db * up[2]];
}

/** Haze distances for a camera that sees `fp`: clear up to the middle of the view, hazy at the far edge, nearly gone past it. */
export function hazeRange(fp: Pick<Footprint, 'dCentre' | 'dFar'>): { near: number; far: number } {
  const near = fp.dCentre * 1.02;
  return { near, far: Math.max(near + 10, fp.dFar * 2.1) };
}

// ---------------------------------------------------------------------------------------------------------------------
// the three.js part

export const toThreeColour = (c: RGB, out: THREE.Color = new THREE.Color()): THREE.Color => out.setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace);

const SHADOW_MAP = 2048;
const SUN_DISTANCE = 90;

export interface LightRig {
  readonly group: THREE.Group;
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  readonly rim: THREE.DirectionalLight | null;
  applyParams(p: LightParams): void;
  /** Follows the camera: moves the sun's shadow box over the visible ground and sets the haze. `groundY` is the height at its centre. */
  follow(fp: Footprint, groundY: number): void;
  dispose(): void;
}

/** Builds the lights and sets `scene.background` and `scene.fog`. The renderer must have `shadowMap.enabled` (W1) for the sun's shadows to show. */
export function createLightRig(scene: THREE.Scene, initial: LightParams): LightRig {
  const group = new THREE.Group();
  group.name = 'rts3d-lights';
  const sun = new THREE.DirectionalLight();
  sun.castShadow = true;
  sun.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.04;
  sun.shadow.radius = 2.2;
  const cam = sun.shadow.camera;
  cam.near = 1;
  cam.far = SUN_DISTANCE * 2.2;
  const hemi = new THREE.HemisphereLight();
  hemi.position.set(0, 1, 0);
  const rim = initial.rim ? new THREE.DirectionalLight() : null;
  group.add(sun, sun.target, hemi);
  if (rim) group.add(rim, rim.target);
  scene.add(group);
  scene.background = new THREE.Color();
  scene.fog = new THREE.Fog(new THREE.Color(), 50, 150);

  let params = initial;
  let boxR = 0;
  const applyParams = (p: LightParams): void => {
    params = p;
    toThreeColour(p.sunColour, sun.color);
    sun.intensity = p.sunIntensity;
    toThreeColour(p.skyColour, hemi.color);
    toThreeColour(p.groundColour, hemi.groundColor);
    hemi.intensity = p.hemiIntensity;
    if (rim && p.rim) {
      toThreeColour(p.rim.colour, rim.color);
      rim.intensity = p.rim.intensity;
    }
    toThreeColour(p.background, scene.background as THREE.Color);
    toThreeColour(p.haze, (scene.fog as THREE.Fog).color);
  };
  applyParams(initial);

  return {
    group,
    sun,
    hemi,
    rim,
    applyParams,
    follow(fp, groundY) {
      const r = shadowRadius(fp.radius);
      if (r !== boxR) {
        boxR = r;
        cam.left = -r;
        cam.right = r;
        cam.top = r;
        cam.bottom = -r;
        cam.updateProjectionMatrix();
      }
      const c = snapToTexel([fp.cx, groundY, fp.cz], params.sunDir, (2 * r) / SHADOW_MAP);
      sun.target.position.set(c[0], c[1], c[2]);
      sun.position.set(c[0] + params.sunDir[0] * SUN_DISTANCE, c[1] + params.sunDir[1] * SUN_DISTANCE, c[2] + params.sunDir[2] * SUN_DISTANCE);
      if (rim && params.rim) {
        rim.target.position.set(fp.cx, groundY, fp.cz);
        rim.position.set(fp.cx + params.rim.dir[0] * 40, groundY + params.rim.dir[1] * 40, fp.cz + params.rim.dir[2] * 40);
      }
      const h = hazeRange(fp);
      const fog = scene.fog as THREE.Fog;
      fog.near = h.near;
      fog.far = h.far;
    },
    dispose() {
      scene.remove(group);
      sun.shadow.dispose();
      scene.background = null;
      scene.fog = null;
    },
  };
}
