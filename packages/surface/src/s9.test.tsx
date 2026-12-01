import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createMemoryStore, createStorageStore, type Core, type FxState, type StorageLike } from '@directorcraft/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState, surfaceProbe } from './index';

afterEach(cleanup);
const dc = () => (window as unknown as { __dc: Record<string, (...a: unknown[]) => unknown> }).__dc;

describe('F-4: domain probes on window.__dc', () => {
  const withProbe = () => {
    const reg = createSurfaceFixtureDomain();
    // A probe that hands back a live reference into authored state, as the Film `shotCues` probe did.
    return { ...reg, resources: [...(reg.resources ?? []), surfaceProbe({ name: 'livePositions', fn: (view) => view.domainState<FxState>('fx').positions })] };
  };
  const mk = (): Core => createCore({ registrations: [withProbe()], clock: { now: () => 0 }, ids: createCounterIds(), store: createMemoryStore() });

  it('mutating a probe result does not change authored state', () => {
    const core = mk();
    render(<DirectorSurface core={core} theme="neutral" />);
    const before = core.probe.hash();
    const r = dc().livePositions!() as Record<string, { x: number; y: number }>;
    expect(Object.keys(r).length).toBeGreaterThan(0);
    r.u1!.x = 999;
    r.injected = { x: 1, y: 1 };
    expect(core.probe.hash()).toBe(before);
    expect((dc().livePositions!() as Record<string, { x: number }>).u1!.x).not.toBe(999);
  });

  it('the probe object itself is frozen: a name cannot be replaced or added', () => {
    render(<DirectorSurface core={mk()} theme="neutral" />);
    const probe = dc();
    expect(Object.isFrozen(probe)).toBe(true);
    expect(() => {
      probe.state = () => 'forged';
    }).toThrow();
    expect(() => {
      probe.dispatch = () => 'forged';
    }).toThrow();
    expect(typeof dc().state).toBe('function');
  });
});

describe('F-2: Reset never removes journal text it did not export', () => {
  const memStorage = (initial: Record<string, string>): StorageLike => {
    const m = new Map(Object.entries(initial));
    return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
  };
  const KEY = 'dc:journal:fx';
  const newer = JSON.stringify({ version: 99, events: [{ seq: 0, secret: 'kept-in-raw-export' }] });

  const mountBlocked = (rawStored?: () => Record<string, string | null>) => {
    const storage = memStorage({ [KEY]: newer });
    const core = createCore({ registrations: [createSurfaceFixtureDomain()], clock: { now: () => 0 }, ids: createCounterIds(), store: createStorageStore(storage, KEY) });
    const onReset = vi.fn();
    const blobs: Blob[] = [];
    (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = (b) => (blobs.push(b), 'blob:x');
    (URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => undefined;
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('fx')} onReset={onReset} {...(rawStored ? { rawStored } : {})} />);
    fireEvent.click(screen.getByTestId('reset-open'));
    return { onReset, blobs, storage };
  };

  it('a journal this build cannot read: Reset is disabled until the raw stored text has been exported, and the export contains it', async () => {
    const { onReset, blobs, storage } = mountBlocked(() => ({ journal: storage.getItem(KEY), quarantine: null }));
    expect(screen.getByTestId('reset-unreadable').textContent).toMatch(/newer version/);
    const confirm = screen.getByTestId('reset-confirm') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(confirm.title).toMatch(/Export the journal first/);
    fireEvent.click(confirm);
    expect(onReset).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('reset-export'));
    expect(blobs).toHaveLength(1);
    const text = await blobs[0]!.text();
    expect(JSON.parse(text).raw.journal).toBe(newer);
    expect((screen.getByTestId('reset-confirm') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('reset-confirm'));
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it('with no way to read the raw text, Reset stays unavailable and says why', () => {
    const { onReset } = mountBlocked();
    expect((screen.getByTestId('reset-confirm') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('reset-unreadable').textContent).toMatch(/Reset is unavailable/);
    fireEvent.click(screen.getByTestId('reset-export'));
    expect((screen.getByTestId('reset-confirm') as HTMLButtonElement).disabled).toBe(true);
    expect(onReset).not.toHaveBeenCalled();
  });

  it('a healthy journal is unchanged: Reset needs no export', () => {
    const core = createCore({ registrations: [createSurfaceFixtureDomain()], clock: { now: () => 0 }, ids: createCounterIds(), store: createMemoryStore() });
    const onReset = vi.fn();
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('fx')} onReset={onReset} />);
    fireEvent.click(screen.getByTestId('reset-open'));
    expect(screen.queryByTestId('reset-unreadable')).toBeNull();
    fireEvent.click(screen.getByTestId('reset-confirm'));
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
