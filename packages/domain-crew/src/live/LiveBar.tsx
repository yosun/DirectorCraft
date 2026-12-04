/**
 * Mode bar (surface slot `toolbar`): Local simulator | Kiro Crew (live), the honest status label, and the poll loop.
 * The loop is the only thing that talks to the bridge on a timer: it runs while this component is mounted, Live mode is on, a bridge is
 * configured and the tab is visible. Replay and reload never start it by themselves; they only restore the journal.
 */
import { useEffect, useRef, useState } from 'react';
import type { StateView } from '@directorcraft/core';
import type { SurfacePanelProps } from '@directorcraft/surface';
import { isLiveMode } from '../model';
import { explain } from '../ui';
import { syncOnce } from './poll';
import { startFlow } from './flow';
import { adoptFragmentToken, closeTerminal, activeTerminal, connect, defaultBridgeUrl, getClient, liveStatus, onPoke, openTerminal, refreshStatus, statusLabel, useLiveStore } from './store';
import { ARCH } from './sync';

export const POLL_MS = 1500;

/** Window event the host footer listens to. `label: null` means "use the host default". */
export const PROVENANCE_EVENT = 'dc:provenance';
export interface ProvenanceDetail {
  readonly domain: string;
  readonly label: string | null;
  readonly why: string | null;
}

const MODES = [
  { id: 'local', label: 'Local simulator', tip: 'Deterministic workers and documents. Nothing leaves this page.' },
  { id: 'live', label: 'Kiro Crew (live)', tip: 'Your own Kiro Crew through a bridge on this computer: sessions, folders, subagents and their terminals.' },
] as const;

export function LiveBar({ api }: SurfacePanelProps) {
  useLiveStore();
  const live = isLiveMode(api.view.state);
  const [error, setError] = useState('');
  const status = liveStatus();
  const viewRef = useRef<StateView>(api.view);
  viewRef.current = api.view;
  const apiRef = useRef(api);
  apiRef.current = api;

  const choose = (mode: 'local' | 'live') => {
    const r = api.dispatch({ capability: 'set-crew-mode', entityIds: [], args: { mode } });
    setError(r.ok ? '' : explain(r));
  };

  // Dev route: a link printed by a helper started by hand carries the key in its fragment. Take it, switch to Live and connect, once.
  // (A key kept from an earlier visit is not used here: the connect steps below look for the helper first, then reconnect silently.)
  useEffect(() => {
    const hadFragment = typeof location !== 'undefined' && /(?:^#|&)kc-bridge=/.test(location.hash);
    const token = adoptFragmentToken();
    if (!hadFragment || !token || getClient()) return;
    if (!isLiveMode(viewRef.current.state)) apiRef.current.dispatch({ capability: 'set-crew-mode', entityIds: [], args: { mode: 'live' } });
    void connect({ token, baseUrl: defaultBridgeUrl() });
  }, []);

  // The guided connect steps run while Live mode is shown (flow.ts).
  useEffect(() => (live ? startFlow() : undefined), [live]);

  // The poll loop.
  useEffect(() => {
    if (!live) return;
    let stopped = false;
    let running = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      if (stopped || running) return;
      running = true;
      try {
        if (typeof document === 'undefined' || document.visibilityState === 'visible') {
          const a = apiRef.current;
          if (getClient() && a.engine) await syncOnce({ view: () => viewRef.current, commit: (c) => a.engine!.commit(c) });
          else if (getClient() && !a.engine) await refreshStatus();
        }
      } finally {
        running = false;
        if (!stopped) timer = setTimeout(() => void run(), POLL_MS);
      }
    };
    const kick = () => {
      if (timer) clearTimeout(timer);
      void run();
    };
    void run();
    const off = onPoke(() => setTimeout(kick, 150));
    const vis = () => document.visibilityState === 'visible' && kick();
    document.addEventListener('visibilitychange', vis);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      off();
      document.removeEventListener('visibilitychange', vis);
    };
  }, [live]);

  // The host footer states where results come from (X12). Tell it only what this tab knows: verified Live, or nothing (its default).
  const verifiedLive = live && status.verified;
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const detail: ProvenanceDetail = verifiedLive
      ? { domain: 'crew', label: statusLabel(status), why: 'Sessions, folders and terminals come from your own Kiro Crew through the bridge on this computer.' }
      : { domain: 'crew', label: null, why: null };
    window.dispatchEvent(new CustomEvent(PROVENANCE_EVENT, { detail }));
  }, [verifiedLive, status.gatewayVersion]);
  useEffect(() => () => void (typeof window !== 'undefined' && window.dispatchEvent(new CustomEvent(PROVENANCE_EVENT, { detail: { domain: 'crew', label: null, why: null } }))), []);

  // Selecting exactly one session or subagent (a click on its ghost, Enter in the entity list) opens its terminal.
  const lastKey = useRef('');
  useEffect(() => {
    const key = api.selection.join('|');
    if (key === lastKey.current) return;
    lastKey.current = key;
    if (!live || api.selection.length !== 1) return;
    const e = api.view.entity(api.selection[0]!);
    if (!e) return;
    if (e.archetype === ARCH.session) openTerminal('sessions', String(e.props.remoteId), String(e.props.title || 'Untitled session'));
    else if (e.archetype === ARCH.subagent) openTerminal('subagents', String(e.props.remoteId), String(e.props.label || 'Subagent'));
  });

  // Esc closes the front terminal when nothing else (a dialog, the palette) is open.
  useEffect(() => {
    if (!live) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const front = activeTerminal();
      if (!front || document.querySelector('[role="dialog"]')) return;
      closeTerminal(front);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [live]);

  return (
    <div className="crew-livebar" data-testid="live-bar" data-mode={live ? 'live' : 'local'}>
      <div role="group" aria-label="Mode" className="crew-seg">
        {MODES.map((m) => (
          <button key={m.id} type="button" className="dc-btn" aria-pressed={live === (m.id === 'live')} title={m.tip} onClick={() => choose(m.id)}>
            {m.label}
          </button>
        ))}
      </div>
      {live && (
        <span className="crew-livestatus" data-testid="crew-live-status" data-verified={status.verified} data-phase={status.phase}>
          <strong>{statusLabel(status)}</strong>
          {!status.verified && status.reason && <span className="crew-dim"> {status.reason}</span>}
        </span>
      )}
      {error && (
        <span role="alert" className="crew-error" data-testid="crew-livebar-error">
          {error}
        </span>
      )}
    </div>
  );
}
