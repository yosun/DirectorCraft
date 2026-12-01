import type { Core, DomainRegistration } from '@directorcraft/core';
import { rtsHandleOf } from './register';
import type { RtsRuntime, Scheduler } from './runtime';

/**
 * The only file in this package that touches `requestAnimationFrame`, `performance` and `document.visibilityState`. Nothing here runs
 * at import: `createBrowserScheduler` and `attachBrowser` are called by the host once the page is up.
 */

/** A scheduler over the browser's animation frames. `win` is injectable for tests. */
export function createBrowserScheduler(win: Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame' | 'performance'> = window): Scheduler {
  return {
    now: () => win.performance.now(),
    request: (cb) => win.requestAnimationFrame((t) => cb(t)),
    cancel: (h) => win.cancelAnimationFrame(h),
  };
}

/**
 * Starts the runtime on the browser's frames and pauses it while the tab is hidden (a hidden tab pauses instead of catching up).
 * Returns the function that undoes both. The runtime must already be attached to a core.
 */
export function attachBrowser(runtime: RtsRuntime, win: Pick<Window, 'document'> & Parameters<typeof createBrowserScheduler>[0] = window): () => void {
  const doc = win.document;
  const scheduler = createBrowserScheduler(win);
  runtime.useScheduler(scheduler);
  const onVisibility = (): void => runtime.setHidden(doc.visibilityState === 'hidden');
  doc.addEventListener('visibilitychange', onVisibility);
  onVisibility();
  runtime.start();
  return () => {
    doc.removeEventListener('visibilitychange', onVisibility);
    runtime.stop();
  };
}

export interface MountedRts {
  readonly runtime: RtsRuntime;
  /** For the surface's `tick` prop: the engine tick, or undefined while there is no game. */
  readonly tick: () => number | undefined;
  /** Stops the frames, the visibility listener and the engine. Call before the core is dropped (switch, Reset, Load). */
  readonly dispose: () => void;
}

/**
 * The host's one call per RTS core: binds the registration's runtime to the core (loading the game found in its journal), starts it on
 * the browser's frames and pauses it while the tab is hidden. `registration` is the object `registerRtsFantasy()` or `registerRtsScifi()`
 * returned and the core was created from.
 */
export function mountRts(registration: DomainRegistration, core: Core, win: Parameters<typeof attachBrowser>[1] = window): MountedRts {
  const handle = rtsHandleOf(registration);
  if (!handle) throw new Error(`domain ${registration.domain} was not made by registerRtsFantasy or registerRtsScifi`);
  handle.runtime.attach(core);
  const stop = attachBrowser(handle.runtime, win);
  return {
    runtime: handle.runtime,
    tick: () => handle.runtime.tick(),
    dispose: () => {
      stop();
      handle.runtime.detach();
    },
  };
}
