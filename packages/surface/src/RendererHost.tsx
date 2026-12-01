import { memo, useSyncExternalStore, type ComponentType } from 'react';
import type { CameraApi } from './camera';
import type { SurfaceApi, SurfacePanelProps, SurfaceRendererComponent, SurfaceRendererProps } from './contract';

export type RendererHostProps = Omit<SurfaceRendererProps, 'cameraState'> & { readonly Renderer: SurfaceRendererComponent; readonly store: CameraApi };

/**
 * Mounts the domain's renderer and subscribes to the camera itself, so a camera move (edge scroll runs at frame rate) re-renders the
 * renderer only and not the Queue, the panels or the HUD (G-RTS-67). Props are passed flat and the component is memoised: with the same
 * view, selection, hover and so on, a keystroke elsewhere on the surface does not touch the renderer.
 */
export const RendererHost = memo(function RendererHost({ Renderer, store, ...props }: RendererHostProps) {
  const cameraState = useSyncExternalStore(store.subscribe, store.get);
  return <Renderer {...props} cameraState={cameraState} />;
});

/** Mounts one domain panel. Memoised on the api object, which only changes when something the panel can read changes. */
export const PanelHost = memo(function PanelHost({ Comp, api }: { readonly Comp: ComponentType<SurfacePanelProps>; readonly api: SurfaceApi }) {
  return <Comp api={api} />;
});
