import * as THREE from 'three';

/**
 * Materials of the entity layer. They are ShaderMaterials (instanced quads need per-instance data three's built-in materials do not
 * take) that light the sprite with the lights W4 puts in the scene: `LightRig` reads the ambient, hemisphere and sun lights from the
 * scene graph each frame and the fragment shader applies the same Lambert convention three's own materials use (colour / PI times
 * irradiance), so a sprite and the terrain next to it are lit by the same numbers. With no light in the scene a sprite is drawn
 * unlit (its plain colours), which is also what the layer does in tests.
 */

// ------------------------------------------------------------------------------------------------------------- lights

export interface LightUniforms {
  ambient: THREE.Color;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  sunColor: THREE.Color;
  /** Unit vector toward the sun. */
  sunDir: THREE.Vector3;
  /** At least one light was found. */
  found: boolean;
}

export const newLightUniforms = (): LightUniforms => ({
  ambient: new THREE.Color(Math.PI, Math.PI, Math.PI),
  hemiSky: new THREE.Color(0, 0, 0),
  hemiGround: new THREE.Color(0, 0, 0),
  sunColor: new THREE.Color(0, 0, 0),
  sunDir: new THREE.Vector3(-0.5, 0.75, -0.45).normalize(),
  found: false,
});

const RESCAN_FRAMES = 45;

/** Finds the scene's lights (rescanning now and then, since the lights belong to another layer) and reads their current values. */
export class LightRig {
  private ambient: THREE.AmbientLight[] = [];
  private hemi: THREE.HemisphereLight[] = [];
  private sun: THREE.DirectionalLight | null = null;
  private frames = RESCAN_FRAMES;
  private lastCount = -1;
  private readonly p = new THREE.Vector3();
  private readonly q = new THREE.Vector3();

  scan(scene: THREE.Object3D): void {
    this.ambient = [];
    this.hemi = [];
    this.sun = null;
    let n = 0;
    scene.traverse((o) => {
      n++;
      if ((o as THREE.AmbientLight).isAmbientLight) this.ambient.push(o as THREE.AmbientLight);
      else if ((o as THREE.HemisphereLight).isHemisphereLight) this.hemi.push(o as THREE.HemisphereLight);
      else if ((o as THREE.DirectionalLight).isDirectionalLight) {
        const d = o as THREE.DirectionalLight;
        if (!this.sun || d.intensity > this.sun.intensity) this.sun = d;
      }
    });
    this.lastCount = n;
    this.frames = 0;
  }

  /** Reads the lights into `out`. `scene` is rescanned every few dozen frames. */
  read(scene: THREE.Object3D, out: LightUniforms): LightUniforms {
    if (++this.frames >= RESCAN_FRAMES) this.scan(scene);
    let any = false;
    let ar = 0;
    let ag = 0;
    let ab = 0;
    for (const l of this.ambient) {
      if (!l.visible) continue;
      ar += l.color.r * l.intensity;
      ag += l.color.g * l.intensity;
      ab += l.color.b * l.intensity;
      any = true;
    }
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let gr = 0;
    let gg = 0;
    let gb = 0;
    for (const l of this.hemi) {
      if (!l.visible) continue;
      sr += l.color.r * l.intensity;
      sg += l.color.g * l.intensity;
      sb += l.color.b * l.intensity;
      gr += l.groundColor.r * l.intensity;
      gg += l.groundColor.g * l.intensity;
      gb += l.groundColor.b * l.intensity;
      any = true;
    }
    const d = this.sun;
    if (d && d.visible) {
      out.sunColor.setRGB(d.color.r * d.intensity, d.color.g * d.intensity, d.color.b * d.intensity);
      d.getWorldPosition(this.p);
      d.target.getWorldPosition(this.q);
      this.p.sub(this.q);
      if (this.p.lengthSq() > 1e-8) out.sunDir.copy(this.p).normalize();
      any = true;
    } else out.sunColor.setRGB(0, 0, 0);
    if (any) {
      out.ambient.setRGB(ar, ag, ab);
      out.hemiSky.setRGB(sr, sg, sb);
      out.hemiGround.setRGB(gr, gg, gb);
    } else {
      // No rig yet: draw the art as it is.
      out.ambient.setRGB(Math.PI, Math.PI, Math.PI);
      out.hemiSky.setRGB(0, 0, 0);
      out.hemiGround.setRGB(0, 0, 0);
    }
    out.found = any;
    return out;
  }

