import { useEffect, useMemo, useRef } from 'react';
import { BufferGeometry, Color, Float32BufferAttribute, type SpotLight } from 'three';
import { FLOOR } from '../shot';
import type { StagePalette } from './palette';

/** Colour derived from two theme tokens (CSS variables only, plan X8). */
const mix = (a: string | Color, b: string | Color, t: number): Color => new Color(a).lerp(new Color(b), t);

/** Platform footprint in world units: x -9..15, z -7.5..8 (every default performer start and mark is on it). */
export const PLATFORM = { x0: FLOOR.x0, x1: FLOOR.x1, z0: FLOOR.y0, z1: FLOOR.y1 } as const;
const W = PLATFORM.x1 - PLATFORM.x0;
const D = PLATFORM.z1 - PLATFORM.z0;
const CX = (PLATFORM.x0 + PLATFORM.x1) / 2;
const CZ = (PLATFORM.z0 + PLATFORM.z1) / 2;

/** Floor mark: tape ring and cross on a tinted disc. The letter is a DOM pill (Stage.tsx) at the same point. */
export function FloorMark({ p, palette, pulse }: { p: { x: number; y: number }; palette: StagePalette; pulse: boolean }) {
  const tape = pulse ? palette.target : palette.mark;
  return (
    <group position={[p.x, 0.02, p.y]}>
      <mesh rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[1.25, 48]} />
        <meshBasicMaterial color={tape} transparent opacity={0.22} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.005, 0]}>
        <ringGeometry args={[1.1, 1.3, 48]} />
        <meshBasicMaterial color={tape} transparent opacity={pulse ? 1 : 0.9} />
      </mesh>
      {/* gaffer-tape cross */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.006, 0]}>
        <planeGeometry args={[0.1, 2.6]} />
        <meshBasicMaterial color={tape} transparent opacity={0.55} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.006, 0]}>
        <planeGeometry args={[2.6, 0.1]} />
        <meshBasicMaterial color={tape} transparent opacity={0.55} />
      </mesh>
    </group>
  );
}

function Spot({ at, target, palette }: { at: [number, number, number]; target: [number, number, number]; palette: StagePalette }) {
  const beam = mix(palette.target, palette.text, 0.5);
  const len = Math.hypot(target[0] - at[0], target[1] - at[1], target[2] - at[2]);
  const light = useRef<SpotLight>(null);
  useEffect(() => {
    const l = light.current;
    if (!l) return;
    l.target.position.set(...target);
    l.target.updateMatrixWorld();
  }, [target]);
  return (
    <group>
      <mesh position={[at[0], at[1] / 2, at[2]]} castShadow>
        <cylinderGeometry args={[0.07, 0.12, at[1], 8]} />
        <meshStandardMaterial color={mix(palette.panel, palette.bg, 0.4)} />
      </mesh>
      <mesh position={[at[0], at[1] + 0.1, at[2]]} castShadow>
        <boxGeometry args={[0.7, 0.5, 0.7]} />
        <meshStandardMaterial color={mix(palette.panel, palette.text, 0.15)} emissive={beam} emissiveIntensity={0.5} />
      </mesh>
      <spotLight ref={light} position={[at[0], at[1], at[2]]} angle={0.42} penumbra={0.7} intensity={90} distance={len * 2.2} color={beam} />
    </group>
  );
}

