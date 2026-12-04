// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArtStudioPanel, type ArtStudioPanelProps, type HostedPanelView } from './ArtStudioPanel';
import { HOSTED_HONEST_LINE } from './hosted';
import { initialStatus, type Plan } from './pipeline';
import { STYLE, workerSlots } from './testkit';
import { HONEST_LINE } from './types';

afterEach(cleanup);
let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchSpy = vi.fn(() => Promise.reject(new Error('no network in tests')));
  vi.stubGlobal('fetch', fetchSpy);
});

const plan = (o: Partial<Plan> = {}): Plan => ({
  jobs: [], derived: [], spendCapUsd: 5, requiresConfirmation: false, warnings: [],
  estimate: { usd: 1.25, maxUsd: 2.5, calls: 12, byModel: {}, label: 'estimate from fal prices read 2026-11-29; real prices can differ' }, ...o,
});
const hosted = (o: Partial<HostedPanelView> = {}): HostedPanelView => ({
  source: 'hosted', onSourceChange: vi.fn(), available: true, phase: 'ready', signedIn: true, balanceMicroUsd: 10_000_000, markup: 2, chargedMicroUsd: 0, onOpenAccount: vi.fn(), ...o,
});
function props(o: Partial<ArtStudioPanelProps> = {}): ArtStudioPanelProps {
  return {
    slots: workerSlots(), style: STYLE, hasKey: false, keyRemembered: false,
    onSaveKey: vi.fn(), onForgetKey: vi.fn(), onModelChange: vi.fn(), spendCapUsd: 5, onEstimate: vi.fn(), onGenerate: vi.fn(), onCancel: vi.fn(), status: initialStatus(), onExportPack: vi.fn(), onImportPack: vi.fn(),
    modelChoices: [{ role: 'anchor', label: 'Style anchor model', options: [{ id: 'fal-ai/nano-banana-pro', label: 'Nano Banana Pro' }], value: 'fal-ai/nano-banana-pro' }],
    ...o,
  };
}
const btn = (name: RegExp | string): HTMLButtonElement => screen.getByRole('button', { name }) as HTMLButtonElement;
/** Ready to generate: a group is picked and an estimate was asked for, as a person would. */
function estimated(p: ArtStudioPanelProps) {
  const ui = render(<ArtStudioPanel {...p} />);
  fireEvent.click(screen.getByLabelText(/\(\d+ slots?\)/, { selector: 'input' }) ?? screen.getAllByRole('checkbox')[0]!);
  fireEvent.click(btn('Estimate cost'));
  ui.rerender(<ArtStudioPanel {...p} plan={plan()} />);
  return ui;
}

describe('without a hosted view the panel is the key panel, unchanged', () => {
  it('shows the key box and the own-key honest line, and no source chooser', () => {
    render(<ArtStudioPanel {...props({ hasKey: false })} />);
    expect(screen.getByText(HONEST_LINE)).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Your fal key' })).toBeTruthy();
    expect(screen.queryByText('Where the pictures are drawn')).toBeNull();
    expect(screen.queryByText(/Hosted/)).toBeNull();
  });
});

