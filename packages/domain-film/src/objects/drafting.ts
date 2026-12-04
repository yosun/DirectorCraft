/**
 * The intermediary picture of a "text to 3D" run: drawn, checked by a vision model, fixed if the person asks, and approved before any
 * 3D work starts. One session at a time, kept here (not in a panel) so closing the panel or the popover does not lose a picture that is
 * already paid for. View-side module: it may call the network (only from a person's button press) and never authors state; the object
 * is placed through the dispatcher when the 3D run finishes (`generation`).
 */
import type { ObjectChoice, ObjectKind, ObjectRoute, PictureCheck, PictureDraft } from '@directorcraft/shared';
import type { SurfaceDispatch } from '@directorcraft/surface';
import { generation, objectLibrary } from './library';

export type CheckState =
  | { readonly state: 'running' }
  | { readonly state: 'done'; readonly check: PictureCheck }
  | { readonly state: 'failed'; readonly reason: string }
  | { readonly state: 'off'; readonly reason: string };

export interface DraftVersion {
  readonly n: number;
  readonly draft: PictureDraft;
  /** Object URL for showing it (revoked when the session ends). */
  readonly url: string;
  /** "Drawn", or the instruction it was fixed with. */
  readonly how: string;
  readonly check: CheckState;
}

export interface DraftSession {
  readonly id: number;
  readonly route: ObjectRoute;
  readonly prompt: string;
  readonly place: { x: number; y: number } | null;
  readonly versions: readonly DraftVersion[];
  readonly selected: number;
  /** What is running now, in plain words, or null. */
  readonly busy: string | null;
  readonly error: string | null;
  readonly spentUsd: number;
}

let session: DraftSession | null = null;
let ac: AbortController | null = null;
let nextId = 1;
const listeners = new Set<() => void>();
const set = (patch: Partial<DraftSession> | null) => {
  session = patch === null ? null : session ? { ...session, ...patch } : null;
  listeners.forEach((l) => l());
};
const mapVersion = (n: number, f: (v: DraftVersion) => DraftVersion) => session && set({ versions: session.versions.map((v) => (v.n === n ? f(v) : v)) });
const toUrl = (d: PictureDraft) => URL.createObjectURL(new Blob([d.bytes as unknown as BlobPart], { type: d.type }));
const say = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Nothing was lost; try again.');

function checkerOff(): string | null {
  const svc = objectLibrary.service();
  const c = svc?.checker;
  if (!svc?.checkPicture || !c) return 'No picture checker is set up in this build. Look at the picture yourself before approving it.';
  const key = svc.keys.find((k) => k.id === c.key);
  if (key && !key.access().hasKey) return `Not checked: add a ${key.label} below to have ${c.modelLabel} check each picture.`;
  return null;
}

async function runCheck(n: number): Promise<void> {
  const svc = objectLibrary.service();
  const v = session?.versions.find((x) => x.n === n);
  if (!svc?.checkPicture || !v || !session) return;
  const off = checkerOff();
  if (off) return void mapVersion(n, (x) => ({ ...x, check: { state: 'off', reason: off } }));
  mapVersion(n, (x) => ({ ...x, check: { state: 'running' } }));
  const id = session.id;
  try {
    const check = await svc.checkPicture({ image: { bytes: v.draft.bytes, type: v.draft.type }, prompt: session.prompt, signal: ac?.signal });
    if (session?.id !== id) return;
    mapVersion(n, (x) => ({ ...x, check: { state: 'done', check } }));
    set({ spentUsd: (session?.spentUsd ?? 0) + check.costUsd });
  } catch (e) {
    if (session?.id === id) mapVersion(n, (x) => ({ ...x, check: { state: 'failed', reason: say(e) } }));
  }
}

function addVersion(draft: PictureDraft, how: string): number {
  const n = (session?.versions.at(-1)?.n ?? 0) + 1;
  set({ versions: [...(session?.versions ?? []), { n, draft, url: toUrl(draft), how, check: { state: 'running' } }], selected: n, spentUsd: (session?.spentUsd ?? 0) + draft.costUsd });
  return n;
}

async function work(words: string, f: (signal: AbortSignal) => Promise<void>): Promise<void> {
  if (!session || session.busy) return;
  ac = new AbortController();
  const id = session.id;
  set({ busy: words, error: null });
  try {
    await f(ac.signal);
  } catch (e) {
    if (session?.id === id) set({ error: ac?.signal.aborted ? 'Cancelled.' : say(e) });
  } finally {
    if (session?.id === id) set({ busy: null });
  }
}

export const drafting = {
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  session: (): DraftSession | null => session,
  checkerOff,

  /** Draw the first picture for a description. Replaces an earlier session (its pictures are let go). */
  start(o: { route: ObjectRoute; prompt: string; place: { x: number; y: number } | null }): void {
    drafting.discard();
    session = { id: nextId++, route: o.route, prompt: o.prompt.trim(), place: o.place, versions: [], selected: 0, busy: null, error: null, spentUsd: 0 };
    listeners.forEach((l) => l());
    void drafting.redraw();
  },

  /** Draw a new picture from the same description (kept as another version). */
  redraw(): Promise<void> {
    const svc = objectLibrary.service();
    return work('drawing the picture', async (signal) => {
      if (!svc?.drawPicture || !session) throw new Error('This build cannot draw pictures.');
      const d = await svc.drawPicture({ route: session.route, prompt: session.prompt, signal, onStatus: (w) => set({ busy: w }) });
      const n = addVersion(d, 'Drawn');
      void runCheck(n);
    });
  },

  /** Have the selected version redrawn by a fixer, from an instruction. */
  fix(fixer: string, instruction: string): Promise<void> {
    const svc = objectLibrary.service();
    return work('fixing the picture', async (signal) => {
      const v = session?.versions.find((x) => x.n === session?.selected);
      if (!svc?.fixPicture || !session || !v) throw new Error('This build cannot fix pictures.');
      const label = svc.fixers?.find((f) => f.id === fixer)?.label ?? fixer;
      const d = await svc.fixPicture({ image: { bytes: v.draft.bytes, type: v.draft.type }, prompt: session.prompt, instruction, fixer, signal, onStatus: (w) => set({ busy: w }) });
      const n = addVersion(d, `Fixed with ${label}${instruction.trim() ? `: ${instruction.trim().slice(0, 80)}` : ''}`);
      void runCheck(n);
    });
  },

  check: (n: number) => runCheck(n),
  select: (n: number) => session && set({ selected: n }),
  cancel: () => ac?.abort(),

  /** Approve the selected version: the 3D run starts from it, and this session ends. Returns the run id, or null. */
  approve(o: { choice?: ObjectChoice['id'] | undefined; prefer?: ObjectKind | undefined; dispatch: SurfaceDispatch }): number | null {
    const v = session?.versions.find((x) => x.n === session?.selected);
    if (!session || !v || session.busy) return null;
    const id = generation.start({ route: session.route, prompt: session.prompt, image: { bytes: v.draft.bytes, type: v.draft.type }, choice: o.choice, place: session.place, prefer: o.prefer ?? 'splat', dispatch: o.dispatch });
    drafting.discard();
    return id;
  },

  discard(): void {
    ac?.abort();
    for (const v of session?.versions ?? []) URL.revokeObjectURL(v.url);
    set(null);
  },
};