/** Rehearsal-stage set: raised floor with plank lines, back wall and flats, crates, a table, light stands and a lit apron. */
export function StageSet({ palette }: { palette: StagePalette }) {
  const wood = useMemo(() => mix(palette.ground, palette.accent, 0.3), [palette.ground, palette.accent]);
  const woodDark = useMemo(() => mix(palette.ground, palette.bg, 0.6), [palette.ground, palette.bg]);
  const wall = useMemo(() => mix(palette.panel, palette.bg, 0.35), [palette.panel, palette.bg]);
  const trim = useMemo(() => mix(palette.edge, palette.accent, 0.4), [palette.edge, palette.accent]);
  const planks = useMemo(() => {
    const v: number[] = [];
    for (let z = Math.ceil(PLATFORM.z0); z <= PLATFORM.z1; z += 1) v.push(PLATFORM.x0, 0.004, z, PLATFORM.x1, 0.004, z);
    for (let x = Math.ceil(PLATFORM.x0); x <= PLATFORM.x1; x += 4) v.push(x, 0.004, PLATFORM.z0, x, 0.004, PLATFORM.z1);
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(v, 3));
    return g;
  }, []);
  const edge = mix(wood, palette.text, 0.1);
  return (
    <group>
      {/* void floor under the platform */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.45, 0]} receiveShadow>
        <planeGeometry args={[80, 60]} />
        <meshStandardMaterial color={palette.bg} />
      </mesh>
      {/* raised platform with a lit front edge */}
      <mesh position={[CX, -0.245, CZ]} receiveShadow>
        <boxGeometry args={[W, 0.45, D]} />
        <meshStandardMaterial color={woodDark} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[CX, 0, CZ]} receiveShadow>
        <planeGeometry args={[W, D]} />
        <meshStandardMaterial color={wood} />
      </mesh>
      <lineSegments geometry={planks}>
        <lineBasicMaterial color={woodDark} transparent opacity={0.55} />
      </lineSegments>
      <mesh position={[CX, -0.02, PLATFORM.z1 + 0.05]}>
        <boxGeometry args={[W, 0.08, 0.12]} />
        <meshStandardMaterial color={edge} />
      </mesh>

      {/* back wall, baseboard and two flats */}
      <mesh position={[CX, 3, PLATFORM.z0 - 0.15]} castShadow receiveShadow>
        <boxGeometry args={[W, 6, 0.3]} />
        <meshStandardMaterial color={wall} />
      </mesh>
      <mesh position={[CX, 0.25, PLATFORM.z0 + 0.02]}>
        <boxGeometry args={[W, 0.5, 0.1]} />
        <meshStandardMaterial color={trim} />
      </mesh>
      <mesh position={[PLATFORM.x0 + 0.15, 2.5, CZ - 3]} castShadow receiveShadow>
        <boxGeometry args={[0.3, 5, 9]} />
        <meshStandardMaterial color={mix(wall, palette.bg, 0.2)} />
      </mesh>
      {/* window frame on the back wall */}
      <mesh position={[CX + 4, 3.2, PLATFORM.z0 + 0.05]}>
        <boxGeometry args={[4.4, 2.6, 0.08]} />
        <meshStandardMaterial color={trim} />
      </mesh>
      <mesh position={[CX + 4, 3.2, PLATFORM.z0 + 0.11]}>
        <boxGeometry args={[4, 2.2, 0.06]} />
        <meshStandardMaterial color={mix(palette.accent, palette.bg, 0.45)} emissive={palette.accent} emissiveIntensity={0.25} />
      </mesh>

      {/* props: crates, table, column */}
      <mesh position={[PLATFORM.x0 + 2, 0.55, PLATFORM.z0 + 1.5]} castShadow receiveShadow>
        <boxGeometry args={[1.8, 1.1, 1.6]} />
        <meshStandardMaterial color={mix(wood, palette.bg, 0.25)} />
      </mesh>
      <mesh position={[PLATFORM.x0 + 3.9, 0.35, PLATFORM.z0 + 1.2]} castShadow receiveShadow>
        <boxGeometry args={[1.1, 0.7, 1.1]} />
        <meshStandardMaterial color={mix(wood, palette.bg, 0.1)} />
      </mesh>
      <mesh position={[11.5, 0.45, 5.5]} castShadow receiveShadow>
        <boxGeometry args={[2.4, 0.9, 1.4]} />
        <meshStandardMaterial color={mix(palette.panel, palette.text, 0.2)} />
      </mesh>
      <mesh position={[11.5, 1.05, 5.5]} castShadow>
        <boxGeometry args={[2.6, 0.12, 1.6]} />
        <meshStandardMaterial color={trim} />
      </mesh>
      <mesh position={[PLATFORM.x1 - 1, 2.5, PLATFORM.z0 + 1]} castShadow>
        <cylinderGeometry args={[0.45, 0.5, 5, 16]} />
        <meshStandardMaterial color={mix(wall, palette.text, 0.18)} />
      </mesh>

      <Spot at={[-6, 5.5, -5.5]} target={[0, 0, 0]} palette={palette} />
      <Spot at={[12, 5.5, -5.5]} target={[8, 0, -4]} palette={palette} />
    </group>
  );
}
