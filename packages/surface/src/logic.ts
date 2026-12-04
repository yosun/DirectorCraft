import type { CapabilityRegistration, Core, Job, StateView } from '@directorcraft/core';
import {
  RESOURCE_KIND,
  type CommandShortcut,
  type DomainHelp,
  type SurfaceArgsSpec,
  type SurfaceQueueLabelSpec,
  type SurfacePanelSpec,
  type SurfaceInspectorSpec,
  type SurfaceProbeSpec,
  type ShortcutContext,
  type ShortcutResult,
} from './contract';

/** Rejected commands keep no payload in the ledger; remember which capability each command id asked for. */
const issued = new WeakMap<Core, Map<string, string>>();
export function noteCommand(core: Core, commandId: string, capability: string): void {
  let m = issued.get(core);
  if (!m) issued.set(core, (m = new Map()));
  m.set(commandId, capability);
}

export const DEFAULT_SOURCE = 'Local simulator';

/** The text for one command: the capability's `describe(args)` when it has one and it works, else its static label. */
export function commandLabel(cap: Pick<CapabilityRegistration, 'label' | 'describe'> | undefined, args: unknown, fallback: string): string {
  if (!cap) return fallback;
  try {
    const d = cap.describe?.(args as never);
    if (typeof d === 'string' && d) return d;
  } catch {
    /* a describe that cannot read these args falls back to the label */
  }
  return cap.label;
}

/** Source label for a capability's results when the outcome carries none (rejections). */
export function sourceLabel(core: Core, domain: string, cap: CapabilityRegistration | undefined): string {
  if (cap?.source) return cap.source;
  const reg = core.registry.byDomain.get(domain);
  return reg?.adapters?.[0]?.label ?? DEFAULT_SOURCE;
}

export type Eligibility =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: string;
      /** Entities that cause the problem (highlighted), when known. */
      readonly entityIds: readonly string[];
      /** True when the selection itself is the problem (too few, too many, wrong kind, or an entity the command refuses). A card that opens a form is switched off then. */
      readonly fromSelection?: true;
    };

/**
 * Pre-check of the selection requirement for the card, in plain words with what to do about it (X3, X4).
 * Domain-written reasons (`each`, prerequisites) pass through verbatim. The dispatcher stays the authority (INV-004).
 * `archetypeName` turns an archetype id into the word shown to the user.
 */
export function explainEligibility(
  cap: CapabilityRegistration,
  ids: readonly string[],
  view: StateView,
  domain: string,
  actor: string,
  archetypeName: (id: string) => string = (id) => id,
  /** The playhead, for capabilities that capture a shot time (widget commands with `needsPlayhead`). */
  shotTime?: number,
): Eligibility {
  const sel = cap.selection;
  const named = !!sel?.archetypes?.length;
  const what = named ? [...new Set(sel!.archetypes!.map(archetypeName))].join(' or ') : 'unit';
  const nameOf = (id: string) => view.entity(id)?.label ?? id;
  if (sel) {
    if (sel.min !== undefined && ids.length < sel.min) {
      const need = sel.min === 1 ? `Select ${/^[aeio]/i.test(what) ? 'an' : 'a'} ${what} first` : `Select at least ${sel.min} (${what})`;
      return { ok: false, reason: `${need}: click it on the map, or drag a box around it.`, entityIds: [], fromSelection: true };
    }
    if (sel.max !== undefined && ids.length > sel.max) {
      return { ok: false, reason: `This works on at most ${sel.max} at a time and ${ids.length} are selected. Shift-click to remove some.`, entityIds: [...ids], fromSelection: true };
    }
    for (const id of ids) {
      const e = view.entity(id);
      if (!e) return { ok: false, reason: 'Part of the selection no longer exists. Select again.', entityIds: [], fromSelection: true };
      if (sel.archetypes && !sel.archetypes.includes(e.archetype)) {
        return { ok: false, reason: `${nameOf(id)} is a ${archetypeName(e.archetype)}, but this command works on ${what}. Shift-click it to take it out of the selection.`, entityIds: [id], fromSelection: true };
      }
      const r = sel.each?.(e, view);
      if (typeof r === 'string') return { ok: false, reason: r, entityIds: [id], fromSelection: true };
    }
  }
  for (const p of cap.prerequisites ?? []) {
    try {
      const r = p.check({ command: { domain, capability: cap.id, entityIds: [...ids], args: {}, ...(shotTime !== undefined ? { shotTime } : {}) }, args: {}, view, actor });
      if (typeof r === 'string') return { ok: false, reason: r, entityIds: [...ids] };
    } catch {
      /* prerequisite needs the real command: leave to the dispatcher */
    }
  }
  return { ok: true };
}

/** `true` when selectable, else the reason. Kept for callers that only need the text. */
export function eligibility(cap: CapabilityRegistration, ids: readonly string[], view: StateView, domain: string, actor: string, archetypeName?: (id: string) => string): true | string {
  const r = explainEligibility(cap, ids, view, domain, actor, archetypeName);
  return r.ok ? true : r.reason;
}

/** True when the capability can be built without a UI: its args schema accepts `{}`. */
export function defaultArgs(cap: CapabilityRegistration): { ok: true; args: unknown } | { ok: false } {
  const r = cap.argsSchema.safeParse({});
  return r.success ? { ok: true, args: r.data } : { ok: false };
}

export interface QueueRow {
  readonly commandId: string;
  readonly capability: string;
  readonly label: string;
  readonly state: string;
  readonly source: string;
  readonly reason?: string;
  readonly jobIds: readonly string[];
  readonly undone: boolean;
  readonly undoable: boolean;
  readonly entityIds: readonly string[];
}

