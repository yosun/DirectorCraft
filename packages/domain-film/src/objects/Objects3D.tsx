/**
 * Draws the placed 3D objects inside a stage canvas (the main viewport and the director camera both mount it).
 *
 * Files are read and parsed outside React (`prepareAsset`, cached per file), so a canvas never suspends on a file (a suspended loader in an
 * R3F canvas froze the surface before, see Scene.tsx). Each object is sized so its longest side is `size` metres, centred on its point and
 * stood on the floor. Meshes: GLB and glTF (meshopt is decoded with the bundled decoder; Draco and KTX2 are refused at import), OBJ, STL
 * and PLY. Splats: a splat PLY is converted to `.splat` rows, then drawn by the first splat renderer that can (splatBackends.ts); the built-in
 * WebGL2 renderer (splatMesh.ts) is always there as the fallback.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { invalidate, useThree } from '@react-three/fiber';
import { Box3, BufferGeometry, Color, Material, Mesh, MeshStandardMaterial, Object3D, Points, PointsMaterial } from 'three';
import type { StateView } from '@directorcraft/core';
import { gaussianPlyToSplat, splatBounds } from '@directorcraft/shared';
import type { StagePalette } from '../stage/palette';
import { UNTEXTURED_COLOR, VERTEX_COLOR_BASE, objectsOf, type FileAssetRef, type PlacedObject, type Shape } from './model';
import { objectLibrary } from './library';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { drawSplat, prepareSplat, type PreparedSplat } from './splatBackends';

type Box = { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
type Prepared = { readonly kind: 'mesh'; readonly template: Object3D; readonly box: Box } | { readonly kind: 'splat'; readonly splat: PreparedSplat; readonly box: Box };

export class MissingFileError extends Error {
  constructor() {
    super('The file for this object is not in this browser’s object library. Import it again to see it.');
    this.name = 'MissingFileError';
  }
}

// ------------------------------------------------------------------ status (probe and panels read it)

/** `renderer` names who drew a splat; `note` says why a preferred splat renderer was passed over. */
export type RenderStatus = { readonly state: 'loading' } | { readonly state: 'ready'; readonly renderer?: string; readonly note?: string } | { readonly state: 'missing' | 'failed'; readonly reason: string };
const status = new Map<string, RenderStatus>();
const statusListeners = new Set<() => void>();
let statusSnapshot: Readonly<Record<string, RenderStatus>> = {};
function setStatus(id: string, s: RenderStatus) {
  const prev = status.get(id);
  if (prev && JSON.stringify(prev) === JSON.stringify(s)) return;
  status.set(id, s);
  statusSnapshot = Object.fromEntries(status);
  statusListeners.forEach((l) => l());
}
export const objectRenderStatus = {
  subscribe(fn: () => void) {
    statusListeners.add(fn);
    return () => statusListeners.delete(fn);
  },
  get: () => statusSnapshot,
};

// ------------------------------------------------------------------ preparing files (outside React)

const prepared = new Map<string, Promise<Prepared>>();
const boxOf = (o: Object3D): Box => {
  const b = new Box3().setFromObject(o);
  if (b.isEmpty()) return { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] };
  return { min: [b.min.x, b.min.y, b.min.z], max: [b.max.x, b.max.y, b.max.z] };
};
const buffer = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const plain = (geo: BufferGeometry): Material => new MeshStandardMaterial({ color: geo.hasAttribute('color') ? VERTEX_COLOR_BASE : UNTEXTURED_COLOR, vertexColors: geo.hasAttribute('color'), roughness: 0.75 });

async function parseMesh(ref: FileAssetRef, bytes: Uint8Array): Promise<Object3D> {
  switch (ref.format) {
    case 'glb':
    case 'gltf': {
      const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([import('three/examples/jsm/loaders/GLTFLoader.js'), import('three/examples/jsm/libs/meshopt_decoder.module.js')]);
      const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
      const data = ref.format === 'glb' ? buffer(bytes) : new TextDecoder().decode(bytes);
      const gltf = await loader.parseAsync(data, '');
      return gltf.scene;
    }
    case 'obj': {
      const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
      const group = new OBJLoader().parse(new TextDecoder().decode(bytes));
      group.traverse((o) => {
        const m = o as Mesh;
        if (m.isMesh) m.material = plain(m.geometry);
      });
      return group;
    }
    case 'stl': {
      const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js');
      const geo = new STLLoader().parse(buffer(bytes));
      geo.computeVertexNormals();
      const mesh = new Mesh(geo, plain(geo));
      // STL files are almost always Z-up (3D printing); the stage is Y-up.
      mesh.rotation.x = -Math.PI / 2;
      const g = new Object3D();
      g.add(mesh);
      return g;
    }
    case 'ply-mesh':
    case 'ply-points': {
      const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader.js');
      const geo = new PLYLoader().parse(buffer(bytes));
      if (geo.index) {
        if (!geo.hasAttribute('normal')) geo.computeVertexNormals();
        return new Mesh(geo, plain(geo));
      }
      const c = geo.hasAttribute('color');
      return new Points(geo, new PointsMaterial({ size: 0.02, vertexColors: c, color: c ? VERTEX_COLOR_BASE : UNTEXTURED_COLOR, sizeAttenuation: true }));
    }
    default:
      throw new Error('This file is not a mesh.');
  }
}

