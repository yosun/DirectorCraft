/**
 * Mode bar (surface slot `toolbar`): Sandbox | Planning | Live, always visible. The active mode is a pressed button and a caption; each
 * mode says what it means on hover and keyboard focus. Live opens the connection dialog (bridge URL, token in memory only, status, the
 * command that starts the bridge, and why Live is unavailable when it is).
 */
import { useEffect, useId, useRef, useState } from 'react';
import type { SurfaceApi, SurfacePanelProps } from '@directorcraft/surface';
import { DEFAULT_BRIDGE_URL, clearLiveClient, createBridgeClient, liveStatus, refreshLiveStatus, setLiveClient } from '../live';
import { MODES, type Mode } from '../world/contract';
import { MODE_INFO, liveBackendAvailable, liveUnavailableReason, modeStatus } from '../world/mode';
import { UiStyle, useLiveStatus } from './common';

const MODE_CSS = `
.aws-modebar { position: relative; display: inline-flex; align-items: center; gap: 6px; flex: none; }
.aws-modebar .seg { display: inline-flex; border: 1px solid var(--dc-panel-edge); border-radius: var(--dc-radius); overflow: hidden; }
.aws-modebar .seg button { background: var(--dc-world-bg); color: var(--dc-text); border: 0; border-right: 1px solid var(--dc-panel-edge); padding: 3px 9px; cursor: pointer; }
.aws-modebar .seg button:last-child { border-right: 0; }
.aws-modebar .seg button[aria-pressed='true'] { background: var(--dc-accent); color: var(--dc-bg); font-weight: 700; }
.aws-modebar .seg button:focus-visible { outline: 2px solid var(--dc-select); outline-offset: -2px; }
.aws-modebar .caption { color: var(--dc-text-dim); white-space: nowrap; }
.aws-modebar .caption[data-mode='planning'] { color: var(--dc-warn); }
.aws-modebar .caption[data-mode='live'] { color: var(--dc-bad); }
.aws-modetip { position: absolute; left: 0; top: calc(100% + 4px); z-index: 30; width: max-content; max-width: 360px; padding: 4px 8px; background: var(--dc-panel); border: 1px solid var(--dc-panel-edge); color: var(--dc-text); pointer-events: none; }
.aws-livedlg { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: color-mix(in srgb, var(--dc-bg) 70%, transparent); }
.aws-livedlg > div { width: min(520px, calc(100vw - 24px)); max-height: calc(100vh - 24px); overflow: auto; padding: 10px 12px; background: var(--dc-panel); border: 1px solid var(--dc-accent); color: var(--dc-text); }
.aws-livedlg pre { margin: 3px 0; padding: 4px 6px; background: var(--dc-world-bg); border: 1px solid var(--dc-panel-edge); white-space: pre-wrap; overflow-wrap: anywhere; }
`;

/** The command that starts the bridge (docs/aws-live-mode.md). Read-only unless `--allow-write` is added. */
export const BRIDGE_COMMAND = 'node scripts/aws-bridge.mjs --profile <your-aws-profile>';
export const BRIDGE_WRITE_NOTE = 'Add --allow-write to let an approved change set apply changes. Add --origin <site> if you open AWSCraft from a deployed address.';

const CAPTION: Readonly<Record<Mode, string>> = {
  sandbox: 'Local simulator',
  planning: 'Nothing is applied',
  live: 'Live AWS: not verified',
};

/** The caption of the active mode. Live says "not verified" until a real account has answered, so the sentence is read from the live session. */
const captionOf = (mode: Mode, verified: boolean): string => (mode === 'live' && verified ? 'Live AWS' : CAPTION[mode]);

/** What happens when you switch: said once in the status line, in the alert feed, and in the tooltip. */
export const SWITCH_NOTE: Readonly<Record<Mode, string>> = {
  sandbox: 'Sandbox: simulated infrastructure. Safe changes run at once in the Local simulator; destructive ones wait for an approved change set.',
  planning: 'Planning: every change is only proposed, with its dependents and cost. Nothing is applied.',
  live: 'Live: real AWS through your local bridge. Every change is planned first, approved by you, and a destructive one needs the resource name typed.',
};

