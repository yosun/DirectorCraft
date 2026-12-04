import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FOG_EXPLORED_ALPHA, FOG_UNEXPLORED_ALPHA } from '../render/fog';
import { luminance } from '../render/color';
import { themeTokens } from '../render/themeFixture';
import { createTestWorld } from '../render/testWorld';
import { Interpolator } from '../render/interp';
import { createDomCanvas } from '../render/canvasTypes';
import { createHeightHolder, type Frame3d, type Layer3dContext } from './frame';
import { FOG_REPAINT_MS, FogMaskState, repaintDue } from './fog3d-mask';
import { FogPainter, buildMottle, fogDetail3d, tighten } from './fog3d-paint';
import { edgeMelt, edgeWidth, sheetAlpha } from './fog3d-shader';
import { MARGIN, SHEET_BIAS, SHEET_LIFTS, SUBDIV, buildSheetGeometry, createFogLayer, fogColours, updateSheetHeights } from './fog3d';
import { EXPOSURE, groundFootprint, hazeRange, lightParams, shadowRadius, snapToTexel, upwardExposure } from './lighting3d';

const themes = ['skeleton-crew', 'neutral'] as const;
const avg3 = (c: readonly number[]): number => (c[0]! + c[1]! + c[2]!) / 3;

/** A camera like the game's: south of the target, pitched about 52 degrees, looking north. */
function gameCamera(): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(32, 16 / 10, 0.5, 400);
  cam.position.set(32, 38, 32 + 30);
  cam.lookAt(32, 0, 32);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();
  return cam;
}

describe('light parameters', () => {
  it.each(themes)('give an up-facing white surface the design exposure (%s, both styles)', (theme) => {
    for (const style of ['fantasy', 'scifi'] as const) {
      const p = lightParams(themeTokens(theme), style);
      expect(upwardExposure(p)).toBeGreaterThan(EXPOSURE - 0.1);
      expect(upwardExposure(p)).toBeLessThan(EXPOSURE + 0.01);
      expect(p.sunDir[1]).toBeGreaterThan(0.5);
      expect(Math.hypot(...p.sunDir)).toBeCloseTo(1, 5);
    }
  });

  it('is warm gold for fantasy and cool white-blue with a rim for sci-fi', () => {
    for (const theme of themes) {
      const f = lightParams(themeTokens(theme), 'fantasy');
      const s = lightParams(themeTokens(theme), 'scifi');
      expect(f.sunColour[0]).toBeGreaterThan(f.sunColour[2]);
      expect(s.sunColour[2]).toBeGreaterThan(s.sunColour[0]);
      expect(f.rim).toBeNull();
      expect(s.rim).not.toBeNull();
      expect(s.rim!.intensity).toBeLessThan(s.sunIntensity / 2);
    }
  });

  it('keeps the sci-fi sun a neutral cool white, so it does not tint the ground teal', () => {
    for (const theme of themes) {
      const p = lightParams(themeTokens(theme), 'scifi');
      for (const c of [p.sunColour, p.skyColour]) {
        expect(Math.max(...c) - Math.min(...c)).toBeLessThan(45);
        expect(c[2]).toBeGreaterThanOrEqual(c[0]);
        expect(avg3(c)).toBeGreaterThan(200);
      }
    }
  });

  it('takes the background from the theme and a haze close to it', () => {
    for (const theme of themes) {
      const tk = themeTokens(theme);
      const p = lightParams(tk, 'fantasy');
      expect(p.background).toEqual(tk.worldBg);
      expect(Math.abs(luminance(p.haze) - luminance(tk.worldBg))).toBeLessThan(0.08);
    }
  });

  it('reads the dark theme as dusk: a little less sun than the light theme', () => {
    const dark = lightParams(themeTokens('skeleton-crew'), 'fantasy');
    const light = lightParams(themeTokens('neutral'), 'fantasy');
    expect(dark.sunIntensity).toBeLessThan(light.sunIntensity);
  });
});

