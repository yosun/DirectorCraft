/**
 * Fixed-point and integer helpers. The sim never uses floating point for state.
 *
 * Positions are milli-tiles: 1000 units per tile, so tile (3, 5) has its centre at (3500, 5500). Speeds in the ruleset are
 * milli-tiles per second and become a per-tick step through an exact integer accumulator (see `stepLength`).
 *
 * shortcut: `idiv` goes through one IEEE division and `Math.trunc`. That is exact for operands below 2^40, which holds for
 * every value the sim produces (positions < 2^18, squared distances < 2^40). Upgrade to BigInt only if maps grow past 2^20 milli-tiles.
 */

/** Milli-tiles per tile. */
export const TILE = 1000;
export const HALF_TILE = 500;

/** Truncating integer division. */
export const idiv = (a: number, b: number): number => Math.trunc(a / b);

/** Floor of a / b for positive b (positions are never negative, but offsets can be). */
export const fdiv = (a: number, b: number): number => Math.floor(a / b);

/** Integer square root (floor) by Newton's method; exact for 0 <= n < 2^52. */
export function isqrt(n: number): number {
  if (n < 2) return n < 0 ? 0 : n;
  // Math.sqrt is correctly rounded in every engine (IEEE 754); it only seeds the guess. The loops below fix the last unit,
  // so the result is the exact integer floor whatever the seed was.
  let x = Math.floor(Math.sqrt(n));
  while (x * x > n) x--;
  while ((x + 1) * (x + 1) <= n) x++;
  return x;
}

/** Euclidean distance in the same units as the arguments, floored. */
export const dist = (ax: number, ay: number, bx: number, by: number): number => isqrt((ax - bx) * (ax - bx) + (ay - by) * (ay - by));

/** Squared distance, exact. */
export const dist2 = (ax: number, ay: number, bx: number, by: number): number => (ax - bx) * (ax - bx) + (ay - by) * (ay - by);

export const tileOf = (milli: number): number => fdiv(milli, TILE);
export const centreOfTile = (tile: number): number => tile * TILE + HALF_TILE;

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/**
 * Octile distance in cost units with orthogonal step `o` and diagonal step `d` (for example 10 and 14).
 * Uses integer arithmetic only.
 */
export function octile(dx: number, dy: number, o: number, d: number): number {
  const ax = dx < 0 ? -dx : dx;
  const ay = dy < 0 ? -dy : dy;
  return ax > ay ? o * (ax - ay) + d * ay : o * (ay - ax) + d * ax;
}

/** Facing index 0..7 in the order n, ne, e, se, s, sw, w, nw (`FACINGS_8` in the art module). Screen y grows downwards. */
export function facingOf(dx: number, dy: number, previous: number): number {
  if (dx === 0 && dy === 0) return previous;
  const ax = dx < 0 ? -dx : dx;
  const ay = dy < 0 ? -dy : dy;
  // tan(22.5 degrees) is about 0.4142, so compare 1000*minor against 414*major (integer, no trig).
  const horiz = ay * 1000 <= ax * 414;
  const vert = ax * 1000 <= ay * 414;
  if (horiz) return dx > 0 ? 2 : 6;
  if (vert) return dy > 0 ? 4 : 0;
  if (dx > 0) return dy > 0 ? 3 : 1;
  return dy > 0 ? 5 : 7;
}

/** Eight neighbour offsets in a fixed order: n, ne, e, se, s, sw, w, nw. */
export const DIRS: ReadonlyArray<readonly [number, number]> = [
  [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1],
];

/**
 * Milli-tiles moved this tick for `speed` milli-tiles per second at `tps` ticks per second. Exact: the remainder of the
 * division is carried in `rem` so a speed of 2200 at 7 ticks per second still averages 2200 per second.
 * Returns the step and the new remainder.
 */
export function stepLength(speed: number, tps: number, rem: number): { step: number; rem: number } {
  const total = rem + speed;
  const step = fdiv(total, tps);
  return { step, rem: total - step * tps };
}

/** Moves (x, y) up to `len` milli-tiles toward (tx, ty). Never overshoots. Pure integer. */
export function approach(x: number, y: number, tx: number, ty: number, len: number): [number, number] {
  const dx = tx - x;
  const dy = ty - y;
  const d = isqrt(dx * dx + dy * dy);
  if (d <= len) return [tx, ty];
  return [x + idiv(dx * len, d), y + idiv(dy * len, d)];
}
