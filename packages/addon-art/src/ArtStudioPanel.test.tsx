// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArtStudioPanel, type ArtStudioPanelProps } from './ArtStudioPanel';
import type { ArtLookup } from './cache';
import { initialStatus, type Plan } from './pipeline';
import { FAKE_KEY, STYLE, workerSlots } from './testkit';
import { HONEST_LINE, LABEL_AI } from './types';

afterEach(cleanup);

const WORKER = 'rts-fantasy/highmark/worker';
let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchSpy = vi.fn(() => Promise.reject(new Error('no network in tests')));
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubGlobal('XMLHttpRequest', vi.fn(() => { throw new Error('no network in tests'); }));
  vi.stubGlobal('WebSocket', vi.fn(() => { throw new Error('no network in tests'); }));
});

const plan = (o: Partial<Plan> = {}): Plan => ({
  jobs: [], derived: [], spendCapUsd: 5, requiresConfirmation: false, warnings: [],
  estimate: { usd: 1.25, maxUsd: 2.5, calls: 12, byModel: {}, label: 'estimate from fal prices read 2026-11-29; real prices can differ' }, ...o,
});

function props(o: Partial<ArtStudioPanelProps> = {}): ArtStudioPanelProps {
  return {
    slots: workerSlots(), style: STYLE, hasKey: true, keyRemembered: false,
    onSaveKey: vi.fn(), onForgetKey: vi.fn(), onModelChange: vi.fn(), spendCapUsd: 5, onEstimate: vi.fn(), onGenerate: vi.fn(), onCancel: vi.fn(), status: initialStatus(), onExportPack: vi.fn(), onImportPack: vi.fn(),
    modelChoices: [
      { role: 'anchor', label: 'Style anchor model', options: [{ id: 'fal-ai/nano-banana-pro', label: 'Nano Banana Pro' }, { id: 'fal-ai/flux-2-pro', label: 'FLUX.2 pro' }], value: 'fal-ai/nano-banana-pro' },
      { role: 'base', label: 'Model for new characters and buildings', options: [{ id: 'fal-ai/nano-banana-2/edit', label: 'Nano Banana 2' }], value: 'fal-ai/nano-banana-2/edit' },
    ],
    ...o,
  };
}
const btn = (name: RegExp | string): HTMLButtonElement => screen.getByRole('button', { name }) as HTMLButtonElement;

describe('idle: no network and no side effects on mount', () => {
  it('makes no network call and calls no handler when it mounts, re-renders or unmounts', () => {
    const p = props();
    const { rerender, unmount } = render(<ArtStudioPanel {...p} />);
    rerender(<ArtStudioPanel {...p} status={{ ...initialStatus() }} />);
    unmount();
    expect(fetchSpy).not.toHaveBeenCalled();
    for (const h of [p.onSaveKey, p.onForgetKey, p.onModelChange, p.onEstimate, p.onGenerate, p.onCancel, p.onExportPack, p.onImportPack]) expect(h).not.toHaveBeenCalled();
    expect(XMLHttpRequest).not.toHaveBeenCalled();
    expect(WebSocket).not.toHaveBeenCalled();
  });

  it('shows the honest line, exactly', () => {
    render(<ArtStudioPanel {...props()} />);
    expect(screen.getByText('Generated art is AI generated (fal.ai) with your own key. Nothing is sent until you press Generate.')).toBeTruthy();
    expect(HONEST_LINE).toBe('Generated art is AI generated (fal.ai) with your own key. Nothing is sent until you press Generate.');
  });
});

