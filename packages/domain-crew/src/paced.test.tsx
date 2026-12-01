// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STAGGER_MS, STEP_MS, usePacedStates } from './work';

afterEach(cleanup);
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function Probe({ rows, log }: { rows: { id: string; state: string }[]; log: string[][] }) {
  const s = usePacedStates(rows);
  log.push(rows.map((r) => s[r.id] ?? '?'));
  return null;
}

describe('usePacedStates: the queue shows the states a job passed through, one at a time (RA1 M-3)', () => {
  it('a job that finished in one tick is shown queued, requested, running, confirmed, never ahead of the real state', () => {
    const log: string[][] = [];
    const { rerender } = render(<Probe rows={[{ id: 'a', state: 'queued' }]} log={log} />);
    rerender(<Probe rows={[{ id: 'a', state: 'confirmed' }]} log={log} />);
    const seen = () => log.at(-1)![0];
    expect(seen()).toBe('queued'); // real is already confirmed; the display has not caught up
    act(() => void vi.advanceTimersByTime(0));
    expect(seen()).toBe('requested');
    act(() => void vi.advanceTimersByTime(STEP_MS));
    expect(seen()).toBe('running');
    act(() => void vi.advanceTimersByTime(STEP_MS));
    expect(seen()).toBe('confirmed');
    act(() => void vi.advanceTimersByTime(10 * STEP_MS));
    expect(seen()).toBe('confirmed');
  });

  it('rows start one after another', () => {
    const log: string[][] = [];
    const rows = (st: string) => ['a', 'b', 'c'].map((id) => ({ id, state: st }));
    const { rerender } = render(<Probe rows={rows('queued')} log={log} />);
    rerender(<Probe rows={rows('confirmed')} log={log} />);
    act(() => void vi.advanceTimersByTime(0));
    expect(log.at(-1)).toEqual(['requested', 'queued', 'queued']);
    act(() => void vi.advanceTimersByTime(STAGGER_MS));
    expect(log.at(-1)).toEqual(['requested', 'requested', 'queued']);
  });

  it('a row first seen already finished (reload) is shown as it is, with no replay of the steps', () => {
    const log: string[][] = [];
    render(<Probe rows={[{ id: 'a', state: 'confirmed' }]} log={log} />);
    expect(log.at(-1)).toEqual(['confirmed']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('an end state other than confirmed is shown after requested, without a running step that never happened', () => {
    const log: string[][] = [];
    const { rerender } = render(<Probe rows={[{ id: 'a', state: 'queued' }]} log={log} />);
    rerender(<Probe rows={[{ id: 'a', state: 'unresolved' }]} log={log} />);
    act(() => void vi.advanceTimersByTime(0));
    expect(log.at(-1)).toEqual(['requested']);
    act(() => void vi.advanceTimersByTime(STEP_MS));
    expect(log.at(-1)).toEqual(['unresolved']);
  });

  it('a real state change while stepping is followed, not skipped', () => {
    const log: string[][] = [];
    const { rerender } = render(<Probe rows={[{ id: 'a', state: 'queued' }]} log={log} />);
    rerender(<Probe rows={[{ id: 'a', state: 'requested' }]} log={log} />);
    act(() => void vi.advanceTimersByTime(0));
    expect(log.at(-1)).toEqual(['requested']);
    rerender(<Probe rows={[{ id: 'a', state: 'confirmed' }]} log={log} />);
    act(() => void vi.advanceTimersByTime(STEP_MS * 2));
    expect(log.at(-1)).toEqual(['confirmed']);
  });
});
