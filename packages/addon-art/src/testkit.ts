/** Test fakes: clock, storage, IndexedDB, canvas, a fal HTTP server and synthetic sprites. Not exported from the package. */
import type { CanvasEnv } from './canvasAdapter';
import { FalError, type Clock, type FalGateway } from './fal';
import type { IdbDatabaseLike, IdbFactoryLike, IdbObjectStoreLike, IdbOpenRequestLike, IdbRequestLike, IdbTransactionLike } from './cache';
import type { FalImagesOutput } from './models';
import { createRawCodec } from './canvasAdapter';
import { makeImage, type Image, type Rgb, type SlotSpec, type StyleGuide } from './types';
import type { StorageLike } from './credentials';

export const FAKE_KEY = 'fakeid1234:s3cr3tFAKEvalue9876';

export interface FakeClock extends Clock {
  readonly sleeps: number[];
  advance(ms: number): void;
}
/** Sleep resolves immediately and moves time forward, so polling loops run instantly and deterministically. */
export function fakeClock(start = 1_700_000_000_000): FakeClock {
  let t = start;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => t,
    advance: (ms) => void (t += ms),
    sleep(ms, signal) {
      if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
      sleeps.push(ms);
      t += ms;
      return Promise.resolve();
    },
  };
}

export function memStorage(initial: Record<string, string> = {}): StorageLike & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}

// ------------------------------------------------------------------ sprites

export const KEY_RGB: Rgb = [0, 255, 0];
export interface SpriteOptions {
  readonly size?: number;
  readonly key?: Rgb;
  readonly team?: boolean;
  /** Fraction of the frame height the subject covers. */
  readonly height?: number;
  readonly touchBorder?: boolean;
  readonly flat?: boolean;
}
/** A green-screen character: head, torso, legs, optional magenta team band. Flat colours, hard edges. */
export function makeSprite(o: SpriteOptions = {}): Image {
  const size = o.size ?? 128;
  const key = o.key ?? KEY_RGB;
  const img = makeImage(size, size, [key[0], key[1], key[2], 255]);
  const h = Math.round(size * (o.height ?? 0.7));
  const top = o.touchBorder ? 0 : Math.round((size - h) / 2) - Math.round(size * 0.04);
  const w = Math.round(size * 0.4);
  const left = Math.round((size - w) / 2);
  const paint = (x0: number, y0: number, x1: number, y1: number, c: readonly [number, number, number]): void => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (x >= 0 && y >= 0 && x < size && y < size) img.data.set([c[0], c[1], c[2], 255], (y * size + x) * 4);
  };
  const unit = h / 10;
  paint(left + Math.round(w * 0.25), top, left + Math.round(w * 0.75), top + Math.round(unit * 2), [224, 172, 105]); // head
  paint(left, top + Math.round(unit * 2), left + w, top + Math.round(unit * 6), [120, 82, 45]); // torso
  if (!o.flat) paint(left, top + Math.round(unit * 3.5), left + w, top + Math.round(unit * 4.5), [60, 40, 20]); // belt
  paint(left + Math.round(w * 0.1), top + Math.round(unit * 6), left + Math.round(w * 0.45), top + h, [50, 50, 90]); // left leg
  paint(left + Math.round(w * 0.55), top + Math.round(unit * 6), left + Math.round(w * 0.9), top + h, [40, 40, 80]); // right leg
  if (o.team !== false) {
    paint(left, top + Math.round(unit * 2), left + Math.round(w * 0.3), top + Math.round(unit * 4), [127, 0, 127]);
    paint(left + Math.round(w * 0.3), top + Math.round(unit * 2), left + Math.round(w * 0.6), top + Math.round(unit * 4), [255, 0, 255]);
    paint(left + Math.round(w * 0.6), top + Math.round(unit * 2), left + w, top + Math.round(unit * 4), [255, 127, 255]);
  }
  return img;
}