export function ModeBar({ api }: SurfacePanelProps) {
  const ms = modeStatus(api.view);
  const [tip, setTip] = useState<Mode | null>(null);
  const [dlg, setDlg] = useState(false);
  const [said, setSaid] = useState('');
  const [err, setErr] = useState('');
  const liveBtn = useRef<HTMLButtonElement>(null);
  const tipId = useId();
  const live = useLiveStatus();

  const choose = (mode: Mode) => {
    setErr('');
    if (mode === ms.mode) {
      if (mode === 'live') setDlg(true);
      return;
    }
    if (mode === 'live') {
      if (!liveBackendAvailable()) {
        setDlg(true);
        return;
      }
      const r = api.dispatch({ capability: 'set-mode-live', entityIds: [], args: {} });
      if (!r.ok) return void setErr(r.rejection.reason);
    } else {
      const r = api.dispatch({ capability: 'set-mode', entityIds: [], args: { mode } });
      if (!r.ok) return void setErr(r.rejection.reason);
    }
    setSaid(SWITCH_NOTE[mode]);
    api.notify({ text: SWITCH_NOTE[mode], kind: 'info', key: `aws-mode:${mode}` });
  };

  return (
    <div className="awsui aws-modebar" data-testid="aws-modebar" data-mode={ms.mode}>
      <UiStyle />
      <style>{MODE_CSS}</style>
      <div className="seg" role="group" aria-label="Mode">
        {MODES.map((m) => (
          <button
            key={m}
            ref={m === 'live' ? liveBtn : undefined}
            type="button"
            data-testid={`aws-mode-${m}`}
            aria-pressed={ms.mode === m}
            aria-describedby={tip === m ? tipId : undefined}
            aria-haspopup={m === 'live' ? 'dialog' : undefined}
            onClick={() => choose(m)}
            onMouseEnter={() => setTip(m)}
            onMouseLeave={() => setTip((t) => (t === m ? null : t))}
            onFocus={() => setTip(m)}
            onBlur={() => setTip((t) => (t === m ? null : t))}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setTip(null);
            }}
          >
            {MODE_INFO[m].label}
          </button>
        ))}
      </div>
      <span className="caption" data-mode={ms.mode} data-testid="aws-backend" title={ms.info.rule}>
        {captionOf(ms.mode, ms.verified)}
      </span>
      {tip && (
        <div id={tipId} role="tooltip" className="aws-modetip" data-testid="aws-mode-tip">
          {MODE_INFO[tip].rule}
          {tip === 'live' && !ms.verified ? ' Live AWS: not verified.' : ''}
          {tip === 'live' && !liveBackendAvailable() ? ' Not connected: choose Live to see how.' : ''}
        </div>
      )}
      {err && (
        <span role="alert" className="bad" data-testid="aws-mode-error">
          {err}
        </span>
      )}
      <span role="status" className="sr" data-testid="aws-mode-status">
        {said}
      </span>
      {dlg && (
        <LiveDialog
          api={api}
          onClose={() => {
            setDlg(false);
            liveBtn.current?.focus();
          }}
          onSwitched={(m) => setSaid(SWITCH_NOTE[m])}
          status={live}
        />
      )}
    </div>
  );
}

const STATE_TEXT: Readonly<Record<string, string>> = {
  'not-configured': 'Not configured: no bridge token in this session',
  connected: 'Configured, not checked yet',
  unreachable: 'Unreachable',
  'read-only': 'Connected, read-only bridge (it cannot apply changes)',
  writable: 'Connected, the bridge may apply approved changes',
};