export function prepareAsset(ref: FileAssetRef): Promise<Prepared> {
  const key = `${ref.id}:${ref.format}`;
  let p = prepared.get(key);
  if (!p) {
    p = (async (): Promise<Prepared> => {
      const bytes = await objectLibrary.bytes(ref.id);
      if (!bytes) throw new MissingFileError();
      if (ref.kind === 'splat') {
        const splat = ref.format === 'ply-splat' ? gaussianPlyToSplat(bytes).splat : bytes;
        return { kind: 'splat', splat: prepareSplat(splat), box: ref.bounds ?? splatBounds(splat) };
      }
      const template = await parseMesh(ref, bytes);
      template.traverse((o) => {
        const m = o as Mesh;
        if (m.isMesh) {
          m.castShadow = true;
          m.receiveShadow = true;
        }
      });
      template.updateMatrixWorld(true);
      return { kind: 'mesh', template, box: boxOf(template) };
    })();
    // A missing file may arrive later (imported again): do not cache the failure.
    p.catch(() => prepared.delete(key));
    prepared.set(key, p);
  }
  return p;
}

// ------------------------------------------------------------------ components

/** One splat drawing per placement and canvas, by the first splat renderer that can draw it here (the built-in one as the fallback). */
function SplatView({ id, splat, main }: { id: string; splat: PreparedSplat; main: boolean }) {
  const gl = useThree((st) => st.gl);
  const [obj, setObj] = useState<Object3D | null>(null);
  useEffect(() => {
    let live = true;
    let dispose: (() => void) | null = null;
    drawSplat(splat, { api: 'webgl2', count: splat.count, highQuality: false }, gl).then(
      (c) => {
        if (!live) return c.drawing.dispose();
        dispose = () => c.drawing.dispose();
        setObj(c.drawing.object);
        if (main) setStatus(id, { state: 'ready', renderer: c.backend.label, ...(c.fellBack ? { note: c.fellBack } : {}) });
        invalidate();
      },
      (e: unknown) => main && setStatus(id, { state: 'failed', reason: `The splat could not be drawn: ${e instanceof Error ? e.message : String(e)}` }),
    );
    return () => {
      live = false;
      dispose?.();
      setObj(null);
    };
  }, [splat, gl, id, main]);
  return obj ? <primitive object={obj} /> : null;
}

const SHAPE_BOX: Readonly<Record<Shape, Box>> = {
  box: { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
  sphere: { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
  cylinder: { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
  cone: { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
  torus: { min: [-0.5, -0.5, -0.15], max: [0.5, 0.5, 0.15] },
  capsule: { min: [-0.25, -0.5, -0.25], max: [0.25, 0.5, 0.25] },
  plane: { min: [-0.5, -0.5, -0.02], max: [0.5, 0.5, 0.02] },
};

function ShapeGeometry({ shape }: { shape: Shape }) {
  switch (shape) {
    case 'box': return <boxGeometry args={[1, 1, 1]} />;
    case 'sphere': return <sphereGeometry args={[0.5, 40, 24]} />;
    case 'cylinder': return <cylinderGeometry args={[0.5, 0.5, 1, 40]} />;
    case 'cone': return <coneGeometry args={[0.5, 1, 40]} />;
    case 'torus': return <torusGeometry args={[0.35, 0.15, 20, 48]} />;
    case 'capsule': return <capsuleGeometry args={[0.25, 0.5, 8, 24]} />;
    case 'plane': return <boxGeometry args={[1, 1, 0.04]} />;
  }
}

/** Sized, turned and stood on the floor: longest side = size, centred on (x, y), bottom at `lift`. */
function Placement({ o, box, children, palette, selected }: { o: PlacedObject; box: Box; children: ReactNode; palette: StagePalette; selected: boolean }) {
  const d = [box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]];
  const longest = Math.max(d[0]!, d[1]!, d[2]!) || 1;
  const k = o.size / longest;
  const c: [number, number, number] = [(box.max[0] + box.min[0]) / 2, (box.max[1] + box.min[1]) / 2, (box.max[2] + box.min[2]) / 2];
  const half = (d[1]! / 2) * k;
  const footprint = (Math.max(d[0]!, d[2]!) * k) / 2;
  return (
    <group>
      <group position={[o.x, o.lift + half, o.y]} rotation={[0, (o.rotation * Math.PI) / 180, 0]} scale={k}>
        <group rotation={[o.flip ? Math.PI : 0, 0, 0]}>
          <group position={[-c[0], -c[1], -c[2]]}>{children}</group>
        </group>
      </group>
      {selected && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[o.x, 0.035, o.y]}>
          <ringGeometry args={[footprint + 0.12, footprint + 0.22, 48]} />
          <meshBasicMaterial color={palette.select} />
        </mesh>
      )}
    </group>
  );
}

function Missing({ o, palette, selected, reason }: { o: PlacedObject; palette: StagePalette; selected: boolean; reason: string }) {
  const box = { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] } as const;
  return (
    <Placement o={{ ...o, flip: false }} box={box} palette={palette} selected={selected}>
      <mesh userData={{ reason }}>
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial color={palette.target} wireframe />
      </mesh>
    </Placement>
  );
}

