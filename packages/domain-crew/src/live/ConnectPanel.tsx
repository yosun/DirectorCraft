import { useEffect, useId, useRef, useState } from 'react';
import type { SurfacePanelProps } from '@directorcraft/surface';
import { isLiveMode } from '../model';
import { Boxed } from '../ui';
import { DEFAULT_BRIDGE_URL } from './client';
import { BROWSER_NOTE, INSTALL_COMMANDS, agentInstructions, OS_LABEL, changeAddress, detectOs, disconnectFromHelper, retryFlow, useFlow, type FlowState, type Os } from './flow';
import { connect, defaultBridgeUrl, getClient, liveStatus, refreshStatus, statusLabel, useLiveStore } from './store';

/** How the dev routes start a helper from a clone of the repository. Shown only on the "wrong helper" and policy messages. */
export const BRIDGE_COMMAND = 'node scripts/crew-bridge.mjs';
export const BRIDGE_SERVE_COMMAND = 'node scripts/crew-bridge.mjs --serve apps/host/dist';

const ASIDE: Record<FlowState['step'], string> = {
  idle: 'not connected',
  looking: 'looking for the helper',
  'not-found': 'helper not found',
  blocked: 'browser may be blocking it',
  problem: 'needs attention',
  pairing: 'waiting for you',
  denied: 'not allowed',
  expired: 'timed out',
  connected: 'connected',
};

/** The OS-specific install one-liner with a Copy button and a switch for the other systems. */
function InstallBlock() {
  const [os, setOs] = useState<Os>(() => detectOs());
  const [copied, setCopied] = useState<'' | 'yes' | 'no' | 'agent'>('');
  const command = INSTALL_COMMANDS[os];
  const copy = async (text: string = command, done: 'yes' | 'agent' = 'yes') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(done);
    } catch {
      setCopied('no');
    }
  };
  return (
    <div data-testid="crew-install">
      <p>
        <strong>Install the CrewCraft helper</strong> (one command, about 10 seconds)
      </p>
      <div role="group" aria-label="Operating system" className="crew-seg">
        {(Object.keys(OS_LABEL) as Os[]).map((o) => (
          <button key={o} type="button" className="dc-btn" aria-pressed={os === o} title={`Show the command for ${OS_LABEL[o]}.`} onClick={() => (setOs(o), setCopied(''))}>
            I use {OS_LABEL[o]}
          </button>
        ))}
      </div>
      <pre className="crew-cmd">
        <code data-testid="crew-install-command">{command}</code>
      </pre>
      <div className="crew-row-inline">
        <button type="button" className="dc-btn" onClick={() => void copy()}>
          Copy setup command
        </button>
        <button type="button" className="dc-btn" title="Copies a message you can paste into your Kiro Crew chat. Its agent runs the install for you; you only press Allow." onClick={() => void copy(agentInstructions(os), 'agent')}>
          Copy for my Kiro Crew agent
        </button>
        <span role="status" className="crew-dim">
          {copied === 'yes' ? 'Copied.' : copied === 'agent' ? 'Copied. Paste it into a Kiro Crew chat; then press Allow when the window opens.' : copied === 'no' ? 'Your browser did not allow copying. Select the line above and copy it.' : ''}
        </span>
      </div>
      <p className="crew-dim">Paste it into a terminal and press Enter. The helper runs on this computer and reads your Kiro Crew through your own login. Nothing leaves your machine. It needs Node.js 18 or newer.</p>
    </div>
  );
}

function Step({ flow }: { flow: FlowState }) {
  switch (flow.step) {
    case 'idle':
      return (
        <div className="crew-row-inline">
          <button type="button" className="dc-btn" onClick={() => retryFlow()}>
            Connect to the helper
          </button>
        </div>
      );
    case 'looking':
      return (
        <p className="crew-dim" data-testid="crew-flow-looking">
          Looking for the helper…
        </p>
      );
    case 'not-found':
      return (
        <>
          <p role="status" className="crew-dim" data-testid="crew-flow-waiting">
            Waiting for the helper… This page notices it by itself as soon as it runs.
          </p>
          <InstallBlock />
          <p className="crew-dim">If your browser asks whether this site may connect to devices on your local network, choose Allow. {BROWSER_NOTE}</p>
        </>
      );
    case 'blocked':
      return (
        <>
          <div className="crew-notice" role="note" data-testid="crew-flow-blocked">
            <p>{flow.message}</p>
            <p className="crew-dim">{BROWSER_NOTE}</p>
            <div className="crew-row-inline">
              <button type="button" className="dc-btn" onClick={() => retryFlow()}>
                Retry
              </button>
            </div>
          </div>
          <details>
            <summary>Install command</summary>
            <InstallBlock />
          </details>
        </>
      );
    case 'problem':
      return (
        <div className="crew-notice" role="note" data-testid="crew-flow-problem" data-problem={flow.problem}>
          <p>{flow.message}</p>
          {flow.problem === 'wrong-helper' && (
            <p className="crew-dim">
              Working from a clone of the repository? Start the helper with <code>{BRIDGE_COMMAND}</code> or <code>{BRIDGE_SERVE_COMMAND}</code>.
            </p>
          )}
          <div className="crew-row-inline">
            <button type="button" className="dc-btn" onClick={() => retryFlow()}>
              Retry
            </button>
          </div>
        </div>
      );
    case 'pairing':
      return (
        <div data-testid="crew-flow-pairing">
          <p>
            A window opened on this computer asking you to allow <strong>{typeof location === 'undefined' ? 'this site' : location.host}</strong>. Check that the code matches:{' '}
            <strong className="crew-code" data-testid="crew-pair-code">
              {flow.code}
            </strong>
            . Press Allow there.
          </p>
          <p role="status" className="crew-dim">
            Waiting for you to allow it…
          </p>
          <div className="crew-row-inline">
            <button type="button" className="dc-btn" title="Asks the helper again. The code changes." onClick={() => retryFlow()}>
              Open the approval window again
            </button>
          </div>
        </div>
      );
    case 'denied':
      return (
        <div className="crew-notice" role="note" data-testid="crew-flow-denied">
          <p>You chose not to allow this site, so nothing was connected.</p>
          <div className="crew-row-inline">
            <button type="button" className="dc-btn" onClick={() => retryFlow()}>
              Try again
            </button>
          </div>
        </div>
      );
    case 'expired':
      return (
        <div className="crew-notice" role="note" data-testid="crew-flow-expired">
          <p>The request ran out of time before it was allowed. It stays open for two minutes.</p>
          <div className="crew-row-inline">
            <button type="button" className="dc-btn" onClick={() => retryFlow()}>
              Try again
            </button>
          </div>
        </div>
      );
    case 'connected':
      return null;
  }
}

