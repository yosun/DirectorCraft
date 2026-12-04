/**
 * The object library: every 3D file this browser has imported, loaded from a web address or generated, kept by the content hash of its
 * bytes in the store the host hands in (IndexedDB through the object service; memory when no service is composed). A placed object names
 * a library file by that hash, so the journal never carries the bytes.
 *
 * Also the generation jobs ("text to 3D", "picture to 3D"): they live here, not in a panel, so closing the panel or switching the
 * domain does not lose a run that is already paid for. Nothing here runs at import: the store is read on the first `load()`, and the
 * object service is called only from `generation.start`, which a person's button press calls.
 *
 * View-side module (not a reducer): it may read the clock and the network. Authored state changes only through dispatched commands.
 */
import {
  KIND_OF_FORMAT,
  connectAllows,
  formatBytes,
  gaussianPlyToSplat,
  memoryImageStore,
  pagePolicies,
  sniffObject,
  splatBounds,
  type ImageStore,
  type ObjectFormat,
  type ObjectKind,
  type ObjectImageInput,
  type ObjectRoute,
  type ObjectService,
} from '@directorcraft/shared';
import type { DispatchResult } from '@directorcraft/core';
import type { SurfaceDispatch } from '@directorcraft/surface';
import { MAX_OBJECT_NAME, type AssetSource, type FileAssetRef } from './model';

export interface LibraryAsset {
  readonly id: string;
  readonly name: string;
  readonly kind: ObjectKind;
  readonly format: ObjectFormat;
  readonly bytes: number;
  readonly source: AssetSource;
  readonly createdAt: number;
  readonly bounds?: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] } | undefined;
  /** Generated files: the model ids and the estimated cost of the run. */
  readonly model?: string | undefined;
  readonly costUsd?: number | undefined;
  /** Generated files: the words they were made from. */
  readonly prompt?: string | undefined;
}

export type ImportResult = { readonly ok: true; readonly asset: LibraryAsset; readonly known: boolean } | { readonly ok: false; readonly problem: string };

const INDEX_KEY = '__index__';
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

let store: ImageStore = memoryImageStore();
let service: ObjectService | undefined;
let assets: LibraryAsset[] = [];
let loaded = false;
let loading: Promise<void> | null = null;
let error: string | null = null;
const bytesCache = new Map<string, Uint8Array>();
let writes: Promise<unknown> = Promise.resolve();

/** Wire the library to the host's store and generation service (at registration; calls nothing). */
export function configureObjects(o: { store?: ImageStore | undefined; service?: ObjectService | undefined } = {}): void {
  const nextStore = o.store ?? o.service?.store ?? memoryImageStore();
  if (nextStore !== store) {
    store = nextStore;
    assets = [];
    loaded = false;
    loading = null;
    bytesCache.clear();
  }
  service = o.service;
  emit();
}

export async function sha256Id(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer);
  return `sha256:${[...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 40)}`;
}