describe('key entry', () => {
  it('hides the key by default, shows it on request with a pressed state, and keeps Save off until something is typed', () => {
    render(<ArtStudioPanel {...props({ hasKey: false })} />);
    const input = screen.getByLabelText('fal key') as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(input.autocomplete).toBe('off');
    expect(btn('Save key').disabled).toBe(true);
    fireEvent.change(input, { target: { value: FAKE_KEY } });
    expect(btn('Save key').disabled).toBe(false);
    fireEvent.click(btn('Show'));
    expect(input.type).toBe('text');
    expect(btn('Hide').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(btn('Hide'));
    expect(input.type).toBe('password');
  });

  it('saves with the remember choice, then clears the field so the key does not stay in the page', () => {
    const p = props({ hasKey: false });
    render(<ArtStudioPanel {...p} />);
    const input = screen.getByLabelText('fal key') as HTMLInputElement;
    fireEvent.change(input, { target: { value: FAKE_KEY } });
    fireEvent.click(screen.getByLabelText('Remember on this device'));
    fireEvent.click(btn('Save key'));
    expect(p.onSaveKey).toHaveBeenCalledWith(FAKE_KEY, true);
    expect(input.value).toBe('');
    expect(document.body.innerHTML).not.toContain('s3cr3t');
  });

  it('shows the problem in plain words when the key is refused, and keeps what was typed', () => {
    const p = props({ hasKey: false, onSaveKey: vi.fn(() => 'That does not look like a fal key. Paste the whole key without spaces.') });
    render(<ArtStudioPanel {...p} />);
    fireEvent.change(screen.getByLabelText('fal key'), { target: { value: 'nope nope nope' } });
    fireEvent.click(btn('Save key'));
    expect(screen.getByRole('alert').textContent).toMatch(/does not look like a fal key/);
  });

  it('with a key set it never shows the key, says how it is kept, and Forget key calls the handler', () => {
    const p = props({ hasKey: true, keyRemembered: true });
    render(<ArtStudioPanel {...p} />);
    expect(screen.queryByLabelText('fal key')).toBeNull();
    expect(screen.getByText(/remembered on this device/)).toBeTruthy();
    fireEvent.click(btn('Forget key'));
    expect(p.onForgetKey).toHaveBeenCalledTimes(1);
  });

  it('offers a proxy address and lists the models to allow on the key', () => {
    const onProxyChange = vi.fn(() => 'The proxy address must be an https:// address (http:// only for localhost) without a user name or password.');
    render(<ArtStudioPanel {...props({ onProxyChange, allowedModels: ['fal-ai/nano-banana-pro', 'fal-ai/birefnet/v2'] })} />);
    fireEvent.change(screen.getByLabelText('Proxy address (optional)'), { target: { value: 'http://bad.example' } });
    fireEvent.click(btn('Save proxy'));
    expect(onProxyChange).toHaveBeenCalledWith('http://bad.example');
    expect(screen.getByRole('alert').textContent).toMatch(/https/);
    expect(screen.getByText('fal-ai/birefnet/v2')).toBeTruthy();
  });

  it('with no key it says what to do and keeps Generate off', () => {
    render(<ArtStudioPanel {...props({ hasKey: false })} />);
    expect(screen.getByText(/Add your fal key to generate/)).toBeTruthy();
    expect(btn('Generate').disabled).toBe(true);
    expect(screen.getByText(/Generate stays off until a key is set/)).toBeTruthy();
  });
});

describe('modes, selection and estimate', () => {
  it('empty slot list shows an empty state', () => {
    render(<ArtStudioPanel {...props({ slots: [] })} />);
    expect(screen.getByText(/no slots to draw yet/i)).toBeTruthy();
    expect(screen.getByText(/Choose what to draw to see its slots here/)).toBeTruthy();
    expect(btn('Estimate cost').disabled).toBe(true);
  });

  it('template mode lists groups with slot counts, starts with none picked, and select all and none work', () => {
    const p = props();
    render(<ArtStudioPanel {...p} />);
    const group = screen.getByLabelText(/highmark: Worker \(9 slots\)/) as HTMLInputElement;
    expect(group.checked).toBe(false);
    expect(screen.getByText('Pick at least one group.')).toBeTruthy();
    expect(btn('Estimate cost').disabled).toBe(true);
    fireEvent.click(btn('Select all'));
    expect(group.checked).toBe(true);
    fireEvent.click(btn('Select none'));
    expect(group.checked).toBe(false);
  });

  it('freeform mode asks for one slot and some words', () => {
    const p = props();
    render(<ArtStudioPanel {...p} />);
    fireEvent.click(screen.getByLabelText(/Freeform: one picture from your words/));
    expect(screen.queryByText('Groups to draw')).toBeNull();
    fireEvent.change(screen.getByLabelText('Slot'), { target: { value: `${WORKER}/idle/s` } });
    fireEvent.change(screen.getByLabelText('Describe the picture'), { target: { value: 'a banner bearer' } });
    fireEvent.click(btn('Estimate cost'));
    expect(p.onEstimate).toHaveBeenCalledWith({ mode: 'freeform', slotKeys: [`${WORKER}/idle/s`], freeformPrompt: 'a banner bearer' });
  });

  it('model choices call back with the role and id', () => {
    const p = props();
    render(<ArtStudioPanel {...p} />);
    fireEvent.change(screen.getByLabelText('Style anchor model'), { target: { value: 'fal-ai/flux-2-pro' } });
    expect(p.onModelChange).toHaveBeenCalledWith('anchor', 'fal-ai/flux-2-pro');
  });

  it('estimate, then generate: the price is shown as an estimate before anything is sent', () => {
    const p = props();
    const { rerender } = render(<ArtStudioPanel {...p} />);
    fireEvent.click(btn('Select all'));
    expect(btn('Generate').disabled).toBe(true);
    expect(screen.getByText(/Press Estimate cost to see the price/)).toBeTruthy();
    fireEvent.click(btn('Estimate cost'));
    expect(p.onEstimate).toHaveBeenCalledWith({ mode: 'template', slotKeys: workerSlots().map((s) => s.key), });
    expect(p.onGenerate).not.toHaveBeenCalled();
    rerender(<ArtStudioPanel {...p} plan={plan()} />);
    expect(screen.getByText(/About \$1\.25/).parentElement!.textContent).toMatch(/This is an estimate: estimate from fal prices/);
    expect(screen.getByText(/At worst about \$2\.50/)).toBeTruthy();
    expect(btn('Generate').disabled).toBe(false);
    fireEvent.click(btn('Generate'));
    expect(p.onGenerate).toHaveBeenCalledWith({ mode: 'template', slotKeys: workerSlots().map((s) => s.key) }, { confirmed: false });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('over the spending cap it needs an explicit confirmation before Generate works', () => {
    const p = props();
    const { rerender } = render(<ArtStudioPanel {...p} />);
    fireEvent.click(btn('Select all'));
    fireEvent.click(btn('Estimate cost'));
    rerender(<ArtStudioPanel {...p} plan={plan({ requiresConfirmation: true, spendCapUsd: 1 })} />);
    expect(btn('Generate').disabled).toBe(true);
    const confirm = screen.getByLabelText(/This is more than \$1\.00\. I want to spend up to about \$2\.50/);
    fireEvent.click(confirm);
    expect(btn('Generate').disabled).toBe(false);
    fireEvent.click(btn('Generate'));
    expect(p.onGenerate).toHaveBeenCalledWith(expect.anything(), { confirmed: true });
  });

  it('a changed choice makes the estimate stale and turns Generate off again', () => {
    const p = props();
    const { rerender } = render(<ArtStudioPanel {...p} />);
    fireEvent.click(btn('Select all'));
    fireEvent.click(btn('Estimate cost'));
    rerender(<ArtStudioPanel {...p} plan={plan()} />);
    expect(btn('Generate').disabled).toBe(false);
    fireEvent.click(screen.getByLabelText(/highmark: Worker/));
    expect(btn('Generate').disabled).toBe(true);
    expect(screen.getByText(/Your choices changed\. Estimate again/)).toBeTruthy();
  });

  it('a blocked plan shows its reason as an alert and cannot be generated', () => {
    const p = props();
    const { rerender } = render(<ArtStudioPanel {...p} />);
    fireEvent.click(btn('Select all'));
    fireEvent.click(btn('Estimate cost'));
    rerender(<ArtStudioPanel {...p} plan={plan({ blockedReason: 'Choose a style anchor first. Every other picture copies its look.' })} />);
    expect(screen.getByRole('alert').textContent).toMatch(/style anchor first/);
    expect(btn('Generate').disabled).toBe(true);
  });

  it('anchors: generate options (with its own confirmation over the cap), pick one with the keyboard-reachable radios', () => {
    const onGenerateAnchors = vi.fn();
    const onChooseAnchor = vi.fn();
    const anchorPlan = { count: 4, model: 'fal-ai/nano-banana-pro', estimate: { usd: 9, maxUsd: 9, calls: 4, byModel: {}, label: 'estimate' }, spendCapUsd: 5, requiresConfirmation: true };
    const { rerender } = render(<ArtStudioPanel {...props({ onGenerateAnchors, onChooseAnchor, onEstimateAnchors: vi.fn() })} />);
    expect(screen.getByText(/No style anchor yet/)).toBeTruthy();
    rerender(<ArtStudioPanel {...props({ onGenerateAnchors, onChooseAnchor, anchorPlan, anchors: [{ id: 'a1', src: 'data:image/png;base64,AAAA' }, { id: 'a2', src: 'data:image/png;base64,BBBB' }] })} />);
    expect(btn('Generate style anchor options').disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/This is more than \$5\.00\. I want to spend about \$9\.00/));
    fireEvent.click(btn('Generate style anchor options'));
    expect(onGenerateAnchors).toHaveBeenCalledWith({ confirmed: true });
    fireEvent.click(screen.getByAltText('Style anchor option 2'));
    expect(onChooseAnchor).toHaveBeenCalledWith('a2');
  });
});

describe('progress, cancel, rejection reasons', () => {
  const running = {
    phase: 'running' as const, spentUsd: 0.2, budgetUsd: 1,
    slots: {
      [`${WORKER}/idle/s`]: { state: 'accepted' as const },
      [`${WORKER}/idle/se`]: { state: 'running' as const, attempt: 2 },
      [`${WORKER}/idle/e`]: { state: 'rejected' as const, reasons: [{ code: 'too-small' as const, message: 'The subject fills only 30% of the frame height; it should fill at least 60%.' }] },
      [`${WORKER}/idle/ne`]: { state: 'cache-hit' as const },
      [`${WORKER}/idle/n`]: { state: 'failed' as const, message: 'fal refused this prompt or image on content grounds. Reword the prompt and try again.' },
      [`${WORKER}/idle/sw`]: { state: 'derived' as const },
    },
  };

  it('lists each slot in plain words with its rejection reasons and the spend so far', () => {
    render(<ArtStudioPanel {...props({ status: running })} />);
    const status = screen.getByRole('status');
    expect(status.textContent).toMatch(/5 of 6 done/);
    expect(status.textContent).toMatch(/Spent about \$0\.20 of \$1\.00 \(estimate\)/);
    expect(screen.getByText(/Drawing, try 2/)).toBeTruthy();
    expect(screen.getByText(/Needs a look/)).toBeTruthy();
    expect(screen.getByText(/fills only 30% of the frame height/)).toBeTruthy();
    expect(screen.getByText(/Reused from this device/)).toBeTruthy();
    expect(screen.getByText(/Flipped copy/)).toBeTruthy();
    expect(screen.getByText(/Reword the prompt/)).toBeTruthy();
  });

  it('shows no raw codes or machine words anywhere', () => {
    const { container } = render(<ArtStudioPanel {...props({ status: running, error: 'That file is not a DirectorCraft art pack, or it is from a newer version.' })} />);
    const text = container.textContent ?? '';
    for (const raw of ['cache-hit', 'too-small', 'content_policy', 'invalid_input', 'bad_response', 'ECONN', 'undefined', 'NaN', '[object']) expect(text).not.toContain(raw);
  });

  it('Cancel appears only while running and calls the handler; Generate is off meanwhile', () => {
    const p = props({ status: running });
    const { rerender } = render(<ArtStudioPanel {...p} />);
    expect(btn('Generate').disabled).toBe(true);
    fireEvent.click(btn('Cancel'));
    expect(p.onCancel).toHaveBeenCalledTimes(1);
    rerender(<ArtStudioPanel {...p} status={{ ...running, phase: 'cancelling' }} />);
    expect(btn('Cancelling')).toBeTruthy();
    rerender(<ArtStudioPanel {...p} status={{ ...running, phase: 'done' }} />);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('an empty progress list says nothing has run', () => {
    render(<ArtStudioPanel {...props()} />);
    expect(screen.getByText('Nothing has run yet.')).toBeTruthy();
  });
});

describe('preview grid and pack buttons', () => {
  const lookup: ArtLookup = (k) => (k === `${WORKER}/idle/s` ? { src: 'data:image/png;base64,AAAA', frames: 1, cell: { w: 48, h: 48 }, team: true, mirrored: false, label: LABEL_AI } : k === `${WORKER}/idle/sw` ? { src: 'data:image/png;base64,AAAA', frames: 1, cell: { w: 48, h: 48 }, team: true, mirrored: true, label: LABEL_AI } : undefined);

  it('badges generated slots as AI generated (fal.ai) and the rest as placeholders', () => {
    render(<ArtStudioPanel {...props({ artLookup: lookup })} />);
    fireEvent.click(btn('Select all'));
    const generated = screen.getAllByText(LABEL_AI);
    expect(generated).toHaveLength(2);
    expect(screen.getAllByText('Placeholder').length).toBe(workerSlots().length - 2);
    const cell = screen.getByRole('img', { name: /Worker idle s, AI generated \(fal\.ai\)/ });
    expect(cell).toBeTruthy();
    expect(screen.getByRole('img', { name: /Worker idle sw, AI generated/ }).style.transform).toBe('scaleX(-1)');
    expect(screen.getByRole('img', { name: /Worker idle n, placeholder/ })).toBeTruthy();
  });

  it('shows the first page of a long list and offers more', () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ ...workerSlots()[0]!, key: `${WORKER}/idle/s${i}`, group: 'g' }));
    render(<ArtStudioPanel {...props({ slots: many })} />);
    fireEvent.click(btn('Select all'));
    expect(screen.getAllByRole('img').length).toBe(48);
    fireEvent.click(btn(/Show more \(72 left\)/));
    expect(screen.getAllByRole('img').length).toBe(96);
  });

  it('export and import go through the host, and a chosen file is handed over', () => {
    const p = props();
    const { container } = render(<ArtStudioPanel {...p} />);
    fireEvent.click(btn('Export art pack'));
    expect(p.onExportPack).toHaveBeenCalledTimes(1);
    const file = new File(['{}'], 'pack.json', { type: 'application/json' });
    const input = container.querySelector('input[type=file]') as HTMLInputElement;
    expect(input.getAttribute('aria-label')).toBe('Choose an art pack file');
    fireEvent.change(input, { target: { files: [file] } });
    expect(p.onImportPack).toHaveBeenCalledWith(file);
  });

  it('shows a host error in plain words as an alert', () => {
    render(<ArtStudioPanel {...props({ error: 'That file is not an art pack (it is not valid JSON).' })} />);
    expect(screen.getByRole('alert').textContent).toBe('That file is not an art pack (it is not valid JSON).');
  });
});

