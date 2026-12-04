/**
 * One rigged performer body built from the bundled GLB, with its look applied: part colours, hair style, headwear, glasses and a held
 * pose. Shared by the stage (Scene.tsx) and the Character Caster's fitting room, so both draw the same figure.
 *
 * Hair pieces and hats are simple original shapes parented to the Head bone, sized from the bind-pose bounds of the hair and eye
 * meshes, so they follow the head through every clip. The body itself has one modelled hairstyle; the others hide or cover it.
 */
import {
  AnimationMixer,
  Box3,
  CapsuleGeometry,
  Color,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  type AnimationAction,
  type BufferGeometry,
  type Material,
  type Object3D,
} from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { GLASSES_COLOUR, POSE_CLIP, TOPHAT_COLOUR, type Look, type Pose } from '../cast';

export const TARGET_HEIGHT = 2.0;

export interface FigureRig {
  readonly scene: Group;
  readonly mixer: AnimationMixer;
  readonly walk: AnimationAction | null;
  readonly idle: AnimationAction | null;
  readonly poses: Readonly<Partial<Record<Pose, AnimationAction>>>;
  /** Uniform scale that makes the body TARGET_HEIGHT tall. */
  readonly scale: number;
  /** Apply a look (colours, hair, hat, glasses). Cheap; call when the look changes. */
  applyLook(look: Look): void;
  /** Pose the body: walking at `walkT` seconds of the cycle, else the held pose (idle loops on `t`). */
  pose(o: { moving: boolean; walkPhase: number; t: number; pose: Pose }): void;
  dispose(): void;
}

interface HeadFrame {
  /** Container under the Head bone whose axes are the model's axes at bind pose, in model units. */
  readonly root: Group;
  /** Hair bounds relative to the head joint, in model units. */
  readonly box: Box3;
  /** Eye centre relative to the head joint, or null. */
  readonly eyes: Vector3 | null;
}

function headFrame(scene: Group, hairMeshes: readonly Object3D[], eyeMesh: Object3D | undefined): HeadFrame | null {
  const head = scene.getObjectByName('Head');
  if (!head || !hairMeshes.length) return null;
  scene.updateMatrixWorld(true);
  const joint = head.getWorldPosition(new Vector3());
  const box = new Box3();
  for (const m of hairMeshes) box.expandByObject(m, true);
  box.translate(joint.clone().negate());
  const eyes = eyeMesh ? new Box3().setFromObject(eyeMesh, true).getCenter(new Vector3()).sub(joint) : null;
  const root = new Group();
  root.name = 'look-head';
  root.quaternion.copy(head.getWorldQuaternion(root.quaternion).invert());
  const s = head.getWorldScale(new Vector3());
  root.scale.set(1 / (s.x || 1), 1 / (s.y || 1), 1 / (s.z || 1));
  head.add(root);
  return { root, box, eyes };
}

const mat = (color: string, roughness = 0.75) => new MeshStandardMaterial({ color, roughness });

/** Build the head pieces for one look into `frame.root` (cleared first). */
function buildHeadPieces(frame: HeadFrame, look: Look, owned: Set<{ dispose(): void }>) {
  for (const c of [...frame.root.children]) frame.root.remove(c);
  for (const o of owned) o.dispose();
  owned.clear();
  const b = frame.box;
  const w = b.max.x - b.min.x;
  const d = b.max.z - b.min.z;
  const cx = (b.min.x + b.max.x) / 2;
  const cz = (b.min.z + b.max.z) / 2;
  const top = b.max.y;
  const r = Math.max(w, d) / 2;
  const add = (geo: BufferGeometry, material: Material, at: [number, number, number], scale?: [number, number, number], rotX = 0) => {
    owned.add(geo);
    owned.add(material);
    const m = new Mesh(geo, material);
    m.position.set(...at);
    if (scale) m.scale.set(...scale);
    m.rotation.x = rotX;
    m.castShadow = true;
    frame.root.add(m);
  };
  const hair = mat(look.hair, 0.85);
  if (look.hairStyle === 'bun') add(new SphereGeometry(r * 0.42, 16, 12), hair, [cx, top - r * 0.25, b.min.z + r * 0.15]);
  if (look.hairStyle === 'ponytail') add(new CapsuleGeometry(r * 0.2, r * 1.1, 6, 12), hair, [cx, top - r * 1.05, b.min.z - r * 0.08], undefined, -0.35);
  if (look.hairStyle === 'afro') add(new SphereGeometry(r * 1.22, 20, 16), hair, [cx, top - r * 0.42, cz - r * 0.32], [1.08, 0.94, 1]);
  if (look.hairStyle === 'long') add(new CapsuleGeometry(r * 0.78, r * 1.3, 6, 16), hair, [cx, top - r * 1.55, b.min.z + r * 0.38], [1.12, 1, 0.42]);
  if (look.headwear !== 'none' && look.hairStyle !== 'afro') {
    const hat = mat(look.headwear === 'tophat' ? TOPHAT_COLOUR : look.pants, 0.7);
    if (look.headwear === 'cap') {
      add(new SphereGeometry(r * 1.04, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), hat, [cx, top - r * 0.62, cz]);
      add(new CylinderGeometry(r * 0.85, r * 0.85, r * 0.07, 20, 1, false, -Math.PI / 2, Math.PI), hat, [cx, top - r * 0.62, cz + r * 0.5], [1, 1, 1.25], 0.32);
    } else if (look.headwear === 'beanie') {
      add(new SphereGeometry(r * 1.08, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), hat, [cx, top - r * 0.66, cz], [1, 1.35, 1]);
      add(new CylinderGeometry(r * 1.1, r * 1.1, r * 0.3, 20, 1, true), hat, [cx, top - r * 0.66, cz]);
      add(new SphereGeometry(r * 0.22, 10, 8), hat, [cx, top + r * 0.8, cz]);
    } else {
      add(new CylinderGeometry(r * 0.82, r * 0.86, r * 1.6, 20), hat, [cx, top + r * 0.55, cz]);
      add(new CylinderGeometry(r * 1.45, r * 1.45, r * 0.07, 24), hat, [cx, top - r * 0.22, cz]);
    }
  }
  if (look.glasses) {
    const e = frame.eyes ?? new Vector3(cx, top - r * 1.1, b.max.z);
    const g = mat(GLASSES_COLOUR, 0.4);
    const ring = r * 0.26;
    const z = b.max.z + r * 0.02;
    add(new TorusGeometry(ring, ring * 0.16, 8, 20), g, [e.x - ring * 1.15, e.y, z]);
    add(new TorusGeometry(ring, ring * 0.16, 8, 20), g, [e.x + ring * 1.15, e.y, z]);
  }
}

