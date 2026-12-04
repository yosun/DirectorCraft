/**
 * Command-card model (G-RTS-52): which commands of the registered capabilities show on the card for this selection and page, in which
 * grid cell, and why each one is switched off. Pure and read-only: the component draws it, the keymap and the click path run it.
 */
import type { CapabilityRegistration, CardContext, CommandCardMeta, DomainRegistration, EntityArchetypeRegistration, StateView } from '@directorcraft/core';
import type { CardPageSpec, SurfaceOptions } from './options';

export const ROOT_PAGE = '';
const pageOf = (m: CommandCardMeta | undefined): string => m?.page ?? ROOT_PAGE;

export interface CardRequirementLine {
  readonly label: string;
  /** undefined: the domain gave no check, so the line is plain text. */
  readonly met: boolean | undefined;
}

export interface CardCell {
  readonly kind: 'command' | 'page' | 'back';
  /** Stable id: capability id, `page:<id>` or `back`. Also the keymap binding id suffix. */
  readonly id: string;
  readonly row: number;
  readonly col: number;
  readonly label: string;
  readonly icon?: string;
  /** Default hotkey text from the registration (the keymap may remap it). */
  readonly hotkey?: string;
  readonly tooltip?: string;
  readonly cost: readonly { readonly resource: string; readonly amount: number }[];
  readonly time?: number;
  readonly requirements: readonly CardRequirementLine[];
  /** Plain-words reason this cannot be used now, or null. */
  readonly reason: string | null;
  readonly irreversible?: string;
  readonly support?: NonNullable<CapabilityRegistration['support']>;
  readonly cap?: CapabilityRegistration;
  readonly page?: CardPageSpec;
  /** Entities a command from this cell goes to (the active subgroup, filtered by the capability's archetypes). */
  readonly entityIds: readonly string[];
}

export interface CardModel {
  readonly page: string;
  readonly columns: number;
  readonly rows: number;
  readonly cells: readonly CardCell[];
  /** Registration problems worth surfacing in tests and the keymap panel (two commands in one cell). */
  readonly issues: readonly string[];
  /** Archetype ids present in the selection, in selection order (Tab cycles through them). */
  readonly subgroups: readonly string[];
  readonly activeSubgroup: string | null;
  /** Shown when the card is empty. */
  readonly empty: string;
}

export interface CardInput {
  readonly reg: DomainRegistration;
  readonly options: SurfaceOptions | undefined;
  readonly view: StateView;
  readonly selection: readonly string[];
  readonly actor: string;
  readonly page: string | null;
  /** Archetype the player cycled to with Tab, or null for "all". */
  readonly subgroup: string | null;
  readonly archetypeName: (id: string) => string;
  /** The selection-requirement and prerequisite check the legacy card already uses (plain-words reason or ok). */
  readonly explain: (cap: CapabilityRegistration, ids: readonly string[]) => { readonly ok: true } | { readonly ok: false; readonly reason: string };
  /** `Registry.unmetPrerequisite` of the archetype this capability creates, with the same context. */
  readonly unmetArchetype: (archetype: EntityArchetypeRegistration, ids: readonly string[]) => string | null;
}

const toCap = (c: unknown) => c as CapabilityRegistration;

/** True when any capability carries command-card metadata: the domain wants the grid instead of the plain list. */
export function hasCommandCard(reg: DomainRegistration): boolean {
  return (reg.capabilities ?? []).some((c) => !!toCap(c).commandCard && toCap(c).card !== false);
}

export function cardColumns(o: SurfaceOptions | undefined): number {
  return Math.max(1, Math.min(6, Math.floor(o?.commandCard?.columns ?? 3)));
}
export function cardRows(o: SurfaceOptions | undefined): number {
  return Math.max(1, Math.min(6, Math.floor(o?.commandCard?.rows ?? 3)));
}

/** Entities of the selection a command goes to: the active subgroup, then only the archetypes the capability accepts. */
export function commandEntities(cap: CapabilityRegistration, selection: readonly string[], view: StateView, subgroup: string | null): string[] {
  const archs = cap.selection?.archetypes;
  return selection.filter((id) => {
    const a = view.entity(id)?.archetype;
    if (!a) return false;
    if (subgroup && a !== subgroup) return false;
    return !archs || archs.includes(a);
  });
}

/** Distinct archetypes of the selection in selection order. */
export function subgroupsOf(selection: readonly string[], view: StateView): string[] {
  const seen: string[] = [];
  for (const id of selection) {
    const a = view.entity(id)?.archetype;
    if (a && !seen.includes(a)) seen.push(a);
  }
  return seen;
}

function requirementLines(meta: CommandCardMeta, ctx: CardContext): CardRequirementLine[] {
  return (meta.requirements ?? []).map((r) => {
    let met: boolean | undefined;
    try {
      met = r.met ? r.met(ctx) : undefined;
    } catch {
      met = undefined;
    }
    return { label: r.label, met };
  });
}