describe('ground footprint and shadow box', () => {
  it('finds the ground the camera sees, centred north of the camera', () => {
    const fp = groundFootprint(gameCamera());
    expect(fp.cz).toBeLessThan(60);
    expect(fp.cx).toBeGreaterThan(20);
    expect(fp.cx).toBeLessThan(44);
    expect(fp.dNear).toBeLessThan(fp.dCentre);
    expect(fp.dCentre).toBeLessThan(fp.dFar);
    expect(fp.radius).toBeGreaterThan(8);
  });

  it('caps a ray that never reaches the ground (a camera looking at the horizon)', () => {
    const cam = new THREE.PerspectiveCamera(60, 1.6, 0.5, 400);
    cam.position.set(0, 10, 0);
    cam.lookAt(0, 9, -50);
    cam.updateMatrixWorld();
    const fp = groundFootprint(cam, 80);
    expect(Number.isFinite(fp.radius)).toBe(true);
    expect(fp.dFar).toBeLessThan(120);
  });

  it('steps the shadow radius so zooming does not make the shadows shimmer', () => {
    expect(shadowRadius(20)).toBe(shadowRadius(20.4));
    expect(shadowRadius(1)).toBe(16);
    expect(shadowRadius(500)).toBe(72);
    expect(shadowRadius(30) % 4).toBe(0);
  });

  it('snaps the shadow centre to a whole texel in light space', () => {
    const p = lightParams(themeTokens(), 'fantasy');
    const texel = 0.0367;
    const dir = p.sunDir;
    const right = [dir[2], 0, -dir[0]];
    const rl = Math.hypot(right[0]!, right[2]!);
    const c = snapToTexel([13.3317, 2, 41.9071], dir, texel);
    expect((c[0] * right[0]! + c[2] * right[2]!) / rl / texel).toBeCloseTo(Math.round((c[0] * right[0]! + c[2] * right[2]!) / rl / texel), 4);
    // a move smaller than a texel does not move the snapped centre
    const d = snapToTexel([13.3317 + texel * 0.2, 2, 41.9071], dir, texel);
    const e = snapToTexel([13.3317, 2, 41.9071], dir, texel);
    expect(Math.hypot(d[0] - e[0], d[2] - e[2])).toBeLessThanOrEqual(texel * 1.01);
  });

  it('puts the haze start at the middle of the view and the end beyond the far edge', () => {
    const fp = groundFootprint(gameCamera());
    const h = hazeRange(fp);
    expect(h.near).toBeGreaterThan(fp.dCentre);
    expect(h.far).toBeGreaterThan(fp.dFar);
  });
});

