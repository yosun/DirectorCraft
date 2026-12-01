import type { CapabilityRegistration, DomainRegistration } from '@directorcraft/core';
import type { KeyBindingSpec } from './keymap';
import type { SurfaceOptions } from './options';

const pageCtx = (page: string | undefined): string => `page:${page ?? ''}`;

/**
 * Every key the surface listens to for this domain, with a stable id each. Fixed keys come first so they win a conflict:
 * Esc, undo and redo (when history is on) and the control-group digits. Then the command-card capabilities, the card pages and the
 * domain's own keys. `extra` adds the surface's remappable built-ins (camera, alerts, pause).
 */
export function collectBindings(reg: DomainRegistration, options: SurfaceOptions | undefined, opts: { readonly history: boolean; readonly extra?: readonly KeyBindingSpec[] }): KeyBindingSpec[] {
  const out: KeyBindingSpec[] = [{ id: 'fixed:escape', label: 'Cancel or close', chord: 'Escape', context: 'global', group: 'Game', fixed: true }];
  if (opts.history) {
    out.push(
      { id: 'fixed:undo', label: 'Undo', chord: 'Ctrl+Z', context: 'global', group: 'Game', fixed: true },
      { id: 'fixed:redo', label: 'Redo', chord: 'Ctrl+Shift+Z', context: 'global', group: 'Game', fixed: true },
      { id: 'fixed:redo-y', label: 'Redo', chord: 'Ctrl+Y', context: 'global', group: 'Game', fixed: true },
    );
  }
  for (let n = 0; n <= 9; n++) {
    out.push(
      { id: `fixed:group-select-${n}`, label: `Select group ${n} (press twice to centre the camera)`, chord: String(n), context: 'global', group: 'Selection', fixed: true },
      { id: `fixed:group-set-${n}`, label: `Save the selection as group ${n}`, chord: `Ctrl+${n}`, context: 'global', group: 'Selection', fixed: true },
      { id: `fixed:group-add-${n}`, label: `Add the selection to group ${n}`, chord: `Shift+${n}`, context: 'global', group: 'Selection', fixed: true },
    );
  }
  for (const c of reg.capabilities ?? []) {
    const cap = c as unknown as CapabilityRegistration;
    const meta = cap.commandCard;
    if (!meta?.hotkey || cap.card === false) continue;
    out.push({ id: `card:${cap.id}`, label: cap.label, chord: meta.hotkey, context: pageCtx(meta.page), group: 'Commands' });
  }
  for (const p of options?.commandCard?.pages ?? []) {
    if (p.hotkey) out.push({ id: `page:${p.id}`, label: `${p.label} menu`, chord: p.hotkey, context: pageCtx(p.parent), group: 'Pages' });
  }
  for (const h of options?.hotkeys ?? []) out.push({ id: `domain:${h.id}`, label: h.label, chord: h.chord, context: 'global', group: 'Domain' });
  out.push(...(opts.extra ?? []));
  return out;
}

export interface HelpSection {
  readonly title: string;
  readonly rows: readonly { readonly keys: string; readonly label: string }[];
}

/**
 * Help text for the keys, generated from what is registered (never typed by hand): grouped, with the key as the player has it now.
 * Group digits collapse to one row each. A key that lost a conflict is left out (the panel explains it).
 */
export function helpSections(bindings: readonly { id: string; label: string; current: string; group: string; context: string; conflict: boolean }[], pageLabel: (page: string) => string): HelpSection[] {
  const titles: Record<string, string> = { Commands: 'Command card', Pages: 'Command card menus', Camera: 'Camera', Selection: 'Selection and groups', Game: 'Game', Domain: 'Other keys' };
  const out: HelpSection[] = [];
  for (const g of Object.keys(titles)) {
    const rows = bindings
      .filter((b) => b.group === g && !b.conflict && !/^fixed:group-(select|set|add)-[1-9]$/.test(b.id))
      .map((b) => {
        const page = b.context.startsWith('page:') ? b.context.slice(5) : '';
        const label = b.id === 'fixed:group-select-0' ? 'Select group 0 to 9. With Ctrl: save the selection. With Shift: add to the group' : b.id.startsWith('fixed:group-') ? '' : b.label;
        return { keys: b.id === 'fixed:group-select-0' ? '0-9' : b.current, label: page ? `${label} (${pageLabel(page)} menu)` : label };
      })
      .filter((r) => r.label);
    if (rows.length) out.push({ title: titles[g]!, rows });
  }
  return out;
}

/** The surface's own remappable keys for a real-time domain: camera locations, go to selection, jump to alert, pan and zoom. */
export function builtinBindings(options: SurfaceOptions | undefined): KeyBindingSpec[] {
  const n = Math.max(0, Math.min(8, options?.camera?.locations ?? 3));
  const out: KeyBindingSpec[] = [];
  for (let i = 1; i <= n; i++) {
    out.push(
      { id: `builtin:camera-recall-${i}`, label: `Go to camera location ${i}`, chord: `F${i + 1}`, context: 'global', group: 'Camera' },
      { id: `builtin:camera-save-${i}`, label: `Save camera location ${i}`, chord: `Shift+F${i + 1}`, context: 'global', group: 'Camera' },
    );
  }
  out.push(
    { id: 'builtin:camera-center', label: 'Go to the selection', chord: 'Home', context: 'global', group: 'Camera' },
    { id: 'builtin:camera-alert', label: 'Jump to the last alert (again: the one before)', chord: 'Space', context: 'global', group: 'Camera' },
    { id: 'builtin:camera-left', label: 'Move the camera left', chord: 'Alt+ArrowLeft', context: 'global', group: 'Camera' },
    { id: 'builtin:camera-right', label: 'Move the camera right', chord: 'Alt+ArrowRight', context: 'global', group: 'Camera' },
    { id: 'builtin:camera-up', label: 'Move the camera up', chord: 'Alt+ArrowUp', context: 'global', group: 'Camera' },
    { id: 'builtin:camera-down', label: 'Move the camera down', chord: 'Alt+ArrowDown', context: 'global', group: 'Camera' },
    { id: 'builtin:camera-zoom-in', label: 'Zoom in', chord: 'PageUp', context: 'global', group: 'Camera' },
    { id: 'builtin:camera-zoom-out', label: 'Zoom out', chord: 'PageDown', context: 'global', group: 'Camera' },
  );
  if (options?.clock) out.push({ id: 'builtin:clock-toggle', label: 'Pause or resume the game', chord: 'Pause', context: 'global', group: 'Game' });
  return out;
}
