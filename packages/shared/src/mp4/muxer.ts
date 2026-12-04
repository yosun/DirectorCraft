/**
 * A minimal MP4 writer for one H.264 video track. It takes the length-prefixed ("avc" format) samples that a WebCodecs
 * `VideoEncoder` produces, plus the `avcC` decoder configuration record, and returns a fast-start file (`ftyp`, `moov`, `mdat`)
 * that plays in browsers, QuickTime and common players. Pure bytes: no DOM, no timers, no dependencies.
 *
 * Limits, by design: one video track, no audio, no B-frame reordering (decode order must equal presentation order, which is what
 * the browsers' H.264 encoders produce), file under 4 GB.
 */

export interface Mp4VideoTrack {
  readonly width: number;
  readonly height: number;
  /** The AVCDecoderConfigurationRecord (`avcC` payload), e.g. `metadata.decoderConfig.description` from a VideoEncoder. */
  readonly avcC: Uint8Array;
}

const TIMESCALE = 90_000;
const MOVIE_TIMESCALE = 1000;

const enc = new TextEncoder();
const fourcc = (s: string) => enc.encode(s);

function concat(parts: readonly Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
const u8 = (...n: number[]) => Uint8Array.from(n);
const u16 = (n: number) => u8((n >>> 8) & 255, n & 255);
const u32 = (n: number) => u8((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
const zeros = (n: number) => new Uint8Array(n);

/** A box: 32-bit size, four-character type, payload. */
function box(type: string, ...payload: Uint8Array[]): Uint8Array {
  const body = concat(payload);
  return concat([u32(body.length + 8), fourcc(type), body]);
}
/** A "full box": a box whose payload starts with a version byte and 24 bits of flags. */
function fullBox(type: string, version: number, flags: number, ...payload: Uint8Array[]): Uint8Array {
  return box(type, u8(version, (flags >>> 16) & 255, (flags >>> 8) & 255, flags & 255), ...payload);
}

const MATRIX = concat([u32(0x00010000), u32(0), u32(0), u32(0), u32(0x00010000), u32(0), u32(0), u32(0), u32(0x40000000)]);

interface Sample {
  readonly data: Uint8Array;
  /** Decode time in media ticks, from the first sample. */
  readonly tick: number;
  readonly key: boolean;
  readonly durationTicks: number;
}

export class Mp4Muxer {
  readonly #track: Mp4VideoTrack;
  readonly #samples: Sample[] = [];
  #firstUs: number | null = null;
  #lastTick = -1;
  #finalized = false;

  constructor(track: Mp4VideoTrack) {
    if (!Number.isInteger(track.width) || !Number.isInteger(track.height) || track.width < 1 || track.height < 1 || track.width > 65535 || track.height > 65535)
      throw new RangeError('Mp4Muxer: width and height must be whole numbers from 1 to 65535');
    if (track.avcC.length < 7 || track.avcC[0] !== 1) throw new RangeError('Mp4Muxer: avcC must be an AVCDecoderConfigurationRecord (version 1)');
    this.#track = track;
  }

  /** Samples added so far. */
  get sampleCount(): number {
    return this.#samples.length;
  }

  /**
   * Adds the next encoded frame. Timestamps are in microseconds and must increase. `durationUs` is only used for the last sample;
   * earlier samples last until the next one starts.
   */
  addSample(data: Uint8Array, timestampUs: number, isKey: boolean, durationUs = 0): void {
    if (this.#finalized) throw new Error('Mp4Muxer: already finalized');
    if (data.length === 0) throw new RangeError('Mp4Muxer: empty sample');
    // Validate before changing anything, so a refused sample leaves the muxer exactly as it was.
    const firstUs = this.#firstUs ?? timestampUs;
    const tick = Math.round(((timestampUs - firstUs) * TIMESCALE) / 1_000_000);
    if (tick <= this.#lastTick) throw new RangeError('Mp4Muxer: frames must arrive in increasing time order (no B-frame reordering)');
    if (this.#samples.length === 0 && !isKey) throw new RangeError('Mp4Muxer: the first sample must be a key frame');
    this.#firstUs = firstUs;
    this.#lastTick = tick;
    this.#samples.push({ data, tick, key: isKey, durationTicks: Math.max(1, Math.round((durationUs * TIMESCALE) / 1_000_000)) });
  }

  /** The finished file. Call once, after the last sample. */
  finalize(): Uint8Array {
    if (this.#finalized) throw new Error('Mp4Muxer: already finalized');
    if (this.#samples.length === 0) throw new Error('Mp4Muxer: no samples to write');
    this.#finalized = true;
    const samples = this.#samples;
    const mdatPayload = samples.reduce((n, s) => n + s.data.length, 0);
    if (mdatPayload + 8 > 0xffff_fff0) throw new RangeError('Mp4Muxer: file would exceed 4 GB');

    const ftyp = box('ftyp', fourcc('isom'), u32(512), fourcc('isom'), fourcc('iso2'), fourcc('avc1'), fourcc('mp41'));
    // The chunk offset depends on the moov size, which does not depend on the offset's value: build once with 0, then again.
    const moovLength = this.#moov(0).length;
    const mdatStart = ftyp.length + moovLength + 8;
    const moov = this.#moov(mdatStart);
    const mdat = concat([u32(mdatPayload + 8), fourcc('mdat'), ...samples.map((s) => s.data)]);
    return concat([ftyp, moov, mdat]);
  }

  #durations(): number[] {
    const s = this.#samples;
    return s.map((cur, i) => (i + 1 < s.length ? (s[i + 1] as Sample).tick - cur.tick : cur.durationTicks));
  }

  #moov(dataOffset: number): Uint8Array {
    const { width, height, avcC } = this.#track;
    const samples = this.#samples;
    const durations = this.#durations();
    const totalTicks = durations.reduce((a, b) => a + b, 0);
    const movieDuration = Math.round((totalTicks * MOVIE_TIMESCALE) / TIMESCALE);

    const mvhd = fullBox('mvhd', 0, 0, u32(0), u32(0), u32(MOVIE_TIMESCALE), u32(movieDuration), u32(0x00010000), u16(0x0100), zeros(2), zeros(8), MATRIX, zeros(24), u32(2));
    const tkhd = fullBox('tkhd', 0, 3, u32(0), u32(0), u32(1), zeros(4), u32(movieDuration), zeros(8), u16(0), u16(0), u16(0), zeros(2), MATRIX, u32(width << 16), u32(height << 16));
    const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(TIMESCALE), u32(totalTicks), u16(0x55c4), u16(0));
    const hdlr = fullBox('hdlr', 0, 0, zeros(4), fourcc('vide'), zeros(12), enc.encode('VideoHandler\0'));
    const vmhd = fullBox('vmhd', 0, 1, u16(0), zeros(6));
    const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));

    const avc1 = box(
      'avc1',
      zeros(6), u16(1), zeros(16), u16(width), u16(height), u32(0x00480000), u32(0x00480000), zeros(4), u16(1),
      zeros(32), u16(0x0018), u16(0xffff),
      box('avcC', avcC),
    );
    const stsd = fullBox('stsd', 0, 0, u32(1), avc1);

    // Decode-time-to-sample table, run-length encoded.
    const runs: [number, number][] = [];
    for (const d of durations) {
      const last = runs[runs.length - 1];
      if (last && last[1] === d) last[0]++;
      else runs.push([1, d]);
    }
    const stts = fullBox('stts', 0, 0, u32(runs.length), ...runs.map(([n, d]) => concat([u32(n), u32(d)])));
    const sync = samples.flatMap((s, i) => (s.key ? [i + 1] : []));
    const stss = sync.length === samples.length ? null : fullBox('stss', 0, 0, u32(sync.length), ...sync.map(u32));
    const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(samples.length), u32(1));
    const stsz = fullBox('stsz', 0, 0, u32(0), u32(samples.length), ...samples.map((s) => u32(s.data.length)));
    const stco = fullBox('stco', 0, 0, u32(1), u32(dataOffset));
    const stbl = box('stbl', stsd, stts, ...(stss ? [stss] : []), stsc, stsz, stco);

    const minf = box('minf', vmhd, dinf, stbl);
    const mdia = box('mdia', mdhd, hdlr, minf);
    return box('moov', mvhd, box('trak', tkhd, mdia));
  }
}