describe('fog painter', () => {
  const W = 24;
  const H = 20;
  const mask = new Uint8Array(W * H).fill(FOG_UNEXPLORED_ALPHA);
  for (let y = 4; y < 14; y++) for (let x = 3; x < 13; x++) mask[y * W + x] = 0;
  for (let y = 4; y < 14; y++) for (let x = 13; x < 18; x++) mask[y * W + x] = FOG_EXPLORED_ALPHA;
  const tk = themeTokens('skeleton-crew');
  const { shroud, rim } = fogColours(tk);

  it('paints clear where seen, dim where explored, opaque where never seen', () => {
    const p = new FogPainter({ w: W, h: H });
    p.paint(mask, shroud, rim);
    const at = (tx: number, ty: number): number => p.pixels[((Math.floor((ty + 0.5) * p.ss)) * p.width + Math.floor((tx + 0.5) * p.ss)) * 4 + 3]!;
    expect(at(7, 9)).toBe(0);
    expect(Math.abs(at(15, 9) - FOG_EXPLORED_ALPHA)).toBeLessThan(6);
    expect(at(21, 17)).toBe(255);
    expect(at(0, 0)).toBe(255);
  });

  it('has a ragged, soft edge: partial alphas on the boundary, not a hard step', () => {
    const p = new FogPainter({ w: W, h: H });
    p.paint(mask, shroud, rim);
    let partial = 0;
    for (let x = 0; x < p.width; x++) {
      const a = p.pixels[((9 * p.ss) * p.width + x) * 4 + 3]!;
      if (a > 20 && a < 235) partial++;
    }
    expect(partial).toBeGreaterThan(p.ss);
  });

  it('tints the edge toward the rim glow and keeps the shroud colour under clear pixels', () => {
    const p = new FogPainter({ w: W, h: H });
    p.paint(mask, shroud, rim);
    const clear = ((9 * p.ss + 1) * p.width + 7 * p.ss) * 4;
    expect(p.pixels[clear + 3]).toBe(0);
    expect([p.pixels[clear], p.pixels[clear + 1], p.pixels[clear + 2]]).toEqual([Math.round(shroud[0]), Math.round(shroud[1]), Math.round(shroud[2])]);
    let maxBlue = 0;
    for (let i = 0; i < p.pixels.length; i += 4) if (p.pixels[i + 3]! > 0) maxBlue = Math.max(maxBlue, p.pixels[i + 2]! - shroud[2]);
    expect(maxBlue).toBeGreaterThan(5);
  });

  it('has a cool near-black navy shroud and a cool faint rim in both themes (no brown, no gold)', () => {
    for (const theme of themes) {
      const t = themeTokens(theme);
      const s = fogColours(t);
      expect(luminance(s.shroud)).toBeLessThan(0.01);
      expect(s.shroud[2]).toBeGreaterThan(s.shroud[0]);
      expect(s.shroud[2]).toBeGreaterThanOrEqual(s.shroud[1]);
      expect(s.rim[2]).toBeGreaterThan(s.rim[0]);
      expect(s.rim[2]).toBeGreaterThan(s.rim[1] - 1);
    }
  });

  it('tightens the slopes but keeps the plateaus exact and the order of the levels', () => {
    const lo = FOG_EXPLORED_ALPHA / 255;
    expect(tighten(0, lo)).toBe(0);
    expect(tighten(lo, lo)).toBeCloseTo(lo, 6);
    expect(tighten(1, lo)).toBeCloseTo(1, 6);
    let prev = -1;
    for (let a = 0; a <= 1.0001; a += 0.02) {
      const v = tighten(Math.min(1, a), lo);
      expect(v).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = v;
    }
    expect(tighten(lo / 2, lo)).toBeCloseTo(lo / 2, 5);
    expect(tighten(lo * 0.2, lo)).toBeLessThan(lo * 0.2);
  });

  it('is deterministic and repaints the same pixels for the same mask', () => {
    const a = new FogPainter({ w: W, h: H });
    const b = new FogPainter({ w: W, h: H });
    a.paint(mask, shroud, rim);
    b.paint(mask, shroud, rim);
    expect(Buffer.from(a.pixels).equals(Buffer.from(b.pixels))).toBe(true);
  });

  it('keeps the texture near 200k pixels on any map', () => {
    for (const [w, h] of [[32, 32], [64, 64], [128, 128], [256, 256]] as const) {
      const ss = fogDetail3d({ w, h });
      expect(ss).toBeGreaterThanOrEqual(2);
      expect(w * ss * h * ss).toBeLessThan(420_000);
    }
  });

  it('builds a mottle texture that tiles', () => {
    const t = buildMottle(64);
    expect(t.length).toBe(64 * 64);
    let seam = 0;
    let inner = 0;
    for (let i = 0; i < 64; i++) {
      seam += Math.abs(t[i * 64]! - t[i * 64 + 63]!);
      inner += Math.abs(t[i * 64 + 31]! - t[i * 64 + 32]!);
    }
    expect(seam).toBeLessThanOrEqual(inner * 2 + 64);
    expect(new Set(t).size).toBeGreaterThan(40);
  });
});

