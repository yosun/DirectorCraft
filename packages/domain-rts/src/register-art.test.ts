// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { createCore, createManualClock, createMemoryStore } from '@directorcraft/core';
import { registerRtsFantasy, registerRtsScifi, rtsHandleOf } from './index';
import { createFakeCtx } from './render/fakeCanvas';
import { themeTokens } from './render/themeFixture';
import type { ArtImage } from './render/canvasTypes';

// the fog layer makes DOM canvases: give them a recording context
beforeEach(() => {
  HTMLCanvasElement.prototype.getContext = function () {
    return createFakeCtx() as never;
  } as never;
});

describe.each([
  ['rts-fantasy', registerRtsFantasy],
  ['rts-scifi', registerRtsScifi],
] as const)('art recolour %s (G-RTS-140)', (id, register) => {
  const strip = { width: 64, height: 64 } as ArtImage;
  const drawWith = (reg: ReturnType<typeof register>, setup: (h: NonNullable<ReturnType<typeof rtsHandleOf>>) => void): void => {
    const h = rtsHandleOf(reg)!;
    const core = createCore({ registrations: [reg], clock: createManualClock(1), store: createMemoryStore(), session: { actor: 'player', grants: ['*'] } });
    h.runtime.attach(core);
    core.dispatch({ commandId: 's', domain: id, capability: 'start-skirmish', entityIds: [], args: { seed: 7, mapSize: 64, aiCount: 1, difficulty: 'normal' } });
    h.runtime.stepTicks(3);
    setup(h);
    const r = h.renderer.renderer;
    r.setViewport({ w: 800, h: 600 }, 1);
    r.setTokens(themeTokens('skeleton-crew'));
    const start = h.runtime.state().map.starts[0]!;
    r.camera.set({ x: start.x, y: start.y, zoom: 1 });
    r.draw(createFakeCtx(), { selection: [], hover: null, placement: null }, 0);
  };

  it('the option reaches the renderer, and setArt can replace it later', () => {
    const seen: number[][] = [];
    drawWith(register({ art: () => strip, recolour: (img, team) => (seen.push([...team]), img) }), () => undefined);
    expect(seen.length).toBeGreaterThan(0);

    const later: number[][] = [];
    drawWith(register({ art: () => strip }), (h) => h.setArt(() => strip, (img, team) => (later.push([...team]), img)));
    expect(later.length).toBeGreaterThan(0);

    const none: number[][] = [];
    drawWith(register({ art: () => strip, recolour: (img, team) => (none.push([...team]), img) }), (h) => h.setArt(() => strip));
    expect(none).toHaveLength(0);
  });
});
