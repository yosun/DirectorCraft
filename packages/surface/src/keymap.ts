/**
 * Keymap (G-RTS-53): chords, a registry built from the capabilities' hotkeys plus the surface's own keys, conflict detection and the
 * player's remaps. Pure: no DOM, no React. The surface turns a keydown into a chord and asks the keymap what it means.
 */

export interface Chord {
  /** Lower-case key name: a letter or digit, `f1`..`f12`, `escape`, `enter`, `space`, `tab`, `arrowleft`, ... */
  readonly key: string;
  /** Ctrl or Cmd (one modifier on purpose: a Mac player's Cmd+1 is a PC player's Ctrl+1). */
  readonly ctrl: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
}

const ALIASES: Record<string, string> = {
  esc: 'escape',
  return: 'enter',
  ' ': 'space',
  spacebar: 'space',
  del: 'delete',
  left: 'arrowleft',
  right: 'arrowright',
  up: 'arrowup',
  down: 'arrowdown',
  pgup: 'pageup',
  pgdn: 'pagedown',
};
const MODS = new Set(['ctrl', 'control', 'cmd', 'command', 'meta', 'mod', 'shift', 'alt', 'option']);
const NAMED = /^(f([1-9]|1[0-2])|escape|enter|space|tab|backspace|delete|home|end|pageup|pagedown|insert|pause|arrow(left|right|up|down))$/;

/** Parse "Ctrl+Shift+F2", "a", "Escape". Returns null for text that is not a chord. */
export function parseChord(text: string): Chord | null {
  const parts = text.split('+').map((p) => p.trim());
  if (text.trim() === '+' || text.endsWith('++')) parts.splice(parts.length - 2, 2, '+');
  const keyPart = parts.pop();
  if (!keyPart) return null;
  let ctrl = false;
  let shift = false;
  let alt = false;
  for (const m of parts) {
    const l = m.toLowerCase();
    if (!MODS.has(l)) return null;
    if (l === 'shift') shift = true;
    else if (l === 'alt' || l === 'option') alt = true;
    else ctrl = true;
  }
  const lower = keyPart.toLowerCase();
  const key = ALIASES[lower] ?? ALIASES[keyPart] ?? lower;
  if (key.length !== 1 && !NAMED.test(key)) return null;
  return { key, ctrl, shift, alt };
}

const LABEL: Record<string, string> = { escape: 'Esc', space: 'Space', arrowleft: 'Left', arrowright: 'Right', arrowup: 'Up', arrowdown: 'Down', pageup: 'PgUp', pagedown: 'PgDn', backspace: 'Backspace', delete: 'Del' };

/** The text shown on a key badge: "Ctrl+Shift+F2". */
export function formatChord(c: Chord): string {
  const k = LABEL[c.key] ?? (c.key.length === 1 ? c.key.toUpperCase() : c.key[0]!.toUpperCase() + c.key.slice(1));
  return [c.ctrl ? 'Ctrl' : '', c.alt ? 'Alt' : '', c.shift ? 'Shift' : '', k].filter(Boolean).join('+');
}

/** Normal form of a chord text, or null when it does not parse. */
export function normalizeChord(text: string): string | null {
  const c = parseChord(text);
  return c ? formatChord(c) : null;
}

export const sameChord = (a: Chord, b: Chord): boolean => a.key === b.key && a.ctrl === b.ctrl && a.shift === b.shift && a.alt === b.alt;

export interface KeyEventLike {
  readonly key: string;
  readonly code?: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

/** The chord a keydown stands for. Shift+1 is "Shift+1", not "!": letters and digits come from `code` when it is there. */
export function chordOfEvent(e: KeyEventLike): Chord {
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code ?? '');
  const letter = /^Key([A-Z])$/.exec(e.code ?? '');
  const raw = digit ? digit[1]! : letter ? letter[1]!.toLowerCase() : e.key.toLowerCase();
  const key = ALIASES[raw] ?? raw;
  return { key, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, alt: e.altKey };
}

// ------------------------------------------------------------------ registry
export type KeyGroup = 'Commands' | 'Pages' | 'Camera' | 'Selection' | 'Game' | 'Domain';

