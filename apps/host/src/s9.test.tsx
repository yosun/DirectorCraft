import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Loadable } from './Loadable';
import { readRawStored } from './persist';
import { StorageBanner } from './StorageBanner';

afterEach(cleanup);

describe('F-3: Start over on the load-error screen', () => {
  const setup = () => {
    let loaded: string | undefined;
    let broken = true;
    const exportRaw = vi.fn();
    const clear = vi.fn(() => {
      broken = false; // forgetting the saved data is what makes the next load work
    });
    const ui = (
      <Loadable
        id="d"
        label="Demo"
        load={() => (broken ? Promise.reject(new Error('saved journal unreadable')) : Promise.resolve((loaded = 'fresh')))}
        peek={() => loaded}
        startOver={{ exportRaw, clear }}
      >
        {(v) => <p data-testid="ready">{v}</p>}
      </Loadable>
    );
    return { ui, exportRaw, clear };
  };

  it('Retry alone cannot recover; Start over is locked until the saved data is exported, then loads a fresh session', async () => {
    const { ui, exportRaw, clear } = setup();
    render(ui);
    await waitFor(() => expect(screen.getByTestId('domain-error')).toBeTruthy());
    fireEvent.click(screen.getByTestId('domain-retry'));
    await waitFor(() => expect(screen.getByTestId('domain-error')).toBeTruthy());
    const confirm = screen.getByTestId('domain-start-over-confirm') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(screen.getByTestId('domain-start-over').textContent).toMatch(/unlocks after the export/);
    fireEvent.click(confirm);
    expect(clear).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('domain-export-raw'));
    expect(exportRaw).toHaveBeenCalledTimes(1);
    expect((screen.getByTestId('domain-start-over-confirm') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('domain-start-over-confirm'));
    expect(clear).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId('ready').textContent).toBe('fresh'));
  });

  it('without startOver the error screen has no such button (as before)', async () => {
    render(
      <Loadable id="d" label="Demo" load={() => Promise.reject(new Error('x'))} peek={() => undefined}>
        {() => null}
      </Loadable>,
    );
    await waitFor(() => expect(screen.getByTestId('domain-error')).toBeTruthy());
    expect(screen.queryByTestId('domain-start-over')).toBeNull();
  });
});

describe('F-8 and F-3: storage banner text', () => {
  it('a read-only journal shows the store\'s own reason, not "free browser storage"', () => {
    render(<StorageBanner health={{ status: 'failed', quarantined: 0, unsavedRejections: 0, readOnly: true, message: 'journal was written by a newer version (v3); this build reads up to v2' }} />);
    const t = screen.getByTestId('storage-banner').textContent!;
    expect(t).toContain('newer version (v3)');
    expect(t).not.toMatch(/Free browser storage/);
  });
  it('a full disk keeps the old text', () => {
    render(<StorageBanner health={{ status: 'failed', quarantined: 0, unsavedRejections: 0, message: 'QuotaExceededError' }} />);
    expect(screen.getByTestId('storage-banner').textContent).toContain('Free browser storage, then reload');
  });
  it('skipped records are reported next to set-aside ones', () => {
    render(<StorageBanner health={{ status: 'quarantined', quarantined: 2, unsavedRejections: 0, skipped: 1 }} />);
    const t = screen.getByTestId('storage-banner').textContent!;
    expect(t).toContain('2 saved records were unreadable and set aside');
    expect(t).toContain('1 saved record could not be applied and was skipped');
  });
});

describe('readRawStored', () => {
  it('returns the exact stored journal and quarantine text, or null', () => {
    const m = new Map([['dc:journal:film', '{"version":99}'], ['dc:journal:film:quarantine', '[1]']]);
    const s = { getItem: (k: string) => m.get(k) ?? null };
    expect(readRawStored(s, 'film')).toEqual({ journal: '{"version":99}', quarantine: '[1]' });
    expect(readRawStored(s, 'crew')).toEqual({ journal: null, quarantine: null });
    expect(readRawStored({ getItem: () => { throw new Error('blocked'); } }, 'film')).toEqual({ journal: null, quarantine: null });
  });
});
