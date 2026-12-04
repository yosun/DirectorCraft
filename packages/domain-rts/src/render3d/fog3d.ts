import * as THREE from 'three';
import { toCss, scale, type RGB } from '../render/color';
import { styleOfRuleset } from '../render/placeholderArt';
import { tokensKey, type RtsTokens } from '../render/tokens';
import type { Frame3d, Layer3d, LayerFactory } from './frame';
import { FogMaskState } from './fog3d-mask';
import { FogPainter, buildMottle, fogRim3d, fogShroud3d } from './fog3d-paint';
import { EDGE_OUTER, createFogMaterial, edgeWidth } from './fog3d-shader';
import { createLightRig, groundFootprint, lightParams, toThreeColour } from './lighting3d';

/**
 * W4: the light rig, the atmosphere and the fog of war of the 3D map.
 *
 *  - Lights and sky: `lighting3d.ts` (a sun that casts a soft shadow over the visible ground, a cool hemisphere fill, a rim
 *    light in sci-fi, `scene.background` and `scene.fog` from the theme).
 *  - Fog of war: the 2D layer's paint (`FogPainter`) drawn into a texture, shown by a few shader sheets lying on the ground
 *    (`fog3d-shader.ts`): a sheet at ground level plus higher ones, so things that stand up out of the fog are dark too.
 */

/** Height of each sheet above the ground (tiles). The lowest hugs the terrain; the others make the curtain. */
export const SHEET_LIFTS: readonly number[] = [0.1, 0.55, 1.1, 1.8, 2.8];
/** Mip bias of each sheet: the ground sheet keeps the crisp edge, the higher ones are blurred. */
export const SHEET_BIAS: readonly number[] = [0, 1.6, 2.2, 2.8, 3.3];
/** Grid cells per tile of the sheets' mesh. */
export const SUBDIV = 1;
/** Tiles the sheets reach beyond the map on every side: the terrain's apron lies there, and it must be in the fog too. */
export const MARGIN = 16;
const MOTTLE_SIZE = 128;

export const fogColours = (tk: RtsTokens): { shroud: RGB; rim: RGB; key: string } => {
  const shroud = fogShroud3d(tk);
  const rim = fogRim3d(tk);
  return { shroud, rim, key: toCss(shroud) + toCss(rim) };
};

/** A mesh over the map and `MARGIN` tiles around it, `SUBDIV` cells per tile, heights from `at` (clamped to the map outside). */
export function buildSheetGeometry(w: number, h: number, at: (wx: number, wy: number) => number): THREE.BufferGeometry {
  const nx = (w + 2 * MARGIN) * SUBDIV + 1;
  const ny = (h + 2 * MARGIN) * SUBDIV + 1;
  const pos = new Float32Array(nx * ny * 3);
  const idx = new (nx * ny > 65535 ? Uint32Array : Uint16Array)((nx - 1) * (ny - 1) * 6);
  let k = 0;
  for (let j = 0; j < ny - 1; j++)
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i;
      idx[k++] = a;
      idx[k++] = a + nx;
      idx[k++] = a + 1;
      idx[k++] = a + 1;
      idx[k++] = a + nx;
      idx[k++] = a + nx + 1;
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  updateSheetHeights(g, w, h, at);
  return g;
}

export function updateSheetHeights(g: THREE.BufferGeometry, w: number, h: number, at: (wx: number, wy: number) => number): void {
  const nx = (w + 2 * MARGIN) * SUBDIV + 1;
  const ny = (h + 2 * MARGIN) * SUBDIV + 1;
  const attr = g.getAttribute('position') as THREE.BufferAttribute;
  const pos = attr.array as Float32Array;
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const o = (j * nx + i) * 3;
      const x = i / SUBDIV - MARGIN;
      const z = j / SUBDIV - MARGIN;
      pos[o] = x;
      pos[o + 1] = at(Math.min(w, Math.max(0, x)), Math.min(h, Math.max(0, z)));
      pos[o + 2] = z;
    }
  attr.needsUpdate = true;
  g.computeBoundingSphere();
  g.computeBoundingBox();
}

