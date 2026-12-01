import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimationMixer, Box3, BufferGeometry, Line, LineBasicMaterial, Vector3, type Group, type Material, type Mesh, type MeshStandardMaterial } from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import modelUrl from '../../assets/woman-casual.glb?url';
import type { StateView } from '@directorcraft/core';
import { filmState } from '../film';
import { renderedPositions, scenePlayer } from '../player';
import { MARK_IDS, cuedIds, motionAt, positionAt } from '../shot';
import type { StagePalette } from './palette';
import { FloorMark, StageSet } from './Set';

interface SceneProps {
  readonly view: StateView;
  readonly palette: StagePalette;
  readonly selection: readonly string[];
  readonly hover: string | null;
  /** Mark ids to pulse (a stage-point pick is armed). */
  readonly armedPick: boolean;
  /** Only the main viewport reports rendered positions to the probe. */
  readonly main: boolean;
}

const PERFORMER_MODEL = modelUrl;

/**
 * The performer GLB is loaded outside React Suspense. A suspended `useGLTF` inside an R3F Canvas makes the Canvas throw a
 * never-resolving promise into the DOM tree, which froze the whole surface under load (S3 stall diagnosis). Here the canvas
 * mounts at once and performers appear when the model arrives. Plain GLTFLoader: no Draco or meshopt decoder, no CDN.
 */
let loaded: GLTF | null = null;
let loading: Promise<GLTF> | null = null;
export function loadPerformerModel(): Promise<GLTF> {
  loading ??= new GLTFLoader().loadAsync(PERFORMER_MODEL).then(
    (g) => (loaded = g),
    (err) => {
      loading = null; // allow a retry on the next mount
      throw err;
    },
  );
  return loading;
}
export const performerModelLoaded = () => loaded !== null;
function usePerformerModel(): GLTF | null {
  const [model, setModel] = useState<GLTF | null>(loaded);
  useEffect(() => {
    if (model) return;
    let live = true;
    loadPerformerModel().then((g) => live && setModel(g), () => undefined);
    return () => {
      live = false;
    };
  }, [model]);
  return model;
}
const STRIDE = 2.2; // world units per walk cycle (cosmetic; foot sliding is accepted)
const TARGET_HEIGHT = 2.0;

/**
 * Quaternius CC0 rigged performer (see assets/LICENSE-NOTE.md). Pose is a pure function of shot time:
 * position and heading from the cue path, walk-cycle time from distance walked, so scrubbing and replay are deterministic.
 */
function Performer({ id, color, props, gltf }: { id: string; color: string; props: SceneProps; gltf: GLTF }) {
  const root = useRef<Group>(null);
  const ring = useRef<Mesh>(null);
  const rig = useMemo(() => {
    const scene = cloneSkinned(gltf.scene) as Group;
    scene.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      m.castShadow = true;
      m.frustumCulled = false; // FBX2glTF skins carry tiny bind-pose bounds that wrongly cull the body
      const mats = (Array.isArray(m.material) ? m.material : [m.material]).map((mat) => {
        const c = mat.clone();
        if (c.name === 'Shirt') (c as MeshStandardMaterial).color.set(color);
        return c;
      });
      m.material = Array.isArray(m.material) ? mats : (mats[0] as Material);
    });
    const mixer = new AnimationMixer(scene);
    const clip = (suffix: string) => gltf.animations.find((a) => a.name.endsWith(suffix));
    const walkClip = clip('Female_Walk');
    const idleClip = clip('Female_Idle');
    const walk = walkClip ? mixer.clipAction(walkClip) : null;
    const idle = idleClip ? mixer.clipAction(idleClip) : null;
    walk?.play();
    idle?.play();
    scene.updateMatrixWorld(true);
    const h = new Box3().setFromObject(scene, true).getSize(new Vector3()).y;
    return { scene, mixer, walk, idle, scale: h > 1e-6 ? TARGET_HEIGHT / h : 1 };
  }, [gltf, color]);
  const selected = props.selection.includes(id);
  const hovered = props.hover === id;

  useFrame(({ clock }) => {
    const t = scenePlayer.time();
    const cues = filmState(props.view).cues[id] ?? [];
    const pos = positionAt(cues, t);
    const m = motionAt(cues, t);
    const g = root.current;
    if (!g) return;
    g.position.set(pos.x, 0, pos.y);
    g.rotation.y = m.heading;
    const { walk, idle, mixer } = rig;
    if (walk) {
      walk.enabled = true;
      walk.setEffectiveWeight(m.moving ? 1 : 0);
      walk.time = ((m.distance / STRIDE) * walk.getClip().duration) % walk.getClip().duration;
    }
    if (idle) {
      idle.enabled = true;
      idle.setEffectiveWeight(m.moving ? 0 : 1);
      idle.time = clock.elapsedTime % idle.getClip().duration;
    }
    mixer.update(0);
    if (ring.current) ring.current.rotation.z += 0.01;
    if (props.main) renderedPositions[id] = { x: pos.x, y: pos.y, t };
  });

  return (
    <group ref={root}>
      {(selected || hovered) && (
        <mesh ref={ring} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.03, 0]}>
          <ringGeometry args={[0.78, 1.0, 40]} />
          <meshBasicMaterial color={selected ? props.palette.select : props.palette.accent} transparent opacity={selected ? 1 : 0.65} />
        </mesh>
      )}
      <primitive object={rig.scene} scale={rig.scale} />
    </group>
  );
}

/** The path of a selected performer drawn on the floor through its cues (view only). */
function PathLine({ cues, color }: { cues: readonly { x: number; y: number }[]; color: string }) {
  const line = useMemo(() => new Line(new BufferGeometry().setFromPoints(cues.map((c) => new Vector3(c.x, 0.06, c.y))), new LineBasicMaterial({ color })), [cues, color]);
  useEffect(
    () => () => {
      line.geometry.dispose();
      (line.material as LineBasicMaterial).dispose();
    },
    [line],
  );
  return <primitive object={line} />;
}

export function StageScene(props: SceneProps) {
  const s = filmState(props.view);
  const gltf = usePerformerModel();
  return (
    <>
      <color attach="background" args={[props.palette.bg]} />
      <ambientLight intensity={0.6} />
      <hemisphereLight args={[props.palette.text, props.palette.bg, 0.45]} />
      <directionalLight
        position={[6, 14, 10]}
        intensity={1.5}
        castShadow
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-16}
        shadow-camera-right={18}
        shadow-camera-top={12}
        shadow-camera-bottom={-12}
        shadow-camera-near={1}
        shadow-camera-far={40}
        shadow-bias={-0.0005}
      />
      <StageSet palette={props.palette} />
      {MARK_IDS.map((id) => (
        <FloorMark key={id} p={s.marks[id]} palette={props.palette} pulse={props.armedPick} />
      ))}
      {props.main &&
        cuedIds(s, props.selection)
          .filter((id) => (s.cues[id]?.length ?? 0) > 1)
          .map((id) => <PathLine key={id} cues={s.cues[id] as readonly { x: number; y: number }[]} color={props.palette.target} />)}
      {gltf && s.performerIds.map((id) => (
        <Performer gltf={gltf} key={id} id={id} props={props} color={(props.view.entity(id)?.props['color'] as string | undefined) ?? props.palette.mark} />
      ))}
    </>
  );
}