describe('repaint throttle', () => {
  const base = { needsPaint: false, colourChanged: false, dirty: false, reduced: false, now: 1000, paintedAt: 990 };
  it('does nothing while the mask is still', () => {
    expect(repaintDue({ ...base, now: 5000 })).toBe(false);
  });
  it('repaints a changing mask at most about 30 times a second', () => {
    expect(repaintDue({ ...base, dirty: true, now: 990 + FOG_REPAINT_MS - 1 })).toBe(false);
    expect(repaintDue({ ...base, dirty: true, now: 990 + FOG_REPAINT_MS })).toBe(true);
  });
  it('repaints at once for the first paint, a theme switch, and a change under reduced motion', () => {
    expect(repaintDue({ ...base, needsPaint: true })).toBe(true);
    expect(repaintDue({ ...base, colourChanged: true })).toBe(true);
    expect(repaintDue({ ...base, dirty: true, reduced: true })).toBe(true);
  });
});

describe('fog mask state', () => {
  it('fades toward the engine mask, snaps on the first frame and under reduced motion', () => {
    const w = createTestWorld();
    w.spawnUnit('serf', 0, 20, 20);
    w.view.step(1);
    const s = w.view.state();
    const m = new FogMaskState();
    const i = 20 * s.tiles.w + 20;
    expect(m.update(s, 0, 16, false)).toBe(true);
    expect(m.current[i]).toBe(0);
    expect(m.current[40 * s.tiles.w + 40]).toBe(FOG_UNEXPLORED_ALPHA);
    // the unit walks away: the old tile fades to explored over several frames, it does not pop
    const u = Object.values(s.entities).find((e) => e.kind === 'unit')!;
    u.x = 50500;
    u.y = 50500;
    w.view.step(1);
    m.update(s, 0, 16, false);
    expect(m.current[i]).toBeGreaterThan(0);
    expect(m.current[i]).toBeLessThan(FOG_EXPLORED_ALPHA);
    for (let k = 0; k < 40; k++) m.update(s, 0, 16, false);
    expect(m.current[i]).toBe(FOG_EXPLORED_ALPHA);
    // reduced motion jumps straight to the target
    u.x = 20500;
    u.y = 20500;
    w.view.step(1);
    m.update(s, 0, 16, true);
    expect(m.current[i]).toBe(0);
  });

  it('shows a spectator everything and a size change starts over', () => {
    const w = createTestWorld();
    w.view.step(1);
    const s = w.view.state();
    const m = new FogMaskState();
    m.update(s, -1, 16, false);
    expect(m.current.every((v) => v === 0)).toBe(true);
    const w2 = createTestWorld({ mapSize: 80 });
    w2.view.step(1);
    m.update(w2.view.state(), -1, 16, false);
    expect(m.current.length).toBe(80 * 80);
    expect(m.needsPaint).toBe(true);
  });
});

