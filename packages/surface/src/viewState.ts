import type { StorageLike } from '@directorcraft/core';
import type { ArmedCommand } from './contract';
import type { RedoEntry } from './history';
import { createSettingsStore, type SurfaceSettings } from './settings';
import { createCameraStore, type CameraStore } from './camera';
import { createAlertFeed, type AlertFeed } from './alerts';

/** What the user last did, shown in the HUD with its source label (INV-013). */
export interface LastResult {
  readonly ok: boolean;
  readonly commandId?: string;
  readonly capability: string;
  readonly label: string;
  readonly state: string;
  readonly source: string;
  readonly reason?: string;
  readonly origin?: string;
  /** Entities behind a failure: highlighted in the HUD and passed to renderers as `flagged`. */
  readonly entityIds?: readonly string[];
  /** Where the failure is shown: 'viewport' = a toast at the pointer (the user clicked the map). Default: the card note. */
  readonly near?: 'viewport';
}

export interface PlacingState {
  readonly archetypeId: string;
  readonly params: unknown;
  /** Keep placing after a successful placement (Shift when the building was chosen or placed). */
  readonly keep?: boolean;
}

export interface ViewStateData {
  readonly selection: readonly string[];
  readonly playhead: number;
  readonly openWidgets: readonly string[];
  readonly armed: ArmedCommand | null;
  readonly placing: PlacingState | null;
  readonly last: LastResult | null;
  /** Help panel visibility (view state). Starts open until the user dismisses it once. */
  readonly helpOpen: boolean;
  /** Capability whose argument form is open (command card), or null. */
  readonly formCap: string | null;
  /** Raw argument form values per capability id: kept until Reset so the user can repeat a command. */
  /** Undone commands Redo can issue again, oldest first. View state: clears on any new authored command (R-n). */
  readonly redo: readonly RedoEntry[];
  /** Queue rows hidden by "Clear finished". View state only: the journal is untouched (R-t). */
  readonly queueHidden: readonly string[];
  readonly queueCollapsed: boolean;
  /** Entities list (keyboard alternative to the canvas) expanded. */
  readonly entitiesOpen: boolean;
  readonly argDrafts: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** Command-card page that is open (RTS card), or null for the root page. */
  readonly cardPage: string | null;
  /** Archetype the player cycled to on a mixed selection (Tab), or null for "all". */
  readonly subgroup: string | null;
  /** Id of the open overlay (result screen, game menu), or null. */
  readonly overlay: string | null;
  /** The open overlay holds the game clock. */
  readonly overlayPauses: boolean;
  /** Paused by the player. */
  readonly paused: boolean;
  /** Game speed multiplier. */
  readonly speed: number;
}

/** What a driver should obey: paused by the player or by an overlay, and the speed. */
export const clockOf = (d: ViewStateData): { readonly paused: boolean; readonly speed: number } => ({ paused: d.paused || (d.overlay !== null && d.overlayPauses), speed: d.speed });

/** localStorage key: set once the help panel was dismissed. Global, not per domain. */
export const HELP_SEEN_KEY = 'dc:help-seen';

/**
 * Selection, playhead, open widgets, armed command and control groups: VIEW state (INV-007).
 * It is never journaled. The host keeps one per domain above the theme and the domain switch.
 * Groups hold entity IDs only, persist in storage, and are never auto-extended.
 */
export interface SurfaceViewState {
  readonly domain: string;
  /** The player's saved key remaps and sound setting (G-RTS-73). Backed by the same storage as the control groups. */
  readonly settings: SurfaceSettings;
  /** The camera of this domain (G-RTS-58): view state, saved per domain. */
  readonly camera: CameraStore;
  /** The alert feed of this domain (G-RTS-60): view state, never saved. */
  readonly alerts: AlertFeed;
  get(): ViewStateData;
  set(patch: Partial<ViewStateData>): void;
  subscribe(fn: () => void): () => void;
  /** Saved ids of control group n (0-9), [] if empty. */
  group(n: number): readonly string[];
  /** Replace group n with exactly these ids. */
  setGroup(n: number, ids: readonly string[]): void;
  groups(): Record<string, readonly string[]>;
  /** Show or hide the help panel. Hiding remembers that help was seen (first-run panel is not shown again). */
  setHelp(open: boolean): void;
}

export function createSurfaceViewState(domain: string, storage?: StorageLike): SurfaceViewState {
  const key = `dc:groups:${domain}`;
  let groups: Record<string, string[]> = {};
  if (storage) {
    try {
      const raw = storage.getItem(key);
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (/^[0-9]$/.test(k) && Array.isArray(v) && v.every((x) => typeof x === 'string')) groups[k] = [...(v as string[])];
        }
      }
    } catch {
      groups = {};
    }
  }
  let seen = false;
  try {
    seen = storage?.getItem(HELP_SEEN_KEY) === '1';
  } catch {
    seen = false;
  }
  let data: ViewStateData = { selection: [], playhead: 0, openWidgets: [], armed: null, placing: null, last: null, helpOpen: !seen, formCap: null, redo: [], queueHidden: [], queueCollapsed: false, entitiesOpen: false, argDrafts: {}, cardPage: null, subgroup: null, overlay: null, overlayPauses: false, paused: false, speed: 1 };
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  const settings = createSettingsStore(storage);
  return {
    domain,
    settings,
    camera: createCameraStore(domain, storage),
    alerts: createAlertFeed(),
    get: () => data,
    set(patch) {
      data = { ...data, ...patch };
      emit();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    group: (n) => groups[String(n)] ?? [],
    setGroup(n, ids) {
      groups = { ...groups, [String(n)]: [...new Set(ids)] };
      storage?.setItem(key, JSON.stringify(groups));
      data = { ...data }; // new snapshot so subscribers re-render
      emit();
    },
    groups: () => groups,
    setHelp(open) {
      if (!open) {
        try {
          storage?.setItem(HELP_SEEN_KEY, '1');
        } catch {
          /* storage full or blocked: the panel simply shows again next load */
        }
      }
      data = { ...data, helpOpen: open };
      emit();
    },
  };
}
