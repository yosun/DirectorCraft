import type { EngineState, Order } from '../sim/state';

/** Where an order points, in world tiles (written into `out`), or false when it has no place (stop, hold, a target that is gone). Same mapping as the 2D renderer. */
export function orderPoint(o: Order, s: Pick<EngineState, 'entities'>, out: { x: number; y: number }): boolean {
  const at = (id: number): boolean => {
    const t = s.entities[id];
    if (!t) return false;
    out.x = t.x / 1000;
    out.y = t.y / 1000;
    return true;
  };
  switch (o.type) {
    case 'move':
    case 'attack-move':
    case 'build':
    case 'unload':
      out.x = o.x / 1000;
      out.y = o.y / 1000;
      return true;
    case 'patrol':
      out.x = o.bx / 1000;
      out.y = o.by / 1000;
      return true;
    case 'cast':
      if (o.target === 0) {
        out.x = o.x / 1000;
        out.y = o.y / 1000;
        return true;
      }
      return at(o.target);
    case 'attack':
    case 'follow':
    case 'repair':
    case 'load':
      return at(o.target);
    case 'gather':
      return at(o.node);
    case 'return':
      return at(o.dropOff);
    default:
      return false;
  }
}

/** Colour slot of an order line: move and follow are `ok`, attack-move `target`, attack `bad`, the rest `accent`. */
export const orderColourSlot = (type: string): 'ok' | 'target' | 'bad' | 'accent' => (type === 'move' || type === 'follow' ? 'ok' : type === 'attack-move' ? 'target' : type === 'attack' ? 'bad' : 'accent');
