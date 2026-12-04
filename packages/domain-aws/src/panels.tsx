import { useEffect, useRef, useState } from 'react';
import type { Job, StateView } from '@directorcraft/core';
import type { SurfaceApi, SurfacePanelProps } from '@directorcraft/surface';
import { capacityLabel, stepsOfJob } from './labels';
import { ID, OP } from './ids';
import { clockPending } from './world/route';
import { asgOfJob, capacityChange, objectiveLabel, openCapacityJob, requestedSize, isConverged, readyOf, type FleetStatus } from './state';
import { UNIT_WEIGHT } from './ids';
import { asgIds, readFleetOf } from './world/fleets';
import { ASG_TYPE, asgBounds, cfnTypeOf } from './world/plan';

/** Auto-advance period. The timer lives in this component (UI side), never at import and never in core. */
export const AUTO_ADVANCE_MS = 1200;

const step = (api: SurfaceApi) => api.dispatch({ capability: 'advance-simulator', entityIds: [], args: {} }, 'system');

/** Surface slot 'clock': auto-advance toggle and a single-step control for the Local simulator clock. */
export function SimulatorClockPanel({ api }: SurfacePanelProps) {
  const [auto, setAuto] = useState(false);
  const latest = useRef(api);
  latest.current = api;
  const pending = clockPending(api.view);

  useEffect(() => {
    if (!auto) return;
    const t = setInterval(() => {
      if (clockPending(latest.current.view)) step(latest.current);
    }, AUTO_ADVANCE_MS);
    return () => clearInterval(t);
  }, [auto]);

  return (
    <div data-testid="aws-clock" data-auto={auto ? 'on' : 'off'} data-pending={pending ? 'yes' : 'no'} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
      <AwsStyle />
      <strong>Simulator clock</strong>
      {/* aria-disabled, not disabled: a button that disables itself under the pointer or the keyboard drops focus to the page, and the surface hotkeys stop working. */}
      <button type="button" data-testid="aws-clock-step" aria-disabled={!pending} onClick={() => pending && step(api)} title={pending ? 'Step simulator clock: move every waiting operation one step on' : 'Nothing is waiting: the simulator has nothing to advance'}>
        Step
      </button>
      <label style={{ whiteSpace: 'nowrap' }}>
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
[data-testid='aws-clock-step'][aria-disabled='true'] { opacity: 0.55; cursor: not-allowed; }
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
export { AwsStyle };

/** The Auto Scaling group the Fleet panel reads: the selected group, the group a selected instance belongs to, else the original one. */
export function fleetGroupOf(api: Pick<SurfaceApi, 'view' | 'selection'>): { asg: string; followed: boolean } {
  const { view, selection } = api;
  for (const id of selection) {
    const e = view.entity(id);
    if (!e) continue;
    if (cfnTypeOf(e) === ASG_TYPE) return { asg: id, followed: true };
    const g = view.edges({ type: 'member-of', from: id })[0];
    if (g) return { asg: g.to, followed: true };
  }
  return { asg: asgIds(view)[0] ?? ID.asg, followed: false };
}

/** The fleet of one Auto Scaling group: what was asked, what AWS reports, and the "N of T ready" rule (only when T are in service). */
export function fleetStatusOf(view: StateView, asg: string): FleetStatus {
  const f = readFleetOf(view, asg);
  const job = openCapacityJob(view, asg);
  const requested = requestedSize(job);
  const target = requested ?? f.desired;
  const raw = { desired: f.desired, inService: f.inService, health: f.health };
  const ready = readyOf(raw);
  return {
    requested,
    jobId: job?.jobId ?? null,
    jobState: job?.state ?? null,
    observedDesired: f.desired,
    inService: f.inService,
    healthy: Object.entries(f.health).filter(([, h]) => h === 'healthy').map(([id]) => id).sort(),
    ready,
    target,
    objective: objectiveLabel({ ready: ready.length, inService: f.inService.length, target, requested: requested !== null }),
    change: capacityChange(job),
    objectiveActive: Object.values(view.state.jobs).some((j) => j.operation === OP.setCapacity && asgOfJob(j) === asg),
    converged: isConverged(raw, target),
    weight: f.inService.length * UNIT_WEIGHT,
  };
}

/** The newest capacity job (open or finished) of one group: what the fleet last did, for the Fleet panel. */
function lastCapacityJob(jobs: Record<string, Job>, asg: string): Job | undefined {
  return Object.values(jobs)
    .filter((j) => j.operation === OP.setCapacity && asgOfJob(j) === asg)
    .sort((a, b) => a.jobId.localeCompare(b.jobId, undefined, { numeric: true }))
    .at(-1);
}

/** Surface slot 'side': requested vs observed desired, in-service and healthy counts, and the derived objective, for the selected Auto Scaling group. */
export function FleetReadoutPanel({ api }: SurfacePanelProps) {
  const { asg, followed } = fleetGroupOf(api);
  const f = fleetStatusOf(api.view, asg);
  const name = api.view.entity(asg)?.label ?? asg;
  const { min, max } = asgBounds(api.view.entity(asg));
  const active = f.objectiveActive;
  const job = lastCapacityJob(api.view.state.jobs, asg);
  const jobInput = (job?.input ?? {}) as { size?: number; change?: string };
  // Jobs of journals written before R-v say reinforce / scale-in / terminate; every row reads in AWS's words.
  const kind = jobInput.change === 'terminate' ? 'terminate-instance' : 'set-desired-capacity';
  const jobTitle = job ? capacityLabel(kind, { size: jobInput.size }) : '';
  const steps = job ? stepsOfJob(api.view, job.jobId) : [];
  const pips = Array.from({ length: Math.max(f.target, f.inService.length, f.observedDesired, 1) }, (_, i) => (i < f.ready.length ? 'ready' : i < f.inService.length ? 'in' : 'off'));
  return (
    <section
      className="dc-panel aws-fleet"
      aria-label={`Fleet of Auto Scaling group ${name}`}
      data-testid="aws-fleet"
      data-asg={asg}
      data-requested={f.requested ?? ''}
      data-desired={f.observedDesired}
      data-in-service={f.inService.length}
      data-healthy={f.ready.length}
      data-objective={active ? f.objective : ''}
      data-job-state={f.jobState ?? ''}
    >
      <AwsStyle />
      <h3 className="dc-title">Fleet</h3>
      <div className="aws-insp-hint" data-testid="aws-fleet-group">
        Auto Scaling group {name}, size {min} to {max}.{followed ? '' : ' Select another group to read its fleet.'}
      </div>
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
      <div className="aws-fleet-note">Set desired capacity and Terminate instance cannot be undone once they run.</div>
    </section>
  );
}