export const createFogLayer: LayerFactory = (ctx) => {
  const style = styleOfRuleset(ctx.engine.ruleset.id);
  let tk: RtsTokens = ctx.tokens();
  let tkKey = tokensKey(tk);
  const rig = createLightRig(ctx.scene, lightParams(tk, style));

  const group = new THREE.Group();
  group.name = 'rts3d-fog';
  ctx.scene.add(group);

  const s0 = ctx.engine.state();
  const map = { w: s0.tiles.w, h: s0.tiles.h };
  const painter = new FogPainter(map);
  const fogTex = new THREE.DataTexture(painter.pixels, painter.width, painter.height, THREE.RGBAFormat, THREE.UnsignedByteType);
  fogTex.colorSpace = THREE.SRGBColorSpace;
  fogTex.magFilter = THREE.LinearFilter;
  fogTex.minFilter = THREE.LinearMipmapLinearFilter;
  fogTex.generateMipmaps = true;
  fogTex.needsUpdate = true;
  const mottleTex = new THREE.DataTexture(buildMottle(MOTTLE_SIZE), MOTTLE_SIZE, MOTTLE_SIZE, THREE.RedFormat, THREE.UnsignedByteType);
  mottleTex.wrapS = THREE.RepeatWrapping;
  mottleTex.wrapT = THREE.RepeatWrapping;
  mottleTex.magFilter = THREE.LinearFilter;
  mottleTex.minFilter = THREE.LinearFilter;
  mottleTex.generateMipmaps = false;
  mottleTex.needsUpdate = true;

  const uniforms = {
    uFog: { value: fogTex as THREE.Texture },
    uMottle: { value: mottleTex as THREE.Texture },
    uTime: { value: 0 },
    uEdgeInner: { value: edgeWidth(map.w, map.h) },
    uEdgeOuter: { value: EDGE_OUTER },
    uMap: { value: new THREE.Vector2(map.w, map.h) },
    uBg: { value: new THREE.Color() },
    uTint: { value: new THREE.Color() },
  };
  const applyTokens = (): void => {
    toThreeColour(tk.worldBg, uniforms.uBg.value);
    toThreeColour(scale(fogRim3d(tk), 0.1), uniforms.uTint.value);
  };
  applyTokens();

  const geometry = buildSheetGeometry(map.w, map.h, (x, y) => ctx.height.at(x, y));
  let heightVersion = ctx.height.version;
  const materials = SHEET_LIFTS.map((lift, i) => createFogMaterial(uniforms, lift, SHEET_BIAS[i] ?? 0, i === 0 ? 1 : 1 / (SHEET_LIFTS.length - 1), i > 0));
  materials.forEach((m, i) => {
    const mesh = new THREE.Mesh(geometry, m);
    mesh.name = `rts3d-fog-sheet-${i}`;
    mesh.frustumCulled = false;
    mesh.renderOrder = 900 + i;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    group.add(mesh);
  });

  const mask = new FogMaskState();
  let lastNow = 0;

  const layer: Layer3d = {
    update(frame: Frame3d) {
      const t = ctx.tokens();
      if (t !== tk) {
        const key = tokensKey(t);
        tk = t;
        if (key !== tkKey) {
          tkKey = key;
          rig.applyParams(lightParams(tk, style));
          applyTokens();
        }
      }
      const reduced = ctx.reduced();

      // light follows the camera
      const fp = groundFootprint(frame.threeCamera);
      rig.follow(fp, ctx.height.at(fp.cx, fp.cz));

      // fog of war: update the mask, repaint at ~30 Hz while it fades
      const dtMs = lastNow ? Math.min(100, frame.now - lastNow) : 16;
      lastNow = frame.now;
      mask.update(ctx.engine.state(), ctx.engine.localPlayer(), dtMs, reduced);
      const colours = fogColours(tk);
      if (mask.due(colours.key, reduced, frame.now)) {
        painter.paint(mask.current, colours.shroud, colours.rim);
        fogTex.needsUpdate = true;
        mask.painted(colours.key, frame.now);
      }
      // the mottle drifts; with reduced motion it stands still
      uniforms.uTime.value = reduced ? 0 : frame.now / 1000;

      if (ctx.height.version !== heightVersion) {
        heightVersion = ctx.height.version;
        updateSheetHeights(geometry, map.w, map.h, (x, y) => ctx.height.at(x, y));
      }
    },
    dispose() {
      ctx.scene.remove(group);
      group.clear();
      geometry.dispose();
      for (const m of materials) m.dispose();
      fogTex.dispose();
      mottleTex.dispose();
      rig.dispose();
    },
  };
  return layer;
};
