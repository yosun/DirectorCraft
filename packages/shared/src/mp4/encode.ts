import { Mp4Muxer } from './muxer';

/**
 * Renders a movie one frame at a time through the browser's WebCodecs `VideoEncoder` (H.264) and writes it as an MP4 with
 * `Mp4Muxer`. Frames are pulled in order and awaited, so the result does not depend on real time or on how fast the machine is.
 * Browser only: nothing here runs at import, and nothing leaves the page (no server, no CDN).
 */

/** H.264 profiles to try, best first: High L4.0, Main L4.0, Baseline L4.2 (all cover 1920x1080 at 30 fps). */
const CODECS = ['avc1.640028', 'avc1.4d0028', 'avc1.42002a'] as const;

const MBPS_PER_MEGAPIXEL_AT_30 = 3.2;
const bitrateFor = (width: number, height: number, fps: number) => Math.round(((width * height) / 1_000_000) * MBPS_PER_MEGAPIXEL_AT_30 * (fps / 30) * 1_000_000);

export interface EncodeMp4Options {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  /** Number of frames to render. Frame `i` is shown at `i / fps` seconds. */
  readonly frames: number;
  /** Draws frame `index` (at `seconds`) and returns something a `VideoFrame` can be made from, e.g. a canvas. Called in order, awaited. */
  readonly renderFrame: (index: number, seconds: number) => CanvasImageSource | Promise<CanvasImageSource>;
  readonly onProgress?: (done: number, total: number) => void;
  readonly signal?: AbortSignal;
  /** Bits per second. Defaults to a size suited to the picture. */
  readonly bitrate?: number;
}

async function pickCodec(width: number, height: number, fps: number, bitrate: number): Promise<string | null> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return null;
  for (const codec of CODECS) {
    try {
      const r = await VideoEncoder.isConfigSupported({ codec, width, height, bitrate, framerate: fps, avc: { format: 'avc' } });
      if (r.supported) return codec;
    } catch {
      /* try the next profile */
    }
  }
  return null;
}

/** True when this browser can encode H.264 video at this size. */
export async function isMp4EncodingSupported(width: number, height: number, fps: number): Promise<boolean> {
  return (await pickCodec(width, height, fps, bitrateFor(width, height, fps))) !== null;
}

const abortError = () => new DOMException('The export was cancelled.', 'AbortError');

/** Encodes the frames and returns the MP4 file. Rejects with an `AbortError` when the signal fires, and with a plain Error when unsupported. */
export async function encodeMp4(opts: EncodeMp4Options): Promise<Blob> {
  const { width, height, fps, frames, renderFrame, onProgress, signal } = opts;
  if (!(frames >= 1) || !(fps > 0)) throw new RangeError('encodeMp4: need at least one frame and a positive frame rate');
  const bitrate = opts.bitrate ?? bitrateFor(width, height, fps);
  const codec = await pickCodec(width, height, fps, bitrate);
  if (!codec) throw new Error('This browser cannot encode MP4 video. Try a current Chrome, Edge or Safari.');

  let failure: Error | null = null;
  let avcC: Uint8Array | null = null;
  const pending: { data: Uint8Array; timestamp: number; key: boolean; duration: number }[] = [];
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const d = meta?.decoderConfig?.description;
      if (d && !avcC) avcC = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice() : new Uint8Array(d as ArrayBufferLike).slice();
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      pending.push({ data, timestamp: chunk.timestamp, key: chunk.type === 'key', duration: chunk.duration ?? Math.round(1_000_000 / fps) });
    },
    error: (e) => {
      failure = e instanceof Error ? e : new Error(String(e));
    },
  });
  try {
    encoder.configure({ codec, width, height, bitrate, framerate: fps, avc: { format: 'avc' }, latencyMode: 'quality' });
    const frameUs = 1_000_000 / fps;
    for (let i = 0; i < frames; i++) {
      if (signal?.aborted) throw abortError();
      if (failure) throw failure;
      const source = await renderFrame(i, i / fps);
      const frame = new VideoFrame(source, { timestamp: Math.round(i * frameUs), duration: Math.round(frameUs) });
      try {
        encoder.encode(frame, { keyFrame: i % Math.max(1, Math.round(fps)) === 0 });
      } finally {
        frame.close();
      }
      // Keep the encoder's queue short so memory stays flat, and let the page breathe so the progress bar can paint.
      while (encoder.encodeQueueSize > 3) await new Promise((r) => setTimeout(r, 0));
      onProgress?.(i + 1, frames);
      if (i % 4 === 3) await new Promise((r) => setTimeout(r, 0));
    }
    await encoder.flush();
    if (failure) throw failure;
    if (signal?.aborted) throw abortError();
    if (!avcC || pending.length === 0) throw new Error('The encoder produced no video.');
    const muxer = new Mp4Muxer({ width, height, avcC });
    for (const s of pending) muxer.addSample(s.data, s.timestamp, s.key, s.duration);
    const bytes = muxer.finalize();
    return new Blob([bytes as BlobPart], { type: 'video/mp4' });
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
}
