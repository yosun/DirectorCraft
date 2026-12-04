import { describe, expect, it } from 'vitest';
import { Mp4Muxer } from './muxer';

// A tiny but valid AVCDecoderConfigurationRecord (one SPS, one PPS).
const AVCC = Uint8Array.from([1, 100, 0, 40, 0xff, 0xe1, 0, 4, 0x67, 0x64, 0x00, 0x28, 1, 0, 2, 0x68, 0xee]);

interface Box {
  type: string;
  start: number;
  size: number;
  payload: number;
}
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const type = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at, at + 4));

/** The child boxes found between `from` and `to`. */
function boxes(b: Uint8Array, from: number, to: number): Box[] {
  const out: Box[] = [];
  let at = from;
  while (at + 8 <= to) {
    const size = view(b).getUint32(at);
    expect(size).toBeGreaterThanOrEqual(8);
    out.push({ type: type(b, at + 4), start: at, size, payload: at + 8 });
    at += size;
  }
  expect(at).toBe(to);
  return out;
}
const child = (b: Uint8Array, parent: Box, t: string): Box => {
  const c = boxes(b, parent.payload, parent.start + parent.size).find((x) => x.type === t);
  if (!c) throw new Error(`no ${t} box in ${parent.type}`);
  return c;
};
// Leaf "full box" payload helper: skips the 4 version/flags bytes.
const u32s = (b: Uint8Array, box: Box, skip = 4): number[] => {
  const v = view(b);
  const out: number[] = [];
  for (let at = box.payload + skip; at + 4 <= box.start + box.size; at += 4) out.push(v.getUint32(at));
  return out;
};

function sample(n: number, size: number): Uint8Array {
  return Uint8Array.from({ length: size }, (_, i) => (n * 31 + i) & 255);
}
function build(count: number, keyEvery: number, frameUs = 33_333) {
  const mux = new Mp4Muxer({ width: 1920, height: 1080, avcC: AVCC });
  const samples: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    const s = sample(i, 10 + i);
    samples.push(s);
    mux.addSample(s, 5_000_000 + Math.round(i * frameUs), i % keyEvery === 0, frameUs);
  }
  return { file: mux.finalize(), samples };
}

describe('Mp4Muxer', () => {
  it('writes ftyp, moov, mdat in that order (fast start) with consistent sizes', () => {
    const { file } = build(5, 3);
    const top = boxes(file, 0, file.length);
    expect(top.map((b) => b.type)).toEqual(['ftyp', 'moov', 'mdat']);
    expect(type(file, 8)).toBe('isom');
  });

  it('points the chunk offset at the sample bytes and records every sample size', () => {
    const { file, samples } = build(7, 4);
    const [, moov, mdat] = boxes(file, 0, file.length) as [Box, Box, Box];
    const stbl = child(file, child(file, child(file, child(file, moov, 'trak'), 'mdia'), 'minf'), 'stbl');
    const stsz = u32s(file, child(file, stbl, 'stsz'));
    expect(stsz.slice(0, 2)).toEqual([0, 7]);
    expect(stsz.slice(2)).toEqual(samples.map((s) => s.length));
    const [entries, offset] = u32s(file, child(file, stbl, 'stco')) as [number, number];
    expect(entries).toBe(1);
    expect(offset).toBe(mdat.payload);
    let at = offset;
    for (const s of samples) {
      expect(Array.from(file.subarray(at, at + s.length))).toEqual(Array.from(s));
      at += s.length;
    }
    expect(at).toBe(mdat.start + mdat.size);
    expect(u32s(file, child(file, stbl, 'stsc'))).toEqual([1, 1, 7, 1]);
  });

  it('lists the key frames and the sample timing (30 fps ticks, first frame at 0 whatever the encoder started at)', () => {
    const { file } = build(7, 3, 33_333.333);
    const [, moov] = boxes(file, 0, file.length) as [Box, Box, Box];
    const mdia = child(file, child(file, moov, 'trak'), 'mdia');
    const stbl = child(file, child(file, mdia, 'minf'), 'stbl');
    expect(u32s(file, child(file, stbl, 'stss'))).toEqual([3, 1, 4, 7]);
    const stts = u32s(file, child(file, stbl, 'stts'));
    expect(stts).toEqual([1, 7, 3000]); // 1 run: 7 samples of 3000 ticks (90 kHz)
    const mdhd = u32s(file, child(file, mdia, 'mdhd'));
    expect(mdhd[2]).toBe(90_000);
    expect(mdhd[3]).toBe(21_000);
  });

  it('carries the picture size, the avcC record and the movie duration', () => {
    const { file } = build(30, 1);
    const [, moov] = boxes(file, 0, file.length) as [Box, Box, Box];
    const trak = child(file, moov, 'trak');
    const tkhd = child(file, trak, 'tkhd');
    const tk = u32s(file, tkhd);
    expect(tk[tk.length - 2]! >>> 16).toBe(1920);
    expect(tk[tk.length - 1]! >>> 16).toBe(1080);
    const mvhd = u32s(file, child(file, moov, 'mvhd'));
    expect(mvhd[2]).toBe(1000);
    expect(mvhd[3]).toBe(1000); // 30 frames at 30 fps = 1 s
    const stbl = child(file, child(file, child(file, trak, 'mdia'), 'minf'), 'stbl');
    const stsd = child(file, stbl, 'stsd');
    const avc1 = boxes(file, stsd.payload + 8, stsd.start + stsd.size)[0]!;
    expect(avc1.type).toBe('avc1');
    const avcC = boxes(file, avc1.payload + 78, avc1.start + avc1.size)[0]!;
    expect(avcC.type).toBe('avcC');
    expect(Array.from(file.subarray(avcC.payload, avcC.start + avcC.size))).toEqual(Array.from(AVCC));
    // all frames are key frames: no sync-sample table is needed
    expect(boxes(file, stbl.payload, stbl.start + stbl.size).some((b) => b.type === 'stss')).toBe(false);
  });

  it('refuses out-of-order frames, a first frame that is not a key frame, a bad avcC, and a second finalize', () => {
    const mux = new Mp4Muxer({ width: 16, height: 16, avcC: AVCC });
    expect(() => mux.addSample(sample(0, 4), 0, false)).toThrow(/key frame/);
    mux.addSample(sample(0, 4), 0, true);
    expect(() => mux.addSample(sample(1, 4), 0, false)).toThrow(/increasing/);
    expect(() => mux.addSample(new Uint8Array(0), 1000, false)).toThrow(/empty/);
    mux.addSample(sample(1, 4), 33_333, false, 33_333);
    mux.finalize();
    expect(() => mux.finalize()).toThrow(/already/);
    expect(() => mux.addSample(sample(2, 4), 66_666, false)).toThrow(/already/);
    expect(() => new Mp4Muxer({ width: 16, height: 16, avcC: Uint8Array.from([2, 0, 0, 0, 0, 0, 0]) })).toThrow(/avcC/);
    expect(() => new Mp4Muxer({ width: 0, height: 16, avcC: AVCC })).toThrow(/width/);
    expect(() => new Mp4Muxer({ width: 16, height: 16, avcC: AVCC }).finalize()).toThrow(/no samples/);
  });
});