function FileObject({ o, palette, selected, main }: { o: PlacedObject; palette: StagePalette; selected: boolean; main: boolean }) {
  const ref = o.asset as FileAssetRef;
  const [ready, setReady] = useState<Prepared | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // A missing file is looked for again when the library changes (the file imported again).
  const [retry, setRetry] = useState(0);
  const failed = useRef(false);
  failed.current = problem !== null;
  useEffect(() => objectLibrary.subscribe(() => failed.current && setRetry((n) => n + 1)), []);
  useEffect(() => {
    let live = true;
    if (main) setStatus(o.id, { state: 'loading' });
    prepareAsset(ref).then(
      (p) => {
        if (!live) return;
        setReady(p);
        setProblem(null);
        // A splat reports ready once a renderer has drawn it (SplatView).
        if (main && p.kind === 'mesh') setStatus(o.id, { state: 'ready' });
        invalidate();
      },
      (e: unknown) => {
        if (!live) return;
        const missing = e instanceof MissingFileError;
        const reason = e instanceof Error ? e.message : 'The file could not be read.';
        setProblem(reason);
        if (main) setStatus(o.id, { state: missing ? 'missing' : 'failed', reason: missing ? reason : `The file could not be drawn: ${reason}` });
        invalidate();
      },
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref.id, ref.format, main, o.id, retry]);

  // Each placement gets its own copy of the template (geometry and materials are shared).
  // SkeletonUtils.clone rebinds skinned meshes to their own bones (a plain clone would keep drawing with the template's skeleton).
  const clone = useMemo(() => (ready?.kind === 'mesh' ? cloneSkinned(ready.template) : null), [ready]);
  if (problem || !ready) return problem ? <Missing o={o} palette={palette} selected={selected} reason={problem} /> : null;
  if (ready.kind === 'mesh' && clone) {
    return (
      <Placement o={o} box={ready.box} palette={palette} selected={selected}>
        <primitive object={clone} />
      </Placement>
    );
  }
  if (ready.kind !== 'splat') return null;
  return (
    <Placement o={o} box={ready.box} palette={palette} selected={selected}>
      <SplatView id={o.id} splat={ready.splat} main={main} />
    </Placement>
  );
}

function ShapeObject({ o, palette, selected, main }: { o: PlacedObject; palette: StagePalette; selected: boolean; main: boolean }) {
  const a = o.asset as { kind: 'primitive'; shape: Shape; color: string };
  useEffect(() => {
    if (main) setStatus(o.id, { state: 'ready' });
  }, [main, o.id]);
  const color = useMemo(() => new Color(a.color), [a.color]);
  return (
    <Placement o={o} box={SHAPE_BOX[a.shape]} palette={palette} selected={selected}>
      <mesh castShadow receiveShadow>
        <ShapeGeometry shape={a.shape} />
        <meshStandardMaterial color={color} roughness={0.6} metalness={0.05} />
      </mesh>
    </Placement>
  );
}

/** Every placed object of the shot. Selection rings show in the main viewport only (the director camera never shows UI). */
export function PlacedObjects({ view, palette, selection, main }: { view: StateView; palette: StagePalette; selection: readonly string[]; main: boolean }) {
  const objects = objectsOf(view);
  useEffect(() => {
    invalidate();
  }, [objects.length]);
  useEffect(() => {
    if (!main) return;
    const live = new Set(objects.map((o) => o.id));
    for (const id of [...status.keys()]) if (!live.has(id)) status.delete(id);
    statusSnapshot = Object.fromEntries(status);
  });
  return (
    <>
      {objects.map((o) => {
        const selected = main && selection.includes(o.id);
        return o.asset.kind === 'primitive' ? <ShapeObject key={o.id} o={o} palette={palette} selected={selected} main={main} /> : <FileObject key={o.id} o={o} palette={palette} selected={selected} main={main} />;
      })}
    </>
  );
}