/** What something that wants a key declares. `context` is 'global' or `page:<id>` (`page:` is the root card page). */
export interface KeyBindingSpec {
  readonly id: string;
  readonly label: string;
  /** Default chord text. */
  readonly chord: string;
  readonly context: string;
  readonly group: KeyGroup;
  /** Fixed keys (Esc, Ctrl+Z, the digit groups) cannot be remapped and always win a conflict. */
  readonly fixed?: boolean;
}

export interface ResolvedBinding extends KeyBindingSpec {
  /** The chord now in use (the remap if there is a valid one, else the default). */
  readonly current: string;
  readonly parsed: Chord | null;
  /** True when this binding lost a conflict and does nothing until one of the two is remapped. */
  readonly conflict: boolean;
  /** Plain-words description of the conflict, or null. */
  readonly conflictWith: string | null;
  readonly remapped: boolean;
}

export interface Keymap {
  readonly bindings: readonly ResolvedBinding[];
  readonly conflicts: readonly string[];
  /** The active binding for a chord given the contexts that are open now (e.g. ['global', 'page:build']). */
  lookup(chord: Chord, contexts: readonly string[]): ResolvedBinding | null;
}

const overlaps = (a: string, b: string): boolean => a === 'global' || b === 'global' || a === b;

/**
 * Build the registry. A binding whose chord does not parse, or that duplicates an earlier one in an overlapping context, is marked
 * `conflict` and never fires; the earlier one (fixed keys first, then registration order) keeps the key. Remaps replace the default
 * chord; a remap that does not parse is ignored.
 */
export function buildKeymap(specs: readonly KeyBindingSpec[], overrides: Readonly<Record<string, string>> = {}): Keymap {
  const ordered = [...specs.filter((s) => s.fixed), ...specs.filter((s) => !s.fixed)];
  const resolved: ResolvedBinding[] = [];
  const conflicts: string[] = [];
  for (const s of ordered) {
    const over = s.fixed ? undefined : normalizeChord(overrides[s.id] ?? '');
    const current = over ?? normalizeChord(s.chord) ?? s.chord;
    const parsed = parseChord(current);
    let conflictWith: string | null = null;
    if (!parsed) conflictWith = `"${current}" is not a key this game understands.`;
    else {
      const other = resolved.find((r) => !r.conflict && r.parsed && sameChord(r.parsed, parsed) && overlaps(r.context, s.context));
      if (other) conflictWith = `${current} is already used by ${other.label}.`;
    }
    if (conflictWith) conflicts.push(`${s.label}: ${conflictWith}`);
    resolved.push({ ...s, current, parsed, conflict: !!conflictWith, conflictWith, remapped: !!over && over !== normalizeChord(s.chord) });
  }
  const byId = new Map(resolved.map((r) => [r.id, r]));
  return {
    bindings: specs.map((s) => byId.get(s.id)!),
    conflicts,
    lookup(chord, contexts) {
      return resolved.find((r) => !r.conflict && r.parsed && sameChord(r.parsed, chord) && contexts.includes(r.context)) ?? null;
    },
  };
}

/**
 * Would `chord` collide if `id` took it? Returns the plain-words reason, or null when free. Used by the remap panel before it saves.
 */
export function wouldConflict(specs: readonly KeyBindingSpec[], overrides: Readonly<Record<string, string>>, id: string, chord: string): string | null {
  const spec = specs.find((s) => s.id === id);
  const parsed = parseChord(chord);
  if (!spec || !parsed) return `"${chord}" is not a key this game understands.`;
  const km = buildKeymap(specs, overrides);
  const other = km.bindings.find((b) => b.id !== id && !b.conflict && b.parsed && sameChord(b.parsed, parsed) && overlaps(b.context, spec.context));
  return other ? `${formatChord(parsed)} is already used by ${other.label}. Pick another key.` : null;
}

/** True for keystrokes that belong to a text field: the keymap never touches them. */
export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return !/^(button|checkbox|radio|submit|reset|range|color|file|image)$/i.test((el as HTMLInputElement).type);
  const role = el.getAttribute?.('role');
  return role === 'textbox' || role === 'combobox' || role === 'searchbox';
}

/** Space and Enter belong to the focused control (a button, a link, a list option); the keymap leaves them alone there. */
export function isActivationTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  return /^(BUTTON|A|SUMMARY)$/.test(el.tagName) || ['button', 'option', 'link', 'menuitem', 'tab', 'checkbox'].includes(el.getAttribute?.('role') ?? '');
}
