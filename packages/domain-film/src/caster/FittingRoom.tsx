import { Canvas, invalidate, useFrame, useThree } from '@react-three/fiber';
import { useEffect } from 'react';
import { Vector2, type PerspectiveCamera } from 'three';
import { FITTING_BACKDROP, FITTING_GROUND, FITTING_SKY, type Look } from '../cast';
import { CastFigure, usePerformerModel } from '../stage/Scene';

/** Size of the reference picture a character design is drawn from (2:3, the shape of the design). */
export const FIT_W = 768;
export const FIT_H = 1152;

/** Set while the fitting room is mounted: renders one frame at FIT_W x FIT_H on the plain backdrop and returns a PNG data URL. */
export const fittingCapture: { fn: null | (() => string | null) } = { fn: null };

function Capture() {
  const { gl, scene, camera } = useThree();
  useEffect(() => {
    fittingCapture.fn = () => {
      const cam = camera as PerspectiveCamera;
      const prevSize = gl.getSize(new Vector2());
      const prevRatio = gl.getPixelRatio();
      const prevAspect = cam.aspect;
      gl.setPixelRatio(1);
      gl.setSize(FIT_W, FIT_H, false);
      cam.aspect = FIT_W / FIT_H;
      cam.updateProjectionMatrix();
      gl.render(scene, cam);
      const url = gl.domElement.toDataURL('image/png');
      gl.setPixelRatio(prevRatio);
      gl.setSize(prevSize.x, prevSize.y, false);
      cam.aspect = prevAspect;
      cam.updateProjectionMatrix();
      invalidate();
      return url;
    };
    return () => {
      fittingCapture.fn = null;
    };
  }, [gl, scene, camera]);
  return null;
}

/** Framing: head to toe for standing poses; from above for the fallen pose, which lies on the floor in front of the feet. */
function Aim({ low }: { low: boolean }) {
  const { camera } = useThree();
  useEffect(() => {
    if (low) {
      camera.position.set(0, 4.4, 3.4);
      camera.lookAt(0, 0.1, 0.75);
    } else {
      camera.position.set(0, 1.15, 4.6);
      camera.lookAt(0, 1.02, 0);
    }
    camera.updateMatrixWorld();
    invalidate();
  }, [camera, low]);
  // the idle loop breathes; keep drawing while mounted (one small canvas)
  useFrame(() => invalidate());
  return null;
}

/** One performer alone on a plain backdrop, facing the camera, in its authored look and pose. View only. */
export function FittingRoom({ id, look, turn }: { id: string; look: Look; turn: number }) {
  const gltf = usePerformerModel();
  return (
    <div className="caster-fit" data-testid="caster-fitting-room" role="img" aria-label="Fitting room preview of the selected performer">
      <Canvas camera={{ position: [0, 1.15, 4.6], fov: 32, near: 0.1, far: 50 }} dpr={1} frameloop="demand" gl={{ antialias: true }}>
        <color attach="background" args={[FITTING_BACKDROP]} />
        <ambientLight intensity={0.7} />
        <hemisphereLight args={[FITTING_SKY, FITTING_GROUND, 0.9]} />
        <directionalLight position={[2, 5, 4]} intensity={1.6} />
        <Aim low={look.pose === 'fallen'} />
        <Capture />
        {gltf && <CastFigure gltf={gltf} id={id} look={look} turn={turn} />}
      </Canvas>
      {!gltf && <span className="caster-fit-wait">Loading the performer…</span>}
    </div>
  );
}