  /** Test hook: how many objects the last scan walked. */
  get scanned(): number {
    return this.lastCount;
  }
}

// ------------------------------------------------------------------------------------------------------------- shaders

const LIGHT_UNIFORMS = /* glsl */ `
  uniform vec3 uAmbient;
  uniform vec3 uHemiSky;
  uniform vec3 uHemiGround;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform vec3 uNormal;
`;

/** Lambert irradiance on the sprite normal, divided by PI like three's own materials. A half-wrapped sun term keeps a sprite with the sun behind it from going black. */
const LIGHT_FN = /* glsl */ `
  vec3 spriteIrradiance(vec3 n) {
    vec3 irr = uAmbient + mix(uHemiGround, uHemiSky, 0.5 + 0.5 * n.y);
    float nl = dot(n, uSunDir);
    irr += uSunColor * clamp((nl + 0.55) / 1.55, 0.0, 1.0);
    return irr * RECIPROCAL_PI;
  }
`;

export const SPRITE_VERT = /* glsl */ `
  attribute vec3 iPos;     // feet, world
  attribute vec3 iSize;    // width, height (tiles), anchor (share of the height below the feet)
  attribute vec4 iUv;      // uLeft, vBottom, uRight, vTop (uLeft > uRight when mirrored)
  attribute vec4 iTint;    // rgb multiplier, opacity
  uniform vec3 uRight;
  uniform vec3 uUp;
  uniform vec3 uBack;
  uniform float uPush;
  varying vec2 vUv;
  varying vec4 vTint;
  varying float vH;
  #include <fog_pars_vertex>
  void main() {
    float lx = (position.x - 0.5) * iSize.x;
    float ly = (position.y - iSize.z) * iSize.y;
    // above the feet the quad leans back; below them (the bottom margin of the art) it lies on the ground toward the camera
    vec3 off = ly >= 0.0 ? uUp * ly : -uBack * (-ly);
    vec3 world = iPos + uRight * lx + off;
    vec4 mvPosition = viewMatrix * vec4(world, 1.0);
    // a little toward the camera, so a leaning sprite is not cut by rising ground behind it; every sprite moves alike, so sprites keep their order
    mvPosition.z += uPush;
    gl_Position = projectionMatrix * mvPosition;
    vUv = vec2(mix(iUv.x, iUv.z, position.x), mix(iUv.y, iUv.w, position.y));
    vTint = iTint;
    vH = position.y;
    #include <fog_vertex>
  }
`;

