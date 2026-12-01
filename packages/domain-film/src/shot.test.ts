import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { centroid, initialFilmState, insertCue, planMove, positionAt, validatePlace, validateRetime, MARKS, type Cue } from './shot';

const arbCues = fc
  .array(fc.record({ dt: fc.integer({ min: 1, max: 40 }), x: fc.integer({ min: -50, max: 50 }), y: fc.integer({ min: -50, max: 50 }) }), { minLength: 1, maxLength: 6 })
  .map((rows) => {
    let t = 0;
    return rows.map((r, i): Cue => ({ id: `c${i}`, time: (t += i === 0 ? 0 : r.dt / 10), x: r.x, y: r.y }));
  });

describe('interpolation (T-098)', () => {
  it('hits every cue exactly and clamps outside the range', () => {
    fc.assert(
      fc.property(arbCues, (cues) => {
        for (const c of cues) expect(positionAt(cues, c.time)).toEqual({ x: c.x, y: c.y });
        const first = cues[0]!;
        const last = cues[cues.length - 1]!;
        expect(positionAt(cues, -5)).toEqual({ x: first.x, y: first.y });
        expect(positionAt(cues, last.time + 5)).toEqual({ x: last.x, y: last.y });
      }),
    );
  });
  it('is linear between adjacent cues', () => {
    fc.assert(
      fc.property(arbCues, fc.double({ min: 0, max: 1, noNaN: true }), (cues, k) => {
        fc.pre(cues.length > 1);
        const a = cues[0]!;
        const b = cues[1]!;
        const p = positionAt(cues, a.time + (b.time - a.time) * k);
        expect(p.x).toBeCloseTo(a.x + (b.x - a.x) * k, 6);
        expect(p.y).toBeCloseTo(a.y + (b.y - a.y) * k, 6);
      }),
    );
  });
});

describe('retime bounds (R-b)', () => {
  const mkState = () => {
    const s = initialFilmState();
    const cues: Cue[] = [
      { id: 'a', time: 0, x: 0, y: 0 },
      { id: 'b', time: 2, x: 1, y: 1 },
      { id: 'c', time: 4, x: 2, y: 2 },
    ];
    return { ...s, cues: { ...s.cues, 'perf-1': cues } };
  };
  it('accepts exactly the open interval between neighbours and rejects everything else', () => {
    const s = mkState();
    fc.assert(
      fc.property(fc.double({ min: -2, max: 6, noNaN: true }), (t) => {
        const reason = validateRetime(s, s.shotId, 'perf-1', 'b', t);
        expect(reason === null).toBe(t > 0 && t < 4 && t !== 2); // t === 2 is the cue's own time: a no-op (D4)
      }),
    );
  });
  it('rejects the pinned start cue, unknown cue, wrong shot, and onto an existing cue time', () => {
    const s = mkState();
    expect(validateRetime(s, s.shotId, 'perf-1', 'a', 1)).toMatch(/pinned/);
    expect(validateRetime(s, s.shotId, 'perf-1', 'zz', 1)).toMatch(/no cue/);
    expect(validateRetime(s, 'other', 'perf-1', 'b', 1)).toMatch(/Unknown shot/);
    expect(validateRetime(s, s.shotId, 'perf-1', 'b', 4)).toMatch(/already has a cue/);
    expect(validateRetime(s, s.shotId, 'perf-1', 'c', 2)).toMatch(/already has a cue/);
    expect(validateRetime(s, s.shotId, 'perf-1', 'c', 5)).toMatch(/outside/);
    expect(validateRetime(s, s.shotId, 'perf-1', 'c', 3)).toBeNull();
    // D4: retiming a cue to its own time is a rejected no-op, for a middle cue and the 4 s end cue
    expect(validateRetime(s, s.shotId, 'perf-1', 'b', 2)).toMatch(/nothing to change/);
    expect(validateRetime(s, s.shotId, 'perf-1', 'c', 4)).toMatch(/nothing to change/);
  });
  it('validatePlace rejects time on an existing cue, at 0 and past the shot', () => {
    const s = mkState();
    expect(validatePlace(s, 'perf-1', 2)).toMatch(/already has a cue/);
    expect(validatePlace(s, 'perf-1', 0)).toMatch(/outside/);
    expect(validatePlace(s, 'perf-1', 4.5)).toMatch(/outside/);
    expect(validatePlace(s, 'perf-1', undefined)).toMatch(/shot time/);
    expect(validatePlace(s, 'perf-1', 2.5)).toBeNull();
  });
});

describe('formation offset (R-c, T-093)', () => {
  it('each performer ends at B + (start - centroid) and the cues are {0:start, d:end}', () => {
    fc.assert(
      fc.property(fc.double({ min: 0.5, max: 4, noNaN: true }), (d) => {
        const s = initialFilmState();
        const ids = ['perf-1', 'perf-2', 'perf-3'];
        const plan = planMove(s, ids, 'B', d, undefined, (p, w) => `${p}:${w}`);
        const starts = ids.map((id) => positionAt(s.cues[id]!, 0));
        const c = centroid(starts);
        expect(plan.anchor).toEqual(c);
        ids.forEach((id, i) => {
          const cues = plan.cues[id]!;
          expect(cues.map((q) => q.time)).toEqual([0, d]);
          expect(cues[1]!.x).toBeCloseTo(MARKS.B.x + starts[i]!.x - c.x, 5);
          expect(cues[1]!.y).toBeCloseTo(MARKS.B.y + starts[i]!.y - c.y, 5);
        });
        // centroid of the end formation is B: the formation is preserved
        const end = centroid(ids.map((id) => ({ x: plan.cues[id]![1]!.x, y: plan.cues[id]![1]!.y })));
        expect(end.x).toBeCloseTo(MARKS.B.x, 5);
        expect(end.y).toBeCloseTo(MARKS.B.y, 5);
      }),
    );
  });
  it('insertCue keeps cues sorted and keeps the endpoint', () => {
    const base: Cue[] = [
      { id: 'a', time: 0, x: 0, y: 0 },
      { id: 'e', time: 4, x: 8, y: 0 },
    ];
    const out = insertCue(base, { id: 'm', time: 2, x: 5, y: 5 });
    expect(out.map((c) => c.id)).toEqual(['a', 'm', 'e']);
    expect(positionAt(out, 1)).toEqual({ x: 2.5, y: 2.5 });
    expect(positionAt(out, 3)).toEqual({ x: 6.5, y: 2.5 });
  });
});
