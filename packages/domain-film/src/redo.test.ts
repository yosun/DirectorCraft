import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type Core, type CommandInput } from '@directorcraft/core';
import { createHistoryDriver } from '@directorcraft/surface';
import { filmBase, filmState } from './film';

const mk = () => createCore({ registrations: [filmBase()], clock: createManualClock(0), ids: createCounterIds(), store: createMemoryStore() });
const st = (c: Core) => filmState(c.view());
const norm = (t: string) => t.replace(/(?:cmd|undo)-\d+/g, 'id');
/** Order-free, id-normalised form: redo makes the same state under new command ids, and object key order carries no meaning. */
const canon = (v: unknown): unknown =>
  typeof v === 'string' ? norm(v) : Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [norm(k), canon(x)] as const).sort((p, q) => JSON.stringify(p).localeCompare(JSON.stringify(q)))) : v;
const shape = (c: Core) => {
  const s = c.getState();
  const film = { ...(s.domain.film as object), history: undefined }; // history is undo bookkeeping keyed by command id
  return JSON.stringify(canon({ entities: s.entities, edges: s.edges, film }));
};

type Op = { kind: 'do' | 'undo' | 'redo'; pick: number; a: number; b: number };
const opArb = fc.record({ kind: fc.constantFrom('do', 'do', 'do', 'undo', 'redo') as fc.Arbitrary<Op['kind']>, pick: fc.nat(8), a: fc.integer({ min: -9, max: 9 }), b: fc.integer({ min: 0, max: 40 }) });

/** One authored command chosen from the live state (so most are valid); invalid ones are simply rejected. */
function authored(c: Core, { pick, a, b }: Op): Omit<CommandInput, 'commandId'> {
  const s = st(c);
  const ids = s.performerIds;
  const who = ids[b % ids.length] ?? 'perf-1';
  const cues = s.cues[who] ?? [];
  const mid = cues[1 + (b % Math.max(1, cues.length - 1))] ?? cues[0];
  const at = { type: 'stage-point', x: a, y: (b % 7) - 3 };
  switch (pick) {
    case 0:
      return { domain: 'film', capability: 'move', entityIds: [who], target: at, args: { duration: 1 + (b % 4) }, shotTime: 0 };
    case 1:
    case 2:
      return { domain: 'film', capability: 'place-at-playhead', entityIds: [who], target: at, args: {}, shotTime: (b % 40) / 10 };
    case 3:
      return { domain: 'film', capability: 'move-waypoint', entityIds: [who], args: { performerId: who, cueId: mid?.id ?? 'none', x: a, y: 1, newTime: (b % 40) / 10 } };
    case 4:
      return { domain: 'film', capability: 'retime-cue', entityIds: [who], args: { performerId: who, cueId: mid?.id ?? 'none', newTime: (b % 40) / 10 } };
    case 5:
      return { domain: 'film', capability: 'delete-cue', entityIds: [who], args: { performerId: who, cueId: mid?.id ?? 'none' } };
    case 6:
      return { domain: 'film', capability: 'add-performer', entityIds: [], args: { name: `P${b}` } };
    case 7:
      return { domain: 'film', capability: 'rename-performer', entityIds: [who], args: { name: `N${b}` } };
    default:
      return { domain: 'film', capability: 'remove-performer', entityIds: [who], args: {} };
  }
}

describe('redo re-resolves ids (R-n, RA1 H-1)', () => {
  it('the RA1 chain: move, place, drag the new waypoint, undo x3, redo x3 is accepted and undo x3 restores the start hash', () => {
    const core = mk();
    const h = createHistoryDriver(core);
    const start = core.probe.hash();
    h.dispatch({ domain: 'film', capability: 'move', entityIds: ['perf-1'], target: { type: 'stage-point', x: 8, y: 2 }, args: { duration: 4 }, shotTime: 0 });
    h.dispatch({ domain: 'film', capability: 'place-at-playhead', entityIds: ['perf-1'], target: { type: 'stage-point', x: 4, y: -3 }, args: {}, shotTime: 2 });
    const cue = st(core).cues['perf-1']![1]!;
    expect(h.dispatch({ domain: 'film', capability: 'move-waypoint', entityIds: ['perf-1'], args: { performerId: 'perf-1', cueId: cue.id, x: 4.6, y: -2.4 } }).ok).toBe(true);
    const full = shape(core);
    for (let i = 0; i < 3; i++) expect(h.undo()?.ok).toBe(true);
    expect(core.probe.hash()).toBe(start);
    for (let i = 0; i < 3; i++) {
      const r = h.redo();
      expect(r?.ok, `redo ${i + 1}`).toBe(true);
    }
    expect(shape(core)).toBe(full);
    for (let i = 0; i < 3; i++) expect(h.undo()?.ok).toBe(true);
    expect(core.probe.hash()).toBe(start);
  });

  it('property: over random edit, undo and redo chains every redo is accepted, redo-all gives the state before the undos, undo-all gives the start hash', () => {
    fc.assert(
      fc.property(fc.array(opArb, { minLength: 1, maxLength: 40 }), (ops) => {
        const core = mk();
        const h = createHistoryDriver(core);
        const start = core.probe.hash();
        for (const op of ops) {
          if (op.kind === 'do') h.dispatch(authored(core, op));
          else if (op.kind === 'undo') h.undo();
          else expect(h.redo()?.ok ?? true).toBe(true);
        }
        // redo everything that is waiting, then undo everything (start hash), redo everything and undo again: same states, every redo accepted
        const redoAll = () => {
          let n = 0;
          for (let r = h.redo(); r; r = h.redo()) {
            expect(r.ok, `redo ${n + 1}`).toBe(true);
            n++;
          }
          return n;
        };
        const undoAll = () => {
          let n = 0;
          while (h.undo()?.ok) n++; // a rejected undo (a later edit depends on it) ends the walk, as it does for the user
          return n;
        };
        redoAll();
        const full = shape(core);
        const depth = undoAll();
        expect(core.probe.hash()).toBe(start);
        expect(redoAll()).toBe(depth);
        expect(shape(core)).toBe(full);
        expect(undoAll()).toBe(depth);
        expect(core.probe.hash()).toBe(start);
      }),
      { numRuns: 150 },
    );
  });
});
