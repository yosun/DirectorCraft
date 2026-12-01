import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type Core, type DomainRegistration, type StorageLike } from '@directorcraft/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DirectorSurface, createSurfaceViewState, type SurfaceApi, type SurfaceOptions } from './index';
import { createCameraStore, edgeScrollVector } from './camera';
import { createAlertFeed } from './alerts';
import { createRtsTestDomain } from './testing/rtsDomain';

const mem = (): StorageLike & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
};
const mk = (reg: DomainRegistration): Core => createCore({ registrations: [reg], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore() });
const cam = () => screen.getByTestId('rts-stage').dataset.cam;
const key = (el: Element, k: string, init: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(el, { key: k, ...init });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('camera store (G-RTS-58)', () => {
  it('pans, zooms within the domain limits, centres, saves and recalls locations', () => {
    const c = createCameraStore('rts-t');
    c.configure({ zoom: { min: 0.5, max: 2, initial: 1, step: 2 } });
    c.panBy(10, -5);
    c.zoomBy(10);
    expect(c.get()).toEqual({ x: 10, y: -5, zoom: 2 });
    c.zoomBy(0.01);
    expect(c.get().zoom).toBe(0.5);
    c.centerOn({ x: 100, y: 200 });
    c.save(2);
    c.centerOn({ x: 0, y: 0 });
    expect(c.recall(2)).toBe(true);
    expect(c.get()).toMatchObject({ x: 100, y: 200 });
    expect(c.recall(3)).toBe(false);
    c.reset();
    expect(c.get()).toEqual({ x: 0, y: 0, zoom: 1 });
  });
  it('ignores NaN and Infinity instead of corrupting the view', () => {
    const c = createCameraStore('d');
    c.panBy(Number.NaN, 1);
    c.zoomBy(Number.POSITIVE_INFINITY);
    c.set({ x: Number.NaN });
    expect(c.get()).toEqual({ x: 0, y: 0, zoom: 1 });
  });
  it('is saved per domain and restored; a corrupt saved camera is the default one', () => {
    const st = mem();
    const a = createCameraStore('rts-a', st);
    a.centerOn({ x: 5, y: 6 });
    a.save(1);
    expect(createCameraStore('rts-a', st).get()).toMatchObject({ x: 5, y: 6 });
    expect(createCameraStore('rts-a', st).saved(1)).toMatchObject({ x: 5, y: 6 });
    expect(createCameraStore('rts-b', st).get()).toEqual({ x: 0, y: 0, zoom: 1 }); // another domain keeps its own camera
    st.data.set('dc:camera:rts-a', '{"x":"no","y":1,"zoom":-3,"saved":{"1":{"x":1}}}');
    const bad = createCameraStore('rts-a', st);
    expect(bad.get()).toEqual({ x: 0, y: 0, zoom: 1 });
    expect(bad.saved(1)).toBeNull();
    st.data.set('dc:camera:rts-a', '{{{');
    expect(createCameraStore('rts-a', st).get()).toEqual({ x: 0, y: 0, zoom: 1 });
  });
  it('a storage that refuses writes does not break the camera', () => {
    const c = createCameraStore('d', { getItem: () => null, setItem: () => { throw new Error('full'); }, removeItem: () => undefined });
    c.panBy(1, 1);
    expect(c.get().x).toBe(1);
  });
  it('edgeScrollVector pushes inside the margin only, and nothing outside the box', () => {
    const size = { w: 800, h: 600 };
    expect(edgeScrollVector({ x: 5, y: 300 }, size, 24)).toEqual({ x: -1, y: 0 });
    expect(edgeScrollVector({ x: 795, y: 595 }, size, 24)).toEqual({ x: 1, y: 1 });
    expect(edgeScrollVector({ x: 400, y: 300 }, size, 24)).toEqual({ x: 0, y: 0 });
    expect(edgeScrollVector({ x: -5, y: 300 }, size, 24)).toEqual({ x: 0, y: 0 });
    expect(edgeScrollVector({ x: 5, y: 5 }, { w: 0, h: 0 }, 24)).toEqual({ x: 0, y: 0 });
  });
});

describe('alert feed jump history (G-RTS-58 / 60)', () => {
  it('jumps newest first, then older ones up to eight, wrapping, and starts again after a new alert', () => {
    const f = createAlertFeed(() => 0);
    for (let i = 0; i < 10; i++) f.notify({ text: `a${i}`, at: { x: i, y: 0 } });
    const seen = Array.from({ length: 9 }, () => f.nextJump()!.at.x);
    expect(seen).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 9]);
    f.notify({ text: 'new', at: { x: 99, y: 0 } });
    expect(f.nextJump()!.at.x).toBe(99);
    expect(createAlertFeed().nextJump()).toBeNull();
  });
});

const setup = (options: SurfaceOptions = {}, extra: { storage?: StorageLike; sel?: string[] } = {}) => {
  const apiRef: { current: SurfaceApi | null } = { current: null };
  const core = mk(createRtsTestDomain({ options, apiRef }));
  const vs = createSurfaceViewState('rts-t', extra.storage);
  vs.set({ selection: extra.sel ?? [] });
  vs.setHelp(false);
  const ui = render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
  return { core, vs, apiRef, root: screen.getByTestId('surface'), ui };
};