/** A strip of `frames` sprites in a grid (cols x rows), same character each. */
export function makeStripSheet(frames: number, cols: number, rows: number, cellSize = 64): Image {
  const sheet = makeImage(cols * cellSize, rows * cellSize);
  for (let n = 0; n < frames; n++) {
    const cellImg = makeSprite({ size: cellSize });
    const ox = (n % cols) * cellSize;
    const oy = Math.floor(n / cols) * cellSize;
    for (let y = 0; y < cellSize; y++) sheet.data.set(cellImg.data.subarray(y * cellSize * 4, (y + 1) * cellSize * 4), ((oy + y) * sheet.width + ox) * 4);
  }
  return sheet;
}

export const raw = createRawCodec();
export const rawBytes = (img: Image): Promise<Uint8Array> => raw.encode(img);

export const STYLE: StyleGuide = {
  id: 'rts-fantasy',
  name: 'Realm of Banners',
  themeText: 'Bright medieval fantasy with stout, readable shapes.',
  palette: ['#8a5a2b', '#3c3c70', '#e0ac69'],
  camera: 'Oblique three-quarter top-down view, camera pitch about 45 degrees, orthographic',
  lightDirection: 'upper left',
  outline: 'crisp 1-pixel dark outline',
};

export function slot(key: string, o: Partial<SlotSpec> = {}): SlotSpec {
  return { key, kind: 'unit', state: 'idle', direction: 's', size: { w: 48, h: 48 }, frames: 1, roleLabel: 'Worker', styleGuideId: 'rts-fantasy', faction: 'highmark', ...o };
}
/** Slots of one worker: idle in 5 facings, a 4-frame move strip facing south, an icon and a portrait, plus mirrored facings. */
export function workerSlots(): SlotSpec[] {
  const base = 'rts-fantasy/highmark/worker';
  const dirs = ['s', 'se', 'e', 'ne', 'n'] as const;
  return [
    ...dirs.map((d) => slot(`${base}/idle/${d}`, { direction: d })),
    slot(`${base}/idle/sw`, { direction: 'sw' }),
    slot(`${base}/move/s`, { state: 'move', frames: 4 }),
    slot(`${base}/icon/none`, { kind: 'icon', state: 'icon', direction: 'none', size: { w: 48, h: 48 } }),
    slot(`${base}/portrait/none`, { kind: 'portrait', state: 'portrait', direction: 'none', size: { w: 64, h: 64 } }),
  ];
}

// ------------------------------------------------------------------ fake gateway (pipeline tests)

export interface GatewayCall {
  readonly kind: 'run' | 'upload' | 'download';
  readonly endpoint?: string;
  readonly input?: Record<string, unknown>;
}
export interface FakeGateway extends FalGateway {
  readonly calls: GatewayCall[];
  readonly runs: { endpoint: string; input: Record<string, unknown>; redrawOf?: string | undefined }[];
  readonly uploads: Uint8Array[];
}
/**
 * `generate(runIndex, endpoint, input)` returns the image the fake model draws for call number `runIndex` (0-based).
 * Throw a FalError from it to simulate a failure.
 */
export function fakeGateway(generate: (n: number, endpoint: string, input: Record<string, unknown>) => Image | Promise<Image>, opts: { onRun?: (n: number) => void | Promise<void> } = {}): FakeGateway {
  const calls: GatewayCall[] = [];
  const runs: { endpoint: string; input: Record<string, unknown>; redrawOf?: string | undefined }[] = [];
  const uploads: Uint8Array[] = [];
  const outputs = new Map<string, Image>();
  let n = 0;
  return {
    calls,
    runs,
    uploads,
    async run(endpoint, input, o) {
      const i = n++;
      calls.push({ kind: 'run', endpoint, input });
      runs.push({ endpoint, input, redrawOf: o?.redrawOf });
      await opts.onRun?.(i);
      if (o?.signal?.aborted) throw new FalError('cancelled');
      const img = await generate(i, endpoint, input);
      const url = `https://v3.fal.media/files/out-${i}.png`;
      outputs.set(url, img);
      return { output: { images: [{ url }] } as FalImagesOutput, requestId: `req-${i}` };
    },
    uploadReference(bytes) {
      calls.push({ kind: 'upload' });
      uploads.push(bytes);
      return Promise.resolve(`https://v3.fal.media/files/ref-${uploads.length}.png`);
    },
    async downloadImage(url) {
      calls.push({ kind: 'download' });
      const img = outputs.get(url);
      if (!img) throw new Error(`no fake image for ${url}`);
      return rawBytes(img);
    },
  };
}

