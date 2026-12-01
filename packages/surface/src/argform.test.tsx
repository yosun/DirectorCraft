import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createMemoryStore, createFixtureDomain, type Core, type DomainRegistration } from '@directorcraft/core';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState, surfaceArgs } from './index';
import { humanIssue, initialValues, paramFields, parseParams } from './params';

afterEach(cleanup);
const RAW_ZOD = /expected \w+, received|Invalid input|Too small|Too big|Invalid option|undefined/;

describe('args schema introspection', () => {
  const schema = z.object({
    name: z.string().min(3).max(10).regex(/^[a-z]+$/, 'use only lowercase letters').describe('bucket name'),
    size: z.number().int().min(1).max(4).default(3),
    kind: z.enum(['x', 'y']),
    on: z.boolean().default(false),
    nick: z.string().optional(),
  });
  it('derives label, bounds, defaults and optionality', () => {
    const f = Object.fromEntries(paramFields(schema).map((x) => [x.name, x]));
    expect(f.name).toMatchObject({ kind: 'text', label: 'bucket name', optional: false });
    expect(f.size).toMatchObject({ kind: 'number', min: 1, max: 4, integer: true, default: 3, optional: true });
    expect(f.kind).toMatchObject({ kind: 'enum', options: ['x', 'y'], optional: false });
    expect(f.nick).toMatchObject({ optional: true });
    expect(initialValues(paramFields(schema))).toEqual({ size: 3, on: false });
  });
  it('validation text is plain words, never raw Zod text', () => {
    const cases: Record<string, unknown>[] = [{}, { name: '' }, { name: 'ab', kind: 'x' }, { name: 'abcdefghijk', kind: 'x' }, { name: 'ABC', kind: 'x' }, { name: 'abc', kind: 'z' }, { name: 'abc', kind: 'x', size: 9 }, { name: 'abc', kind: 'x', size: 0 }, { name: 'abc', kind: 'x', size: 2.5 }, { name: 'abc', kind: 'x', size: 'many' }];
    for (const c of cases) {
      const r = parseParams(schema, c);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        for (const m of Object.values(r.fieldErrors)) expect(m, JSON.stringify(c)).not.toMatch(RAW_ZOD);
        expect(r.error.length).toBeGreaterThan(5);
      }
    }
    const msg = (c: Record<string, unknown>) => {
      const r = parseParams(schema, c);
      return r.ok ? '' : Object.values(r.fieldErrors).join(' | ');
    };
    expect(msg({})).toContain('Bucket name is required.');
    expect(msg({ name: 'ab', kind: 'x' })).toContain('Bucket name needs at least 3 characters.');
    expect(msg({ name: 'ABC', kind: 'x' })).toBe('use only lowercase letters');
    expect(msg({ name: 'abc', kind: 'x', size: 9 })).toBe('Size must be at most 4.');
    expect(msg({ name: 'abc', kind: 'z' })).toContain('Kind: pick one of x, y.');
  });
  it('a bound that is not allowed itself reads "more than", not "at least" (RA1 L-1: duration 0)', () => {
    const positive = z.object({ duration: z.number().positive().describe('Move duration (seconds)') });
    const r = parseParams(positive, { duration: 0 });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.fieldErrors.duration).toBe('Move duration (seconds) must be more than 0.');
    expect(parseParams(positive, { duration: 0.01 }).ok).toBe(true);
    const negative = z.object({ drop: z.number().negative().describe('Drop') });
    expect(Object.values((parseParams(negative, { drop: 0 }) as { fieldErrors: Record<string, string> }).fieldErrors)).toEqual(['Drop must be less than 0.']);
  });
  it('keeps an author-written message that starts with "Invalid"', () => {
    expect(humanIssue({ code: 'invalid_format', message: 'Invalid bucket name: use lowercase letters' }, 'name')).toBe('Invalid bucket name: use lowercase letters');
  });
});

