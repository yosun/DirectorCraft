import { describe, expect, it } from 'vitest';
import { createPointerMachine, type PointerMode } from './pointer';

const ents: Record<string, { x: number; y: number }> = { a: { x: 10, y: 10 }, b: { x: 50, y: 10 }, c: { x: 90, y: 10 } };
function setup(mode: PointerMode = 'select') {
  const m = { mode };
  const machine = createPointerMachine({
    hitTest: (p) => Object.entries(ents).find(([, c]) => Math.hypot(c.x - p.x, c.y - p.y) < 8)?.[0] ?? null,
    entitiesInRect: (r) => Object.entries(ents).filter(([, c]) => c.x >= r.x && c.x <= r.x + r.w && c.y >= r.y && c.y <= r.y + r.h).map(([id]) => id),
    mode: () => m.mode,
  });
  return { machine, m };
}
const at = (x: number, y: number, shift = false) => ({ point: { x, y }, shift });

describe('pointer state machine (stub renderer)', () => {
  it('click selects the hit entity, empty click clears', () => {
    const { machine } = setup();
    machine.down(at(10, 10));
    expect(machine.up(at(10, 10))).toEqual([{ type: 'select', ids: ['a'] }]);
    machine.down(at(70, 70));
    expect(machine.up(at(70, 70))).toEqual([{ type: 'clear' }]);
  });
  it('shift-click toggles; shift-click on empty keeps selection', () => {
    const { machine } = setup();
    machine.down(at(50, 10, true));
    expect(machine.up(at(50, 10, true))).toEqual([{ type: 'toggle', id: 'b' }]);
    machine.down(at(70, 70, true));
    expect(machine.up(at(70, 70, true))).toEqual([]);
  });
  it('drag box-selects through entitiesInRect; shift-drag adds', () => {
    const { machine } = setup();
    machine.down(at(0, 0));
    expect(machine.move(at(60, 30))).toEqual([{ type: 'drag', rect: { x: 0, y: 0, w: 60, h: 30 } }]);
    expect(machine.up(at(60, 30))).toEqual([{ type: 'drag', rect: null }, { type: 'select', ids: ['a', 'b'] }]);
    machine.down(at(80, 0, true));
    machine.move(at(100, 30, true));
    expect(machine.up(at(100, 30, true))).toEqual([{ type: 'drag', rect: null }, { type: 'add', ids: ['c'] }]);
  });
  it('a tiny jitter is a click, not a drag', () => {
    const { machine } = setup();
    machine.down(at(10, 10));
    expect(machine.move(at(12, 11))).toEqual([]);
    expect(machine.up(at(12, 11))).toEqual([{ type: 'select', ids: ['a'] }]);
  });
  it('armed: left click picks, right click picks; placing: click places, right click cancels', () => {
    const { machine, m } = setup('armed');
    machine.down(at(1, 1));
    expect(machine.up(at(1, 1))).toEqual([{ type: 'pick', point: { x: 1, y: 1 }, button: 'left' }]);
    expect(machine.contextmenu(at(2, 2))).toEqual([{ type: 'pick', point: { x: 2, y: 2 }, button: 'right' }]);
    m.mode = 'placing';
    expect(machine.move(at(3, 3))).toEqual([{ type: 'placeMove', point: { x: 3, y: 3 } }]);
    machine.down(at(3, 3));
    expect(machine.up(at(3, 3))).toEqual([{ type: 'place', point: { x: 3, y: 3 } }]);
    expect(machine.contextmenu(at(3, 3))).toEqual([{ type: 'cancel' }]);
  });
  it('right-click in select mode asks for the default command', () => {
    const { machine } = setup();
    expect(machine.contextmenu(at(5, 5))).toEqual([{ type: 'context', point: { x: 5, y: 5 } }]);
  });
});

describe('drag from a selected unit (carry)', () => {
  const carrying = (mode: PointerMode = 'select') => {
    const m = { mode };
    const machine = createPointerMachine({
      hitTest: (p) => Object.entries(ents).find(([, c]) => Math.hypot(c.x - p.x, c.y - p.y) < 8)?.[0] ?? null,
      entitiesInRect: () => ['a', 'b'],
      mode: () => m.mode,
      carries: (id) => id === 'a',
    });
    return machine;
  };
  it('drops the selection at the release point instead of selecting', () => {
    const machine = carrying();
    machine.down(at(10, 10));
    machine.move(at(40, 60));
    expect(machine.up(at(70, 70))).toEqual([{ type: 'drag', rect: null }, { type: 'drop', point: { x: 70, y: 70 }, rect: { x: 10, y: 10, w: 60, h: 60 } }]);
  });
  it('a drag from an entity that does not carry, or from empty ground, still box-selects', () => {
    const machine = carrying();
    machine.down(at(50, 10));
    machine.move(at(80, 60));
    expect(machine.up(at(80, 60))[1]).toEqual({ type: 'select', ids: ['a', 'b'] });
    machine.down(at(70, 70));
    machine.move(at(5, 5));
    expect(machine.up(at(5, 5))[1]).toEqual({ type: 'select', ids: ['a', 'b'] });
  });
  it('a click on a carrying entity still selects it, and a host without carries is unchanged', () => {
    const machine = carrying();
    machine.down(at(10, 10));
    expect(machine.up(at(10, 10))).toEqual([{ type: 'select', ids: ['a'] }]);
    const { machine: plain } = setup();
    plain.down(at(10, 10));
    plain.move(at(40, 60));
    expect(plain.up(at(70, 70))[1]?.type).toBe('select');
  });
});