const nameFrom = (fileName: string) => (fileName.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').trim() || 'Object').slice(0, MAX_OBJECT_NAME);

function saveIndex(): Promise<void> {
  const snapshot = JSON.stringify(assets);
  const run = writes.then(() => store.put(INDEX_KEY, { bytes: new TextEncoder().encode(snapshot), meta: { source: 'object-index' } }));
  writes = run.catch(() => undefined);
  return run.then(() => undefined);
}

export const objectLibrary = {
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  /** Stable snapshot for useSyncExternalStore. */
  state: (() => {
    let last: { assets: readonly LibraryAsset[]; loaded: boolean; error: string | null } = { assets, loaded, error };
    return () => {
      if (last.assets !== assets || last.loaded !== loaded || last.error !== error) last = { assets, loaded, error };
      return last;
    };
  })(),
  service: (): ObjectService | undefined => service,
  get: (id: string): LibraryAsset | undefined => assets.find((a) => a.id === id),

  /** Read the library index from the store (once). A store that cannot be read leaves an empty library with a plain-words error. */
  load(): Promise<void> {
    loading ??= (async () => {
      try {
        const e = await store.get(INDEX_KEY);
        const list = e ? (JSON.parse(new TextDecoder().decode(e.bytes)) as LibraryAsset[]) : [];
        // Files imported while the index was loading are kept too.
        const seen = new Set(assets.map((a) => a.id));
        assets = [...assets, ...list.filter((a) => a && typeof a.id === 'string' && !seen.has(a.id))];
        error = null;
      } catch {
        error = 'This browser would not open the saved object library (storage may be blocked). New imports last until the tab closes.';
      }
      loaded = true;
      emit();
    })();
    return loading;
  },

  /** Add a file. The same bytes twice give the same library entry (`known: true`). */
  async importBytes(bytes: Uint8Array, fileName: string, source: AssetSource, extra: { model?: string; costUsd?: number; prompt?: string; name?: string } = {}): Promise<ImportResult> {
    await objectLibrary.load();
    const sniffed = sniffObject(bytes, fileName);
    if (!sniffed.ok) return { ok: false, problem: sniffed.problem };
    const id = await sha256Id(bytes);
    const known = assets.find((a) => a.id === id);
    if (known) {
      bytesCache.set(id, bytes);
      return { ok: true, asset: known, known: true };
    }
    let bounds: LibraryAsset['bounds'];
    try {
      if (sniffed.format === 'ply-splat') bounds = gaussianPlyToSplat(bytes).bounds;
      else if (sniffed.format === 'splat') bounds = splatBounds(bytes);
    } catch (e) {
      return { ok: false, problem: e instanceof Error ? e.message : 'This splat file could not be read.' };
    }
    if (bounds) bounds = { min: [...bounds.min] as [number, number, number], max: [...bounds.max] as [number, number, number] };
    const asset: LibraryAsset = {
      id,
      name: (extra.name ?? nameFrom(fileName)).slice(0, MAX_OBJECT_NAME),
      kind: KIND_OF_FORMAT[sniffed.format],
      format: sniffed.format,
      bytes: bytes.length,
      source,
      createdAt: Date.now(),
      ...(bounds ? { bounds } : {}),
      ...(extra.model ? { model: extra.model } : {}),
      ...(extra.costUsd !== undefined ? { costUsd: extra.costUsd } : {}),
      ...(extra.prompt ? { prompt: extra.prompt } : {}),
    };
    bytesCache.set(id, bytes);
    try {
      await store.put(id, { bytes, meta: { source, createdAt: asset.createdAt, name: asset.name, format: asset.format } });
    } catch {
      error = `The browser would not save ${asset.name} (${formatBytes(bytes.length)}) on this device; storage may be full. It works until the tab closes.`;
    }
    assets = [...assets, asset];
    emit();
    await saveIndex().catch(() => {
      error = 'The library list could not be saved on this device; storage may be full.';
      emit();
    });
    return { ok: true, asset, known: false };
  },

  /** The file's bytes, from memory or the store. Undefined when this browser does not have it (a journal from another browser). */
  async bytes(id: string): Promise<Uint8Array | undefined> {
    const hit = bytesCache.get(id);
    if (hit) return hit;
    try {
      const e = await store.get(id);
      if (e) bytesCache.set(id, e.bytes);
      return e?.bytes;
    } catch {
      return undefined;
    }
  },

  /** Remove a file from the library. Objects already on the stage that use it show "file missing" until it is imported again. */
  async remove(id: string): Promise<void> {
    assets = assets.filter((a) => a.id !== id);
    bytesCache.delete(id);
    emit();
    await store.delete(id).catch(() => undefined);
    await saveIndex().catch(() => undefined);
  },

  /** Download a file from an https address into the library. The page's security policy is read first, so a block is named. */
  async importUrl(url: string, env: { fetch: typeof fetch; document: Document; pageUrl: string } = { fetch: (u, i) => fetch(u, i), document, pageUrl: location.href }): Promise<ImportResult> {
    let u: URL;
    try {
      u = new URL(url.trim());
    } catch {
      return { ok: false, problem: 'That is not a web address. Paste a full address starting with https://.' };
    }
    if (u.protocol !== 'https:') return { ok: false, problem: 'Use an https:// address.' };
    const policies = await pagePolicies({ document: env.document, pageUrl: env.pageUrl, fetch: env.fetch });
    if (policies.some((p) => !connectAllows(p, u.href, env.pageUrl))) {
      return { ok: false, problem: `This site's security policy does not let it download from ${u.host}. Download the file yourself and import it, or run DirectorCraft on your own computer (pnpm dev).` };
    }
    let res: Response;
    try {
      res = await env.fetch(u.href, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    } catch {
      return { ok: false, problem: `${u.host} did not let this site download the file (it may not allow other sites). Download it yourself and import it.` };
    }
    if (!res.ok) return { ok: false, problem: `${u.host} answered ${res.status}; the file could not be downloaded.` };
    const bytes = new Uint8Array(await res.arrayBuffer());
    const file = decodeURIComponent(u.pathname.split('/').pop() || 'object');
    return objectLibrary.importBytes(bytes, file, 'web');
  },
};

/** A refusal in plain words: the dispatcher's reason, or for a bad argument only what is wrong (no card name, no field path). */
export function refusal(r: DispatchResult): string {
  if (r.ok) return '';
  const { reason, issues } = r.rejection;
  if (!issues?.length || !/^invalid arguments for /.test(reason)) return reason;
  return issues.map((i) => i.replace(/^[^:]*:\s*/, '')).join(' ');
}

/** The command payload part that names a library file. */
export function fileRef(a: LibraryAsset): FileAssetRef {
  return {
    kind: a.kind,
    id: a.id,
    format: a.format,
    bytes: a.bytes,
    source: a.source,
    ...(a.bounds ? { bounds: { min: [...a.bounds.min] as [number, number, number], max: [...a.bounds.max] as [number, number, number] } } : {}),
  };
}

/** Place a library file at a floor point through the dispatcher (one authored command). */
export function placeAsset(dispatch: SurfaceDispatch, a: LibraryAsset, at: { x: number; y: number }, name = a.name): DispatchResult {
  return dispatch({ capability: 'place-object', entityIds: [], args: { x: at.x, y: at.y, name, asset: fileRef(a) } }, 'viewport');
}

// ------------------------------------------------------------------ generation jobs

export interface GenJob {
  readonly id: number;
  readonly route: ObjectRoute;
  readonly prompt: string;
  readonly state: 'running' | 'done' | 'failed' | 'cancelled';
  readonly words: string;
  readonly startedAt: number;
  readonly endedAt?: number | undefined;
  readonly error?: string | undefined;
  readonly assets?: readonly LibraryAsset[] | undefined;
  /** What happened to the placement once it finished ("Placed on the stage", or why not). */
  readonly placed?: string | undefined;
  readonly costUsd?: number | undefined;
}

let jobs: readonly GenJob[] = [];
let nextJob = 1;
const aborts = new Map<number, AbortController>();
const jobListeners = new Set<() => void>();
const setJob = (id: number, patch: Partial<GenJob>) => {
  jobs = jobs.map((j) => (j.id === id ? { ...j, ...patch } : j));
  jobListeners.forEach((l) => l());
};

export const generation = {
  subscribe(fn: () => void): () => void {
    jobListeners.add(fn);
    return () => jobListeners.delete(fn);
  },
  jobs: () => jobs,
  running: () => jobs.some((j) => j.state === 'running'),
  /**
   * Start a run. When it finishes its files go into the library; with `place`, the preferred kind is placed at that point through
   * `dispatch` (the same dispatcher as every edit). The run belongs to the page, not to the panel that started it.
   */
  start(o: { route: ObjectRoute; prompt: string; image?: ObjectImageInput | undefined; photo?: boolean | undefined; choice?: string | undefined; place?: { x: number; y: number } | null; prefer?: ObjectKind; dispatch?: SurfaceDispatch }): number {
    const svc = service;
    const id = nextJob++;
    const ac = new AbortController();
    aborts.set(id, ac);
    jobs = [...jobs, { id, route: o.route, prompt: o.prompt, state: 'running', words: 'starting', startedAt: Date.now() }];
    jobListeners.forEach((l) => l());
    void (async () => {
      try {
        if (!svc) throw new Error('3D generation is not part of this build. Import a file or use a shape instead.');
        const res = await svc.generate({ route: o.route, prompt: o.prompt, image: o.image, photo: o.photo, choice: o.choice, signal: ac.signal, onStatus: (words) => setJob(id, { words }) });
        setJob(id, { words: 'saving to the library' });
        const added: LibraryAsset[] = [];
        const name = o.prompt.trim().replace(/\s+/g, ' ').slice(0, MAX_OBJECT_NAME) || 'Generated object';
        for (const f of res.files) {
          const r = await objectLibrary.importBytes(f.bytes, f.fileName, o.route, { model: res.model, costUsd: res.costUsd, prompt: o.prompt, name: res.files.length > 1 ? `${name} (${f.kind})`.slice(0, MAX_OBJECT_NAME) : name });
          if (r.ok) added.push(r.asset);
          else throw new Error(`fal returned a ${f.kind} this site could not open: ${r.problem}`);
        }
        let placed: string | undefined;
        if (o.place && o.dispatch && added.length) {
          const pick = added.find((a) => a.kind === o.prefer) ?? added[0]!;
          const d = placeAsset(o.dispatch, pick, o.place, name);
          placed = d.ok ? `${name} was placed on the stage.` : `Saved to the library, not placed: ${refusal(d)}`;
        }
        setJob(id, { state: 'done', words: 'finished', endedAt: Date.now(), assets: added, placed, costUsd: res.costUsd });
      } catch (e) {
        const cancelled = ac.signal.aborted;
        setJob(id, { state: cancelled ? 'cancelled' : 'failed', words: cancelled ? 'cancelled' : 'failed', endedAt: Date.now(), error: cancelled ? 'Cancelled.' : e instanceof Error ? e.message : 'Something went wrong.' });
      } finally {
        aborts.delete(id);
      }
    })();
    return id;
  },
  cancel(id: number): void {
    aborts.get(id)?.abort();
  },
  dismiss(id: number): void {
    jobs = jobs.filter((j) => j.id !== id || j.state === 'running');
    jobListeners.forEach((l) => l());
  },
};