// ------------------------------------------------------------------ fake fal HTTP server

export interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string | Uint8Array | undefined;
}
export interface FakeFalOptions {
  /** Status sequence returned by successive status polls. */
  readonly statuses?: readonly string[];
  /** Override the submit response (status code and JSON). */
  readonly submit?: (n: number, body: Record<string, unknown>) => { status: number; json?: unknown; headers?: Record<string, string> } | undefined;
  readonly statusBody?: (n: number) => Record<string, unknown> | undefined;
  readonly cancelStatus?: number;
  readonly image?: () => Promise<Uint8Array>;
}
export interface FakeFal {
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
  readonly requests: RecordedRequest[];
  readonly hostsSeen: () => string[];
  submits: number;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/** A recorded-shape fal queue server (art-models.md section 4.2). URLs carry only owner/app, so a hand-built full-path URL gets 405. */
export function fakeFal(o: FakeFalOptions = {}): FakeFal {
  const requests: RecordedRequest[] = [];
  const state: FakeFal = { fetch: undefined as never, requests, hostsSeen: () => [...new Set(requests.map((r) => new URL(r.url).host))], submits: 0 };
  let polls = 0;
  let uploads = 0;
  const fetchFn: FakeFal['fetch'] = async (url, init) => {
    const u = new URL(url);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k.toLowerCase()] = v));
    const body = init?.body as string | Uint8Array | undefined;
    requests.push({ method: init?.method ?? 'GET', url, headers, body });
    const method = init?.method ?? 'GET';
    if (u.host === 'queue.fal.run') {
      const parts = u.pathname.split('/').filter(Boolean);
      const ri = parts.indexOf('requests');
      if (method === 'POST' && ri < 0) {
        const n = state.submits++;
        const custom = o.submit?.(n, JSON.parse(String(body)));
        if (custom) return json(custom.status, custom.json ?? {}, custom.headers);
        const [owner, app] = parts;
        const id = `req-${n}`;
        const base = `https://queue.fal.run/${owner}/${app}/requests/${id}`;
        return json(200, { request_id: id, response_url: base, status_url: `${base}/status`, cancel_url: `${base}/cancel`, queue_position: 0 });
      }
      // hand-built URLs with the full endpoint path (3+ segments before "requests") are rejected like the real queue does
      if (ri > 2) return new Response('method not allowed', { status: 405 });
      if (parts[parts.length - 1] === 'status') {
        const seq = o.statuses ?? ['IN_QUEUE', 'IN_PROGRESS', 'COMPLETED'];
        const s = seq[Math.min(polls++, seq.length - 1)]!;
        return json(200, o.statusBody?.(polls) ?? { status: s, queue_position: 0 });
      }
      if (parts[parts.length - 1] === 'cancel') return json(o.cancelStatus ?? 200, { status: 'OK' });
      return json(200, { images: [{ url: 'https://v3.fal.media/files/result.png', content_type: 'image/png', width: 1024, height: 1024 }], seed: 42 });
    }
    if (u.host === 'rest.fal.ai') {
      const n = ++uploads;
      return json(200, { file_url: `https://v3.fal.media/files/ref-${n}.png`, upload_url: `https://v3.fal.media/upload/${n}` });
    }
    if (u.host === 'api.fal.ai') return json(200, { prices: [] });
    if (u.host.endsWith('fal.media')) {
      if (method === 'PUT') return new Response(null, { status: 200 });
      return new Response((await (o.image?.() ?? rawBytes(makeSprite()))) as unknown as BodyInit, { status: 200, headers: { 'content-type': 'image/png' } });
    }
    return new Response('unexpected host', { status: 599 });
  };
  Object.assign(state, { fetch: fetchFn });
  return state;
}

