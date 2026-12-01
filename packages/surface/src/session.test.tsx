import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createMemoryStore, type Core } from '@directorcraft/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState } from './index';
import { journalExport } from './ResetDialog';

afterEach(cleanup);
const mk = (): Core => createCore({ registrations: [createSurfaceFixtureDomain()], clock: { now: () => 0 }, ids: createCounterIds(), store: createMemoryStore() });

describe('Reset (R-m)', () => {
  it('no Reset button without onReset', () => {
    render(<DirectorSurface core={mk()} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    expect(screen.queryByTestId('reset-open')).toBeNull();
  });

  it('asks first, offers the export, cancels without calling onReset, and confirms once', () => {
    const core = mk();
    core.dispatch({ commandId: 'a', domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 1, y: 1 } });
    const onReset = vi.fn();
    const created: Blob[] = [];
    (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = (b) => (created.push(b), 'blob:x');
    (URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => undefined;
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('fx')} onReset={onReset} resetLabel="Reset shot" />);
    const before = core.probe.fullHash();
    fireEvent.click(screen.getByTestId('reset-open'));
    expect(screen.getByTestId('reset-dialog').textContent).toContain('1 command');
    expect(document.activeElement).toBe(screen.getByTestId('reset-cancel'));
    fireEvent.click(screen.getByTestId('reset-export'));
    expect(created).toHaveLength(1);
    expect(screen.getByTestId('reset-exported').textContent).toContain('directorcraft-fx-journal.json');
    fireEvent.click(screen.getByTestId('reset-cancel'));
    expect(screen.queryByTestId('reset-dialog')).toBeNull();
    expect(onReset).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('reset-open'));
    fireEvent.keyDown(screen.getByTestId('reset-dialog'), { key: 'Escape' });
    expect(screen.queryByTestId('reset-dialog')).toBeNull();
    fireEvent.click(screen.getByTestId('reset-open'));
    fireEvent.click(screen.getByTestId('reset-confirm'));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(core.probe.fullHash()).toBe(before); // the surface itself never truncates the journal
  });

  it('the export is the journal as JSON and does not change the store', () => {
    const core = mk();
    core.dispatch({ commandId: 'a', domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 1, y: 1 } });
    const ex = journalExport(core, 'fx');
    const parsed = JSON.parse(ex.json);
    expect(parsed).toMatchObject({ format: 'directorcraft-journal', domain: 'fx' });
    expect(parsed.events).toHaveLength(core.probe.journal().length);
    expect(ex.commands).toBe(1);
  });

  it('F-09: the count and the dialog sentence cover the commands a person issued, not the system ones', () => {
    const core = mk();
    core.dispatch({ commandId: 'a', domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 1, y: 1 } });
    core.dispatch({ commandId: 'b', domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 2, y: 2 }, origin: 'command-card' });
    for (let i = 0; i < 5; i++) core.dispatch({ commandId: `s${i}`, domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 3 + i, y: 3 }, origin: 'system' });
    expect(core.getState().ledger.commands['s0']?.origin).toBe('system');
    expect(journalExport(core, 'fx').commands).toBe(2);
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('fx')} onReset={vi.fn()} />);
    fireEvent.click(screen.getByTestId('reset-open'));
    expect(screen.getByTestId('reset-dialog').textContent).toContain('The 2 commands you issued in this domain, its saved groups');
  });
});

describe('selection persistence hooks', () => {
  it('initialSelection restores only ids that exist; onSelectionChange is silent at mount and reports changes', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    const onChange = vi.fn();
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} initialSelection={['u2', 'ghost', 'constructor', '__proto__']} onSelectionChange={onChange} />);
    expect(vs.get().selection).toEqual(['u2']);
    expect(onChange).not.toHaveBeenCalled();
    act(() => vs.set({ selection: ['u1', 'u3'] }));
    expect(onChange).toHaveBeenLastCalledWith(['u1', 'u3']);
  });

  it('prototype names never select anything (own-property check)', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    act(() => vs.setGroup(1, ['constructor', 'toString', 'u1']));
    fireEvent.change(screen.getByTestId('shortcuts-input'), { target: { value: 'group 1' } });
    fireEvent.submit(screen.getByTestId('shortcuts-input').closest('form')!);
    expect(vs.get().selection).toEqual(['u1']);
  });

  it('a removed entity drops out of the selection and the saved groups, and the host is told', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    const onChange = vi.fn();
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} onSelectionChange={onChange} />);
    act(() => void core.dispatch({ commandId: 'b', domain: 'fx', capability: 'create-bucket', args: { name: 'my-bucket' }, entityIds: [] }));
    const bucket = core.view().entities({ archetype: 'bucket' })[0]!.id;
    act(() => {
      vs.set({ selection: [bucket, 'u1'] });
      vs.setGroup(2, [bucket, 'u1']);
    });
    act(() => void core.undo('ub', 'b')); // the bucket disappears
    expect(vs.get().selection).toEqual(['u1']);
    expect(vs.group(2)).toEqual(['u1']);
    expect(onChange).toHaveBeenLastCalledWith(['u1']);
  });
});
