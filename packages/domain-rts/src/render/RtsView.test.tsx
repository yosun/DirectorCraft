// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { SurfaceRendererContract, SurfaceRendererProps } from '@directorcraft/surface';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeCtx } from './fakeCanvas';
import { createFakeEngineView } from './fakeEngineView';
import { createRtsRenderer } from './RtsView';
import { PLACEHOLDER_LABEL } from './placeholderArt';
import { themeVars } from './themeFixture';

const ctxs = new WeakMap<object, ReturnType<typeof createFakeCtx>>();
let frames: Array<() => void> = [];

beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    let c = ctxs.get(this);
    if (!c) ctxs.set(this, (c = createFakeCtx()));
    return c as never;
  } as never;
  Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const runFrame = (): void => {
  const f = frames.splice(0);
  act(() => f.forEach((cb) => cb()));
};

/** The surface camera, reduced to what the renderer uses (the real one is `createCameraStore`). */
function fakeSurfaceCamera(initial = { x: 0, y: 0, zoom: 1 }) {
  let state = initial;
  const ls = new Set<() => void>();
  return {
    get: () => state,
    set(patch: Partial<typeof initial>) {
      state = { ...state, ...patch };
      ls.forEach((l) => l());
    },
    subscribe: (fn: () => void) => (ls.add(fn), () => void ls.delete(fn)),
  };
}

function mount(extra: Partial<SurfaceRendererProps> = {}, deps: Parameters<typeof createRtsRenderer>[0] extends infer D ? Partial<D> : never = {}) {
  const engine = createFakeEngineView({ seed: 5 });
  const kit = createRtsRenderer({ engine, ...deps });
  const bound: Array<SurfaceRendererContract | null> = [];
  const props: SurfaceRendererProps = {
    view: {} as never,
    domain: 'rts-fantasy',
    selection: [],
    hover: null,
    dragRect: null,
    armed: null,
    placement: null,
    playhead: 0,
    setPlayhead: () => {},
    themeId: 'skeleton-crew',
    size: { w: 800, h: 600 },
    bindContract: (c) => bound.push(c),
    dispatch: (() => ({})) as never,
    camera: fakeSurfaceCamera() as never,
    cameraState: { x: 0, y: 0, zoom: 1 },
    alerts: { onPing: () => () => {} } as never,
    ...extra,
  };
  const Comp = kit.component;
  const r = render(
    <div className="dc-surface" data-theme="skeleton-crew" style={Object.fromEntries(Object.entries(themeVars('skeleton-crew')))}>
      <Comp {...props} />
    </div>,
  );
  return { engine, kit, bound, r, props };
}

