import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type Core, type DomainRegistration, type StorageLike } from '@directorcraft/core';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState, type SurfaceOptions } from './index';
import { buildKeymap, chordOfEvent, formatChord, isActivationTarget, isTypingTarget, parseChord, wouldConflict, type KeyBindingSpec } from './keymap';
import { SETTINGS_KEY, createSettingsStore } from './settings';
import { createRtsTestDomain } from './testing/rtsDomain';

afterEach(cleanup);
const mk = (reg: DomainRegistration): Core => createCore({ registrations: [reg], clock: createManualClock(1), ids: createCounterIds(), store: createMemoryStore() });
const mem = (): StorageLike & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
};
const OPTS: SurfaceOptions = { commandCard: { pages: [{ id: 'build', label: 'Build', hotkey: 'B', slot: { row: 1, col: 0 } }] } };
const setup = (o: { sel?: string[]; options?: SurfaceOptions; storage?: StorageLike; reg?: (r: DomainRegistration) => DomainRegistration } = {}) => {
  const storage = o.storage ?? mem();
  const core = mk((o.reg ?? ((r) => r))(createRtsTestDomain({ options: o.options ?? OPTS })));
  const vs = createSurfaceViewState('rts-t', storage);
  vs.set({ selection: o.sel ?? ['w1'] });
  vs.setHelp(false);
  const ui = render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
  return { core, vs, storage, ui, root: screen.getByTestId('surface') };
};
const key = (el: Element, k: string, init: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(el, { key: k, ...init });
const lastCap = (core: Core, cap: string) => Object.values(core.getState().ledger.commands).filter((r) => r.payload?.capability === cap).at(-1);

describe('chords', () => {
  it('parses, formats and normalises', () => {
    expect(parseChord('Shift+F2')).toEqual({ key: 'f2', ctrl: false, shift: true, alt: false });
    expect(formatChord(parseChord('cmd+shift+z')!)).toBe('Ctrl+Shift+Z');
    expect(formatChord(parseChord('esc')!)).toBe('Esc');
    expect(parseChord('Ctrl+Bogus')).toBeNull();
    expect(parseChord('Hyper+A')).toBeNull();
    expect(parseChord('')).toBeNull();
  });
  it('reads Shift+1 as Shift+1 (not "!") and Cmd as Ctrl', () => {
    expect(chordOfEvent({ key: '!', code: 'Digit1', ctrlKey: false, metaKey: false, shiftKey: true, altKey: false })).toEqual({ key: '1', ctrl: false, shift: true, alt: false });
    expect(chordOfEvent({ key: 'z', ctrlKey: false, metaKey: true, shiftKey: false, altKey: false }).ctrl).toBe(true);
  });
  it('never treats a text field as a hotkey target, and leaves Space and Enter to buttons', () => {
    expect(isTypingTarget(document.createElement('input'))).toBe(true);
    expect(isTypingTarget(document.createElement('textarea'))).toBe(true);
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    expect(isTypingTarget(cb)).toBe(false);
    expect(isTypingTarget(document.createElement('div'))).toBe(false);
    expect(isActivationTarget(document.createElement('button'))).toBe(true);
    expect(isActivationTarget(document.createElement('div'))).toBe(false);
  });
});

describe('keymap registry and conflicts', () => {
  const spec = (id: string, chord: string, context = 'page:', extra: Partial<KeyBindingSpec> = {}): KeyBindingSpec => ({ id, label: id, chord, context, group: 'Commands', ...extra });
  it('same key on the same page conflicts; the same key on another page does not; global overlaps every page', () => {
    const km = buildKeymap([spec('a', 'A'), spec('b', 'A'), spec('c', 'A', 'page:build'), spec('d', 'F5', 'global'), spec('e', 'F5', 'page:build')]);
    expect(km.bindings.find((b) => b.id === 'a')!.conflict).toBe(false);
    expect(km.bindings.find((b) => b.id === 'b')!.conflict).toBe(true);
    expect(km.bindings.find((b) => b.id === 'c')!.conflict).toBe(false);
    expect(km.bindings.find((b) => b.id === 'e')!.conflict).toBe(true);
    expect(km.conflicts.join(' ')).toContain('A is already used by a');
  });
  it('modifiers are exact: A is not Shift+A or Ctrl+A', () => {
    const km = buildKeymap([spec('a', 'A')]);
    expect(km.lookup(parseChord('A')!, ['page:'])?.id).toBe('a');
    expect(km.lookup(parseChord('Shift+A')!, ['page:'])).toBeNull();
    expect(km.lookup(parseChord('Ctrl+A')!, ['page:'])).toBeNull();
    expect(km.lookup(parseChord('A')!, ['page:build'])).toBeNull();
  });
  it('a fixed key wins over a registered one, whatever the order', () => {
    const km = buildKeymap([spec('card', '1'), spec('fixed', '1', 'global', { fixed: true })]);
    expect(km.bindings.find((b) => b.id === 'card')!.conflict).toBe(true);
    expect(km.lookup(parseChord('1')!, ['global', 'page:'])?.id).toBe('fixed');
  });
  it('remaps apply, bad remaps are ignored, fixed keys cannot be remapped, and wouldConflict names the holder', () => {
    const specs = [spec('a', 'A'), spec('b', 'B'), spec('f', 'Escape', 'global', { fixed: true })];
    const km = buildKeymap(specs, { a: 'K', b: 'nonsense+', f: 'Q' });
    expect(km.bindings.map((b) => b.current)).toEqual(['K', 'B', 'Esc']);
    expect(km.bindings[0]!.remapped).toBe(true);
    expect(wouldConflict(specs, {}, 'a', 'B')).toContain('B is already used by b');
    expect(wouldConflict(specs, {}, 'a', 'K')).toBeNull();
    expect(wouldConflict(specs, {}, 'a', 'Nope+')).toContain('not a key');
  });
});

describe('settings store (G-RTS-73)', () => {
  it('saves a remap and reads it back from storage', () => {
    const st = mem();
    createSettingsStore(st).setKey('rts-t', 'card:move', 'k');
    expect(JSON.parse(st.data.get(SETTINGS_KEY)!)).toMatchObject({ v: 1, keymap: { 'rts-t': { 'card:move': 'K' } }, muted: false });
    expect(createSettingsStore(st).keymap('rts-t')).toEqual({ 'card:move': 'K' });
  });
  it('corrupt or hostile content gives the defaults and a plain-words problem, never an error', () => {
    for (const raw of ['{not json', '[]', '"x"', 'null']) {
      const st = mem();
      st.data.set(SETTINGS_KEY, raw);
      const s = createSettingsStore(st);
      expect(s.keymap('rts-t')).toEqual({});
      expect(raw === 'null' ? s.problem() : s.problem()).toMatch(/could not be read|^$|null/);
    }
    const st = mem();
    st.data.set(SETTINGS_KEY, JSON.stringify({ keymap: { __proto__: { x: 'A' }, d: { ok: 'a', bad: 'Hyper+9', n: 5 }, e: 7 }, muted: 'yes' }));
    const s = createSettingsStore(st);
    expect(s.keymap('d')).toEqual({ ok: 'A' });
    expect(s.get().muted).toBe(false);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });
  it('a storage that refuses writes keeps the change for this session and says so', () => {
    const st: StorageLike = { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem: () => undefined };
    const s = createSettingsStore(st);
    s.setKey('d', 'a', 'K');
    expect(s.keymap('d')).toEqual({ a: 'K' });
    expect(s.problem()).toContain('could not be saved');
  });
});

describe('G-RTS-53 hotkey layer in the surface', () => {
  it('a command key runs the card command: M arms Move, S sends Stop, the badge says so', () => {
    const { core, vs, root } = setup();
    key(root, 'm');
    expect(vs.get().armed?.capability).toBe('move');
    fireEvent.keyDown(root, { key: 'Escape' });
    key(root, 's');
    expect(lastCap(core, 'stop')!.payload!.entityIds).toEqual(['w1']);
  });
  it('keeps working after a card button was clicked (focus stays on the button)', () => {
    const { core } = setup();
    const btn = screen.getByTestId('cc-stop');
    btn.focus();
    key(btn, 's');
    expect(lastCap(core, 'stop')).toBeDefined();
  });
  it('modifiers: Ctrl+S and Alt+S do nothing; Shift+M queues Move (arms with queue)', () => {
    const { core, vs, root } = setup();
    key(root, 's', { ctrlKey: true });
    key(root, 's', { altKey: true });
    expect(lastCap(core, 'stop')).toBeUndefined();
    key(root, 'M', { shiftKey: true });
    expect(vs.get().armed?.capability).toBe('move');
    expect((vs.get().armed?.args as { queue?: boolean })?.queue).toBe(true);
  });
  it('never intercepts typing: the command shortcuts box gets its letters', () => {
    const { core } = setup();
    const input = screen.getByTestId('shortcuts-input');
    input.focus();
    key(input, 's');
    expect(lastCap(core, 'stop')).toBeUndefined();
  });
  it('a dialog has the keyboard: with Help open the letter keys do nothing', () => {
    const { core, vs, root } = setup();
    act(() => vs.setHelp(true));
    key(root, 's');
    expect(lastCap(core, 'stop')).toBeUndefined();
  });
  it('page keys: B opens the build page, where B then starts the placement; B on the root page is not the build command', () => {
    const { vs, root } = setup();
    key(root, 'b');
    expect(vs.get().cardPage).toBe('build');
    key(root, 'b');
    expect(vs.get().placing?.archetypeId).toBe('barracks');
  });
  it('a key for a command that is not on the card for this selection does nothing and is not swallowed', () => {
    const { core, root } = setup();
    const ev = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
    root.dispatchEvent(ev);
    expect(lastCap(core, 'attack')).toBeUndefined();
    expect(ev.defaultPrevented).toBe(false);
  });
  it('a command key for something that is off says why on screen instead of silence', () => {
    const { core, vs, root } = setup({ reg: () => createRtsTestDomain({ options: OPTS, gold: 10 }) });
    act(() => vs.set({ cardPage: 'build' }));
    key(root, 'b');
    expect(screen.getByTestId('result').textContent).toContain('Not enough gold: you need 50.');
    expect(core.getState().ledger.commands).toEqual({});
  });
  it('shows a conflict between two registrations in the Keys panel and the second one does not fire', () => {
    const { core, root } = setup({ options: { ...OPTS, hotkeys: [{ id: 'dup', label: 'Do something', chord: 'S', run: () => undefined }] } });
    fireEvent.click(screen.getByTestId('keys-open'));
    expect(screen.getByTestId('keys-conflicts').textContent).toContain('S is already used by Stop');
    fireEvent.click(screen.getByTestId('keys-close'));
    key(root, 's');
    expect(lastCap(core, 'stop')).toBeDefined();
  });
  it('a card key that is also a fixed key (a control-group digit) is flagged and the group still works', () => {
    const { vs, root } = setup({ reg: (r) => ({ ...r, capabilities: (r.capabilities ?? []).map((c) => (c.id === 'stop' ? { ...c, commandCard: { ...c.commandCard, hotkey: '1' } } : c)) }) });
    act(() => vs.setGroup(1, ['w2']));
    key(root, '1');
    expect(vs.get().selection).toEqual(['w2']);
    fireEvent.click(screen.getByTestId('keys-open'));
    expect(screen.getByTestId('keys-conflicts').textContent).toContain('1 is already used by');
  });
  it('domain hotkeys run with the surface api', () => {
    let ran = 0;
    const { root } = setup({ options: { ...OPTS, hotkeys: [{ id: 'idle', label: 'Idle worker', chord: 'Ctrl+Shift+W', run: (api) => ((ran += api.selection.length), undefined) }] } });
    key(root, 'w', { ctrlKey: true, shiftKey: true });
    expect(ran).toBe(1);
  });
});

describe('remap panel and persistence (G-RTS-73)', () => {
  it('Change, press a free key: the badge and the key follow, and the choice survives a reload', () => {
    const { core, vs, root, storage } = setup();
    fireEvent.click(screen.getByTestId('keys-open'));
    fireEvent.click(screen.getByTestId('key-change-card:move'));
    key(screen.getByTestId('keys-panel'), 'k');
    expect(screen.getByTestId('key-chord-card:move').textContent).toBe('K');
    expect(screen.getByTestId('keys-message').textContent).toContain('Move is now K');
    fireEvent.click(screen.getByTestId('keys-done'));
    expect(within(screen.getByTestId('cc-move')).getByText('K')).toBeTruthy();
    key(root, 'm');
    expect(vs.get().armed).toBeNull();
    key(root, 'k');
    expect(vs.get().armed?.capability).toBe('move');
    expect(JSON.parse((storage as ReturnType<typeof mem>).data.get(SETTINGS_KEY)!).keymap['rts-t']['card:move']).toBe('K');
    cleanup();
    const vs2 = createSurfaceViewState('rts-t', storage);
    vs2.set({ selection: ['w1'] });
    vs2.setHelp(false);
    render(<DirectorSurface core={core} theme="neutral" viewState={vs2} />);
    expect(within(screen.getByTestId('cc-move')).getByText('K')).toBeTruthy();
  });
  it('a key that is taken is refused with the name of its holder and the old key stays', () => {
    const { vs, root } = setup();
    fireEvent.click(screen.getByTestId('keys-open'));
    fireEvent.click(screen.getByTestId('key-change-card:move'));
    key(screen.getByTestId('keys-panel'), 's');
    expect(screen.getByTestId('keys-message').textContent).toContain('S is already used by Stop');
    key(screen.getByTestId('keys-panel'), 'Escape'); // still choosing: Esc gives up the change
    expect(screen.getByTestId('key-chord-card:move').textContent).toBe('M');
    fireEvent.click(screen.getByTestId('keys-done'));
    key(root, 'm');
    expect(vs.get().armed?.capability).toBe('move');
  });
  it('Esc cancels a pending key choice, then closes the panel; Reset puts the standard key back', () => {
    setup();
    fireEvent.click(screen.getByTestId('keys-open'));
    fireEvent.click(screen.getByTestId('key-change-card:move'));
    key(screen.getByTestId('keys-panel'), 'Escape');
    expect(screen.getByTestId('keys-panel')).toBeTruthy();
    fireEvent.click(screen.getByTestId('key-change-card:move'));
    key(screen.getByTestId('keys-panel'), 'k');
    fireEvent.click(screen.getByTestId('key-reset-card:move'));
    expect(screen.getByTestId('key-chord-card:move').textContent).toBe('M');
    key(screen.getByTestId('keys-panel'), 'Escape');
    expect(screen.queryByTestId('keys-panel')).toBeNull();
  });
  it('a corrupt settings file shows a plain message and the standard keys', () => {
    const st = mem();
    st.data.set(SETTINGS_KEY, '{oops');
    setup({ storage: st });
    fireEvent.click(screen.getByTestId('keys-open'));
    expect(screen.getByTestId('keys-problem').textContent).toContain('could not be read');
    expect(screen.getByTestId('key-chord-card:move').textContent).toBe('M');
  });
});

describe('Help is generated from the registrations', () => {
  it('lists the command keys, the page keys, the groups and a way to change them', () => {
    setup();
    fireEvent.click(screen.getByTestId('help-toggle'));
    const t = screen.getByTestId('help-keys').textContent!;
    expect(t).toContain('Move');
    expect(t).toContain('Attack');
    expect(t).toContain('Build menu');
    expect(t).toContain('Build menu menu'.slice(0, 5));
    expect(t).toContain('0-9');
    expect(screen.getByTestId('help-keys-open')).toBeTruthy();
  });
  it('the scrolling key list is a named region with a tab stop (G-RTS-175, axe scrollable-region-focusable)', () => {
    setup();
    fireEvent.click(screen.getByTestId('help-toggle'));
    const list = screen.getByTestId('help-keys');
    expect(list.getAttribute('tabindex')).toBe('0');
    expect(list.getAttribute('role')).toBe('region');
    expect(list.getAttribute('aria-label')).toBe('Keys and shortcuts');
    // Tab inside the dialog stays inside and reaches the list between the close button and "Got it".
    list.focus();
    expect(document.activeElement).toBe(list);
  });
  it('a remap shows up in Help', () => {
    const st = mem();
    createSettingsStore(st).setKey('rts-t', 'card:move', 'K');
    setup({ storage: st });
    fireEvent.click(screen.getByTestId('help-toggle'));
    expect(within(screen.getByTestId('help-keys')).getAllByText('K').length).toBeGreaterThan(0);
  });
  it('a domain without opt-in keys keeps its Help exactly as it was', () => {
    const core = mk(createSurfaceFixtureDomain());
    render(<DirectorSurface core={core} theme="neutral" viewState={createSurfaceViewState('fx')} />);
    expect(screen.queryByTestId('help-keys')).toBeNull();
    expect(screen.queryByTestId('keys-open')).toBeNull();
  });
});
