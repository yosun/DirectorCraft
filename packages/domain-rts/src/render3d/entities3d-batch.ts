import * as THREE from 'three';

export interface AttrSpec {
  readonly name: string;
  readonly size: number;
}

/**
 * One instanced draw call whose per-instance data is rewritten every frame. Arrays grow by doubling (rarely); a frame writes
 * `count` slots with `begin` / `next` / `set*` / `end` and allocates nothing. Only the used part of each buffer is uploaded.
 */
export class InstancedBatch {
  readonly geometry = new THREE.InstancedBufferGeometry();
  readonly mesh: THREE.Mesh;
  count = 0;
  capacity: number;
  private arrays: Float32Array[] = [];
  private attrs: THREE.InstancedBufferAttribute[] = [];

  constructor(
    base: THREE.BufferGeometry,
    private readonly layout: readonly AttrSpec[],
    material: THREE.Material,
    capacity = 64,
  ) {
    this.capacity = capacity;
    this.geometry.index = base.index;
    for (const name of Object.keys(base.attributes)) this.geometry.setAttribute(name, base.getAttribute(name));
    this.alloc(capacity, null);
    this.mesh = new THREE.Mesh(this.geometry, material);
    // instances are placed in the vertex shader: the geometry's own bounds mean nothing, and the layer culls by itself
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
  }

  private alloc(capacity: number, keep: number | null): void {
    const old = this.arrays;
    this.arrays = this.layout.map((a, i) => {
      const arr = new Float32Array(capacity * a.size);
      if (keep && old[i]) arr.set((old[i] as Float32Array).subarray(0, keep * a.size));
      return arr;
    });
    this.attrs = this.layout.map((a, i) => {
      const at = new THREE.InstancedBufferAttribute(this.arrays[i] as Float32Array, a.size);
      at.setUsage(THREE.DynamicDrawUsage);
      this.geometry.setAttribute(a.name, at);
      return at;
    });
    this.capacity = capacity;
  }

  begin(): void {
    this.count = 0;
  }

  /** Index of the next free slot (grows the buffers when full). */
  next(): number {
    if (this.count >= this.capacity) {
      const keep = this.count;
      this.geometry.dispose();
      this.alloc(this.capacity * 2, keep);
    }
    return this.count++;
  }

  /** The array of attribute number `k` (re-read it after `next`: it is replaced when the buffers grow). */
  array(k: number): Float32Array {
    return this.arrays[k] as Float32Array;
  }

  set3(k: number, i: number, a: number, b: number, c: number): void {
    const arr = this.arrays[k] as Float32Array;
    const o = i * 3;
    arr[o] = a;
    arr[o + 1] = b;
    arr[o + 2] = c;
  }

  set4(k: number, i: number, a: number, b: number, c: number, d: number): void {
    const arr = this.arrays[k] as Float32Array;
    const o = i * 4;
    arr[o] = a;
    arr[o + 1] = b;
    arr[o + 2] = c;
    arr[o + 3] = d;
  }

  end(): void {
    this.geometry.instanceCount = this.count;
    for (let k = 0; k < this.attrs.length; k++) {
      const at = this.attrs[k] as THREE.InstancedBufferAttribute;
      at.clearUpdateRanges();
      at.addUpdateRange(0, this.count * (this.layout[k] as AttrSpec).size);
      at.needsUpdate = true;
    }
    this.mesh.visible = this.count > 0;
  }

  dispose(): void {
    this.geometry.dispose();
  }
}

/** A unit quad, x and y in 0..1 (z 0), for billboards. */
export function unitQuad(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

/** A quad from -1 to 1, for shadows (the shader reads x and y). */
export function centredQuad(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}
