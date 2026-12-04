import { invalidate, useFrame } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { BufferGeometry, Color, Float32BufferAttribute, Line, LineBasicMaterial, LineSegments, Vector3, type Group } from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import modelUrl from '../../assets/woman-casual.glb?url';
import type { StateView } from '@directorcraft/core';
import { filmLook, filmState } from '../film';
import { lookFingerprint, type Look } from '../cast';
import { buildFigure, type FigureRig } from './figure';
import { DIRECTOR_AIM_HEIGHT, directorView, renderedPositions, scenePlayer } from '../player';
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

/** One rig per performer, built once; its look is re-applied when the authored look changes. */
export function useFigure(gltf: GLTF, key: string, look: Look): FigureRig {
  const rig = useMemo(() => buildFigure(gltf), [gltf, key]);
  useEffect(() => () => rig.dispose(), [rig]);
  const fp = `${lookFingerprint(look)}|${look.pose}`;
  useLayoutEffect(() => {
    rig.applyLook(look);
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the fingerprint is the look's identity
  }, [rig, fp]);
  return rig;
}

/**
 * Quaternius CC0 rigged performer (see assets/LICENSE-NOTE.md). Pose is a pure function of shot time:
 * position and heading from the cue path, walk-cycle time from distance walked, so scrubbing and replay are deterministic.
 * Standing still, the performer holds its authored pose (Character Caster).
 */
function Performer({ id, props, gltf }: { id: string; props: SceneProps; gltf: GLTF }) {
  const root = useRef<Group>(null);
  const look = filmLook(props.view, id);
  const rig = useFigure(gltf, id, look);
  const selected = props.selection.includes(id);
  const hovered = props.hover === id;

  useFrame(() => {
    const t = scenePlayer.time();
    const cues = filmState(props.view).cues[id] ?? [];
    const pos = positionAt(cues, t);
    const m = motionAt(cues, t);
    const g = root.current;
    if (!g) return;
    g.position.set(pos.x, 0, pos.y);
    g.rotation.y = m.heading;
    rig.pose({ moving: m.moving, walkPhase: m.distance / STRIDE, t, pose: look.pose });
    if (props.main) renderedPositions[id] = { x: pos.x, y: pos.y, t };
  });

  return (
    <group ref={root}>
      {/* Selection rings are UI: the director camera (and its exported frames) never shows them. */}
      {props.main && (selected || hovered) && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.03, 0]}>
          <ringGeometry args={[0.69, 0.80, 48]} />
          <meshBasicMaterial color={selected ? props.palette.select : props.palette.accent} transparent opacity={selected ? 1 : 0.65} />
        </mesh>
      )}
      <primitive object={rig.scene} scale={rig.scale} />
    </group>
  );
}

/** A performer standing alone at the origin, facing the camera, holding its pose: the Character Caster's fitting room. */
export function CastFigure({ gltf, id, look, turn = 0 }: { gltf: GLTF; id: string; look: Look; turn?: number }) {
  const rig = useFigure(gltf, `fit:${id}`, look);
  useFrame(({ clock }) => rig.pose({ moving: false, walkPhase: 0, t: clock.elapsedTime, pose: look.pose }));
  return <primitive object={rig.scene} scale={rig.scale} rotation={[0, turn, 0]} />;
}

export { usePerformerModel };


/** Inset picture shape the camera object's view cone is drawn for (matches .film-monitor-picture and the inset's fov). */
const DIRECTOR_FOV_DEG = 46;
const DIRECTOR_ASPECT = 16 / 9;
const CONE_LENGTH = 2.6;

/**
 * The director camera as an object on the stage: a tripod, a camera body aimed at the look-at point, a view cone showing
 * what the inset sees, and a ring where it is aimed. Drawn in the main viewport only; moved by the handles in Stage.tsx.
 */
function DirectorCameraObject({ palette }: { palette: StagePalette }) {
  const d = useSyncExternalStore(directorView.subscribe, directorView.get);
  const body = useRef<Group>(null);
  const { x, z, height, targetX, targetZ } = d.rig;
  useLayoutEffect(() => {
    body.current?.lookAt(targetX, DIRECTOR_AIM_HEIGHT, targetZ);
  }, [x, z, height, targetX, targetZ, d.visible]);
  const cone = useMemo(() => {
    const h = CONE_LENGTH * Math.tan((DIRECTOR_FOV_DEG * Math.PI) / 360);
    const w = h * DIRECTOR_ASPECT;
    const c: [number, number, number][] = [[-w, h, CONE_LENGTH], [w, h, CONE_LENGTH], [w, -h, CONE_LENGTH], [-w, -h, CONE_LENGTH]];
    const pts: number[] = [];
    c.forEach((q, i) => pts.push(0, 0, 0, ...q, ...q, ...(c[(i + 1) % 4] as [number, number, number])));
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pts, 3));
    return new LineSegments(g, new LineBasicMaterial({ color: palette.accent, transparent: true, opacity: 0.7 }));
  }, [palette.accent]);
  useEffect(
    () => () => {
      cone.geometry.dispose();
      (cone.material as LineBasicMaterial).dispose();
    },
    [cone],
  );
  if (!d.visible) return null;
  return (
    <>
      {/* tripod pole and foot */}
      <mesh position={[x, height / 2, z]}>
        <cylinderGeometry args={[0.03, 0.03, height, 6]} />
        <meshBasicMaterial color={palette.mark} />
      </mesh>
      <mesh position={[x, 0.04, z]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.28, 0.4, 24]} />
        <meshBasicMaterial color={palette.accent} />
      </mesh>
      {/* where it looks */}
      <mesh position={[targetX, 0.05, targetZ]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.3, 0.38, 24]} />
        <meshBasicMaterial color={palette.accent} transparent opacity={0.8} />
      </mesh>
      <group ref={body} position={[x, height, z]}>
        <mesh>
          <boxGeometry args={[0.42, 0.34, 0.62]} />
          <meshStandardMaterial color={palette.mark} roughness={0.55} />
        </mesh>
        <mesh position={[0, 0, 0.42]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.13, 0.17, 0.26, 12]} />
          <meshStandardMaterial color={palette.accent} roughness={0.4} />
        </mesh>
        <mesh position={[0, 0.27, -0.12]}>
          <boxGeometry args={[0.18, 0.18, 0.34]} />
          <meshStandardMaterial color={palette.mark} roughness={0.55} />
        </mesh>
        <primitive object={cone} />
      </group>
    </>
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
      <color attach="background" args={[props.palette.studio]} />
      <fogExp2 attach="fog" args={[new Color(props.palette.studio), 0.032]} />
      <ambientLight intensity={0.48} />
      <hemisphereLight args={[props.palette.fillLight, props.palette.deck, 1.0]} />
      <directionalLight
        position={[-5, 13, 7]}
        color={props.palette.keyLight}
        intensity={1.85}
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
      {props.main && <DirectorCameraObject palette={props.palette} />}
      {gltf && s.performerIds.map((id) => (
        <Performer gltf={gltf} key={id} id={id} props={props} />
      ))}
    </>
  );
}
