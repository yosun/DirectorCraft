import { Fragment, useEffect, useRef, useState } from 'react';
import type { Job } from '@directorcraft/core';
import type { SurfaceApi, SurfacePanelProps } from '@directorcraft/surface';
import { deleteConfirmText } from './capabilities';
import { EditFields, editorFor } from './editors';
import { inspectorFields } from './inspector';
import { capacityLabel, stepsOfJob } from './labels';
import { ARCH, OP } from './ids';
import { simulatorPending } from './sim';
import { selectFleet } from './state';

/** Auto-advance period. The timer lives in this component (UI side), never at import and never in core. */
export const AUTO_ADVANCE_MS = 1200;

const step = (api: SurfaceApi) => api.dispatch({ capability: 'advance-simulator', entityIds: [], args: {} }, 'system');

/** Surface slot 'clock': auto-advance toggle and a single-step control for the Local simulator clock. */
export function SimulatorClockPanel({ api }: SurfacePanelProps) {
  const [auto, setAuto] = useState(false);
  const latest = useRef(api);
  latest.current = api;
  const pending = simulatorPending(api.view);

  useEffect(() => {
    if (!auto) return;
    const t = setInterval(() => {
      if (simulatorPending(latest.current.view)) step(latest.current);
    }, AUTO_ADVANCE_MS);
    return () => clearInterval(t);
  }, [auto]);

  return (
    <div data-testid="aws-clock" data-auto={auto ? 'on' : 'off'} data-pending={pending ? 'yes' : 'no'}>
      <strong>Local simulator clock</strong>{' '}
      <button type="button" data-testid="aws-clock-step" disabled={!pending} onClick={() => step(api)}>
        Step
      </button>{' '}
      <label>
        <input type="checkbox" data-testid="aws-clock-auto" checked={auto} onChange={(ev) => setAuto(ev.target.checked)} /> Auto-advance
      </label>
    </div>
  );
}

/**
 * Theme-only styling (CSS variables), injected once by the domain panels. Domain-scoped: it only exists while AWSCraft is mounted.
 * shortcut: a <style> element instead of a CSS import, because domain packages ship as TS sources with no CSS pipeline; move to surface.css if more domains need it.
 */
const AWS_CSS = `
.aws-fleet { padding: 6px 8px; flex: none; }
.aws-fleet-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; margin-top: 4px; }
.aws-fleet-cell { background: var(--dc-world-bg); border: 1px solid var(--dc-panel-edge); border-radius: var(--dc-radius); padding: 3px 1px; text-align: center; min-width: 0; }
.aws-fleet-cell b { display: block; font-size: 20px; line-height: 1.1; color: var(--dc-text); }
.aws-fleet-cell small { display: block; font-size: 8px; text-transform: uppercase; letter-spacing: 0; color: var(--dc-text-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.aws-fleet-cell[data-kind='requested'] { border-color: var(--dc-warn); }
.aws-fleet-cell[data-kind='requested'] b { color: var(--dc-warn); }
.aws-fleet-cell[data-kind='healthy'] b { color: var(--dc-ok); }
.aws-fleet-obj { margin-top: 5px; padding: 3px 6px; border: 1px solid var(--dc-panel-edge); border-radius: var(--dc-radius); font-weight: 700; text-align: center; color: var(--dc-text-dim); }
.aws-fleet-obj[data-active='true'] { color: var(--dc-warn); border-color: var(--dc-warn); }
.aws-fleet-obj[data-converged='true'] { color: var(--dc-ok); border-color: var(--dc-ok); }
.aws-fleet-pips { display: flex; gap: 3px; margin-top: 4px; justify-content: center; }
.aws-fleet-pip { width: 18px; height: 6px; border: 1px solid var(--dc-panel-edge); background: var(--dc-world-bg); }
.aws-fleet-pip[data-on='in'] { background: var(--dc-warn); }
.aws-fleet-pip[data-on='ready'] { background: var(--dc-ok); border-color: var(--dc-ok); }
[data-testid='inspector'] { display: flex; flex-direction: column; overflow-y: scroll !important; }
[data-testid='inspector']::-webkit-scrollbar { width: 10px; }
[data-testid='inspector']::-webkit-scrollbar-track { background: var(--dc-world-bg); }
[data-testid='inspector']::-webkit-scrollbar-thumb { background: var(--dc-accent); border-radius: 4px; }
[data-testid='inspector'] .dc-title { order: -2; position: sticky; top: -6px; background: var(--dc-panel); z-index: 1; margin: 0 0 2px; }
.aws-insp-facts { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 1px 10px; font-size: 12px; margin: 2px 0 4px; }
.aws-insp-facts dt { color: var(--dc-text-dim); }
.aws-insp-facts dd { margin: 0; overflow-wrap: anywhere; }
.aws-insp-edit { border-top: 1px solid var(--dc-panel-edge); margin-top: 4px; padding-top: 4px; }
.aws-insp-edit h4 { margin: 0 0 3px; font-size: 11px; text-transform: uppercase; color: var(--dc-text-dim); }
.aws-insp-confirm { border: 1px solid var(--dc-warn); padding: 4px 6px; margin-top: 4px; }
.aws-steps { margin-top: 5px; font-size: 11px; }
.aws-steps summary { cursor: pointer; color: var(--dc-text-dim); }
.aws-steps ol { margin: 3px 0 0; padding-left: 18px; }
.aws-fleet-note { margin-top: 5px; font-size: 10px; color: var(--dc-text-dim); }
[data-testid='inspector']::after { content: ''; order: 99; position: sticky; bottom: -6px; flex: none; height: 18px; margin-top: -18px; pointer-events: none; background: linear-gradient(to bottom, transparent, var(--dc-panel)); }
[data-testid='panel-aws-inspector'] { order: -1; }
.aws-insp-head { display: flex; align-items: center; gap: 6px; margin: 0 0 3px; flex-wrap: wrap; }
.aws-insp-chip { border: 1px solid var(--dc-accent); border-radius: 99px; padding: 0 8px; font-size: 11px; color: var(--dc-accent); }
.aws-insp-hint { font-size: 10px; color: var(--dc-text-dim); }
`;
const AwsStyle = () => <style data-testid="aws-style">{AWS_CSS}</style>;

