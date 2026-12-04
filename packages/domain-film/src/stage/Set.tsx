import { useEffect, useMemo, useRef } from 'react';
import { BufferGeometry, CanvasTexture, Color, Float32BufferAttribute, SRGBColorSpace, type SpotLight } from 'three';
import { FLOOR } from '../shot';
import type { StagePalette } from './palette';

const mix = (a: string, b: string, t: number) => new Color(a).lerp(new Color(b), t);
const W = FLOOR.x1 - FLOOR.x0;
const D = FLOOR.y1 - FLOOR.y0;
const CX = (FLOOR.x0 + FLOOR.x1) / 2;
const CZ = (FLOOR.y0 + FLOOR.y1) / 2;

/** Scenic deck, painted once per palette. Staggered boards, a perimeter tape line and registration ticks give the eye scale. */
function deckTexture(p: StagePalette) {
  const canvas = document.createElement('canvas');
  canvas.width = 1536;
  canvas.height = 992;
  const ctx = canvas.getContext('2d')!;
  const { width, height } = canvas;
  ctx.fillStyle = p.deck;
  ctx.fillRect(0, 0, width, height);
  let seed = 32;
  const random = () => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const boardH = 38;
  for (let y = 0, row = 0; y < height; y += boardH, row++) {
    for (let x = -((row % 3) * 128); x < width; x += 384) {
      ctx.fillStyle = p.studio;
      ctx.globalAlpha = 0.04 + random() * 0.12;
      ctx.fillRect(x, y, 384, boardH);
      ctx.globalAlpha = 0.34;
      ctx.fillRect(x, y, 384, 1.5);
      ctx.fillRect(x, y, 1, boardH);
    }
  }
  ctx.fillStyle = p.studio;
  ctx.globalAlpha = 0.06;
  for (let i = 0; i < 7800; i++) ctx.fillRect(random() * width, random() * height, random() * 75 + 2, random() + 0.6);
  const inset = 28;
  ctx.strokeStyle = p.tape;
  ctx.globalAlpha = 0.48;
  ctx.lineWidth = 2;
  ctx.strokeRect(inset, inset, width - 2 * inset, height - 2 * inset);
  ctx.fillStyle = p.tape;
  for (let x = 64; x < width; x += 32) {
    const depth = x % 128 === 0 ? 12 : 6;
    ctx.fillRect(x, height - inset - depth, 2, depth);
    ctx.fillRect(x, inset, 2, depth);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** Scenic flats are outside the usable floor. A single painted backdrop keeps the battens and lit booth glazing inexpensive. */
function flatTexture(p: StagePalette) {
  const canvas = document.createElement('canvas');
  canvas.width = 1536;
  canvas.height = 384;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = p.studio;
  ctx.fillRect(0, 0, 1536, 384);
  for (let j = 0; j < 1536; j += 192) {
    const panel = ctx.createLinearGradient(j, 0, j + 192, 0);
    panel.addColorStop(0, mix(p.studio, p.fillLight, 0.10).getStyle());
    panel.addColorStop(0.03, p.studio);
    panel.addColorStop(1, mix(p.studio, p.fillLight, 0.025).getStyle());
    ctx.fillStyle = panel;
    ctx.fillRect(j, 0, 191, 384);
  }
  const windowX = 868, windowW = 352;
  ctx.fillStyle = mix(p.studio, p.fillLight, 0.2).getStyle();
  ctx.fillRect(windowX - 8, 88, windowW + 16, 166);
  const glass = ctx.createLinearGradient(windowX, 80, windowX + 70, 250);
  glass.addColorStop(0, p.fillLight);
  glass.addColorStop(0.58, mix(p.studio, p.fillLight, 0.3).getStyle());
  glass.addColorStop(1, p.studio);
  ctx.fillStyle = glass;
  ctx.fillRect(windowX, 96, windowW, 150);
  ctx.fillStyle = p.studio;
  for (let i = 1; i < 4; i++) ctx.fillRect(windowX + i * windowW / 4 - 2, 96, 5, 150);
  ctx.fillRect(windowX, 164, windowW, 5);
  ctx.globalAlpha = 0.26;
  for (let y = 102; y < 246; y += 13) ctx.fillRect(windowX, y, windowW, 2);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

export function FloorMark({ p, palette, pulse }: { p: { x: number; y: number }; palette: StagePalette; pulse: boolean }) {
  const tape = pulse ? palette.target : palette.tape;
  return (
    <group position={[p.x, 0.018, p.y]} rotation={[-Math.PI / 2, 0, 0]}>
      <mesh>
        <ringGeometry args={[0.90, pulse ? 1 : 0.94, 56]} />
        <meshBasicMaterial color={tape} transparent opacity={pulse ? 1 : 0.8} />
      </mesh>
      {[0, 1, 2, 3].map((side) => (
        <group key={side} rotation={[0, 0, side * Math.PI / 2]}>
          <mesh position={[0, 0.88, 0.004]}>
            <planeGeometry args={[0.085, 0.35]} />
            <meshBasicMaterial color={tape} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

function Stand({ x, z, yaw, warm, palette }: { x: number; z: number; yaw: number; warm: boolean; palette: StagePalette }) {
  const chromed = mix(palette.studio, palette.fillLight, 0.36);
  const light = useRef<SpotLight>(null);
  useEffect(() => {
    const source = light.current;
    if (!source) return;
    source.target.position.set(warm ? -0.8 : 6, 0, 1);
    source.target.updateMatrixWorld();
  }, [warm]);
  return (
    <group>
      <group position={[x, 0, z]}>
        <mesh position={[0, 2, 0]}>
          <cylinderGeometry args={[0.038, 0.058, 4, 8]} />
          <meshStandardMaterial color={chromed} />
        </mesh>
        {[0, 2.094, 4.189].map((angle) => (
          <group key={angle} rotation={[0, angle, 0]}>
            <mesh position={[0, 0.31, 0.42]} rotation={[-0.98, 0, 0]}>
              <cylinderGeometry args={[0.035, 0.045, 1.05, 6]} />
              <meshStandardMaterial color={chromed} />
            </mesh>
          </group>
        ))}
        <group position={[0, 4.14, 0]} rotation={[-0.35, yaw, 0]}>
          <mesh rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.34, 0.23, 0.6, 12]} />
            <meshStandardMaterial color={palette.studio} />
          </mesh>
          <mesh position={[0, 0, 0.307]}>
            <circleGeometry args={[0.255, 16]} />
            <meshBasicMaterial color={warm ? palette.keyLight : palette.fillLight} toneMapped={false} />
          </mesh>
          {[-1, 1].map((side) => (
            <mesh key={side} position={[side * 0.31, 0, 0.42]} rotation={[0, side * 0.44, 0]}>
              <boxGeometry args={[0.04, 0.54, 0.42]} />
              <meshStandardMaterial color={chromed} />
            </mesh>
          ))}
        </group>
      </group>
      <spotLight ref={light} position={[x, 4.14, z]} color={warm ? palette.keyLight : palette.fillLight} angle={0.56} penumbra={0.92} intensity={warm ? 400 : 320} distance={26} />
    </group>
  );
}

function RoadCase({ x, z, size, palette }: { x: number; z: number; size: number; palette: StagePalette }) {
  const rail = mix(palette.studio, palette.fillLight, 0.28);
  return (
    <group position={[x, 0, z]} scale={size}>
      <mesh position={[0, 0.51, 0]} castShadow receiveShadow>
        <boxGeometry args={[1.65, 0.94, 1.04]} />
        <meshStandardMaterial color={palette.studio} roughness={0.68} />
      </mesh>
      {[0.11, 0.78, 0.97].map((y) => (
        <mesh key={y} position={[0, y, 0]}>
          <boxGeometry args={[1.69, 0.035, 1.075]} />
          <meshStandardMaterial color={rail} />
        </mesh>
      ))}
      <mesh position={[0, 0.70, 0.533]}>
        <boxGeometry args={[0.32, 0.10, 0.03]} />
        <meshStandardMaterial color={rail} />
      </mesh>
    </group>
  );
}

/** An open soundstage with its actual usable floor at y=0. The dressing stays at the edges so floor targets remain legible. */
export function StageSet({ palette }: { palette: StagePalette }) {
  const deck = useMemo(() => deckTexture(palette), [palette]);
  const flat = useMemo(() => flatTexture(palette), [palette]);
  useEffect(() => () => { deck.dispose(); flat.dispose(); }, [deck, flat]);
  const truss = useMemo(() => {
    const v: number[] = [];
    const z = FLOOR.y0 - 0.34;
    for (let i = 0; i < W; i++) {
      const x = FLOOR.x0 + i;
      v.push(x, 4.8, z, x + 1, 5.16, z, x, 5.16, z, x + 1, 4.8, z);
    }
    v.push(FLOOR.x0, 4.8, z, FLOOR.x1, 4.8, z, FLOOR.x0, 5.16, z, FLOOR.x1, 5.16, z);
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(v, 3));
    return geometry;
  }, []);
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.43, 0]} receiveShadow>
        <planeGeometry args={[100, 80]} />
        <meshStandardMaterial color={palette.studio} roughness={0.96} />
      </mesh>
      <mesh position={[CX, -0.23, CZ]}>
        <boxGeometry args={[W, 0.44, D]} />
        <meshStandardMaterial color={mix(palette.studio, palette.deck, 0.12)} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[CX, 0, CZ]} receiveShadow>
        <planeGeometry args={[W, D]} />
        <meshStandardMaterial map={deck} roughness={0.9} />
      </mesh>
      <mesh position={[CX, 3, FLOOR.y0 - 0.72]} receiveShadow>
        <planeGeometry args={[W, 6]} />
        <meshStandardMaterial map={flat} roughness={0.83} />
      </mesh>
      <mesh position={[CX, 0.11, FLOOR.y0 - 0.52]}>
        <boxGeometry args={[W, 0.22, 0.22]} />
        <meshStandardMaterial color={mix(palette.studio, palette.fillLight, 0.12)} />
      </mesh>
      <lineSegments geometry={truss}>
        <lineBasicMaterial color={mix(palette.studio, palette.fillLight, 0.25)} />
      </lineSegments>
      <RoadCase x={-6.3} z={-6.15} size={1.2} palette={palette} />
      <RoadCase x={-4.5} z={-6.53} size={0.8} palette={palette} />
      <Stand x={-5.35} z={-4.85} yaw={0.55} warm palette={palette} />
      <Stand x={10.95} z={-6.2} yaw={-0.55} warm={false} palette={palette} />
    </group>
  );
}