describe('Where the pictures are drawn', () => {
  it('Your own fal key is the default choice and the key box stays', () => {
    render(<ArtStudioPanel {...props({ hosted: hosted({ source: 'own-key' }) })} />);
    expect((screen.getByLabelText('Use my own key') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole('group', { name: 'Your fal key' })).toBeTruthy();
    expect(screen.getByText(HONEST_LINE)).toBeTruthy();
    expect(screen.getByText(/Your own key stays the default/)).toBeTruthy();
  });

  it('choosing Hosted calls the handler and nothing else; no network on render', () => {
    const h = hosted({ source: 'own-key' });
    render(<ArtStudioPanel {...props({ hosted: h })} />);
    expect(fetchSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/Hosted: we draw it/));
    expect(h.onSourceChange).toHaveBeenCalledWith('hosted');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('when accounts are not configured Hosted is off and says why in words', () => {
    render(<ArtStudioPanel {...props({ hosted: hosted({ source: 'own-key', available: false, unavailableWhy: 'Accounts are not configured in this build.' }) })} />);
    const radio = screen.getByLabelText(/Hosted: we draw it/) as HTMLInputElement;
    expect(radio.disabled).toBe(true);
    expect(radio.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(radio.getAttribute('aria-describedby')!)!.textContent).toBe('Accounts are not configured in this build.');
  });

  it('the choice is locked while a batch runs, and says so', () => {
    render(<ArtStudioPanel {...props({ hosted: hosted({ source: 'own-key' }), status: { ...initialStatus(), phase: 'running' } })} />);
    expect((screen.getByLabelText('Use my own key') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText('The choice is locked while a batch runs.')).toBeTruthy();
  });
});

describe('hosted mode', () => {
  it('shows the hosted honest line and no key box', () => {
    render(<ArtStudioPanel {...props({ hosted: hosted() })} />);
    expect(screen.getByText(HOSTED_HONEST_LINE)).toBeTruthy();
    expect(screen.queryByText(HONEST_LINE)).toBeNull();
    expect(screen.queryByLabelText('fal key')).toBeNull();
    expect(screen.getByText(/Balance:/).textContent).toMatch(/\$10\.00/);
  });

  it('not signed in: Generate is off, the reason is on screen, and Open Account is offered', () => {
    const h = hosted({ signedIn: false, balanceMicroUsd: undefined });
    render(<ArtStudioPanel {...props({ hosted: h, plan: plan() })} />);
    expect(screen.getByText('Generate stays off until you sign in under Account.')).toBeTruthy();
    expect(btn('Generate').disabled).toBe(true);
    fireEvent.click(btn('Open Account'));
    expect(h.onOpenAccount).toHaveBeenCalled();
  });

  it('account still loading and account failed each explain themselves; failed offers Try again', () => {
    const { rerender } = render(<ArtStudioPanel {...props({ hosted: hosted({ phase: 'connecting' }) })} />);
    expect(screen.getByText('Loading your account.')).toBeTruthy();
    expect(screen.getByText('Generate stays off while your account loads.')).toBeTruthy();
    const h = hosted({ phase: 'failed', problem: 'The account service could not be loaded.' });
    rerender(<ArtStudioPanel {...props({ hosted: h })} />);
    expect(screen.getByRole('alert').textContent).toBe('The account service could not be loaded.');
    fireEvent.click(btn('Try again'));
    expect(h.onSourceChange).toHaveBeenCalledWith('hosted');
  });

  it('no credit: Generate is off, the balance and the next step are on screen', () => {
    render(<ArtStudioPanel {...props({ hosted: hosted({ balanceMicroUsd: 0 }) })} />);
    expect(screen.getByText('You have no credit. Add credit under Account, then come back.')).toBeTruthy();
    expect(screen.getByText(/Your balance is \$0\.00\. Generate stays off until you add credit under Account\./)).toBeTruthy();
    expect(btn('Generate').disabled).toBe(true);
    expect(btn('Add credit')).toBeTruthy();
  });

  it('shows OUR price (twice fal) before Generate, with the fal price beside it', () => {
    estimated(props({ hosted: hosted() }));
    const cost = screen.getByRole('group', { name: 'Cost' });
    expect(within(cost).getByText(/Our price: about \$2\.50/)).toBeTruthy();
    expect(cost.textContent).toMatch(/2 times fal's price of about \$1\.25/);
    expect(cost.textContent).toMatch(/At worst about \$5\.00/);
    expect(btn('Generate').disabled).toBe(false);
  });

  it('a balance below the estimate still lets the batch start, and says it will stop when the credit runs out', () => {
    estimated(props({ hosted: hosted({ balanceMicroUsd: 1_000_000 }) }));
    expect(screen.getByText(/less than this estimate\. If your credit runs out the batch stops there and the pictures that finished are kept\./)).toBeTruthy();
    expect(btn('Generate').disabled).toBe(false);
  });

  it('the running total is the amount charged, and the ask-first limit is in our dollars', () => {
    const onSpendCapChange = vi.fn();
    render(<ArtStudioPanel {...props({ hosted: hosted({ chargedMicroUsd: 480_000 }), onSpendCapChange, status: { ...initialStatus(), phase: 'running', slots: { a: { state: 'running' } }, spentUsd: 0.24 } })} />);
    expect(screen.getByText(/Charged in this batch so far:/).textContent).toMatch(/\$0\.48/);
    expect(screen.getByText(/Charged \$0\.48 so far\./)).toBeTruthy();
    const cap = screen.getByLabelText(/Ask me first above \(US dollars, our price\)/) as HTMLInputElement;
    expect(cap.value).toBe('10'); // 5 fal dollars is 10 of ours
    fireEvent.change(cap, { target: { value: '20' } });
    expect(onSpendCapChange).toHaveBeenCalledWith(10); // stored back in fal dollars
  });

  it('Generate hands the request over exactly as in own-key mode', () => {
    const onGenerate = vi.fn();
    estimated(props({ hosted: hosted(), onGenerate }));
    fireEvent.click(btn('Generate'));
    expect(onGenerate).toHaveBeenCalledTimes(1);
    expect(onGenerate.mock.calls[0]![1]).toEqual({ confirmed: false });
  });
});