describe('fog sheets', () => {
  it('stack to the alpha asked for', () => {
    for (const a of [0, 0.3, 0.55, 0.9, 1]) {
      const n = SHEET_LIFTS.length;
      const per = sheetAlpha(a, n);
      expect(1 - Math.pow(1 - per, n)).toBeCloseTo(a, 6);
    }
    // a thing that sticks out above half the sheets is dimmed by the rest
    expect(1 - Math.pow(1 - sheetAlpha(1, 4), 2)).toBe(1);
    expect(1 - Math.pow(1 - sheetAlpha(0.55, 4), 2)).toBeGreaterThan(0.25);
    expect(SHEET_BIAS).toHaveLength(SHEET_LIFTS.length);
    expect(SHEET_BIAS[0]).toBe(0);
    expect(SHEET_LIFTS).toEqual([...SHEET_LIFTS].sort((x, y) => x - y));
  });

  it('melts the outer rim of the map and leaves the middle alone', () => {
    const ew = edgeWidth(64, 64);
    expect(edgeMelt(32, 32, 64, 64, ew)).toBe(0);
    expect(edgeMelt(0, 32, 64, 64, ew)).toBeLessThan(0.2);
    expect(edgeMelt(-13, 32, 64, 64, ew)).toBe(1);
    expect(edgeMelt(-6, 32, 64, 64, ew)).toBeGreaterThan(edgeMelt(-1, 32, 64, 64, ew));
    expect(edgeMelt(-6, 32, 64, 64, ew)).toBeGreaterThan(edgeMelt(3, 32, 64, 64, ew));
    expect(edgeMelt(70, 32, 64, 64, ew)).toBeGreaterThan(0.2);
  });

  it('drape on the height field and follow a new one', () => {
    let k = 0;
    const g = buildSheetGeometry(4, 3, (x, y) => x + y * 0.5 + k);
    const pos = g.getAttribute('position').array as Float32Array;
    const nx = (4 + 2 * MARGIN) * SUBDIV + 1;
    const ny = (3 + 2 * MARGIN) * SUBDIV + 1;
    expect(pos.length).toBe(nx * ny * 3);
    // vertex (i, j) is at x = i / SUBDIV - MARGIN, z = j / SUBDIV - MARGIN; outside the map the height is the border's
    const vi = (2 + MARGIN) * SUBDIV;
    const vj = (1 + MARGIN) * SUBDIV;
    const o = (vj * nx + vi) * 3;
    expect([pos[o], pos[o + 2]]).toEqual([2, 1]);
    expect(pos[o + 1]).toBeCloseTo(2 + 0.5);
    expect(pos[1]).toBeCloseTo(0);
    k = 1;
    updateSheetHeights(g, 4, 3, (x, y) => x + y * 0.5 + k);
    expect((g.getAttribute('position').array as Float32Array)[o + 1]).toBeCloseTo(2 + 0.5 + 1);
    expect(g.index!.count).toBe((nx - 1) * (ny - 1) * 6);
  });
});

