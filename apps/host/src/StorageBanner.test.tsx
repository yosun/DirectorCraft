import { createCore, createFixtureDomain, createMemoryStore, type EventStore } from '@directorcraft/core';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { StorageBanner, useStorageHealth } from './StorageBanner';

afterEach(cleanup);

describe('useStorageHealth with a real core', () => {
  it('shows the banner after a save fails', async () => {
    const inner = createMemoryStore();
    let failing = false;
    const store: EventStore = {
      ...inner,
      load: () => inner.load(),
      append: (e) => inner.append(e),
      appendBatch: (evs) => {
        if (failing) throw new Error('QuotaExceededError');
        inner.appendBatch(evs);
      },
    };
    const core = createCore({ registrations: [createFixtureDomain()], clock: { now: () => 0 }, store });
    const Probe = () => <StorageBanner health={useStorageHealth(core)} />;
    render(<Probe />);
    expect(screen.queryByTestId('storage-banner')).toBeNull();
    failing = true;
    let r: { ok: boolean } | undefined;
    await act(async () => {
      r = core.dispatch({ commandId: 'c-1', domain: 'fx', capability: 'move', entityIds: ['u1'], target: { type: 'point', x: 1, y: 1 } });
    });
    expect(r!.ok).toBe(false);
    await act(async () => {
      await new Promise((res) => setTimeout(res, 1100));
    });
    expect(screen.getByTestId('storage-banner').textContent).toContain('Changes are not being saved');
  });
});
