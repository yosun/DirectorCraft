import { encodeMp4, isMp4EncodingSupported } from '@directorcraft/shared';
import { directorCapture, directorView } from '../player';

/** The director camera's picture: 1080p, 16:9. Stills and movies share it. */
export const EXPORT_W = 1920;
export const EXPORT_H = 1080;
export const MOVIE_FPS = 30;

export const movieSupported = (): Promise<boolean> => isMp4EncodingSupported(EXPORT_W, EXPORT_H, MOVIE_FPS);

/**
 * Renders the whole shot from the director camera, one frame at a time at a fixed 30 fps (poses are a pure function of shot
 * time, so the file is the same on any machine), and downloads it as an MP4. View only: it authors nothing, and the camera,
 * playhead and play state are put back afterwards.
 */
export async function exportDirectorMovie(durationSeconds: number, onProgress: (done: number, total: number) => void, signal: AbortSignal): Promise<void> {
  const session = directorCapture.session;
  if (!session) throw new Error('The director camera is still loading.');
  const end = session.begin();
  try {
    const frames = Math.round(durationSeconds * MOVIE_FPS) + 1; // frame 0 at 0 s through the last frame at the shot's end
    const blob = await encodeMp4({
      width: EXPORT_W,
      height: EXPORT_H,
      fps: MOVIE_FPS,
      frames,
      renderFrame: (_i, seconds) => session.frame(Math.min(seconds, durationSeconds)),
      onProgress,
      signal,
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `director-shot-${String(Math.round(durationSeconds * 10) / 10)}s.mp4`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } finally {
    end();
  }
}

// ---------------------------------------------------------------- the one export, shared by every button

const UNSUPPORTED = 'This browser cannot encode MP4 video, so the movie export is off. Saving a still image still works. Try a current Chrome, Edge or Safari.';

export interface MovieState {
  readonly running: boolean;
  readonly done: number;
  readonly total: number;
  readonly note: string;
  readonly supported: boolean | null;
  /** Why the export cannot start right now (an on-screen reason), when it cannot. */
  readonly disabledReason?: string;
}
const derive = (s: Omit<MovieState, 'disabledReason'>): MovieState => (s.supported === false ? { ...s, disabledReason: UNSUPPORTED } : s);
let state: MovieState = derive({ running: false, done: 0, total: 1, note: '', supported: null });
const listeners = new Set<() => void>();
const set = (patch: Partial<Omit<MovieState, 'disabledReason'>>) => {
  const { disabledReason: _drop, ...rest } = state;
  state = derive({ ...rest, ...patch });
  listeners.forEach((l) => l());
};
let abort: AbortController | null = null;
let probing = false;
let noteTimer: ReturnType<typeof setTimeout> | undefined;
const say = (note: string) => {
  clearTimeout(noteTimer);
  set({ note });
  if (note) noteTimer = setTimeout(() => set({ note: '' }), 6000);
};

/** Waits for the director camera's canvas, showing the inset first if it was hidden. */
async function directorReady(signal: AbortSignal): Promise<void> {
  if (!directorView.get().visible) directorView.setVisible(true);
  const until = Date.now() + 20_000;
  while (!directorCapture.session) {
    if (signal.aborted) throw new DOMException('The export was cancelled.', 'AbortError');
    if (Date.now() > until) throw new Error('The director camera did not start. Open the Camera panel and show it, then try again.');
    await new Promise((r) => setTimeout(r, 100));
  }
}

/**
 * Movie export as one shared piece of view state, so the director camera's inset, its full-screen view and the timeline
 * all show the same button and the same progress. It authors nothing.
 */
export const movieExporter = {
  label: 'Export movie',
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    if (state.supported === null && !probing) {
      probing = true;
      void movieSupported()
        .then((ok) => set({ supported: ok }))
        .catch(() => set({ supported: false }))
        .finally(() => (probing = false));
    }
    return () => {
      listeners.delete(listener);
    };
  },
  state: (): MovieState => state,
  start(): void {
    if (state.running) return;
    if (state.supported === false) return;
    const duration = directorCapture.duration?.();
    if (!duration) return say('Open the film stage first.');
    const ctl = new AbortController();
    abort = ctl;
    clearTimeout(noteTimer);
    set({ running: true, done: 0, total: 1, note: '' });
    directorReady(ctl.signal)
      .then(() => exportDirectorMovie(duration, (done, total) => set({ done, total }), ctl.signal))
      .then(() => say('Movie saved.'))
      .catch((e: unknown) => say(e instanceof DOMException && e.name === 'AbortError' ? 'Export cancelled.' : `The movie could not be made. ${e instanceof Error ? e.message : ''}`.trim()))
      .finally(() => {
        abort = null;
        set({ running: false });
      });
  },
  cancel(): void {
    abort?.abort();
  },
};
