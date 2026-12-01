import { useEffect, useId, useReducer, useRef, useState } from 'react';
import type { CoreState } from '@directorcraft/core';
import type { SurfaceApi, SurfacePanelProps } from '@directorcraft/surface';
import { OBJECTIVE_ID, selectCrew } from './model';
import { defaultDocuments, orderWorkers, workerRefOf } from './workers';
import { Boxed, ErrorLine, LIVE_STATUS, reasons, stateClass, stateWord, useRun } from './ui';

export { defaultDocuments };

/** Selected workers in creation order, and whether the Report hall is selected too. */
export function selectedWorkers(state: CoreState, selection: readonly string[]): { workers: string[]; objectiveSelected: boolean; other: string[] } {
  const view = { state };
  const kind = (id: string) => state.entities[id]?.archetype;
  return {
    workers: orderWorkers(selection.filter((id) => kind(id) === 'worker'), view),
    objectiveSelected: selection.some((id) => kind(id) === 'objective'),
    other: selection.filter((id) => kind(id) !== 'worker' && kind(id) !== 'objective'),
  };
}

/** One document choice per selected worker. Used by the Crew work panel and by the "Assign documents" command-card form. */
export function DocumentPicker(p: { state: CoreState; workers: readonly string[]; value: readonly string[]; onChange: (docs: string[]) => void; error?: string }) {
  const uid = useId();
  const docs = selectCrew(p.state).documents;
  return (
    <div className="crew-list" role="group" aria-label="Document for each worker">
      {p.workers.map((w, i) => (
        <div className="crew-row-main" key={w}>
          <label htmlFor={`${uid}-${i}`}>
            <strong>{workerRefOf({ state: p.state }, w)}</strong> {p.state.entities[w]?.label ?? ''}
          </label>
          <select
            id={`${uid}-${i}`}
            aria-label={`Document for ${workerRefOf({ state: p.state }, w)}`}
            value={p.value[i] ?? ''}
            onChange={(e) => p.onChange(p.workers.map((_, j) => (j === i ? e.target.value : (p.value[j] ?? ''))))}
          >
            {docs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.ref} {d.title}
              </option>
            ))}
          </select>
        </div>
      ))}
      <ErrorLine text={p.error ?? ''} />
    </div>
  );
}

/** Keeps `value` filled with the defaults until the person chooses, so the picker never shows something the command would not send. */
export function useDocumentChoice(state: CoreState, workers: readonly string[], value: readonly string[] | undefined, onChange: (docs: string[]) => void) {
  const defaults = defaultDocuments(state, workers);
  const valid = value && value.length === workers.length && value.every((d) => selectCrew(state).documents.some((x) => x.id === d));
  useEffect(() => {
    if (!valid && defaults.length === workers.length) onChange(defaults);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workers.join(','), valid, defaults.join(',')]);
  return valid ? [...value] : defaults;
}

function Assign({ api }: { api: SurfaceApi }) {
  const state = api.view.state;
  const sel = selectedWorkers(state, api.selection);
  const [chosen, setChosen] = useState<string[] | undefined>();
  const docs = useDocumentChoice(state, sel.workers, chosen, setChosen);
  const { error, run } = useRun(api);
  const [note, setNote] = useState('');
  const hasDocs = selectCrew(state).documents.length > 0;

  const assign = () => {
    const r = run({ capability: 'assign-documents', entityIds: sel.workers, target: { type: 'work-objective', id: OBJECTIVE_ID }, args: { documents: docs } });
    if (r.ok) setNote(`Queued ${sel.workers.length} assignment${sel.workers.length === 1 ? '' : 's'}. Nothing runs until you press Run queue.`);
    else setNote('');
  };
  const blocked = sel.objectiveSelected ? reasons.objectiveSelected : !sel.workers.length ? 'Select workers on the map first: click one, or drag a box around several.' : !hasDocs ? reasons.noDocuments : '';

  return (
    <section className="crew-form" aria-label="Assign documents">
      <strong>Assign documents</strong>
      {blocked ? (
        <small data-testid="crew-assign-reason">{blocked}</small>
      ) : (
        <DocumentPicker state={state} workers={sel.workers} value={docs} onChange={setChosen} />
      )}
      <div className="crew-actions">
        <button className="dc-btn dc-primary crew-btn" disabled={!!blocked} onClick={assign}>
          Assign to report
        </button>
      </div>
      {note && (
        <small role="status" className="crew-ok">
          {note}
        </small>
      )}
      <ErrorLine text={error} />
    </section>
  );
}