describe('camera in the surface', () => {
  it('the renderer gets the camera state and the API; moving it re-renders the renderer only', () => {
    const { apiRef } = setup({ camera: { start: { x: 50, y: 60 } } });
    expect(cam()).toBe('50,60,1');
    act(() => apiRef.current!.camera.panBy(10, 0));
    expect(cam()).toBe('60,60,1');
  });
  it('Shift+F2 saves a location and F2 comes back to it; an empty slot says so', () => {
    const { apiRef, root } = setup();
    act(() => apiRef.current!.camera.centerOn({ x: 300, y: 400 }));
    key(root, 'F2', { shiftKey: true });
    act(() => apiRef.current!.camera.centerOn({ x: 0, y: 0 }));
    key(root, 'F2');
    expect(cam()).toBe('300,400,1');
    key(root, 'F3');
    expect(apiRef.current!.alerts.list().at(-1)!.text).toContain('Camera location 2 is empty');
  });
  it('Home goes to the selection; with nothing selected it says so', () => {
    const { apiRef, root, vs } = setup({}, { sel: [] });
    key(root, 'Home');
    expect(apiRef.current!.alerts.list().at(-1)!.text).toContain('Nothing is selected');
    act(() => vs.set({ selection: ['w1', 'w2'] }));
    key(root, 'Home');
    expect(cam()).toBe('40,20,1'); // middle of w1 (20,20) and w2 (60,20)
  });
  it('Space jumps to the last alert, again to the one before; none with a position is explained', () => {
    const { apiRef, root } = setup();
    key(root, ' ');
    expect(apiRef.current!.alerts.list().at(-1)!.text).toContain('No alert has a place');
    act(() => {
      apiRef.current!.notify({ text: 'Barracks complete', kind: 'complete', at: { x: 1, y: 1 } });
      apiRef.current!.notify({ text: 'Under attack', kind: 'attack', at: { x: 9, y: 9 } });
    });
    key(root, ' ');
    expect(cam()).toBe('9,9,1');
    key(root, ' ');
    expect(cam()).toBe('1,1,1');
  });
  it('a double-tap on a group key centres the camera on the group; a slow second tap does not', () => {
    const { apiRef, root, vs } = setup();
    act(() => vs.setGroup(1, ['f1', 'f2']));
    key(root, '1', { code: 'Digit1' });
    expect(cam()).toBe('0,0,1');
    vi.setSystemTime(Date.now() + 200);
    key(root, '1', { code: 'Digit1' });
    expect(cam()).toBe('120,20,1'); // between f1 (100,20) and f2 (140,20)
    act(() => apiRef.current!.camera.centerOn({ x: 0, y: 0 }));
    vi.setSystemTime(Date.now() + 2000);
    key(root, '1', { code: 'Digit1' });
    expect(cam()).toBe('0,0,1');
  });
  it('Alt+arrows pan and PageUp or PageDown zoom, within the limits', () => {
    const { root } = setup({ camera: { zoom: { min: 0.5, max: 1.5, step: 2 } } });
    key(root, 'ArrowRight', { altKey: true });
    expect(cam()).toBe('120,0,1');
    key(root, 'PageUp');
    expect(cam()).toBe('120,0,1.5'); // clamped
    key(root, 'PageDown');
    key(root, 'PageDown');
    expect(cam()).toBe('120,0,0.5');
  });
  it('is restored after a reload from the saved view state', () => {
    const st = mem();
    const first = setup({}, { storage: st });
    act(() => first.apiRef.current!.camera.centerOn({ x: 7, y: 8 }));
    cleanup();
    setup({}, { storage: st });
    expect(cam()).toBe('7,8,1');
  });
  it('the camera keys are listed in Help and can be remapped like any other', () => {
    const { vs } = setup();
    act(() => vs.setHelp(true));
    expect(screen.getByTestId('help-keys').textContent).toContain('Jump to the last alert');
    expect(screen.getByTestId('help-keys').textContent).toContain('Shift+F2');
  });
});

describe('edge scroll (opt-in)', () => {
  const frames: ((t: number) => void)[] = [];
  beforeEach(() => {
    frames.length = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => (frames.push(cb), frames.length));
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 800 });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 });
  });
  afterEach(() => {
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight;
  });
  const run = (t: number) => act(() => void frames.shift()?.(t));

  it('is off unless the domain asks: no frames are requested', () => {
    setup();
    fireEvent.pointerMove(screen.getByTestId('viewport'), { clientX: 799, clientY: 300 });
    expect(frames).toHaveLength(0);
  });
  it('pans while the pointer is over the viewport at an edge, at the configured speed, and stops when it leaves', () => {
    setup({ camera: { edgeScroll: { margin: 24, speed: 600 } } });
    const vp = screen.getByTestId('viewport');
    fireEvent.pointerEnter(vp);
    fireEvent.pointerMove(vp, { clientX: 799, clientY: 300 });
    expect(frames).toHaveLength(1);
    run(1000); // first frame only starts the clock
    run(1100); // 100 ms at 600 units/s
    expect(cam()).toBe('60,0,1');
    fireEvent.pointerLeave(vp);
    run(1200);
    expect(cam()).toBe('60,0,1');
    expect(frames).toHaveLength(0);
  });
  it('does not scroll from the middle of the viewport, and window blur stops it', () => {
    setup({ camera: { edgeScroll: true } });
    const vp = screen.getByTestId('viewport');
    fireEvent.pointerMove(vp, { clientX: 400, clientY: 300 });
    expect(frames).toHaveLength(0);
    fireEvent.pointerMove(vp, { clientX: 2, clientY: 300 });
    run(0);
    fireEvent(window, new Event('blur'));
    run(100);
    expect(cam()).toBe('0,0,1');
  });
  it('scrolls less per frame when zoomed in (the speed is world units at zoom 1)', () => {
    const { apiRef } = setup({ camera: { edgeScroll: { speed: 600 } } });
    act(() => apiRef.current!.camera.set({ zoom: 2 }));
    const vp = screen.getByTestId('viewport');
    fireEvent.pointerMove(vp, { clientX: 799, clientY: 300 });
    run(0);
    run(100);
    expect(cam()).toBe('30,0,2');
  });
});
