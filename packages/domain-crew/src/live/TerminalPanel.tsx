import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SurfaceApi, SurfacePanelProps } from '@directorcraft/surface';
import { isLiveMode } from '../model';
import { ErrorLine, explain } from '../ui';
import { MAX_MESSAGE, type Line } from './protocol';
import { appendLines, approvalOf, activeTerminal, closeTerminal, getClient, noteTerminalError, setActiveTerminal, terminalData, terminals, useLiveStore, type Terminal } from './store';
import { STATUS_WORD, entityId } from './sync';

export const TERMINAL_POLL_MS = 1000;

const PREFIX: Readonly<Record<Line['kind'], string>> = { user: '> ', assistant: '', tool: '$ ', 'tool-result': '  ', status: '· ', subagent: '↳ ', approval: '! ', error: '✗ ' };
const STATE_WORD: Readonly<Record<string, string>> = { running: 'running', ok: 'ok', failed: 'failed' };

/** One terminal line. Tool lines name the tool and say running, ok or failed in words as well as colour. */
function LineRow({ l }: { l: Line }) {
  return (
    <div className="crew-line" data-kind={l.kind} data-state={l.state ?? ''} data-testid="terminal-line">
      <span className="crew-line-prefix" aria-hidden="true">
        {PREFIX[l.kind]}
      </span>
      {l.kind === 'tool' && (
        <span className="crew-line-tool">
          {l.tool ?? 'tool'}
          {l.state && <span className="crew-line-state" data-state={l.state}> [{STATE_WORD[l.state]}]</span>}
          {l.text ? ' ' : ''}
        </span>
      )}
      <span className="crew-line-text">{l.text}</span>
    </div>
  );
}

/** Where the side column is on screen, so the terminal can cover it (the column is too short for a terminal at 1280 x 720). */
function useRectOf(el: HTMLElement | null | undefined, on: boolean): { top: number; left: number; width: number; height: number } | null {
  const [rect, setRect] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    if (!on || !el) return setRect(null);
    const measure = () => {
      const r = el.getBoundingClientRect();
      setRect((o) => (o && o.top === r.top && o.left === r.left && o.width === r.width && o.height === r.height ? o : { top: r.top, left: r.left, width: r.width, height: r.height }));
    };
    measure();
    const ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    ro?.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [el, on]);
  return rect;
}

/**
 * Terminal panel (side slot): tabs of open sessions and subagents, fed by the transcript endpoint with the `after` cursor.
 * While a terminal is open it sits over the side column (queue and entity list come back when the last tab closes).
 */
export function TerminalPanel({ api }: SurfacePanelProps) {
  useLiveStore();
  const tabs = terminals();
  const active = tabs.find((t) => t.key === activeTerminal()) ?? tabs.at(-1);
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
  const shown = isLiveMode(api.view.state) && !!active;
  const rect = useRectOf(anchor?.closest('aside'), shown);
  if (!shown || !active) return null;
  const dock = (
    <div className="crew-dock dc-panel" data-testid="crew-panel-terminal" role="region" aria-label="Terminal" style={rect ? { top: rect.top, left: rect.left, width: rect.width, height: rect.height } : { display: 'none' }}>
      <h3 className="dc-title crew-box-title">
        <span>Terminal</span>
        <span className="crew-dim">Esc closes</span>
      </h3>
      <div role="group" aria-label="Open terminals" className="crew-tabs">
        {tabs.map((t) => (
          <span key={t.key} className="crew-tab" data-active={t.key === active.key}>
            <button type="button" aria-pressed={t.key === active.key} className="dc-btn" onClick={() => setActiveTerminal(t.key)}>
              {t.title.length > 22 ? `${t.title.slice(0, 21)}…` : t.title}
            </button>
            <button type="button" className="dc-btn crew-tab-x" aria-label={`Close terminal ${t.title}`} onClick={() => closeTerminal(t.key)}>
              ×
            </button>
          </span>
        ))}
      </div>
      <TerminalView key={active.key} term={active} api={api} />
    </div>
  );
  return (
    <>
      <div ref={setAnchor} />
      {createPortal(dock, anchor?.closest<HTMLElement>('.dc-surface') ?? document.body)}
    </>
  );
}