describe('RtsView', () => {
  it('mounts a labelled canvas with view controls, binds the contract and says the art is a placeholder', () => {
    const { bound, kit, r } = mount();
    expect(screen.getByTestId('rts-battlefield').getAttribute('data-renderer')).toBe('rts-canvas');
    expect(screen.getByRole('img', { name: /Battlefield map, game tick 0/ })).toBeTruthy();
    const group = screen.getByRole('group', { name: 'Map view' });
    for (const n of ['Pan left', 'Pan up', 'Pan down', 'Pan right', 'Zoom out', 'Zoom in', 'Centre on my base']) expect(group.querySelector(`button[aria-label="${n}"]`), n).toBeTruthy();
    expect(screen.getByTestId('rts-art-status').textContent).toBe(PLACEHOLDER_LABEL);
    expect(bound[0]).toBe(kit.contract);
    expect(kit.registration.contract).toBe(kit.contract);
    expect((kit.registration.component as { render: unknown }).render).toBe(kit.component);
    r.unmount();
    expect(bound.at(-1)).toBeNull();
  });

  it('the frame loop draws from the latest props, once per animation frame, with the theme read from CSS variables', () => {
    const { kit } = mount();
    runFrame();
    expect(kit.renderer.tokens).not.toBeNull();
    const ctx = ctxs.get(screen.getByTestId('rts-canvas'))!;
    expect(ctx.drawOps()).toBeGreaterThan(0);
    const before = ctx.drawOps();
    runFrame();
    expect(ctx.drawOps()).toBeGreaterThan(before);
    expect(frames.length).toBe(1); // it asked for the next frame
  });

  it('zoom and pan buttons move the camera; the wheel zooms about the pointer; a middle-drag pans', () => {
    const { kit } = mount();
    const z0 = kit.renderer.camera.get().zoom;
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(kit.renderer.camera.get().zoom).toBeGreaterThan(z0);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(kit.renderer.camera.get().zoom).toBeCloseTo(z0, 6);
    const x0 = kit.renderer.camera.get().x;
    fireEvent.click(screen.getByRole('button', { name: 'Pan right' }));
    expect(kit.renderer.camera.get().x).toBeGreaterThan(x0);
    const root = screen.getByTestId('rts-battlefield');
    fireEvent.wheel(root, { deltaY: -200, clientX: 400, clientY: 300 });
    expect(kit.renderer.camera.get().zoom).toBeGreaterThan(z0);
    const c1 = kit.renderer.camera.get();
    fireEvent.pointerDown(root, { button: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(root, { clientX: 164, clientY: 100 });
    expect(kit.renderer.camera.get().x).toBeLessThan(c1.x);
    fireEvent.pointerUp(root);
    const c2 = kit.renderer.camera.get();
    fireEvent.pointerMove(root, { clientX: 300, clientY: 100 });
    expect(kit.renderer.camera.get().x).toBe(c2.x);
    fireEvent.click(screen.getByRole('button', { name: 'Centre on my base' }));
    const start = kit.renderer.engine.state().map.starts[0]!;
    expect(kit.renderer.camera.get().x).toBeCloseTo(start.x + 0.5, 3);
  });

  it('edge scroll is off unless the host turns it on; when on it moves the camera after the pointer rests at the edge, and not before', () => {
    const off = mount();
    fireEvent.pointerMove(screen.getByTestId('rts-battlefield'), { clientX: 2, clientY: 300 });
    const xOff = off.kit.renderer.camera.get().x;
    vi.spyOn(performance, 'now').mockReturnValue(5000);
    runFrame();
    vi.spyOn(performance, 'now').mockReturnValue(5400);
    runFrame();
    expect(off.kit.renderer.camera.get().x).toBe(xOff);
    cleanup();
    const { kit } = mount({}, { edgeScroll: true });
    const root = screen.getByTestId('rts-battlefield');
    kit.renderer.setCamera({ x: 32, y: 32, zoom: 1 });
    fireEvent.pointerMove(root, { clientX: 2, clientY: 300 });
    const x0 = kit.renderer.camera.get().x;
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    runFrame();
    vi.spyOn(performance, 'now').mockReturnValue(1100);
    runFrame();
    expect(kit.renderer.camera.get().x).toBe(x0); // not yet: the pointer has rested for under 200 ms
    vi.spyOn(performance, 'now').mockReturnValue(1300);
    runFrame();
    vi.spyOn(performance, 'now').mockReturnValue(1316);
    runFrame();
    expect(kit.renderer.camera.get().x).toBeLessThan(x0);
  });

  it('edge scroll waits while a dialog is open, while the pointer is over something that is not the map, and after the window lost focus (F-02)', () => {
    const { kit } = mount({}, { edgeScroll: true });
    const root = screen.getByTestId('rts-battlefield');
    kit.renderer.setCamera({ x: 32, y: 32, zoom: 1 });
    let now = 1000;
    const step = (): void => {
      vi.spyOn(performance, 'now').mockReturnValue((now += 300));
      runFrame();
      vi.spyOn(performance, 'now').mockReturnValue((now += 16));
      runFrame();
    };
    const x0 = kit.renderer.camera.get().x;
    // a dialog is open: the pointer rests at the edge and nothing moves
    const dlg = document.createElement('div');
    dlg.setAttribute('role', 'dialog');
    document.body.appendChild(dlg);
    fireEvent.pointerMove(root, { clientX: 2, clientY: 300 });
    step();
    step();
    expect(kit.renderer.camera.get().x).toBe(x0);
    dlg.remove();
    // the pointer is over a panel that is not the map
    const hud = document.createElement('div');
    document.body.appendChild(hud);
    fireEvent.pointerMove(hud, { clientX: 2, clientY: 300 });
    step();
    step();
    expect(kit.renderer.camera.get().x).toBe(x0);
    // the window lost focus
    fireEvent.pointerMove(root, { clientX: 2, clientY: 300 });
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    step();
    step();
    expect(kit.renderer.camera.get().x).toBe(x0);
    // control: with focus back and the pointer on the map it scrolls
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    fireEvent.pointerMove(root, { clientX: 2, clientY: 300 });
    step();
    step();
    expect(kit.renderer.camera.get().x).toBeLessThan(x0);
  });

  it('shows the placement reason as a status line', () => {
    mount({ placement: { archetypeId: 'rts-fantasy/granary', params: {}, point: { x: 100, y: 100 }, world: { x: 3, y: 3 }, keep: false, preview: { valid: false, reason: 'Not enough gold.' } } });
    expect(screen.getByRole('status').textContent).toBe('Not enough gold.');
    expect(screen.getByTestId('rts-battlefield').getAttribute('data-placement-valid')).toBe('false');
  });

  it('makes the surface minimap canvas a labelled, focusable control that jumps the camera', () => {
    const mini = document.createElement('canvas');
    mini.width = 160;
    mini.height = 120;
    document.body.appendChild(mini);
    const { kit } = mount({ minimapCanvas: () => mini });
    runFrame();
    expect(mini.getAttribute('role')).toBe('application');
    expect(mini.getAttribute('aria-label')).toMatch(/Minimap/);
    fireEvent.pointerDown(mini, { button: 0, clientX: 700, clientY: 500 }); // the canvas is 800 x 600 in this fake layout
    expect(kit.renderer.camera.get().x).toBeGreaterThan(20);
    expect(ctxs.get(mini)!.calls.get('drawImage')).toBeGreaterThan(0);
  });

  it('uses the surface camera: it starts on the player base, moves the surface store, and follows changes made by the surface', () => {
    const cam = fakeSurfaceCamera();
    const { kit } = mount({ camera: cam as never });
    const start = kit.renderer.engine.state().map.starts[0]!;
    expect(cam.get().x).toBeGreaterThan(start.x - 14);
    expect(cam.get().x).toBeLessThan(start.x + 14);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(cam.get().zoom).toBeGreaterThan(1);
    act(() => cam.set({ x: 40, y: 40 }));
    expect(kit.renderer.camera.get().x).toBe(40);
    expect(screen.getByTestId('rts-battlefield').getAttribute('data-cam')).toMatch(/,40\.0,40\.0$/);
  });

  it('pulls a camera the surface moved off the map back onto it, on the next frame', () => {
    const cam = fakeSurfaceCamera({ x: 30, y: 30, zoom: 1 });
    mount({ camera: cam as never });
    act(() => cam.set({ x: -500, y: 900 }));
    runFrame();
    expect(cam.get().x).toBeCloseTo(12.5, 6); // half the 25-tile viewport: the left edge of the map
    expect(cam.get().y).toBeCloseTo(64 - 9.375, 6);
  });

  it('a surface alert with a place pings the map', () => {
    let fire: ((a: { at?: { x: number; y: number } }) => void) | null = null;
    const alerts = { onPing: (fn: typeof fire) => ((fire = fn), () => {}) };
    const { kit } = mount({ alerts: alerts as never });
    fire!({ at: { x: 12, y: 14 } });
    expect(kit.renderer.activePings(performance.now()).map((p) => [p.x, p.y, p.kind])).toEqual([[12, 14, 'alert']]);
  });

  it('gives the surface the world transforms it needs: tiles in, tiles out, snap to the footprint origin, locate', () => {
    const { kit } = mount();
    const c = kit.contract;
    const px = { x: 300, y: 200 };
    const w = c.toWorld!(px, {} as never);
    expect(c.toViewport!(w, {} as never).x).toBeCloseTo(300, 6);
    expect(c.snap!({ x: 10.4, y: 10.4 }, { archetypeId: 'rts-fantasy/granary', params: {}, view: {} as never })).toEqual({ x: 9, y: 9 });
    expect(c.snap!({ x: 10.4, y: 10.4 }, { archetypeId: 'rts-fantasy/not-a-building', params: {}, view: {} as never })).toEqual({ x: 10.4, y: 10.4 });
    const e = Object.values(kit.renderer.engine.state().entities).find((x) => x.owner === 0 && x.kind === 'unit')!;
    expect(c.locate!(`u${e.id}`, {} as never)).toEqual({ x: e.x / 1000, y: e.y / 1000 });
    expect(c.locate!('u99999', {} as never)).toBeNull();
  });

  it('says what the art is: a pack is named by the host, with placeholders filling the gaps', () => {
    const strip = { width: 64, height: 64 } as never;
    const { kit } = mount({}, { art: (id: string) => (id.includes('/worker/idle/s') ? strip : undefined), artLabel: 'AI generated (fal.ai)' });
    const w = kit.renderer.engine.state();
    for (let i = 0; i < 100; i++) runFrame();
    expect(['pack', 'mixed']).toContain(screen.getByTestId('rts-battlefield').getAttribute('data-art-status'));
    expect(screen.getByTestId('rts-art-status').textContent).toMatch(/AI generated \(fal\.ai\)/);
    void w;
  });
});
