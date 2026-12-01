import { TILE, dist2, fdiv } from '../sim/fixed';
import type { Entity } from '../sim/state';
import { fightValue } from './view';
import type { Mind } from './mind';

/** Small geometry and sum helpers of the army code. Positions are milli-tiles. */

export const within = (a: { x: number; y: number }, b: { x: number; y: number }, tiles: number): boolean => dist2(a.x, a.y, b.x, b.y) <= tiles * tiles * TILE * TILE;

export function centroid(es: readonly Entity[]): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (const e of es) {
    x += e.x;
    y += e.y;
  }
  const n = Math.max(1, es.length);
  return { x: Math.trunc(x / n), y: Math.trunc(y / n) };
}

export const sumValue = (m: Mind, es: readonly Entity[]): number => es.reduce((s, e) => s + fightValue(m.rx, e), 0);

/** Entities of `list` within `tiles` of the point. */
export const around = (list: readonly Entity[], p: { x: number; y: number }, tiles: number): Entity[] => list.filter((e) => within(e, p, tiles));

/** Search grid: points spaced 12 tiles apart, centred in their cells. */
export const GRID = 12;
export const gridSide = (size: number): number => Math.max(1, Math.trunc(size / GRID));
export function gridPoint(i: number, size: number): { x: number; y: number } {
  const side = gridSide(size);
  const cell = Math.trunc(size / side);
  return { x: ((i % side) * cell + fdiv(cell, 2)) * TILE + 500, y: (Math.trunc(i / side) * cell + fdiv(cell, 2)) * TILE + 500 };
}

/** Is this unit busy fighting or casting (its order list starts with attack or cast)? Such units are left alone. */
export const engaged = (u: Entity): boolean => {
  const t = u.orders[0]?.type;
  return t === 'attack' || t === 'cast';
};

/** Does the unit already carry an attack-move toward (x, y)? */
export const marching = (u: Entity, x: number, y: number, tiles = 4): boolean => u.orders.some((o) => o.type === 'attack-move' && dist2(o.x, o.y, x, y) <= tiles * tiles * TILE * TILE);