const spaced = (t: string) => t.replace(/-/g, ' ');

/**
 * Surface slot 'inspector': readable facts (no coordinates, weights or generated ids), the service chip, how the
 * resource connects, and for resources made from the palette the edit fields and Delete with its confirmation.
 * The generic property grid is hidden by the panel stylesheet: it lists internals (F1-28).
 */
export function AwsInspectorPanel({ api }: SurfacePanelProps) {
  const e = api.selection.length === 1 ? api.view.entity(api.selection[0]!) : undefined;
  const props = (e?.props ?? {}) as Record<string, unknown>;
  const service = typeof props['service'] === 'string' ? props['service'] : null;
  const parent = typeof props['parentService'] === 'string' ? props['parentService'] : null;
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState('');
  const id = e?.id;
  useEffect(() => {
    setDraft({});
    setConfirming(false);
    setNote('');
  }, [id]);
  const ed = editorFor(e);
  const label = (x: string) => api.view.entity(x)?.label ?? x;
  const links = e ? [...api.view.edges({ from: e.id }).map((x) => `${spaced(x.type)} ${label(x.to)}`), ...api.view.edges({ to: e.id }).map((x) => `${label(x.from)} ${spaced(x.type)} this`)] : [];
  const say = (r: ReturnType<typeof api.dispatch>) => setNote(r.ok ? '' : `Not done: ${r.rejection.reason}${r.rejection.issues?.length ? ` (${r.rejection.issues.join('; ')})` : ''}`);
  return (
    <div data-testid="aws-inspector" data-service={service ?? ''} data-parent-service={parent ?? ''}>
      <AwsStyle />
      <div className="aws-insp-head" data-testid="aws-inspector-head" data-service={service ?? ''} data-parent-service={parent ?? ''}>
        {service && <span className="aws-insp-chip">{service}</span>}
        {parent && parent !== service && <span className="aws-insp-hint">part of {parent}</span>}
      </div>
      {e && (
        <>
          <dl className="aws-insp-facts" aria-label={`${e.label ?? e.id} facts`}>
            <dt>Name</dt>
            <dd>{e.label ?? e.id}</dd>
            {inspectorFields(e, api.view).map((f) => (
              <Fragment key={f.key}>
                <dt>{f.label}</dt>
                <dd>{f.value}</dd>
              </Fragment>
            ))}
            {links.length > 0 && (
              <>
                <dt>Connections</dt>
                <dd>{links.join('; ')}</dd>
              </>
            )}
          </dl>
          {ed && (
            <div className="aws-insp-edit" data-testid="aws-resource-editor">
              <h4>Change settings</h4>
              <EditFields entity={e} value={draft} onChange={setDraft} testPrefix="aws-inspector-edit" />
              <button
                type="button"
                className="dc-btn"
                disabled={Object.keys(draft).length === 0}
                onClick={() => {
                  const r = api.dispatch({ capability: ed.capability, entityIds: [e.id], args: draft });
                  say(r);
                  if (r.ok) setDraft({});
                }}
              >
                Save changes
              </button>
              <small className="aws-insp-hint"> Cannot be undone. The name never changes.</small>
              {!confirming ? (
                <button type="button" className="dc-btn" style={{ marginLeft: 6 }} onClick={() => setConfirming(true)}>
                  {e.archetype === ARCH.rds ? 'Delete database' : 'Delete bucket'}…
                </button>
              ) : (
                <div className="aws-insp-confirm" role="alertdialog" aria-label="Confirm delete">
                  <div>{deleteConfirmText(e)}</div>
                  <button
                    type="button"
                    className="dc-btn"
                    onClick={() => {
                      const r = api.dispatch({ capability: 'delete-resource', entityIds: [e.id], args: {} });
                      say(r);
                      setConfirming(false);
                    }}
                  >
                    Delete for good
                  </button>{' '}
                  <button type="button" className="dc-btn" onClick={() => setConfirming(false)}>
                    Keep it
                  </button>
                </div>
              )}
              {note && (
                <div className="dc-err" role="alert">
                  {note}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** The newest capacity job (open or finished): what the fleet last did, for the Fleet panel. */
function lastCapacityJob(jobs: Record<string, Job>): Job | undefined {
  return Object.values(jobs)
    .filter((j) => j.operation === OP.setCapacity)
    .sort((a, b) => a.jobId.localeCompare(b.jobId, undefined, { numeric: true }))
    .at(-1);
}

/** Surface slot 'side': requested vs observed desired, in-service and healthy counts, and the derived objective. */
export function FleetReadoutPanel({ api }: SurfacePanelProps) {
  const f = selectFleet(api.view);
  const active = f.objectiveActive;
  const job = lastCapacityJob(api.view.state.jobs);
  const jobInput = (job?.input ?? {}) as { size?: number; change?: string };
  const jobTitle = job ? capacityLabel(jobInput.change ?? 'reinforce', { size: jobInput.size }) : '';
  const steps = job ? stepsOfJob(api.view, job.jobId) : [];
  const pips = Array.from({ length: Math.max(f.target, f.inService.length, f.observedDesired, 1) }, (_, i) => (i < f.ready.length ? 'ready' : i < f.inService.length ? 'in' : 'off'));
  return (
    <section
      className="dc-panel aws-fleet"
      data-testid="aws-fleet"
      data-requested={f.requested ?? ''}
      data-desired={f.observedDesired}
      data-in-service={f.inService.length}
      data-healthy={f.ready.length}
      data-objective={active ? f.objective : ''}
      data-job-state={f.jobState ?? ''}
    >
      <AwsStyle />
      <h3 className="dc-title">Fleet</h3>
      <div className="aws-fleet-grid">
        <div className="aws-fleet-cell" data-kind="requested" title="Requested size (from the command)">
          <b>{f.requested ?? '-'}</b>
          <small>Requested</small>
        </div>
        <div className="aws-fleet-cell" data-kind="desired" title="Observed desired size">
          <b>{f.observedDesired}</b>
          <small>Desired</small>
        </div>
        <div className="aws-fleet-cell" data-kind="in-service" title="In service">
          <b>{f.inService.length}</b>
          <small>In service</small>
        </div>
        <div className="aws-fleet-cell" data-kind="healthy" title="Healthy and in service">
          <b>{f.ready.length}</b>
          <small>Healthy</small>
        </div>
      </div>
      <div className="aws-fleet-pips" aria-hidden="true">
        {pips.map((k, i) => (
          <span key={i} className="aws-fleet-pip" data-on={k} />
        ))}
      </div>
      <div className="aws-fleet-obj" data-testid="aws-objective" data-active={String(active)} data-converged={String(active && f.converged)}>
        {active ? f.objective : 'Idle: no fleet change in progress'}
      </div>
      {job && (
        <div data-testid="aws-last-change" data-job-state={job.state} style={{ marginTop: 4, fontSize: 11 }}>
          {jobTitle}: {job.state}
        </div>
      )}
      {steps.length > 0 && (
        <details className="aws-steps" data-testid="aws-steps">
          <summary>
            Simulator steps ({steps.length})
          </summary>
          <ol>
            {steps.map((st) => (
              <li key={st.jobId}>{st.text}</li>
            ))}
          </ol>
        </details>
      )}
      <div className="aws-fleet-note">Reinforce, Scale in and Terminate cannot be undone once they run.</div>
    </section>
  );
}
