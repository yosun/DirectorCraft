import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createMemoryStore, type Core } from '@directorcraft/core';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState } from './index';
import { explainEligibility, withIssues } from './logic';

afterEach(cleanup);
const mk = (): Core => createCore({ registrations: [createSurfaceFixtureDomain()], clock: { now: () => 0 }, ids: createCounterIds(), store: createMemoryStore() });
const FORBIDDEN = /no-op|no-target|ineligible/i;

describe('rejected arguments read as what is wrong, without the card name or field path (RA1 L-7)', () => {
  it('drops `invalid arguments for "..."` and the `size:` prefix; other reasons keep their text', () => {
    expect(withIssues('invalid arguments for "Reinforce to 3"', ['size: fleet maximum is 4 units (unit weight 1)'])).toBe('Fleet maximum is 4 units (unit weight 1).');
    expect(withIssues('invalid arguments for "Assign documents"', ['documents.0: Document is gone.', '<root>: Pick a worker'])).toBe('Document is gone. Pick a worker.');
    expect(withIssues('Document D5 is not available.', ['x: y'])).toBe('Document D5 is not available.: x: y');
    expect(withIssues('plain')).toBe('plain');
  });
});

describe('reason strings', () => {
  it('no surface source file contains the internal words no-op, no-target or ineligible in code or strings', () => {
    const dir = __dirname;
    const files = readdirSync(dir).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f));
    expect(files.length).toBeGreaterThan(8);
    for (const f of files) {
      const code = readFileSync(join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      expect(code.match(FORBIDDEN), `${f} contains an internal word`).toBeNull();
    }
  });

  it('selection requirements read as what to do', () => {
    const core = mk();
    const cap = core.registry.capability('fx', 'move')! as never;
    const name = (id: string) => core.registry.archetype('fx', id)?.name ?? id;
    const none = explainEligibility(cap, [], core.view(), 'fx', 'operator', name);
    expect(none).toMatchObject({ ok: false });
    expect(!none.ok && none.reason).toBe('Select a Unit first: click it on the map, or drag a box around it.');
    expect(explainEligibility(cap, ['u1'], core.view(), 'fx', 'operator', name)).toEqual({ ok: true });
    core.dispatch({ commandId: 'b', domain: 'fx', capability: 'create-bucket', args: { name: 'my-bucket' }, entityIds: [] });
    const bucket = core.view().entities({ archetype: 'bucket' })[0]!.id;
    const wrong = explainEligibility(cap, [bucket], core.view(), 'fx', 'operator', name);
    expect(!wrong.ok && wrong.reason).toContain('my-bucket is a Bucket, but this command works on Unit');
    expect(!wrong.ok && wrong.entityIds).toEqual([bucket]);
  });
});

describe('selection requirement names', () => {
  it('two archetypes with the same name read once, different names still read "A or B"', () => {
    const core = mk();
    const names: Record<string, string> = { a: 'EC2 Instance', b: 'EC2 Instance', c: 'Volume' };
    const name = (id: string) => names[id] ?? id;
    const cap = (archetypes: string[]) => ({ selection: { min: 1, archetypes } }) as never;
    const reason = (archetypes: string[]) => {
      const r = explainEligibility(cap(archetypes), [], core.view(), 'fx', 'operator', name);
      return !r.ok ? r.reason : '';
    };
    expect(reason(['a', 'b'])).toBe('Select an EC2 Instance first: click it on the map, or drag a box around it.');
    expect(reason(['a', 'c'])).toBe('Select an EC2 Instance or Volume first: click it on the map, or drag a box around it.');
  });
});

describe('failures read in plain words near the action, with the entity highlighted', () => {
  it('a card for a command that cannot run shows its reason on the card itself', () => {
    render(<DirectorSurface core={mk()} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    const card = screen.getByTestId('card-move');
    expect(card.getAttribute('data-eligible')).toBe('false');
    expect(card.getAttribute('data-reason')).toContain('Select a Unit first');
    expect(card.textContent).toContain('Select a Unit first');
  });

  it('right-click with nothing selected explains what to do (not "no eligible command")', () => {
    const core = mk();
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    fireEvent.contextMenu(screen.getByTestId('viewport'), { clientX: 200, clientY: 200 });
    const toast = screen.getByTestId('failure-toast');
    expect(toast.textContent).toContain('Nothing is selected');
    expect(toast.textContent).not.toMatch(FORBIDDEN);
    expect(screen.getByTestId('result-reason').textContent).toContain('Nothing is selected');
    expect(core.probe.stats().commandsAccepted).toBe(0);
  });

  it('right-click with a selection no command accepts names the cause and flags the entity', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    act(() => void core.dispatch({ commandId: 'b', domain: 'fx', capability: 'create-bucket', args: { name: 'my-bucket' }, entityIds: [] }));
    const bucket = core.view().entities({ archetype: 'bucket' })[0]!.id;
    act(() => vs.set({ selection: [bucket] }));
    fireEvent.contextMenu(screen.getByTestId('viewport'), { clientX: 200, clientY: 200 });
    expect(screen.getByTestId('failure-toast').textContent).toContain('Move cannot run: my-bucket is a Bucket');
    expect(screen.getByTestId('surface').getAttribute('data-flagged-ids')).toBe(bucket);
    // the highlight and the message go away when the selection changes
    act(() => vs.set({ selection: ['u1'] }));
    expect(screen.queryByTestId('failure-toast')).toBeNull();
    expect(screen.getByTestId('surface').getAttribute('data-flagged-ids')).toBe('');
  });

  it('a rejected card command shows the cause on the Commands card, and flags the offending unit', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    act(() => vs.set({ selection: ['u3'] }));
    fireEvent.click(screen.getByTestId('card-heavy'));
    expect(screen.getByTestId('card-note').textContent).toContain('Unit 3 is busy');
    expect(screen.getByTestId('surface').getAttribute('data-flagged-ids')).toBe('u3');
  });

  it('a typed phrase that is no command says what to try', () => {
    render(<DirectorSurface core={mk()} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    fireEvent.change(screen.getByTestId('shortcuts-input'), { target: { value: 'dance' } });
    fireEvent.submit(screen.getByTestId('shortcuts-input').closest('form')!);
    expect(screen.getByTestId('result-reason').textContent).toBe('“dance” is not a command shortcut. Try: move group 1 to mark B');
  });
});
