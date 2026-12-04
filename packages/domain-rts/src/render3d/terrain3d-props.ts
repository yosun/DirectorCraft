import { hash2 } from '../render/color';
import { chunkRect, vnoise, type TerrainField } from './terrain3d-field';

/** One instanced thing standing on the ground. */
export interface Prop {
  readonly x: number;
  /** Height of the ground under it. */
  readonly y: number;
  readonly z: number;
  readonly scale: number;
  /** Rotation about the vertical axis. */
  readonly rot: number;
  /** 0..1 deterministic variation for the tint. */
  readonly tint: number;
}

export interface ChunkProps {
  readonly trees: Prop[];
  readonly tufts: Prop[];
  readonly rocks: Prop[];
  readonly flowers: Prop[];
  /** Contact shadows laid flat under trees and rocks (scale = radius in tiles). */
  readonly blobs: Prop[];
}

/** Deterministic hash of a tile and a slot, 0..1. */
const h3 = (tx: number, ty: number, k: number): number => hash2(tx * 31 + k * 7919, ty * 17 + k * 104729 + 5);

/**
 * Trees, grass tufts, rocks and flowers of one chunk. Everything comes from tile hashes, so the same map always grows the same
 * forest, and a chunk can be rebuilt on its own.
 */
export function scatterChunk(field: TerrainField, ci: number): ChunkProps {
  const m = field.model;
  const { tx0, ty0, tx1, ty1 } = chunkRect(m.w, m.h, ci);
  const out: ChunkProps = { trees: [], tufts: [], rocks: [], flowers: [], blobs: [] };
  const idxAt = (x: number, y: number): number => m.terrain[Math.max(0, Math.min(m.h - 1, y)) * m.w + Math.max(0, Math.min(m.w - 1, x))] as number;
  for (let ty = ty0; ty < ty1; ty++) {
    for (let tx = tx0; tx < tx1; tx++) {
      const idx = m.terrain[ty * m.w + tx] as number;
      if (m.forest[idx]) {
        let same = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && m.forest[idxAt(tx + dx, ty + dy)]) same++;
        const count = same >= 7 ? 4 : same >= 4 ? 3 : 2;
        // a lattice of up to four trees, each pushed a little off its cell so the forest has no rows
        for (let k = 0; k < count; k++) {
          const x = tx + 0.27 + 0.46 * (k & 1) + (h3(tx, ty, k) - 0.5) * 0.3;
          const z = ty + 0.27 + 0.46 * (k >> 1) + (h3(tx, ty, k + 9) - 0.5) * 0.3;
          const edge = same >= 7 ? 1 : 0.82;
          const sc = edge * (0.82 + 0.4 * h3(tx, ty, k + 17));
          const y = field.at(x, z);
          out.trees.push({ x, y, z, scale: sc, rot: h3(tx, ty, k + 23) * Math.PI * 2, tint: h3(tx, ty, k + 31) });
          out.blobs.push({ x: x + 0.09, y, z: z - 0.05, scale: 0.34 * sc, rot: 0, tint: 0.5 });
        }
        continue;
      }
      if (m.wet[idx] || m.cliff[idx] || m.look[idx] === 'chasm') continue;
      // what is around this tile decides the props: shore and foot of cliff stay plain, rocks gather at cliffs and forest edges
      let nearWater = false;
      let nearCliff = false;
      let nearForest = false;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const n = idxAt(tx + dx, ty + dy);
          if (m.wet[n]) nearWater = true;
          if (m.cliff[n] || m.look[n] === 'chasm') nearCliff = true;
          if (m.forest[n]) nearForest = true;
        }
      const look = m.look[idx];
      const walkable = look === 'open' || look === 'dirt' || look === 'high' || look === 'overlay';
      if (m.open[idx] && !nearWater && look !== 'road') {
        const dens = m.pal.grassy ? h3(tx, ty, 41) : h3(tx, ty, 41) < 0.9 ? 0 : 0.7;
        const n = dens < 0.55 ? 0 : dens < 0.93 ? 1 : 2;
        for (let k = 0; k < n; k++) {
          const x = tx + 0.12 + 0.76 * h3(tx, ty, 43 + k);
          const z = ty + 0.12 + 0.76 * h3(tx, ty, 47 + k);
          out.tufts.push({ x, y: field.at(x, z), z, scale: 0.9 + 0.7 * h3(tx, ty, 53 + k), rot: h3(tx, ty, 59 + k) * Math.PI * 2, tint: h3(tx, ty, 61 + k) });
        }
        // flowers come in meadow patches (where a slow noise is high), a few together
        if (m.pal.grassy && vnoise(tx / 4 + 7, ty / 4 + 3) > 0.74 && h3(tx, ty, 67) < 0.4) {
          const cnt = 2 + Math.floor(h3(tx, ty, 69) * 3);
          for (let k = 0; k < cnt; k++) {
            const x = tx + 0.1 + 0.8 * h3(tx, ty, 71 + k * 2);
            const z = ty + 0.1 + 0.8 * h3(tx, ty, 72 + k * 2);
            out.flowers.push({ x, y: field.at(x, z), z, scale: 0.9 + 0.5 * h3(tx, ty, 79 + k), rot: 0, tint: h3(tx, ty, 83 + k) });
          }
        }
      }
      if (walkable && (nearCliff || nearForest)) {
        // a rock cluster: a boulder with smaller stones around it, seated in the ground with a contact shadow
        const p = nearCliff ? 0.38 : 0.1;
        if (h3(tx, ty, 89) < p) {
          const cx = tx + 0.25 + 0.5 * h3(tx, ty, 97);
          const cz = ty + 0.25 + 0.5 * h3(tx, ty, 101);
          const count = nearCliff ? 2 + Math.floor(h3(tx, ty, 103) * 3) : 1 + Math.floor(h3(tx, ty, 103) * 2);
          for (let k = 0; k < count; k++) {
            const a = h3(tx, ty, 107 + k) * Math.PI * 2;
            const d = k === 0 ? 0 : 0.14 + 0.16 * h3(tx, ty, 111 + k);
            const x = cx + Math.cos(a) * d;
            const z = cz + Math.sin(a) * d;
            const big = k === 0 ? 1 : 0.55;
            const sc = (0.14 + 0.1 * h3(tx, ty, 113 + k)) * big * (nearCliff ? 1.2 : 0.85);
            const y = field.at(x, z) - sc * 0.12;
            out.rocks.push({ x, y, z, scale: sc, rot: h3(tx, ty, 117 + k) * Math.PI * 2, tint: h3(tx, ty, 121 + k) });
            out.blobs.push({ x: x + 0.05, y: y + sc * 0.12, z: z - 0.03, scale: sc * 1.7, rot: 0, tint: 0.7 });
          }
        }
      }
    }
  }
  return out;
}