export function buildFigure(gltf: GLTF): FigureRig {
  const scene = cloneSkinned(gltf.scene) as Group;
  const parts = new Map<string, { mesh: Mesh; mat: MeshStandardMaterial }[]>();
  scene.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    m.castShadow = true;
    m.frustumCulled = false; // FBX2glTF skins carry tiny bind-pose bounds that wrongly cull the body
    const mats = (Array.isArray(m.material) ? m.material : [m.material]).map((x) => x.clone());
    m.material = Array.isArray(m.material) ? mats : (mats[0] as Material);
    for (const x of mats) {
      const list = parts.get(x.name) ?? [];
      list.push({ mesh: m, mat: x as MeshStandardMaterial });
      parts.set(x.name, list);
    }
  });
  const meshesOf = (name: string) => (parts.get(name) ?? []).map((p) => p.mesh);
  const frame = headFrame(scene, [...meshesOf('Hair'), ...meshesOf('HairBase')], meshesOf('Eyes')[0]);

  const mixer = new AnimationMixer(scene);
  const clip = (suffix: string) => gltf.animations.find((a) => a.name.endsWith(suffix));
  const action = (suffix: string) => {
    const c = clip(suffix);
    if (!c) return null;
    const a = mixer.clipAction(c);
    a.play();
    a.setEffectiveWeight(0);
    return a;
  };
  const walk = action('Female_Walk');
  const idle = action('Female_Idle');
  const poses: Partial<Record<Pose, AnimationAction>> = {};
  for (const [p, def] of Object.entries(POSE_CLIP)) {
    const a = action(def.suffix);
    if (a) poses[p as Pose] = a;
  }
  scene.updateMatrixWorld(true);
  const h = new Box3().setFromObject(scene, true).getSize(new Vector3()).y;
  const owned = new Set<{ dispose(): void }>();
  let lastKey = '';

  const colour = (name: string, c: string | Color) => parts.get(name)?.forEach((p) => p.mat.color.set(c));
  const show = (name: string, v: boolean) => parts.get(name)?.forEach((p) => (p.mesh.visible = v));

  return {
    scene,
    mixer,
    walk,
    idle,
    poses,
    scale: h > 1e-6 ? TARGET_HEIGHT / h : 1,
    applyLook(look) {
      colour('Shirt', look.shirt);
      colour('Skin', look.skin);
      colour('Pants', look.pants);
      colour('Shoes', look.shoes);
      colour('Socks', new Color(look.pants).multiplyScalar(0.7));
      colour('Hair', look.hair);
      const shaved = look.hairStyle === 'shaved';
      colour('HairBase', shaved ? new Color(look.skin).lerp(new Color(look.hair), 0.22) : new Color(look.hair).multiplyScalar(0.8));
      // The modelled hair stays for its own style and for long hair; the others keep only the scalp layer.
      show('Hair', look.hairStyle === 'modeled' || look.hairStyle === 'long');
      show('HairBase', true);
      const key = [look.hairStyle, look.headwear, look.glasses, look.hair, look.pants].join('|');
      if (frame && key !== lastKey) buildHeadPieces(frame, look, owned);
      lastKey = key;
    },
    pose({ moving, walkPhase, t, pose }) {
      const held = !moving && pose !== 'idle' ? poses[pose] : undefined;
      for (const a of [walk, idle, ...Object.values(poses)]) {
        if (!a) continue;
        a.enabled = true;
        a.setEffectiveWeight(0);
      }
      if (moving && walk) {
        walk.setEffectiveWeight(1);
        walk.time = (walkPhase * walk.getClip().duration) % walk.getClip().duration;
      } else if (held) {
        held.setEffectiveWeight(1);
        held.time = POSE_CLIP[pose as Exclude<Pose, 'idle'>].at * held.getClip().duration;
      } else if (idle) {
        idle.setEffectiveWeight(1);
        idle.time = t % idle.getClip().duration;
      }
      mixer.update(0);
    },
    dispose() {
      for (const o of owned) o.dispose();
      owned.clear();
      mixer.stopAllAction();
    },
  };
}