describe('command card argument form', () => {
  const mk = (extra?: Partial<DomainRegistration>): Core => createCore({ registrations: [{ ...createSurfaceFixtureDomain(), ...extra }], clock: { now: () => 0 }, ids: createCounterIds(), store: createMemoryStore() });
  const lastArgs = (core: Core) => Object.values(core.getState().ledger.commands).filter((r) => r.payload).at(-1)!.payload!.args;

  it('a capability with required args opens a form prefilled with defaults, validates in plain words, and runs with the typed value', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    act(() => vs.set({ selection: ['u1'] }));
    fireEvent.click(screen.getByTestId('card-scale'));
    const form = screen.getByTestId('arg-form');
    expect(form.getAttribute('data-capability')).toBe('scale');
    // opening the form shows no error yet
    expect(screen.queryByTestId('arg-error-size')).toBeNull();
    fireEvent.click(screen.getByTestId('arg-submit'));
    expect(screen.getByTestId('arg-error-size').textContent).toBe('Size is required.');
    expect(core.probe.stats().commandsAccepted).toBe(0);
    fireEvent.change(screen.getByTestId('arg-size'), { target: { value: '9' } });
    expect(screen.getByTestId('arg-error-size').textContent).toBe('Size must be at most 4.');
    expect(screen.getByTestId('arg-size').getAttribute('max')).toBe('4');
    fireEvent.change(screen.getByTestId('arg-size'), { target: { value: '3' } });
    expect(screen.queryByTestId('arg-error-size')).toBeNull();
    fireEvent.click(screen.getByTestId('arg-submit'));
    expect(lastArgs(core)).toEqual({ size: 3 });
    expect(screen.queryByTestId('arg-form')).toBeNull(); // closes after a successful run
  });

  it('Options on a card that runs by default sets values that go into the same payload (card and right-click path)', () => {
    const core = mk();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
    act(() => vs.set({ selection: ['u1'] }));
    fireEvent.click(screen.getByTestId('card-options-move'));
    expect((screen.getByTestId('arg-duration') as HTMLInputElement).value).toBe('4'); // default prefilled
    fireEvent.change(screen.getByTestId('arg-duration'), { target: { value: '7' } });
    fireEvent.click(screen.getByTestId('arg-submit')); // targeted: arms with the typed value
    expect(vs.get().armed).toMatchObject({ capability: 'move', args: { duration: 7 } });
    expect(screen.getByTestId('arg-armed').textContent).toContain('click the point');
    // a card click with the draft kept also uses 7
    act(() => vs.set({ armed: null, formCap: null }));
    fireEvent.click(screen.getByTestId('card-move'));
    expect(vs.get().armed).toMatchObject({ args: { duration: 7 } });
  });

  it('a registered surface-args UI replaces the derived fields and still gets validated', () => {
    const base = createFixtureDomain({});
    const reg = mk({
      resources: [
        ...(createSurfaceFixtureDomain().resources ?? []),
        surfaceArgs({
          capabilityId: 'link',
          render: ({ value, onChange, errors, selection }) => (
            <div data-testid="custom-args">
              <span data-testid="custom-sel">{selection.join(',')}</span>
              <button type="button" onClick={() => onChange({ ...value, from: 'u1', to: 'u2' })}>pick</button>
              <span data-testid="custom-err">{errors.from ?? ''}</span>
            </div>
          ),
        }),
      ],
    });
    expect(base).toBeTruthy();
    const vs = createSurfaceViewState('fx');
    render(<DirectorSurface core={reg} theme="neutral" viewState={vs} />);
    act(() => vs.set({ selection: ['u1'] }));
    fireEvent.click(screen.getByTestId('card-link'));
    expect(screen.getByTestId('custom-args')).toBeTruthy();
    expect(screen.queryByTestId('arg-from')).toBeNull();
    expect(screen.getByTestId('custom-sel').textContent).toBe('u1');
    fireEvent.click(screen.getByTestId('arg-submit'));
    expect(screen.getByTestId('custom-err').textContent).toBe('From is required.');
    fireEvent.click(screen.getByText('pick'));
    fireEvent.click(screen.getByTestId('arg-submit'));
    expect(lastArgs(reg)).toEqual({ from: 'u1', to: 'u2' });
  });
});

describe('palette', () => {
  it('starts clean, speaks plain words, and closes after a successful create', () => {
    const core = createCore({ registrations: [createSurfaceFixtureDomain()], clock: { now: () => 0 }, ids: createCounterIds(), store: createMemoryStore() });
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    fireEvent.click(screen.getByTestId('palette-toggle'));
    fireEvent.click(screen.getByTestId('palette-item-bucket'));
    expect(screen.queryByTestId('param-error')).toBeNull();
    expect(screen.getByTestId('palette-needs-input')).toBeTruthy();
    fireEvent.change(screen.getByTestId('param-name'), { target: { value: 'ab' } });
    expect(screen.getByTestId('param-error').textContent).not.toMatch(RAW_ZOD);
    expect(screen.getByTestId('param-error').textContent).toBe('Name needs at least 3 characters.');
  });

  it('is hidden when the domain has nothing to build', () => {
    const reg = createSurfaceFixtureDomain();
    const core = createCore({ registrations: [{ ...reg, archetypes: (reg.archetypes ?? []).map((a) => ({ ...a, createCapability: undefined })) }], clock: { now: () => 0 }, ids: createCounterIds(), store: createMemoryStore() });
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    expect(screen.queryByTestId('palette-toggle')).toBeNull();
  });
});
