/**
 * Operating modes (stage 2, WORLD-B). Pure selectors and the one routing rule every mutating capability uses.
 *
 *  - sandbox : simulated account. A non-destructive operation runs at once (a job to the simulator); a destructive one becomes a change set that waits for approval.
 *  - planning: every mutating operation only creates a change set. Nothing is submitted.
 *  - live    : plan-then-approve for everything; a destructive item also needs the typed resource name when it is approved.
 *
 * The mode is authored state (`AwsState.mode`, event `mode-set`). A state without it is a sandbox.
 */
import type { StateView } from '@directorcraft/core';
import { DOMAIN } from '../ids';
import { LIVE_LABEL_UNVERIFIED, LIVE_LABEL_VERIFIED, liveBackendAvailable as bridgeConfigured, liveStatus } from '../live';
import type { AwsState } from '../state';
import { MODES, type Mode } from './contract';

/** Grant a session needs to enter Live. */
export const GRANT_LIVE = 'aws:live';

export const selectMode = (view: StateView): Mode => {
  const m = view.domainState<AwsState>(DOMAIN).mode;
  return m && (MODES as readonly string[]).includes(m) ? m : 'sandbox';
};

/**
 * Whether Live can be entered: only when this session has a client for the local bridge to the owner's AWS profile (src/live).
 * A build or session with no bridge token has none, so Live can be chosen in the mode bar's list but not entered.
 */
export const liveBackendAvailable = (): boolean => bridgeConfigured();

/** Why Live cannot be entered, in plain words (shown in the mode bar). */
export const liveUnavailableReason = (): string =>
  `Live AWS is not available in this build: ${liveStatus().message ?? 'no bridge to your AWS profile is configured in this session, so nothing can reach AWS'}, and no real account has returned a result, so Live is not verified.`;

/** The label every result carries per mode. Live is "not verified" until a real account has returned an identifiable result (the live session knows). */
export const SOURCE_LABEL: Readonly<Record<Mode, string>> = {
  sandbox: 'Local simulator',
  planning: 'Local simulator',
  get live() {
    return liveStatus().verified ? LIVE_LABEL_VERIFIED : LIVE_LABEL_UNVERIFIED;
  },
};

export interface ModeInfo {
  readonly mode: Mode;
  readonly label: string;
  /** One sentence for the mode bar tooltip. */
  readonly rule: string;
}
export const MODE_INFO: Readonly<Record<Mode, ModeInfo>> = {
  sandbox: { mode: 'sandbox', label: 'Sandbox', rule: 'Simulated infrastructure. Safe changes run at once; destructive ones wait for an approved change set.' },
  planning: { mode: 'planning', label: 'Planning', rule: 'Every change is only proposed, with its dependents and cost. Nothing is applied.' },
  live: { mode: 'live', label: 'Live', rule: 'Real AWS, plan then approve for every change. A destructive change also needs the resource name typed.' },
};

/** What the mode bar needs: the mode, whether each mode can be entered, and why not. */
export interface ModeStatus {
  readonly mode: Mode;
  readonly info: ModeInfo;
  /** Reason per mode that cannot be entered now. */
  readonly unavailable: Readonly<Partial<Record<Mode, string>>>;
  readonly sourceLabel: string;
  /** True only when a real account has answered in this session. Always false in the sandbox and in Planning. */
  readonly verified: boolean;
}
export const modeStatus = (view: StateView): ModeStatus => {
  const mode = selectMode(view);
  return { mode, info: MODE_INFO[mode], unavailable: liveBackendAvailable() ? {} : { live: liveUnavailableReason() }, sourceLabel: SOURCE_LABEL[mode], verified: mode === 'live' && liveStatus().verified };
};

/** `run` = submit the job now; `propose` = create a change set and wait for a human. */
export type Route = 'run' | 'propose';

/**
 * The single routing rule. `mutating` is false for reads (discovery, the simulator clock). A destructive operation is never
 * submitted directly, in any mode; a non-destructive one runs only in the sandbox.
 */
export function routeOperation(mode: Mode, op: { readonly destructive: boolean; readonly mutating?: boolean }): Route {
  if (op.mutating === false) return 'run';
  if (mode === 'sandbox' && !op.destructive) return 'run';
  return 'propose';
}

/** Typed-name confirmation: Live approval of a destructive item must carry the resource name exactly. */
export const confirmNameProblem = (resourceName: string, typed: string | undefined): string | null =>
  typed === resourceName ? null : `This is destructive and Live: type the resource name "${resourceName}" to approve it`;
