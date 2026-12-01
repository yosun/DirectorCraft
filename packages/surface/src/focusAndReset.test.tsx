import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type DomainRegistration } from '@directorcraft/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState, surfaceOverlay, type SurfaceApi } from './index';
import { createRtsTestDomain } from './testing/rtsDomain';

afterEach(cleanup);
const withOverlay = (r: DomainRegistration): DomainRegistration => ({
  ...r,
  resources: [...(r.resources ?? []), surfaceOverlay({ id: 'setup', title: 'New skirmish', component: ({ close }) => <button onClick={close} data-testid="setup-close">Start</button> })],
});
const mountRts = (extra?: { onReset?: () => void; resetRequest?: number }) => {
  const apiRef: { current: SurfaceApi | null } = { current: null };
  const core = createCore({ registrations: [withOverlay(createRtsTestDomain({ apiRef }))], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore() });
  const vs = createSurfaceViewState('rts-t');
  vs.setHelp(false);
  const ui = (resetRequest?: number) => (
    <>
      <button data-testid="host-btn">Host button</button>
      <DirectorSurface core={core} theme="neutral" viewState={vs} {...(extra?.onReset ? { onReset: extra.onReset } : {})} {...(resetRequest !== undefined ? { resetRequest } : {})} />
    </>
  );
  const r = render(ui(extra?.resetRequest));
  return { apiRef, vs, rerender: (n: number) => r.rerender(ui(n)) };
};

describe('focus after a dialog closes (H2-D2-1)', () => {
  it('an overlay opened while focus was on a host button outside the surface returns focus to the surface root, and a hotkey works at once', () => {
    const { apiRef, vs } = mountRts();
    const host = screen.getByTestId('host-btn');
    host.focus();
    act(() => apiRef.current!.overlay.open('setup'));
    expect(document.activeElement).toBe(screen.getByTestId('setup-close'));
    fireEvent.click(screen.getByTestId('setup-close'));
    expect(screen.queryByRole('dialog', { name: 'New skirmish' })).toBeNull();
    const root = screen.getByTestId('surface');
    expect(document.activeElement).toBe(root);
    // The surface's key handler sits on the root: Escape pressed now clears the selection (it did nothing while focus was on the host button).
    act(() => vs.set({ selection: ['f1'] }));
    expect(vs.get().selection).toEqual(['f1']);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(vs.get().selection).toEqual([]);
  });
  it('when the element that had focus is gone, focus goes to the surface root', () => {
    const { apiRef } = mountRts();
    const host = document.createElement('button');
    document.body.appendChild(host);
    host.focus();
    act(() => apiRef.current!.overlay.open('setup'));
    host.remove();
    act(() => apiRef.current!.overlay.close());
    expect(document.activeElement).toBe(screen.getByTestId('surface'));
  });
  it('an element inside the surface that had focus still gets it back (no change for the usual case)', () => {
    const { apiRef } = mountRts();
    const map = screen.getByTestId('viewport');
    map.focus();
    act(() => apiRef.current!.overlay.open('setup'));
    act(() => apiRef.current!.overlay.close());
    expect(document.activeElement).toBe(map);
  });
  it('Help opened from outside the surface also returns to the surface root', () => {
    const { vs } = mountRts();
    screen.getByTestId('host-btn').focus();
    act(() => vs.setHelp(true));
    act(() => vs.setHelp(false));
    expect(document.activeElement).toBe(screen.getByTestId('surface'));
  });
});

describe('resetRequest (H2-D2-3)', () => {
  it('opens the same Reset dialog when the counter changes, and the button still works', () => {
    const onReset = vi.fn();
    const { rerender } = mountRts({ onReset, resetRequest: 0 });
    expect(screen.queryByTestId('reset-dialog')).toBeNull();
    rerender(1);
    const dlg = screen.getByTestId('reset-dialog');
    expect(dlg.getAttribute('role')).toBe('alertdialog');
    expect(document.activeElement).toBe(screen.getByTestId('reset-cancel'));
    fireEvent.click(screen.getByTestId('reset-cancel'));
    expect(screen.queryByTestId('reset-dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('surface'));
    expect(onReset).not.toHaveBeenCalled();
    rerender(2);
    fireEvent.click(screen.getByTestId('reset-confirm'));
    expect(onReset).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('reset-open'));
    expect(screen.getByTestId('reset-dialog')).toBeTruthy();
  });
  it('the value the surface mounts with does not open it, and nothing opens without onReset', () => {
    mountRts({ onReset: vi.fn(), resetRequest: 5 });
    expect(screen.queryByTestId('reset-dialog')).toBeNull();
    cleanup();
    const { rerender } = mountRts({ resetRequest: 0 });
    rerender(1);
    expect(screen.queryByTestId('reset-dialog')).toBeNull();
  });
  it('a domain without opt-in still gets the prop (fixture domain)', () => {
    const core = createCore({ registrations: [createSurfaceFixtureDomain()], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore() });
    const vs = createSurfaceViewState('fx');
    vs.setHelp(false);
    const onReset = vi.fn();
    const { rerender } = render(<DirectorSurface core={core} theme="neutral" viewState={vs} onReset={onReset} resetRequest={0} />);
    rerender(<DirectorSurface core={core} theme="neutral" viewState={vs} onReset={onReset} resetRequest={1} />);
    expect(screen.getByTestId('reset-dialog')).toBeTruthy();
  });
});
