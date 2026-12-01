// @vitest-environment jsdom
/**
 * The Game panel and game menu in jsdom, with the pieces the surface would pass (a fake `api`). H2-R3-4 and H2-R3-5: "Try again" calls
 * the host's storage hook before the runtime's retry, and Load from the menu checks the file size before it reads the file and shows
 * no validator text.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryStore, type EventStore } from '@directorcraft/core';
import type { SurfaceApi, SurfaceOverlayProps } from '@directorcraft/surface';
import { mkGame, startGame } from './runtime-testkit';
import { ControlsPanel, GameMenu, type RtsUiHooks } from './register-panels';
import { MAX_SAVE_BYTES, SAVE_FORMAT, SAVE_VERSION } from './save';
import { DOMAIN_REASONS } from './reasons-ui';

afterEach(cleanup);

const fakeApi = (): SurfaceApi =>
  ({ selection: [], clock: { paused: false, speed: 1 }, dispatch: () => ({ ok: true }), notify: () => ({}), overlay: { open: () => undefined, close: () => undefined, current: () => null }, view: {} }) as unknown as SurfaceApi;

describe.each(['rts-fantasy', 'rts-scifi'] as const)('first-run help holds the game clock (F-10) %s', (id) => {
  it('the status says paused while the help dialog is on the page, and running again when it closes', async () => {
    const g = mkGame(id);
    startGame(g, { seed: 3 });
    const help = document.createElement('section');
    help.setAttribute('data-testid', 'help-panel');
    document.body.appendChild(help);
    render(<ControlsPanel deps={{ rt: g.rt, ruleset: g.ruleset, hooks: {} }} api={fakeApi()} />);
    await waitFor(() => expect(g.rt.status().paused).toBe(true));
    help.remove();
    await waitFor(() => expect(g.rt.status().paused).toBe(false));
  });
});

describe.each(['rts-fantasy', 'rts-scifi'] as const)('game panel and menu %s', (id) => {
  it('"Try again" runs hooks.onRetryStorage first and then the runtime retry; a rejecting hook still lets the runtime try', async () => {
    const order: string[] = [];
    const mem = createMemoryStore();
    let failing = false;
    const store: EventStore = { ...mem, appendBatch: (b) => (failing ? (() => { throw new Error('the disk is full'); })() : mem.appendBatch(b)) };
    const g = mkGame(id, store);
    startGame(g, { seed: 3 });
    g.rt.stepTicks(19);
    failing = true;
    g.rt.stepTicks(5);
    expect(g.rt.status().kind).toBe('storage-failed');
    const retry = g.rt.retry.bind(g.rt);
    g.rt.retry = () => (order.push('runtime.retry'), retry());
    let reject = false;
    const hooks: RtsUiHooks = {
      onRetryStorage: async () => {
        order.push('onRetryStorage');
        await Promise.resolve();
        failing = false; // the host's store.retry() unblocks the store
        if (reject) throw new Error('still blocked');
      },
    };
    render(<ControlsPanel deps={{ rt: g.rt, ruleset: g.ruleset, hooks }} api={fakeApi()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(g.rt.status().kind).toBe('running'));
    expect(order).toEqual(['onRetryStorage', 'runtime.retry']);

    // without the hook only the runtime retry runs (as before)
    order.length = 0;
    failing = true;
    g.rt.stepTicks(25);
    expect(g.rt.status().kind).toBe('storage-failed');
    cleanup();
    render(<ControlsPanel deps={{ rt: g.rt, ruleset: g.ruleset, hooks: {} }} api={fakeApi()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(order).toEqual(['runtime.retry']);

    // a hook that rejects does not block the runtime from trying
    failing = true;
    order.length = 0;
    reject = true;
    cleanup();
    render(<ControlsPanel deps={{ rt: g.rt, ruleset: g.ruleset, hooks }} api={fakeApi()} />);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Try again' })));
    await waitFor(() => expect(order).toEqual(['onRetryStorage', 'runtime.retry']));
  });

  it('Load from the menu: a file over the limit is refused before it is read; a damaged file says so without validator text', async () => {
    const g = mkGame(id);
    startGame(g);
    const loaded: unknown[] = [];
    const hooks: RtsUiHooks = { onLoadSave: (s) => void loaded.push(s) };
    const props = { deps: { rt: g.rt, ruleset: g.ruleset, hooks }, api: fakeApi(), close: () => undefined } as unknown as { deps: never } & SurfaceOverlayProps;
    render(<GameMenu {...props} />);
    const input = screen.getByLabelText('Saved game file') as HTMLInputElement;
    const fileOf = (size: number, text: string) => {
      const text_ = vi.fn(async () => text);
      return { f: { name: 'x.json', size, text: text_ }, text_ };
    };
    const big = fileOf(MAX_SAVE_BYTES + 1, '{}');
    fireEvent.change(input, { target: { files: [big.f] } });
    await waitFor(() => expect(screen.getByText(/at most 64\.0 MB/)).toBeTruthy());
    expect(big.text_).not.toHaveBeenCalled();

    const damaged = fileOf(200, JSON.stringify({ format: SAVE_FORMAT, version: SAVE_VERSION, domain: id, rulesetId: id, rulesetHash: 'h', events: [{ seq: 'x' }] }));
    fireEvent.change(input, { target: { files: [damaged.f] } });
    await waitFor(() => expect(screen.getByText(new RegExp(DOMAIN_REASONS['bad-save']))).toBeTruthy());
    expect(damaged.text_).toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/events\.\d|expected|Invalid input|undefined/);
    expect(loaded).toEqual([]);
  });
});