/** The states a job moves through on the way to its observed end state, in order (job.submitted is `requested`; the adapter then reports `running`). */
const ladderFor = (real: string): readonly string[] => (real === 'confirmed' ? ['requested', 'running', 'confirmed'] : real === 'failed' || real === 'unresolved' ? ['requested', real] : real === 'running' ? ['requested', 'running'] : real === 'requested' ? ['requested'] : []);
/** Each rung stays on screen this long, and rows start one after another, so progress can be seen (RA1 M-3). */
export const STEP_MS = 450;
export const STAGGER_MS = 150;

/**
 * What the queue shows for each row. The real state comes from the simulator's observations; the local simulator can finish a job in
 * one tick, so the rows would jump from queued to confirmed between two frames. This walks the displayed state along the states the job
 * actually passed through (requested, running, then the observed end), one rung at a time. It never shows a state ahead of the real
 * one, never invents an end state, and starts at the real state for a row first seen already finished (reload).
 */
export function usePacedStates(rows: readonly { id: string; state: string }[]): Record<string, string> {
  const shown = useRef<Record<string, string>>({});
  const real = useRef<Record<string, string>>({});
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [, bump] = useReducer((n: number) => n + 1, 0);
  real.current = Object.fromEntries(rows.map((r) => [r.id, r.state]));
  for (const r of rows) if (!(r.id in shown.current)) shown.current[r.id] = r.state;
  const key = rows.map((r) => `${r.id}=${r.state}`).join(',');
  useEffect(() => {
    /** Move one row one rung toward its latest real state, and again after STEP_MS until it gets there. */
    const advance = (id: string, delay: number) => {
      timers.current.set(
        id,
        setTimeout(() => {
          timers.current.delete(id);
          const end = real.current[id];
          if (end === undefined) return;
          const ladder = ladderFor(end);
          const at = shown.current[id]!;
          shown.current[id] = ladder.length && (at === 'queued' || ladder.includes(at)) ? (ladder[ladder.indexOf(at) + 1] ?? end) : end;
          bump();
          if (shown.current[id] !== end) advance(id, STEP_MS);
        }, delay),
      );
    };
    let order = 0;
    for (const r of rows) {
      if (shown.current[r.id] === r.state || timers.current.has(r.id)) continue;
      const ladder = ladderFor(r.state);
      if (!ladder.length) {
        shown.current[r.id] = r.state; // not part of a run (queued, cancelled, replaced...): show it as it is
        bump();
      } else advance(r.id, order++ * STAGGER_MS);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  return shown.current;
}

export function QueuePanel({ api }: SurfacePanelProps) {
  const crew = selectCrew(api.view.state);
  const { error, run } = useRun(api);
  const [pick, setPick] = useState<Record<string, string>>({});
  const paced = usePacedStates(crew.current.filter((a) => a.effective).map((a) => ({ id: a.id, state: a.state })));
  const shownOf = (a: { id: string; state: string }) => paced[a.id] ?? a.state;
  const p = { ...crew.progress, queued: 0, running: 0, confirmed: 0, failed: 0, unresolved: 0 };
  for (const a of crew.effective) {
    const st = shownOf(a);
    if (st === 'queued') p.queued++;
    else if (st === 'requested' || st === 'running') p.running++;
    else if (st === 'confirmed' || st === 'failed' || st === 'unresolved') p[st]++;
  }
  const parts = [p.queued && `${p.queued} queued`, p.running && `${p.running} running`, p.confirmed && `${p.confirmed} done`, p.failed && `${p.failed} failed`, p.unresolved && `${p.unresolved} not run`].filter(Boolean);
  const nothingToRun = crew.runnable.length === 0;
  const capabilityOf = (commandId: string): string | undefined => api.view.state.ledger.commands[commandId]?.payload?.capability;

  return (
    <Boxed id="work" title="Crew work" aside={<span className="crew-aside" data-testid="crew-live-status">{LIVE_STATUS}</span>}>
      <Assign api={api} />
      <div data-testid="crew-queue" data-effective-count={crew.effective.length} data-job-count={crew.jobs.length} data-runnable-count={crew.runnable.length} data-round={crew.round} className="crew-list">
        <div role="status" data-testid="crew-progress" aria-live="polite">
          Round {crew.round}: {parts.length ? parts.join(', ') : 'nothing queued yet'}
        </div>
        {p.total > 0 && (
          <div className="crew-progress" role="progressbar" aria-label="Run progress" aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.confirmed}>
            <span style={{ width: `${(100 * p.confirmed) / p.total}%` }} />
          </div>
        )}
        <div className="crew-actions">
          <button className="dc-btn crew-btn" data-testid="crew-run-queue" disabled={nothingToRun} aria-describedby="crew-run-why" onClick={() => run({ capability: 'run-queue', entityIds: [], args: { backend: 'local-simulator' } })}>
            Run queue
          </button>
          <button className="dc-btn crew-btn" data-testid="crew-run-live" disabled={nothingToRun} aria-describedby="crew-live-why" onClick={() => run({ capability: 'run-queue', entityIds: [], args: { backend: 'live-kiro' } })}>
            Try Live Kiro
          </button>
          <button className="dc-btn crew-btn" disabled={crew.finished.length === 0} aria-describedby="crew-round-why" onClick={() => run({ capability: 'start-new-round', entityIds: [], args: {} })}>
            Start new round
          </button>
          <small data-testid="crew-job-count">jobs: {crew.jobs.length}</small>
        </div>
        {nothingToRun && <small id="crew-run-why">{reasons.nothingQueued}</small>}
        <small id="crew-live-why">{reasons.liveUnavailableHelp}</small>
        <small id="crew-round-why">{crew.finished.length ? 'Start new round cannot be undone. The finished report stays under Report.' : reasons.noFinishedWork}</small>
      </div>

      <ul className="crew-list crew-scroll" style={{ maxHeight: 220 }} data-testid="crew-queue-scroll" aria-label="Assignments">
        {crew.current.length === 0 && <li className="crew-dim">No assignments yet. Select workers on the map and use "Assign documents" below, or right-click the Report hall.</li>}
        {crew.current.map((a) => {
          const ref = a.workerRef ?? a.workerId;
          const label = `${ref}/${a.docRef}`;
          const canChange = a.effective && (a.status === 'queued' || a.state === 'unresolved' || a.state === 'failed') && !a.result;
          const undoReplace = a.status === 'queued' && capabilityOf(a.createdBy) === 'reassign-assignment';
          const undoCancel = a.status === 'cancelled' && !!a.cancelledBy;
          const replacement = crew.log.find((x) => x.id === a.supersededBy);
          return (
            <li key={a.id} className="crew-row" data-testid="crew-queue-row" data-assignment-id={a.id} data-worker={ref} data-doc={a.docRef} data-status={a.status} data-state={a.state} data-effective={a.effective} data-source={a.source} data-job-id={a.jobId ?? ''}>
              <div className="crew-row-main">
                <strong>{label}</strong>
                <span>{a.docTitle}</span>
                <span className="crew-state" data-tone={stateClass(a.effective ? shownOf(a) : a.state)} data-shown={a.effective ? shownOf(a) : a.state}>
                  {a.state === 'superseded' ? `replaced${replacement ? ` by ${replacement.docRef}` : ''}` : stateWord(a.effective ? shownOf(a) : a.state)}
                </span>
              </div>
              <small>
                {a.source}
                {a.job?.reason ? `. ${a.job.reason}` : ''}
              </small>
              {(canChange || undoReplace || undoCancel) && (
                <div className="crew-actions">
                  {canChange && (
                    <>
                      <button className="dc-btn crew-btn" aria-label={`Cancel ${label}`} onClick={() => run({ capability: 'cancel-assignment', entityIds: [], args: { assignmentId: a.id } })}>
                        Cancel
                      </button>
                      <select aria-label={`Replace ${ref} document`} data-testid={`crew-reassign-doc-${ref}`} value={pick[a.id] ?? ''} onChange={(e) => setPick({ ...pick, [a.id]: e.target.value })}>
                        <option value="">replace with...</option>
                        {crew.documents
                          .filter((d) => d.id !== a.documentId)
                          .map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.ref} {d.title}
                            </option>
                          ))}
                      </select>
                      <button className="dc-btn crew-btn" aria-label={`Replace ${label}`} data-testid={`crew-reassign-${ref}`} disabled={!pick[a.id]} onClick={() => run({ capability: 'reassign-assignment', entityIds: [], args: { assignmentId: a.id, documentId: pick[a.id] } })}>
                        Replace
                      </button>
                    </>
                  )}
                  {(undoReplace || undoCancel) && (
                    <button className="dc-btn crew-btn" data-testid={`crew-undo-${ref}`} aria-label={`Undo ${undoCancel ? 'cancel of' : 'replace of'} ${label}`} onClick={() => api.undo(undoCancel ? a.cancelledBy! : a.createdBy)}>
                      Undo
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <ErrorLine text={error} />
    </Boxed>
  );
}
