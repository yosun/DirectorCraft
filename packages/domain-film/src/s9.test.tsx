import { cleanup, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type JournalEvent } from '@directorcraft/core';
import type { SurfaceApi, SurfaceArgsProps } from '@directorcraft/surface';
import { afterEach, describe, expect, it } from 'vitest';
import golden from './fixtures/golden-journal-v1.json';
import goldenState from './fixtures/golden-state-v1.json';
import { filmBase, filmState } from './film';
import { CuePicker, WaypointsPanel } from './panels';
import { cuedIds } from './shot';

afterEach(cleanup);
const mk = (journal: readonly JournalEvent[] = []) =>
  createCore({ registrations: [filmBase()], clock: createManualClock(0), ids: createCounterIds(), store: createMemoryStore(journal) });
const HOSTILE = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'];

describe('F-7: ids that name Object.prototype members are not performers (Object.hasOwn, not `in`)', () => {
  it('cuedIds keeps real performers and drops every prototype name', () => {
    const s = filmState(mk().view());
    expect(cuedIds(s, ['perf-2', ...HOSTILE, 'nobody', 'perf-1'])).toEqual(['perf-2', 'perf-1']);
  });

  it('the Waypoints panel treats a selection of "constructor" as no performer', () => {
    const core = mk();
    for (const id of HOSTILE) {
      const api = { view: core.view(), selection: [id], dispatch: () => ({ ok: false }), arm: () => undefined } as unknown as SurfaceApi;
      render(<WaypointsPanel api={api} />);
      expect(screen.getByTestId('way-empty').textContent).toMatch(/Select a performer/);
      expect((screen.getByTestId('add-waypoint') as HTMLButtonElement).disabled).toBe(true);
      cleanup();
    }
  });

  it('the cue picker of a command form ignores them too', () => {
    const core = mk();
    for (const id of HOSTILE) {
      const props = { api: {} as SurfaceApi, capabilityId: 'retime-cue', view: core.view(), selection: [id], value: {}, onChange: () => undefined, errors: {} } as SurfaceArgsProps;
      render(<CuePicker {...props} />);
      expect(screen.getByText(/Select one performer first/)).toBeTruthy();
      cleanup();
    }
  });
});

describe('F-5: the pre-S3 golden journal replays to the recorded state, Dee included', () => {
  const journal = golden.journal as unknown as JournalEvent[];

  it('every authored field that old code produced is identical (cues, lastEditBy, undo history, length, performers)', () => {
    const s = filmState(mk(journal).view());
    const { cues, lastEditBy, history, duration, performerIds, marks, shotId } = s;
    expect({ cues, lastEditBy, history, duration, performerIds, marks, shotId }).toEqual(goldenState);
  });

  it('Dee (perf-4): the journal moved her from (-8, 7) and undid it, so she is back at (-8, 7), not at the new seed (-4, 3.5)', () => {
    const s = filmState(mk(journal).view());
    expect(s.cues['perf-4']).toEqual([{ id: 'perf-4:c0', time: 0, x: -8, y: 7 }]);
    // a session with no journal starts Dee at the current seed
    expect(filmState(mk().view()).cues['perf-4']).toEqual([{ id: 'perf-4:c0', time: 0, x: -4, y: 3.5 }]);
  });

  it('undoing the Dee move live (new journal) goes back to the seed she had when the move was issued', () => {
    const core = mk();
    expect(core.dispatch({ commandId: 'm1', domain: 'film', capability: 'move', entityIds: ['perf-4'], target: { type: 'stage-point', mark: 'A' }, args: { duration: 2 }, shotTime: 0 }).ok).toBe(true);
    expect(core.undo('u1', 'm1').ok).toBe(true);
    expect(filmState(core.view()).cues['perf-4']).toEqual([{ id: 'perf-4:c0', time: 0, x: -4, y: 3.5 }]);
  });
});