/** Connect panel (side slot). Shown in Live mode only. The key the helper hands out is kept in this browser (localStorage) and never in the journal. */
export function ConnectPanel({ api }: SurfacePanelProps) {
  useLiveStore();
  const flow = useFlow();
  const status = liveStatus();
  const [url, setUrl] = useState(defaultBridgeUrl);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const urlId = useId();
  const keyId = useId();
  const top = useRef<HTMLDivElement>(null);
  // The side column is short: when a step that needs the person's attention appears, bring this panel to the top of it.
  useEffect(() => {
    if (['not-found', 'blocked', 'problem', 'pairing', 'denied', 'expired'].includes(flow.step)) top.current?.scrollIntoView?.({ block: 'start' });
  }, [flow.step]);
  if (!isLiveMode(api.view.state)) return null;
  const connected = !!getClient() && flow.step === 'connected';

  const connectWithKey = async () => {
    setBusy(true);
    await connect({ token: key, baseUrl: url });
    setBusy(false);
    setKey('');
  };

  return (
    <Boxed id="connect" title="Connect" aside={<span className="crew-dim">{connected ? 'helper answered' : ASIDE[flow.step]}</span>}>
      <div ref={top} />
      <p className="crew-status" data-testid="crew-connect-status" data-verified={status.verified} data-step={flow.step} role="status">
        <strong>{statusLabel(status)}</strong>
        {!status.verified && status.phase !== 'not-connected' && <span className="crew-dim"> {status.reason}</span>}
      </p>
      {connected ? (
        <div className="crew-row-inline">
          <button type="button" className="dc-btn" onClick={() => void disconnectFromHelper()} title="Forget this browser here and ask the helper to forget it too.">
            Disconnect
          </button>
          {status.phase === 'failed' && (
            <button type="button" className="dc-btn" onClick={() => void refreshStatus()}>
              Check again
            </button>
          )}
          <small className="crew-dim">Connected to {url}</small>
        </div>
      ) : (
        <Step flow={flow} />
      )}
      <details className="crew-advanced" data-testid="crew-advanced">
        <summary>Advanced: address</summary>
        <div className="dc-field">
          <label htmlFor={urlId}>Helper address</label>
          <input id={urlId} type="text" value={url} spellCheck={false} autoComplete="off" onChange={(e) => setUrl(e.target.value)} placeholder={DEFAULT_BRIDGE_URL} onKeyDown={(e) => e.key === 'Enter' && changeAddress(url)} />
          <small className="crew-dim">Only needed if you started the helper on another port. The usual address is {DEFAULT_BRIDGE_URL}.</small>
        </div>
        <div className="crew-row-inline">
          <button type="button" className="dc-btn" onClick={() => changeAddress(url)}>
            Look here
          </button>
        </div>
        {!connected && (
          <>
            <div className="dc-field">
              <label htmlFor={keyId}>Access key (for a helper you started yourself)</label>
              <input id={keyId} type="password" value={key} spellCheck={false} autoComplete="off" onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && key.trim() && void connectWithKey()} />
              <small className="crew-dim">Kept in this browser only. It is not saved in the journal.</small>
            </div>
            <div className="crew-row-inline">
              <button type="button" className="dc-btn" disabled={busy || !key.trim()} title={key.trim() ? '' : 'Paste the access key first.'} onClick={() => void connectWithKey()}>
                {busy ? 'Connecting…' : 'Connect with key'}
              </button>
            </div>
          </>
        )}
      </details>
    </Boxed>
  );
}
