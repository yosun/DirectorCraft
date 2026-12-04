/**
 * Character Caster pictures (view state, never journaled): the approved design of each performer, the candidate waiting for approval,
 * and the last first frame. Approved designs and the last frame are kept in the host's image store, so a reload keeps them; candidates
 * live in this tab only. Generated pictures are external results, so they are not authored state and replay never redraws them.
 */
import type { ImageStore } from '@directorcraft/shared';

export type DesignSource = 'generated' | 'uploaded';
export interface Picture {
  readonly bytes: Uint8Array;
  readonly url: string;
  /** Fingerprint of the look the picture was made for (cast.ts lookFingerprint). */
  readonly fingerprint: string;
  readonly name: string;
  readonly source: DesignSource;
  /** Words shown with the picture: "AI generated (fal.ai), GPT Image 2.6 Flare" or "Uploaded by you". */
  readonly label: string;
  readonly costUsd: number;
  readonly createdAt: number;
}
export interface FramePicture {
  readonly bytes: Uint8Array;
  readonly url: string;
  readonly label: string;
  readonly costUsd: number;
  readonly time: number;
  /** "1 Ada, 2 Bo" as sent. */
  readonly cast: string;
  readonly createdAt: number;
}

export interface CasterPictures {
  readonly designs: Readonly<Record<string, Picture>>;
  readonly candidates: Readonly<Record<string, Picture>>;
  readonly frame: FramePicture | null;
  readonly loaded: boolean;
}

const DESIGN = 'design:';
const FRAME_KEY = 'frame:last';

export function sniffType(b: Uint8Array): string {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57) return 'image/webp';
  return 'application/octet-stream';
}
export const isPicture = (b: Uint8Array): boolean => sniffType(b).startsWith('image/');
const urlOf = (b: Uint8Array): string => URL.createObjectURL(new Blob([b as BlobPart], { type: sniffType(b) }));

export function dataUrlToBytes(url: string): Uint8Array {
  const i = url.indexOf(',');
  const bin = atob(url.slice(i + 1));
  const out = new Uint8Array(bin.length);
  for (let k = 0; k < bin.length; k++) out[k] = bin.charCodeAt(k);
  return out;
}

export interface PictureBook {
  get(): CasterPictures;
  subscribe(fn: () => void): () => void;
  load(): Promise<void>;
  propose(id: string, p: Omit<Picture, 'url'>): void;
  discard(id: string): void;
  /** Make the candidate (or the given picture) the performer's design and keep it. */
  approve(id: string, p?: Omit<Picture, 'url'>): Promise<void>;
  forget(id: string): Promise<void>;
  setFrame(f: Omit<FramePicture, 'url'>): Promise<void>;
}

/** One book per image store. */
export function createPictureBook(store: ImageStore): PictureBook {
  let state: CasterPictures = { designs: {}, candidates: {}, frame: null, loaded: false };
  const listeners = new Set<() => void>();
  const set = (next: CasterPictures) => {
    state = next;
    listeners.forEach((l) => l());
  };
  const drop = (p: { url: string } | undefined | null) => p && URL.revokeObjectURL(p.url);
  let loading: Promise<void> | null = null;
  const withUrl = <T extends { bytes: Uint8Array }>(p: T): T & { url: string } => ({ ...p, url: urlOf(p.bytes) });

  return {
    get: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    load() {
      loading ??= (async () => {
        const designs: Record<string, Picture> = {};
        let frame: FramePicture | null = null;
        try {
          for (const k of await store.keys()) {
            const e = await store.get(k);
            if (!e || !isPicture(e.bytes)) continue;
            const m = e.meta as Record<string, unknown>;
            if (k.startsWith(DESIGN)) {
              designs[k.slice(DESIGN.length)] = withUrl({
                bytes: e.bytes,
                fingerprint: String(m['fingerprint'] ?? ''),
                name: String(m['name'] ?? ''),
                source: m['source'] === 'uploaded' ? 'uploaded' : 'generated',
                label: String(m['label'] ?? ''),
                costUsd: Number(m['costUsd'] ?? 0),
                createdAt: Number(m['createdAt'] ?? 0),
              });
            } else if (k === FRAME_KEY) {
              frame = withUrl({ bytes: e.bytes, label: String(m['label'] ?? ''), costUsd: Number(m['costUsd'] ?? 0), time: Number(m['time'] ?? 0), cast: String(m['cast'] ?? ''), createdAt: Number(m['createdAt'] ?? 0) });
            }
          }
        } catch {
          /* an unreadable store starts empty; saving later reports its own problem */
        }
        set({ ...state, designs: { ...designs, ...state.designs }, frame: state.frame ?? frame, loaded: true });
      })();
      return loading;
    },
    propose(id, p) {
      drop(state.candidates[id]);
      set({ ...state, candidates: { ...state.candidates, [id]: withUrl(p) } });
    },
    discard(id) {
      drop(state.candidates[id]);
      const { [id]: _gone, ...candidates } = state.candidates;
      set({ ...state, candidates });
    },
    async approve(id, given) {
      const cand = given ? withUrl(given) : state.candidates[id];
      if (!cand) return;
      await store.put(`${DESIGN}${id}`, { bytes: cand.bytes, meta: { fingerprint: cand.fingerprint, name: cand.name, source: cand.source, label: cand.label, costUsd: cand.costUsd, createdAt: cand.createdAt } });
      if (state.designs[id] && state.designs[id] !== cand) drop(state.designs[id]);
      const { [id]: _was, ...candidates } = state.candidates;
      set({ ...state, designs: { ...state.designs, [id]: cand }, candidates });
    },
    async forget(id) {
      await store.delete(`${DESIGN}${id}`);
      drop(state.designs[id]);
      const { [id]: _gone, ...designs } = state.designs;
      set({ ...state, designs });
    },
    async setFrame(f) {
      const next = withUrl(f);
      await store.put(FRAME_KEY, { bytes: f.bytes, meta: { label: f.label, costUsd: f.costUsd, time: f.time, cast: f.cast, createdAt: f.createdAt } });
      drop(state.frame);
      set({ ...state, frame: next });
    },
  };
}