/**
 * Rejection reason plus the argument-level issues. Core words a bad argument as `invalid arguments for "Reinforce to 3": size: fleet maximum
 * is 4 units`; the card name and the field path are internal, so the person reads only what is wrong: "Fleet maximum is 4 units." (RA1 L-7).
 * Any other reason keeps its text and gets the issues after it.
 */
export function withIssues(reason: string, issues?: readonly string[]): string {
  if (!issues?.length) return reason;
  if (!/^invalid arguments for /.test(reason)) return `${reason}: ${issues.join('; ')}`;
  // A stock Zod message ("Invalid input: expected number...") means nothing without its field, so that one keeps its path.
  const STOCK = /^(Invalid |Too small|Too big|Number must|String must|Unrecognized|Required)/;
  const sentence = issues.map((i) => {
    const m = /^(<root>|[\w.\[\]-]+): (.*)$/s.exec(i);
    if (!m || STOCK.test(m[2]!)) return i;
    return m[2]!.charAt(0).toUpperCase() + m[2]!.slice(1);
  });
  return sentence.map((m) => m.replace(/([^.!?])$/, '$1.')).join(' ');
}

/**
 * Queue = every recorded command (accepted or rejected) with its outcome and source, newest last.
 * `skipSystem` leaves out commands core marked `origin: 'system'` (engine syncs and ticks, G-RTS-51): a quiet domain never lists them.
 */
export function queueRows(core: Core, opts: { readonly skipSystem?: boolean } = {}): QueueRow[] {
  const s = core.getState();
  const rows: QueueRow[] = [];
  for (const rec of Object.values(s.ledger.commands)) {
    if (opts.skipSystem && rec.origin === 'system') continue;
    const p = rec.payload;
    const capId = p?.capability ?? rec.rejected?.capability ?? issued.get(core)?.get(rec.commandId);
    const domain = p?.domain ?? rec.rejected?.domain ?? core.registry.registrations[0]?.domain ?? '';
    const cap = capId ? core.registry.capability(domain, capId) : undefined;
    const rejected = !!rec.rejected;
    const jobs = rec.jobIds.map((id) => s.jobs[id]).filter((j): j is Job => !!j);
    rows.push({
      commandId: rec.commandId,
      capability: capId ?? '?',
      label: commandLabel(cap, p?.args, capId ?? 'unknown command'),
      state: rejected ? 'rejected' : (rec.outcome?.state ?? 'requested'),
      source: rec.outcome?.source ?? sourceLabel(core, domain, cap),
      reason: rejected ? withIssues(rec.rejected!.reason, rec.rejected!.issues) : rec.outcome?.reason,
      jobIds: rec.jobIds,
      undone: !!rec.undoneBy,
      undoable: !!cap?.undo && !rejected && !rec.undoneBy && jobs.length === 0,
      entityIds: p?.entityIds ?? [],
    });
  }
  return rows;
}

export function resourcesOf<T>(core: Core, domain: string, kind: string): T[] {
  return (core.registry.byDomain.get(domain)?.resources ?? []).filter((r) => r.kind === kind).map((r) => r.data as T);
}
export const panelsOf = (core: Core, domain: string) => resourcesOf<SurfacePanelSpec>(core, domain, RESOURCE_KIND.panel);
export const shortcutsOf = (core: Core, domain: string) => resourcesOf<CommandShortcut>(core, domain, RESOURCE_KIND.shortcut);
export const helpOf = (core: Core, domain: string): DomainHelp | undefined => resourcesOf<DomainHelp>(core, domain, RESOURCE_KIND.help)[0];
export const argsUiOf = (core: Core, domain: string, capabilityId: string): SurfaceArgsSpec | undefined => resourcesOf<SurfaceArgsSpec>(core, domain, RESOURCE_KIND.args).find((a) => a.capabilityId === capabilityId);
export const queueLabelOf = (core: Core, domain: string, capabilityId: string): SurfaceQueueLabelSpec | undefined => resourcesOf<SurfaceQueueLabelSpec>(core, domain, RESOURCE_KIND.queueLabel).find((a) => a.capabilityId === capabilityId);
export const inspectorSpecOf = (core: Core, domain: string): SurfaceInspectorSpec => resourcesOf<SurfaceInspectorSpec>(core, domain, RESOURCE_KIND.inspector)[0] ?? {};
export const probesOf = (core: Core, domain: string) => resourcesOf<SurfaceProbeSpec>(core, domain, RESOURCE_KIND.probe);

/** Built-in `group N` selects the saved group. Domain shortcuts run first. */
export function parseShortcut(text: string, shortcuts: readonly CommandShortcut[], ctx: ShortcutContext): { kind: 'select'; ids: readonly string[] } | { kind: 'command'; result: ShortcutResult } | { kind: 'unknown' } {
  const t = text.trim();
  for (const s of shortcuts) {
    const r = s.parse(t, ctx);
    if (r) return { kind: 'command', result: r };
  }
  const g = /^(?:select\s+)?group\s+(\d)$/i.exec(t);
  if (g) {
    const ids = ctx.group(Number(g[1]));
    return ids.length ? { kind: 'select', ids } : { kind: 'command', result: { ok: false, error: `group ${g[1]} is empty` } };
  }
  return { kind: 'unknown' };
}

/** A finished row can be hidden by "Clear finished" (view only): done, failed, rejected or undone, with no job still working. */
export function isFinishedRow(row: QueueRow, core: Core): boolean {
  if (row.undone) return true;
  if (row.state === 'requested' || row.state === 'running' || row.state === 'unresolved') return false;
  return row.jobIds.every((id) => {
    const j = core.getState().jobs[id];
    return !j || j.state === 'confirmed' || j.state === 'failed';
  });
}