/** Connection dialog. The token is held by the client object in memory for this session: not in localStorage, not in the journal, not in React state after Connect. */
function LiveDialog({ api, onClose, onSwitched, status }: { api: SurfaceApi; onClose: () => void; onSwitched: (m: Mode) => void; status: ReturnType<typeof liveStatus> }) {
  const [url, setUrl] = useState(DEFAULT_BRIDGE_URL);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const first = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const mode = modeStatus(api.view).mode;
  useEffect(() => first.current?.focus(), []);

  const connect = async () => {
    setMsg('');
    if (!token.trim()) return void setMsg('Paste the token the bridge printed when it started.');
    try {
      new URL(url);
    } catch {
      return void setMsg('The bridge address is not a valid URL. The default is ' + DEFAULT_BRIDGE_URL + '.');
    }
    setBusy(true);
    setLiveClient(createBridgeClient({ baseUrl: url.trim(), token: token.trim() }));
    setToken(''); // the client holds it; nothing else keeps a copy
    const s = await refreshLiveStatus();
    setBusy(false);
    setMsg(s.state === 'unreachable' ? (s.message ?? 'The bridge did not answer.') : `Bridge answered: ${STATE_TEXT[s.state] ?? s.state}.`);
  };
  const goLive = () => {
    const r = api.dispatch({ capability: 'set-mode-live', entityIds: [], args: {} });
    if (!r.ok) return void setMsg(r.rejection.reason);
    onSwitched('live');
    api.notify({ text: SWITCH_NOTE.live, kind: 'info', key: 'aws-mode:live' });
    onClose();
  };
  const available = liveBackendAvailable() && status.state !== 'unreachable';
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
    }
    if (e.key !== 'Tab' || !root.current) return;
    const f = [...root.current.querySelectorAll<HTMLElement>('button:not([disabled]), input, a[href]')];
    if (!f.length) return;
    const firstEl = f[0]!;
    const lastEl = f[f.length - 1]!;
    if (e.shiftKey && document.activeElement === firstEl) (e.preventDefault(), lastEl.focus());
    else if (!e.shiftKey && document.activeElement === lastEl) (e.preventDefault(), firstEl.focus());
  };

  return (
    <div className="awsui aws-livedlg" data-testid="aws-live-dialog" onKeyDown={keys}>
      <div ref={root} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h3 id={titleId}>Connect to Live AWS</h3>
        <p className="dim" style={{ margin: '0 0 6px' }}>
          Live AWS: not verified. No real account has answered in this session. The browser never holds your AWS credentials: it talks to a bridge on your own computer, and the bridge uses your AWS profile.
        </p>
        <p style={{ margin: '4px 0' }}>
          <strong>Status:</strong> <span data-testid="aws-live-state" data-state={status.state}>{STATE_TEXT[status.state] ?? status.state}</span>
          {status.accountMasked ? <> · account {status.accountMasked}</> : null} · {status.verified ? 'verified' : 'not verified'}
        </p>
        {!available && (
          <p className="warn" data-testid="aws-live-why" style={{ margin: '4px 0' }}>
            Why Live is unavailable: {status.state === 'unreachable' ? (status.message ?? 'the bridge did not answer') : liveUnavailableReason()}
          </p>
        )}
        <p style={{ margin: '6px 0 0' }}>1. Start the bridge in a terminal, in the project folder:</p>
        <pre data-testid="aws-bridge-command">{BRIDGE_COMMAND}</pre>
        <p className="dim" style={{ margin: 0 }}>{BRIDGE_WRITE_NOTE}</p>
        <p style={{ margin: '6px 0 2px' }}>2. Paste the address and the one-time token it prints:</p>
        <label className="field">
          <span>Bridge address</span>
          <input ref={first} value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} autoComplete="off" />
        </label>
        <label className="field">
          <span>Token</span>
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" spellCheck={false} data-testid="aws-live-token" />
          <span className="why">Kept in memory for this session only. It is not saved in the browser or in the journal.</span>
        </label>
        <div className="row" style={{ marginTop: 6 }}>
          <button type="button" className="dc-btn" disabled={busy} onClick={() => void connect()}>
            {busy ? 'Connecting…' : 'Connect'}
          </button>
          <button type="button" className="dc-btn" disabled={status.state === 'not-configured'} onClick={() => (clearLiveClient(), setMsg('Disconnected. The token is forgotten.'))}>
            Disconnect
          </button>
          <button type="button" className="dc-btn" disabled={!available || mode === 'live'} aria-disabled={!available || mode === 'live'} title={available ? '' : 'Connect to the bridge first'} onClick={goLive}>
            {mode === 'live' ? 'Already in Live mode' : 'Switch to Live mode'}
          </button>
          <button type="button" className="dc-btn" onClick={onClose}>
            Close
          </button>
        </div>
        <p role="status" data-testid="aws-live-msg" style={{ margin: '6px 0 0' }}>
          {msg}
        </p>
      </div>
    </div>
  );
}