/** Lists the cells for one page. */
export function buildCard(i: CardInput): CardModel {
  const columns = cardColumns(i.options);
  const rows = cardRows(i.options);
  const page = i.page ?? ROOT_PAGE;
  const subs = subgroupsOf(i.selection, i.view);
  const active = i.subgroup && subs.includes(i.subgroup) ? i.subgroup : null;
  const all = (i.reg.capabilities ?? []).map(toCap).filter((c) => c.commandCard && c.card !== false);
  const pages = i.options?.commandCard?.pages ?? [];
  const issues: string[] = [];
  const ctxFor = (ids: readonly string[]): CardContext => ({ view: i.view, entityIds: [...ids].sort(), actor: i.actor });

  /** Is this command meant for the current selection at all (as opposed to merely unavailable)? */
  const listed = (cap: CapabilityRegistration): boolean => {
    const sel = cap.selection;
    if (!sel?.min && !sel?.archetypes) return true;
    if (!i.selection.length) return !sel.min; // nothing selected: only commands that need no unit
    return commandEntities(cap, i.selection, i.view, active).length > 0;
  };

  const cellFor = (cap: CapabilityRegistration): Omit<CardCell, 'row' | 'col'> => {
    const meta = cap.commandCard!;
    const ids = commandEntities(cap, i.selection, i.view, active);
    const ctx = ctxFor(ids);
    let reason: string | null = null;
    const ex = i.explain(cap, ids);
    if (!ex.ok) reason = ex.reason;
    if (!reason && meta.disabledReason) {
      try {
        const r = meta.disabledReason(ctx);
        if (typeof r === 'string') reason = r;
      } catch {
        reason = 'This cannot be checked right now.';
      }
    }
    if (!reason) {
      const arch = (i.reg.archetypes ?? []).find((a) => a.createCapability === cap.id);
      if (arch) reason = i.unmetArchetype(arch, ids);
    }
    return {
      kind: 'command',
      id: cap.id,
      label: cap.label,
      ...((meta.icon ?? cap.icon) ? { icon: (meta.icon ?? cap.icon)! } : {}),
      ...(meta.hotkey ? { hotkey: meta.hotkey } : {}),
      ...(meta.tooltip ? { tooltip: meta.tooltip } : {}),
      cost: meta.cost ?? [],
      ...(meta.time !== undefined ? { time: meta.time } : {}),
      requirements: requirementLines(meta, ctx),
      reason,
      ...(cap.irreversible ? { irreversible: cap.irreversible } : {}),
      ...(cap.support ? { support: cap.support } : {}),
      cap,
      entityIds: ids,
    };
  };

  /** A page button shows when any command on that page (or below it) is meant for this selection. */
  const pageHasCommands = (id: string): boolean => all.some((c) => pageOf(c.commandCard) === id && listed(c)) || pages.some((p) => (p.parent ?? ROOT_PAGE) === id && p.id !== id && pageHasCommands(p.id));

  const items: { cell: Omit<CardCell, 'row' | 'col'>; slot?: { row: number; col: number }; order: number }[] = [];
  let reg = 0;
  for (const cap of all) {
    reg++;
    if (pageOf(cap.commandCard) !== page || !listed(cap)) continue;
    items.push({ cell: cellFor(cap), slot: cap.commandCard!.slot, order: cap.commandCard!.order ?? Number.MAX_SAFE_INTEGER - 1000 + reg });
  }
  for (const p of pages) {
    reg++;
    if ((p.parent ?? ROOT_PAGE) !== page || !pageHasCommands(p.id)) continue;
    items.push({
      cell: { kind: 'page', id: `page:${p.id}`, label: p.label, ...(p.icon ? { icon: p.icon } : {}), ...(p.hotkey ? { hotkey: p.hotkey } : {}), ...(p.tooltip ? { tooltip: p.tooltip } : {}), cost: [], requirements: [], reason: null, page: p, entityIds: [] },
      slot: p.slot,
      order: Number.MAX_SAFE_INTEGER - 1000 + reg,
    });
  }
  if (page !== ROOT_PAGE) {
    const back: Omit<CardCell, 'row' | 'col'> = { kind: 'back', id: 'back', label: 'Back', hotkey: 'Escape', tooltip: 'Return to the previous commands.', cost: [], requirements: [], reason: null, entityIds: [] };
    items.push({ cell: back, slot: { row: rows - 1, col: columns - 1 }, order: -1 });
  }

  // Slots first (a collision pushes the later one to a free cell and is reported), then the rest by order.
  const taken = new Map<string, string>();
  const placed: CardCell[] = [];
  const inGrid = (s: { row: number; col: number }) => s.row >= 0 && s.col >= 0 && s.col < columns;
  for (const it of items.filter((x) => x.slot && inGrid(x.slot))) {
    const key = `${it.slot!.row},${it.slot!.col}`;
    if (taken.has(key)) {
      issues.push(`"${it.cell.label}" and "${taken.get(key)}" both want the card cell row ${it.slot!.row + 1}, column ${it.slot!.col + 1}.`);
      continue;
    }
    taken.set(key, it.cell.label);
    placed.push({ ...it.cell, row: it.slot!.row, col: it.slot!.col });
  }
  const rest = items.filter((x) => !placed.some((p) => p.id === x.cell.id)).sort((a, b) => a.order - b.order);
  let n = 0;
  for (const it of rest) {
    for (;;) {
      const row = Math.floor(n / columns);
      const col = n % columns;
      n++;
      if (!taken.has(`${row},${col}`)) {
        taken.set(`${row},${col}`, it.cell.label);
        placed.push({ ...it.cell, row, col });
        break;
      }
    }
  }
  placed.sort((a, b) => a.row - b.row || a.col - b.col);
  const empty = !i.selection.length ? 'Nothing is selected. Click a unit or a building to see what it can do.' : 'The selected units have no commands here.';
  return { page, columns, rows: Math.max(rows, (placed.at(-1)?.row ?? -1) + 1), cells: placed, issues, subgroups: subs, activeSubgroup: active, empty };
}

/** Pages on the way from the root to `page` (for the Back target). */
export function parentPage(pages: readonly CardPageSpec[], page: string): string {
  return pages.find((p) => p.id === page)?.parent ?? ROOT_PAGE;
}