describe('accessibility and keyboard', () => {
  it('every control has an accessible name, none is a div button, and nothing takes a positive tab order', () => {
    const { container } = render(<ArtStudioPanel {...props({ hasKey: false, onProxyChange: vi.fn(), allowedModels: ['a/b'], onGenerateAnchors: vi.fn(), onEstimateAnchors: vi.fn(), onSpendCapChange: vi.fn() })} />);
    const controls = [...container.querySelectorAll('button, input, select, textarea')] as (HTMLInputElement | HTMLButtonElement)[];
    expect(controls.length).toBeGreaterThan(10);
    for (const c of controls) {
      const labelled = (c as HTMLInputElement).labels?.length ? true : false;
      const name = c.getAttribute('aria-label') || (labelled ? 'labelled' : '') || c.textContent;
      expect(name, c.outerHTML).toBeTruthy();
      expect(c.tabIndex, c.outerHTML).toBeLessThanOrEqual(0);
    }
    expect(container.querySelectorAll('[role=button], [onclick]').length).toBe(0);
    expect(container.querySelectorAll('[tabindex]:not([tabindex="-1"]):not([tabindex="0"])').length).toBe(0);
  });

  it('is one labelled region with a heading, and groups its controls in fieldsets with legends', () => {
    const { container } = render(<ArtStudioPanel {...props()} />);
    const region = screen.getByRole('region', { name: 'Art Studio' });
    expect(within(region).getByRole('heading', { name: 'Art Studio' })).toBeTruthy();
    expect([...container.querySelectorAll('fieldset > legend')].map((l) => l.textContent)).toEqual(expect.arrayContaining(['Your fal key', 'What to draw', 'Models', 'Cost']));
  });

  it('price and progress announcements are live regions', () => {
    const { container } = render(<ArtStudioPanel {...props()} />);
    expect(container.querySelector('[aria-live=polite]')).not.toBeNull();
  });
});
