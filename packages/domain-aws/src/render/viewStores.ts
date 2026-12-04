/**
 * Render view state that is neither journaled nor authored: which overlay layers are on, and whether the map is in Arrange mode.
 * Layers persist in localStorage `dc:aws:layers`; Arrange mode never persists (a reload starts in normal mode, so a stray drag cannot move anything).
 */
import { LAYERS, type Layer } from '../world/contract';

export type LayerState = Readonly<Record<Layer, boolean>>;
const LAYERS_KEY = 'dc:aws:layers';

function readLayers(): LayerState {
  const all = Object.fromEntries(LAYERS.map((l) => [l, true])) as Record<Layer, boolean>;
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(LAYERS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object') for (const l of LAYERS) if (typeof (parsed as Record<string, unknown>)[l] === 'boolean') all[l] = (parsed as Record<string, boolean>)[l]!;
  } catch {
    /* corrupt or unavailable storage: every layer on */
  }
  return all;
}

let layers: LayerState = readLayers();
const layerListeners = new Set<() => void>();
export const layerStore = {
  get: (): LayerState => layers,
  set(layer: Layer, on: boolean) {
    if (layers[layer] === on) return;
    layers = { ...layers, [layer]: on };
    try {
      localStorage.setItem(LAYERS_KEY, JSON.stringify(layers));
    } catch {
      /* full or unavailable: the switch still works for this session */
    }
    layerListeners.forEach((l) => l());
  },
  toggle(layer: Layer) {
    this.set(layer, !layers[layer]);
  },
  subscribe(l: () => void) {
    layerListeners.add(l);
    return () => void layerListeners.delete(l);
  },
  /** Re-read storage (tests). */
  reload() {
    layers = readLayers();
    layerListeners.forEach((l) => l());
  },
};

let arranging = false;
const arrangeListeners = new Set<() => void>();
export const arrangeStore = {
  get: (): boolean => arranging,
  set(on: boolean) {
    if (arranging === on) return;
    arranging = on;
    arrangeListeners.forEach((l) => l());
  },
  toggle() {
    this.set(!arranging);
  },
  subscribe(l: () => void) {
    arrangeListeners.add(l);
    return () => void arrangeListeners.delete(l);
  },
};

/** The person asked for less motion: no pulses, no marching dashes, no flowing edges. Read at use, so a change takes effect at once. */
export const reducedMotion = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