describe('createFogLayer', () => {
  function setup(ruleset: 'rts-fantasy' | 'rts-scifi' = 'rts-fantasy') {
    const w = createTestWorld({ ruleset });
    w.spawnUnit(ruleset === 'rts-scifi' ? 'fabricator' : 'serf', 0, 20, 20);
    w.view.step(1);
    const scene = new THREE.Scene();
    let reduced = false;
    let tk = themeTokens('skeleton-crew');
    const ctx: Layer3dContext = {
      engine: w.view,
      scene,
      tokens: () => tk,
      reduced: () => reduced,
      createCanvas: createDomCanvas,
      height: createHeightHolder(),
      interp: new Interpolator(),
    };
    const cam = gameCamera();
    const frame = (now: number): Frame3d => ({ now, alpha: 0, tick: 1, ui: {} as Frame3d['ui'], camera: { x: 32, y: 32, zoom: 1 }, viewport: { w: 800, h: 600 }, threeCamera: cam, dt: 0.016 });
    return { w, scene, ctx, frame, setReduced: (v: boolean) => (reduced = v), setTokens: (t: typeof tk) => (tk = t) };
  }

  it('adds a sun that casts shadows, a hemisphere fill, a background and haze to the scene, and removes them on dispose', () => {
    const { scene, ctx, frame } = setup();
    const layer = createFogLayer(ctx);
    layer.update(frame(0));
    const lights: THREE.Light[] = [];
    scene.traverse((o) => {
      if ((o as THREE.Light).isLight) lights.push(o as THREE.Light);
    });
    expect(lights.filter((l) => (l as THREE.DirectionalLight).isDirectionalLight)).toHaveLength(1);
    expect(lights.some((l) => (l as THREE.HemisphereLight).isHemisphereLight)).toBe(true);
    const sun = lights.find((l) => (l as THREE.DirectionalLight).isDirectionalLight) as THREE.DirectionalLight;
    expect(sun.castShadow).toBe(true);
    expect(sun.shadow.normalBias).toBeGreaterThan(0);
    expect(scene.background).toBeInstanceOf(THREE.Color);
    expect(scene.fog).toBeInstanceOf(THREE.Fog);
    expect((scene.fog as THREE.Fog).far).toBeGreaterThan((scene.fog as THREE.Fog).near);
    // the sun's shadow box sits over what the camera sees
    expect(Math.hypot(sun.target.position.x - 32, sun.target.position.z - 25)).toBeLessThan(30);
    layer.dispose();
    expect(scene.background).toBeNull();
    expect(scene.children).toHaveLength(0);
  });

  it('adds a faint rim light for sci-fi only', () => {
    const lightsOf = (id: 'rts-fantasy' | 'rts-scifi'): number => {
      const { scene, ctx } = setup(id);
      createFogLayer(ctx);
      let n = 0;
      scene.traverse((o) => {
        if ((o as THREE.DirectionalLight).isDirectionalLight) n++;
      });
      return n;
    };
    expect(lightsOf('rts-fantasy')).toBe(1);
    expect(lightsOf('rts-scifi')).toBe(2);
  });

  it('paints the fog from the engine mask, repaints only when it changes, and re-colours on a theme change', () => {
    const { scene, ctx, frame, setTokens } = setup();
    const layer = createFogLayer(ctx);
    layer.update(frame(0));
    const sheets: THREE.Mesh[] = [];
    scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) sheets.push(o as THREE.Mesh);
    });
    expect(sheets).toHaveLength(SHEET_LIFTS.length);
    expect(new Set(sheets.map((m) => m.renderOrder)).size).toBe(SHEET_LIFTS.length);
    const mat = sheets[0]!.material as THREE.ShaderMaterial;
    const tex = mat.uniforms.uFog!.value as THREE.DataTexture;
    const data = tex.image.data as Uint8Array;
    const px = (tx: number, ty: number): number => {
      const ss = data.length / (64 * 64 * 4) ** 1 && Math.sqrt(data.length / 4 / (64 * 64));
      return data[((Math.floor((ty + 0.5) * ss) * 64 * ss + Math.floor((tx + 0.5) * ss)) * 4) + 3]!;
    };
    expect(px(20, 20)).toBe(0);
    expect(px(55, 55)).toBe(255);
    const before = tex.version;
    layer.update(frame(10));
    expect(tex.version).toBe(before);
    const first = Array.from(data.slice(0, 4));
    setTokens(themeTokens('neutral'));
    layer.update(frame(20));
    expect(tex.version).toBeGreaterThan(before);
    expect(Array.from(data.slice(0, 4))).not.toEqual(first);
    layer.dispose();
  });

  it('keeps the mottle still under reduced motion and drifts it otherwise', () => {
    const { scene, ctx, frame, setReduced } = setup();
    const layer = createFogLayer(ctx);
    const time = (): number => {
      let t = -1;
      scene.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) t = ((o as THREE.Mesh).material as THREE.ShaderMaterial).uniforms.uTime!.value as number;
      });
      return t;
    };
    layer.update(frame(5000));
    expect(time()).toBeCloseTo(5);
    setReduced(true);
    layer.update(frame(9000));
    expect(time()).toBe(0);
    layer.dispose();
  });

  it('re-drapes the sheets when the terrain installs its height field', () => {
    const { scene, ctx, frame } = setup();
    const layer = createFogLayer(ctx);
    layer.update(frame(0));
    ctx.height.install((x) => x * 0.1);
    layer.update(frame(16));
    let mesh: THREE.Mesh | undefined;
    scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) mesh = o as THREE.Mesh;
    });
    const pos = mesh!.geometry.getAttribute('position').array as Float32Array;
    const o = (MARGIN * SUBDIV * ((64 + 2 * MARGIN) * SUBDIV + 1) + (MARGIN + 20) * SUBDIV) * 3;
    expect(pos[o]).toBeCloseTo(20);
    expect(pos[o + 1]).toBeCloseTo(2);
    layer.dispose();
  });
});