export const SPRITE_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  ${LIGHT_UNIFORMS}
  varying vec2 vUv;
  varying vec4 vTint;
  varying float vH;
  #include <common>
  #include <fog_pars_fragment>
  ${LIGHT_FN}
  void main() {
    // a little sharper than the mip chain would pick: sprites are small and made of flat colour with a dark outline
    vec4 tex = texture2D(uMap, vUv, -0.6);
    // coverage from the alpha edge, one pixel wide (what three's alphaToCoverage does): with MSAA the edge is anti-aliased, without it it is a clean cut
    float cov = clamp((tex.a - 0.5) / max(fwidth(tex.a), 0.0001) + 0.5, 0.0, 1.0);
    if (cov <= 0.0) discard;
    vec3 lit = tex.rgb * vTint.rgb * spriteIrradiance(normalize(uNormal));
    // slightly darker toward the feet (ground contact), slightly lighter up top
    lit *= mix(0.84, 1.05, smoothstep(0.0, 0.9, vH));
    // a fade (a corpse) rides on the same coverage: with MSAA it is a dither of samples, without it a cut at half
    gl_FragColor = vec4(lit, cov * vTint.a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

export const SHADOW_VERT = /* glsl */ `
  attribute vec3 iPos;    // centre on the ground
  attribute vec4 iA;      // half extent x, half extent z, rotation, alpha
  attribute vec4 iB;      // exponent, slope in x, slope in z, where the edge starts (0 = soft all through, 0.85 = crisp)
  varying vec2 vLocal;
  varying float vAlpha;
  varying float vN;
  varying float vS;
  #include <fog_pars_vertex>
  void main() {
    vec2 l = position.xy * iA.xy;
    float c = cos(iA.z);
    float s = sin(iA.z);
    vec2 d = vec2(c * l.x - s * l.y, s * l.x + c * l.y);
    vec3 world = iPos + vec3(d.x, iB.y * d.x + iB.z * d.y + 0.03, d.y);
    vec4 mvPosition = viewMatrix * vec4(world, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    vLocal = position.xy;
    vAlpha = iA.w;
    vN = iB.x;
    vS = iB.w;
    #include <fog_vertex>
  }
`;

export const SHADOW_FRAG = /* glsl */ `
  uniform vec3 uColor;
  varying vec2 vLocal;
  varying float vAlpha;
  varying float vN;
  varying float vS;
  #include <common>
  #include <fog_pars_fragment>
  void main() {
    vec2 p = abs(vLocal);
    float d = pow(pow(p.x, vN) + pow(p.y, vN), 1.0 / vN);
    float a = (1.0 - smoothstep(vS, 1.0, d)) * vAlpha;
    if (a < 0.005) discard;
    gl_FragColor = vec4(uColor, a);
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

export interface SharedUniforms {
  readonly uAmbient: THREE.IUniform<THREE.Color>;
  readonly uHemiSky: THREE.IUniform<THREE.Color>;
  readonly uHemiGround: THREE.IUniform<THREE.Color>;
  readonly uSunColor: THREE.IUniform<THREE.Color>;
  readonly uSunDir: THREE.IUniform<THREE.Vector3>;
  readonly uNormal: THREE.IUniform<THREE.Vector3>;
}

/** The light uniforms every material shares, bound to one `LightUniforms` so a single write per frame feeds them all. */
export function sharedUniforms(l: LightUniforms): SharedUniforms {
  return {
    uAmbient: { value: l.ambient },
    uHemiSky: { value: l.hemiSky },
    uHemiGround: { value: l.hemiGround },
    uSunColor: { value: l.sunColor },
    uSunDir: { value: l.sunDir },
    uNormal: { value: new THREE.Vector3(0, 1, 0) },
  };
}

export function spriteMaterial(map: THREE.Texture, shared: SharedUniforms): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    vertexShader: SPRITE_VERT,
    fragmentShader: SPRITE_FRAG,
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uMap: { value: map },
        uRight: { value: new THREE.Vector3(1, 0, 0) },
        uUp: { value: new THREE.Vector3(0, 1, 0) },
        uBack: { value: new THREE.Vector3(0, 0, -1) },
        uPush: { value: 0.35 },
      },
    ]),
    fog: true,
    side: THREE.DoubleSide,
    transparent: false,
    alphaToCoverage: true,
    depthWrite: true,
    depthTest: true,
  });
  // UniformsUtils.merge clones every Color and Texture: put the live objects back, or later writes never reach the shader
  m.uniforms.uMap!.value = map;
  Object.assign(m.uniforms, shared);
  return m;
}

export function shadowMaterial(color: THREE.Color): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    vertexShader: SHADOW_VERT,
    fragmentShader: SHADOW_FRAG,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uColor: { value: color } }]),
    fog: true,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  });
  m.uniforms.uColor!.value = color;
  return m;
}