function TerminalView({ term, api }: { term: Terminal; api: SurfaceApi }) {
  useLiveStore();
  const data = terminalData(term.key);
  const log = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [paused, setPaused] = useState(false);

  // Poll the transcript after the last cursor while this tab is in front.
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      const client = getClient();
      if (client && (typeof document === 'undefined' || document.visibilityState === 'visible')) {
        try {
          const t = await client.transcript(term.kind, term.id, terminalData(term.key)?.cursor);
          if (!stopped) appendLines(term.key, t.lines, t.cursor, term.kind === 'subagents');
        } catch (e) {
          if (!stopped) noteTerminalError(term.key, e instanceof Error ? e.message : 'The transcript could not be read.');
        }
      }
      if (!stopped) timer = setTimeout(() => void run(), TERMINAL_POLL_MS);
    };
    void run();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [term.key, term.kind, term.id]);

  // Follow new lines unless the reader scrolled up.
  useLayoutEffect(() => {
    const el = log.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [data?.lines.length]);
  const onScroll = () => {
    const el = log.current;
    if (!el) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 12;
    stick.current = atEnd;
    setPaused(!atEnd);
  };
  const jump = () => {
    stick.current = true;
    setPaused(false);
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  const lines = data?.lines ?? [];
  const session = term.kind === 'sessions' ? api.view.entity(entityId.session(term.id)) : undefined;
  const subagent = term.kind === 'subagents' ? api.view.entity(entityId.subagent(term.id)) : undefined;
  // Text still being written is not sent to the browser, so a running turn shows here first, before its words land.
  const state = session ? String(session.props.status) : subagent ? String(subagent.props.status) : '';
  const doing = session?.props.activity ? String(session.props.activity) : '';
  return (
    <div className="crew-term" data-testid="crew-terminal" data-terminal={term.key} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), closeTerminal(term.key))}>
      {state && (
        <div className="crew-term-head" role="status" data-testid="terminal-head" data-status={state}>
          <strong>{STATUS_WORD[state] ?? state}</strong>
          {doing && <span> · {doing}</span>}
          {(state === 'running' || state === 'queued') && <span className="crew-dim"> · the reply appears here when it is complete</span>}
        </div>
      )}
      <div ref={log} role="log" aria-label={`Terminal for ${term.title}`} aria-live="off" tabIndex={0} className="crew-term-log" onScroll={onScroll} data-paused={paused}>
        {lines.length === 0 && !data?.error && <div className="crew-dim">Waiting for lines from Kiro Crew…</div>}
        {lines.map((l) => (
          <LineRow key={l.id} l={l} />
        ))}
      </div>
      {paused && (
        <button type="button" className="dc-btn crew-jump" onClick={jump}>
          Paused. Jump to latest
        </button>
      )}
      <ErrorLine text={data?.error ?? ''} />
      {term.kind === 'sessions' && session && <ApprovalStrip api={api} entity={session.id} remote={term.id} />}
      {term.kind === 'sessions' ? session ? <SendBox api={api} entity={session.id} title={term.title} /> : <small className="crew-dim">This session is no longer in your Kiro Crew.</small> : <small className="crew-dim">A subagent&apos;s transcript is read-only. Send messages to its parent session.</small>}
    </div>
  );
}

/** Shows the pending tool approval of a session, with Approve and Deny. */
export function ApprovalStrip({ api, entity, remote }: { api: SurfaceApi; entity: string; remote: string }) {
  useLiveStore();
  const [error, setError] = useState('');
  const ap = approvalOf(remote);
  if (!ap) return null;
  const answer = (decision: 'approve' | 'deny') => {
    const r = api.dispatch({ capability: `${decision}-tool`, entityIds: [entity], args: { approvalId: ap.id } });
    setError(r.ok ? '' : explain(r));
  };
  return (
    <div className="crew-approval" data-testid="crew-approval" role="group" aria-label="Pending approval">
      <strong>! Approval needed: {ap.tool}</strong>
      <div className="crew-approval-summary">{ap.summary}</div>
      <div className="crew-row">
        <button type="button" className="dc-btn" onClick={() => answer('approve')} title="Cannot be undone. The session runs the tool.">
          Approve
        </button>
        <button type="button" className="dc-btn" onClick={() => answer('deny')} title="Cannot be undone. The session is told it may not run the tool.">
          Deny
        </button>
      </div>
      <ErrorLine text={error} />
    </div>
  );
}

/** The send box of a session terminal: a command through the dispatcher, with its result shown right here. */
function SendBox({ api, entity, title }: { api: SurfaceApi; entity: string; title: string }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [jobId, setJobId] = useState<string | null>(null);
  const job = jobId ? api.view.state.jobs[jobId] : undefined;
  const send = () => {
    const r = api.dispatch({ capability: 'send-message', entityIds: [entity], args: { text } });
    if (!r.ok) return setError(explain(r));
    setError('');
    setText('');
    setJobId(r.outcome.jobIds[0] ?? null);
  };
  return (
    <div className="crew-send">
      <label className="crew-dim" htmlFor={`crew-send-${entity}`}>
        Message to {title}
      </label>
      <textarea
        id={`crew-send-${entity}`}
        rows={2}
        maxLength={MAX_MESSAGE}
        value={text}
        placeholder="Type a message. Enter sends, Shift+Enter adds a line."
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
      />
      <div className="crew-row">
        <button type="button" className="dc-btn" disabled={!text.trim()} title={text.trim() ? 'Cannot be undone. The message goes to your real session.' : 'Type a message first.'} onClick={send}>
          Send message
        </button>
        {job && (
          <span role="status" className="crew-dim" data-testid="crew-send-state" data-state={job.state}>
            {job.state === 'confirmed' ? 'Sent.' : job.state === 'failed' || job.state === 'unresolved' ? '' : 'Sending…'}
          </span>
        )}
      </div>
      {job && (job.state === 'failed' || job.state === 'unresolved') && <ErrorLine text={job.reason ?? 'The message was not sent.'} />}
      <ErrorLine text={error} />
    </div>
  );
}
