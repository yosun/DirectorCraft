import { useEffect, useRef, useState } from 'react';
import type { CoreState } from '@directorcraft/core';
import type { SurfacePanelProps } from '@directorcraft/surface';
import { selectCrew } from './model';
import { buildReport, exportReport, reportEntries, reportPrintHtml, reportRounds } from './report';
import { Boxed, stateClass } from './ui';

/** Copy, Save as .md and Print for one round. Pure text comes from report.ts; this only wires browser APIs. */
function ReportActions({ state, round, onOpen }: { state: CoreState; round: number; onOpen?: () => void }) {
  const [status, setStatus] = useState('');
  const entries = reportEntries(state, { round });
  const none = entries.length === 0;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(exportReport(state, { round }).text);
      setStatus('Copied the report as Markdown.');
    } catch {
      setStatus('The browser blocked copying. Open the large report and select the text instead.');
    }
  };
  const save = () => {
    const f = exportReport(state, { round });
    const url = URL.createObjectURL(new Blob([f.text], { type: `${f.mime};charset=utf-8` }));
    const a = document.createElement('a');
    a.href = url;
    a.download = f.filename;
    a.click();
    URL.revokeObjectURL(url);
    setStatus(`Saved ${f.filename}.`);
  };
  const print = () => {
    const w = window.open('', '_blank');
    if (!w) return setStatus('The browser blocked the print window. Allow pop-ups for this page, or save the .md file instead.');
    w.document.write(reportPrintHtml(buildReport(state, { round })));
    w.document.close();
    w.focus();
    w.print();
    setStatus('Opened the print page.');
  };

  return (
    <>
      <div className="crew-actions" role="group" aria-label="Report actions">
        <button className="dc-btn crew-btn" disabled={none} onClick={() => void copy()}>
          Copy Markdown
        </button>
        <button className="dc-btn crew-btn" disabled={none} onClick={save}>
          Save as .md
        </button>
        <button className="dc-btn crew-btn" disabled={none} onClick={print}>
          Print
        </button>
        {onOpen && (
          <button className="dc-btn crew-btn" onClick={onOpen}>
            Open large report
          </button>
        )}
      </div>
      {none && <small>Nothing to copy, save or print yet. Run the queue first.</small>}
      {status && (
        <small role="status" className="crew-ok" data-testid="crew-report-status">
          {status}
        </small>
      )}
    </>
  );
}

function ReportDialog({ state, round, onClose }: { state: CoreState; round: number; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <>
      <div className="crew-dialog-backdrop" onClick={onClose} />
      <div className="dc-panel crew-dialog" role="dialog" aria-modal="true" aria-label="Crew report">
        <div className="crew-actions" style={{ justifyContent: 'space-between' }}>
          <h3 className="dc-title" style={{ margin: 0 }}>
            Crew report, round {round}
          </h3>
          <button ref={closeRef} className="dc-btn crew-btn" onClick={onClose}>
            Close report
          </button>
        </div>
        <ReportActions state={state} round={round} />
        <pre className="crew-dialog-body" data-testid="crew-report" tabIndex={0} aria-label="Report as Markdown">
          {buildReport(state, { round })}
        </pre>
      </div>
    </>
  );
}

export function ReportPanel({ api }: SurfacePanelProps) {
  const state = api.view.state;
  const current = selectCrew(state).round;
  const rounds = reportRounds(state);
  const [chosen, setChosen] = useState<number | null>(null);
  const [large, setLarge] = useState(false);
  const round = chosen !== null && rounds.includes(chosen) ? chosen : current;
  const entries = reportEntries(state, { round });

  return (
    <Boxed id="report" title="Report" aside={rounds.length > 1 ? undefined : <span className="crew-aside">round {current}</span>}>
      {rounds.length > 1 && (
        <div className="crew-actions">
          <label htmlFor="crew-round">Round</label>
          <select id="crew-round" value={round} onChange={(e) => setChosen(Number(e.target.value))}>
            {rounds.map((r) => (
              <option key={r} value={r}>
                Round {r}
                {r === current ? ' (current)' : ' (finished)'}
              </option>
            ))}
          </select>
        </div>
      )}
      <ul className="crew-list crew-scroll crew-report-list" data-testid="crew-report-panel" aria-label={`Report entries, round ${round}`} tabIndex={0}>
        {entries.length === 0 && <li className="crew-dim">No results yet. Assign documents to workers, press Run queue, and each worker's result appears here.</li>}
        {entries.map((e) => (
          <li key={e.assignmentId} className="crew-row" data-testid="crew-report-entry" data-worker={e.workerId} data-doc={e.documentId} data-state={e.state} data-has-detail={!!e.detail}>
            <div className="crew-row-main">
              <strong>
                {e.workerId} / {e.documentId}
              </strong>
              <span>{e.title}</span>
              <span className="crew-state" data-tone={stateClass(e.state)}>
                {e.state}
              </span>
            </div>
            {e.sourceLabel && <small>{e.sourceLabel}</small>}
            {e.detail ? (
              <code className="crew-detail" data-testid="crew-report-detail">
                {e.detail}
              </code>
            ) : (
              <small>{e.reason ?? 'Waiting for Run queue.'}</small>
            )}
          </li>
        ))}
      </ul>
      <ReportActions state={state} round={round} onOpen={() => setLarge(true)} />
      {large && <ReportDialog state={state} round={round} onClose={() => setLarge(false)} />}
    </Boxed>
  );
}
