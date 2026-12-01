// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachMinimapInput, minimapGeom } from './minimap';
import { createTestWorld } from './testWorld';

const canvas = (): HTMLCanvasElement => {
  const c = document.createElement('canvas');
  c.width = 160;
  c.height = 120;
  c.getBoundingClientRect = () => ({ left: 100, top: 50, width: 160, height: 120, right: 260, bottom: 170, x: 100, y: 50, toJSON() {} }) as DOMRect;
  document.body.appendChild(c);
  return c;
};
const ptr = (type: string, init: PointerEventInit & { clientX: number; clientY: number }) => new PointerEvent(type, { bubbles: true, ...init });

afterEach(() => void (document.body.innerHTML = ''));

describe('minimap input', () => {
  it('a click jumps the camera there and a drag keeps following the pointer', () => {
    const w = createTestWorld({ mapSize: 64 });
    const c = canvas();
    const off = attachMinimapInput(c, { renderer: w.renderer });
    const g = minimapGeom(160, 120, { w: 64, h: 64 });
    const at = g.toCanvas(40, 20);
    c.dispatchEvent(ptr('pointerdown', { button: 0, clientX: 100 + at.x, clientY: 50 + at.y }));
    expect(w.renderer.camera.get().x).toBeCloseTo(40, 0);
    expect(w.renderer.camera.get().y).toBeCloseTo(20, 0);
    const at2 = g.toCanvas(30, 30);
    c.dispatchEvent(ptr('pointermove', { buttons: 1, clientX: 100 + at2.x, clientY: 50 + at2.y }));
    expect(w.renderer.camera.get().x).toBeCloseTo(30, 0);
    c.dispatchEvent(ptr('pointermove', { buttons: 0, clientX: 100, clientY: 50 }));
    expect(w.renderer.camera.get().x).toBeCloseTo(30, 0);
    off();
  });

  it('right-click gives the order point in milli-tiles, and the arrow keys pan', () => {
    const w = createTestWorld({ mapSize: 64 });
    const c = canvas();
    const onOrder = vi.fn();
    attachMinimapInput(c, { renderer: w.renderer, onOrder });
    const g = minimapGeom(160, 120, { w: 64, h: 64 });
    const at = g.toCanvas(10, 50);
    c.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100 + at.x, clientY: 50 + at.y }));
    expect(onOrder).toHaveBeenCalledOnce();
    expect(onOrder.mock.calls[0]![0].x).toBeCloseTo(10000, -2);
    expect(onOrder.mock.calls[0]![0].y).toBeCloseTo(50000, -2);
    const before = w.renderer.camera.get().x;
    c.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(w.renderer.camera.get().x).toBeGreaterThan(before);
  });

  it('is a labelled, focusable control and cleans up after itself', () => {
    const w = createTestWorld();
    const c = canvas();
    const off = attachMinimapInput(c, { renderer: w.renderer });
    expect(c.getAttribute('role')).toBe('application');
    expect(c.getAttribute('aria-label')).toMatch(/Minimap/);
    expect(c.tabIndex).toBe(0);
    off();
    expect(c.getAttribute('role')).toBeNull();
    const x = w.renderer.camera.get().x;
    c.dispatchEvent(ptr('pointerdown', { button: 0, clientX: 100, clientY: 50 }));
    expect(w.renderer.camera.get().x).toBe(x);
  });
});
