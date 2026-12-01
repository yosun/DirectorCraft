/** What had focus when a dialog opened, and the surface it belongs to (read while the dialog is still in the DOM). */
export interface FocusMemory {
  readonly before: HTMLElement | null;
  readonly surface: HTMLElement | null;
}

export function rememberFocus(dialog: Element | null): FocusMemory {
  return { before: document.activeElement as HTMLElement | null, surface: dialog?.closest<HTMLElement>('[data-testid="surface"]') ?? null };
}

/**
 * Where focus goes when a dialog closes (RA1 M-4, H2-D2-1):
 * - the element that had it, if it is still in the page and inside the surface;
 * - the surface root if that element is outside the surface (a host button that opened the game) or gone, so the keys of the surface work at once;
 * - `fallback` (the map) if nothing had focus.
 */
export function restoreFocus(m: FocusMemory, fallback?: () => void): void {
  const { before, surface } = m;
  if (!before || before === document.body) return fallback ? fallback() : surface?.focus();
  const inside = !surface || surface.contains(before);
  if (inside && document.contains(before)) return before.focus();
  surface?.focus();
}