// ------------------------------------------------------------------ fake IndexedDB

interface Pending {
  readonly req: IdbRequestLike & { result: unknown };
  readonly run: () => unknown;
}
export function fakeIndexedDb(o: { failWrites?: boolean } = {}): IdbFactoryLike & { stores: Map<string, Map<string, unknown>>; opened: number } {
  const dbs = new Map<string, Map<string, unknown>>();
  const factory = {
    stores: dbs,
    opened: 0,
    open(name: string): IdbOpenRequestLike {
      factory.opened++;
      const req: IdbOpenRequestLike = { result: undefined as never, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      const objectStoreNames = { contains: (s: string): boolean => dbs.has(`${name}/${s}`) };
      const db: IdbDatabaseLike = {
        objectStoreNames,
        createObjectStore: (s: string) => void dbs.set(`${name}/${s}`, new Map()),
        close: () => undefined,
        transaction(storeName: string): IdbTransactionLike {
          const store = dbs.get(`${name}/${storeName}`)!;
          const pending: Pending[] = [];
          const tx: IdbTransactionLike = { oncomplete: null, onerror: null, onabort: null, objectStore: () => objectStore };
          const mk = <T>(run: () => T): IdbRequestLike<T> => {
            const r = { result: undefined as T, error: null, onsuccess: null, onerror: null } as IdbRequestLike<T>;
            pending.push({ req: r as IdbRequestLike, run });
            return r;
          };
          const objectStore: IdbObjectStoreLike = {
            get: (k) => mk(() => store.get(k)),
            put: (v, k) => mk(() => {
              if (o.failWrites) throw new Error('quota');
              store.set(k, v);
              return k;
            }),
            delete: (k) => mk(() => store.delete(k)),
            getAllKeys: () => mk(() => [...store.keys()]),
            clear: () => mk(() => store.clear()),
          };
          queueMicrotask(() => {
            for (const p of pending) {
              try {
                (p.req as { result: unknown }).result = p.run();
                p.req.onsuccess?.({});
              } catch {
                p.req.onerror?.({});
                tx.onabort?.({});
                return;
              }
            }
            tx.oncomplete?.({});
          });
          return tx;
        },
      };
      queueMicrotask(() => {
        (req as { result: IdbDatabaseLike }).result = db;
        req.onupgradeneeded?.({});
        req.onsuccess?.({});
      });
      return req;
    },
  };
  return factory;
}

// ------------------------------------------------------------------ fake canvas (browser codec)

export function fakeCanvasEnv(source?: Image): CanvasEnv & { lastBlob?: Blob } {
  const env: CanvasEnv & { lastBlob?: Blob } = {
    async createImageBitmap(blob) {
      void blob;
      return { width: source?.width ?? 2, height: source?.height ?? 2, close: () => undefined };
    },
    OffscreenCanvas: class {
      private store: Uint8ClampedArray;
      constructor(private w: number, private h: number) {
        this.store = source && source.width === w && source.height === h ? new Uint8ClampedArray(source.data) : new Uint8ClampedArray(w * h * 4);
      }
      getContext() {
        const self = this;
        return {
          drawImage: () => undefined,
          getImageData: () => ({ data: new Uint8ClampedArray(self.store) }),
          createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: (d: { data: Uint8ClampedArray }) => void (self.store = new Uint8ClampedArray(d.data)),
        };
      }
      async convertToBlob() {
        const bytes = new Uint8Array(this.store);
        return { arrayBuffer: async () => bytes.buffer as ArrayBuffer };
      }
    } as unknown as NonNullable<CanvasEnv['OffscreenCanvas']>,
  };
  return env;
}
