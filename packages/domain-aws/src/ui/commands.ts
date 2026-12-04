/**
 * Which commands a selection can run, read from the capabilities' own selection rules (the same rules the dispatcher enforces).
 * The inspector uses it for a multi-selection: only the commands valid for the WHOLE set are offered.
 */
import type { CapabilityRegistration, Entity, StateView } from '@directorcraft/core';
import { capabilities } from '../capabilities';
import { worldCapabilities } from '../world/capabilities';

type Cap = CapabilityRegistration<never>;
const ALL = [...capabilities, ...worldCapabilities] as unknown as readonly Cap[];

export interface CommandFit {
  readonly id: string;
  readonly label: string;
  /** Null when the whole selection can run it; else the plain reason. */
  readonly reason: string | null;
  readonly irreversible?: string;
}

/** Reason the command cannot take this selection, or null. Mirrors the dispatcher: archetypes, count, then each entity. */
export function fitOf(cap: Cap, entities: readonly Entity[], view: StateView): string | null {
  const s = cap.selection;
  if (!s) return null;
  if (s.archetypes && s.archetypes.length) {
    const bad = entities.filter((e) => !s.archetypes!.includes(e.archetype));
    if (bad.length) return `${bad[0]!.label ?? bad[0]!.id} is not a kind this command works on`;
  }
  if (s.min !== undefined && entities.length < s.min) return `select at least ${s.min}`;
  if (s.max !== undefined && entities.length > s.max) return `select at most ${s.max}`;
  for (const e of entities) {
    const r = s.each?.(e, view);
    if (typeof r === 'string') return r;
  }
  return null;
}

/** Commands on the command card (not hidden, not capacity legacy ids) with whether the whole selection can run them. */
export function commandsFor(entities: readonly Entity[], view: StateView): CommandFit[] {
  return ALL.filter((c) => c.card !== false && c.selection && entities.length > 0)
    .map((c) => ({ id: c.id, label: c.label, reason: fitOf(c, entities, view), ...(c.irreversible ? { irreversible: c.irreversible } : {}) }))
    .sort((a, b) => a.label.localeCompare(b.label));
}
