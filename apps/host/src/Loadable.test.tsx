import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Loadable } from './Loadable';
import { StorageBanner } from './StorageBanner';

afterEach(cleanup);

function harness(loadImpl: () => Promise<string>) {
  let loaded: string | undefined;
  let calls = 0;
  const ui = (
    <Loadable
      id="d"
      label="Demo"
      load={() => {
        calls++;
        return loadImpl().then((v) => (loaded = v));
      }}
      peek={() => loaded}
    >
      {(v) => <p data-testid="ready">{v}</p>}
    </Loadable>
  );
  return { ui, calls: () => calls };
}

describe('Loadable', () => {
  it('shows a loading state, then the value', async () => {
    let done!: (v: string) => void;
    const h = harness(() => new Promise((r) => (done = r)));
    render(h.ui);
    expect(screen.getByTestId('domain-loading').textContent).toContain('Demo');
    done('hello');
    await waitFor(() => expect(screen.getByTestId('ready').textContent).toBe('hello'));
  });

  it('shows a plain error with Retry when the load fails, and Retry reloads', async () => {
    let fail = true;
    const h = harness(() => (fail ? Promise.reject(new Error('chunk 404')) : Promise.resolve('back')));
    render(h.ui);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Demo could not be loaded: chunk 404');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByTestId('ready').textContent).toBe('back'));
    expect(h.calls()).toBe(2);
  });

  it('catches a render error below it the same way', async () => {
    const err = vi_silence();
    render(
      <Loadable id="r" label="Boom" load={async () => 1} peek={() => 1}>
        {() => {
          throw new Error('render broke');
        }}
      </Loadable>,
    );
    expect((await screen.findByRole('alert')).textContent).toContain('render broke');
    err();
  });
});

/** React logs caught render errors; keep the test output clean. */
function vi_silence() {
  const orig = console.error;
  console.error = () => {};
  return () => {
    console.error = orig;
  };
}

describe('StorageBanner', () => {
  const h = (status: 'ok' | 'quarantined' | 'failed', extra: object = {}) => ({ status, quarantined: 0, unsavedRejections: 0, ...extra });
  it('is hidden when healthy or unknown, and explains a failed or damaged journal', () => {
    const { rerender } = render(<StorageBanner health={undefined} />);
    expect(screen.queryByTestId('storage-banner')).toBeNull();
    rerender(<StorageBanner health={h('ok')} />);
    expect(screen.queryByTestId('storage-banner')).toBeNull();
    rerender(<StorageBanner health={h('failed', { message: 'QuotaExceededError' })} />);
    expect(screen.getByRole('alert').textContent).toContain('Changes are not being saved: QuotaExceededError');
    rerender(<StorageBanner health={h('quarantined', { quarantined: 2 })} />);
    expect(screen.getByRole('alert').textContent).toContain('2 saved records were unreadable');
  });
  it('a set-aside notice can be dismissed and stays dismissed on later loads; a failing store cannot be dismissed (RA1 L-5)', () => {
    window.localStorage.removeItem('dc:banner-seen:film');
    const first = render(<StorageBanner domain="film" health={h('quarantined', { quarantined: 2 })} />);
    fireEvent.click(screen.getByTestId('storage-banner-dismiss'));
    expect(screen.queryByTestId('storage-banner')).toBeNull();
    first.unmount();
    // a later page load with the same damage: still hidden. New damage (another count): shown again.
    const again = render(<StorageBanner domain="film" health={h('quarantined', { quarantined: 2 })} />);
    expect(screen.queryByTestId('storage-banner')).toBeNull();
    again.rerender(<StorageBanner domain="film" health={h('quarantined', { quarantined: 3 })} />);
    expect(screen.getByRole('alert').textContent).toContain('3 saved records were unreadable');
    again.rerender(<StorageBanner domain="film" health={h('failed', { message: 'QuotaExceededError' })} />);
    expect(screen.queryByTestId('storage-banner-dismiss')).toBeNull();
    window.localStorage.removeItem('dc:banner-seen:film');
  });
});
