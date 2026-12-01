/**
 * Uniform grid over the map for hit-testing and box selection. An entry is a world-space box (tiles); it is stored in every
 * cell it touches. A query returns each id once. Rebuilt when the sim tick changes, not per frame.
 *
 * shortcut: one flat array per cell, rebuilt from scratch every tick (400 entries is about 0.02 ms). Upgrade to incremental
 * moves only if entity counts go past a few thousand.
 */
export class SpatialGrid {
  private readonly cols: number;
  private readonly rows: number;
  private cells: number[][];

  constructor(
    readonly mapW: number,
    readonly mapH: number,
    /** Cell side in tiles. */
    readonly cell = 2,
  ) {
    this.cols = Math.max(1, Math.ceil(mapW / cell));
    this.rows = Math.max(1, Math.ceil(mapH / cell));
    this.cells = Array.from({ length: this.cols * this.rows }, () => []);
  }

  clear(): void {
    for (const c of this.cells) c.length = 0;
  }

  private range(min: number, max: number, n: number): [number, number] {
    const a = Math.min(n - 1, Math.max(0, Math.floor(min / this.cell)));
    const b = Math.min(n - 1, Math.max(0, Math.floor(max / this.cell)));
    return [a, b];
  }

  insert(id: number, minX: number, minY: number, maxX: number, maxY: number): void {
    const [cx0, cx1] = this.range(minX, maxX, this.cols);
    const [cy0, cy1] = this.range(minY, maxY, this.rows);
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) (this.cells[cy * this.cols + cx] as number[]).push(id);
  }

  /** Ids whose cells touch the box, each once, in first-seen order. Candidates only: callers test exactly. */
  query(minX: number, minY: number, maxX: number, maxY: number): number[] {
    const [cx0, cx1] = this.range(minX, maxX, this.cols);
    const [cy0, cy1] = this.range(minY, maxY, this.rows);
    const seen = new Set<number>();
    const out: number[] = [];
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        for (const id of this.cells[cy * this.cols + cx] as number[]) {
          if (!seen.has(id)) {
            seen.add(id);
            out.push(id);
          }
        }
      }
    }
    return out;
  }

  get size(): number {
    const s = new Set<number>();
    for (const c of this.cells) for (const id of c) s.add(id);
    return s.size;
  }
}
