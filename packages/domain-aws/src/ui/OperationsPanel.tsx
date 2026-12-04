/**
 * Operations feed (surface slot `side`): every resource that is not in a steady lifecycle (pending, creating, updating, stopping,
 * deleting) with a progress cue and what it is waiting for, the Auto Scaling group change in progress, the simulator clock beside it,
 * and the finished and failed operations, which stay listed until "Clear finished" (view state only). Critical health and failed
 * operations are reported through `api.notify`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Entity, Job, StateView } from '@directorcraft/core';
import type { SurfaceApi, SurfacePanelProps } from '@directorcraft/surface';
import { DOMAIN, OP } from '../ids';
import { capacityLabel } from '../labels';
import { SimulatorClockPanel } from '../panels';
import { asgOfJob, openCapacityJobOf, readFleetOf } from '../world/fleets';
import { selectMode } from '../world/mode';
import { selectChangeSets, storedChangeSet } from '../world/plan';
import { UiStyle, goTo, nameOf, plural } from './common';

const OPERATING = new Set(['pending', 'creating', 'updating', 'stopping', 'deleting']);
export const isOperating = (e: Entity): boolean => {
  const l = e.props['lifecycle'];
  return typeof l === 'string' && OPERATING.has(l);
};
type Pending = { steps?: { lifecycle?: string }[]; failure?: string } | undefined;
const pendingOf = (e: Entity): Pending => e.props['pending'] as Pending;
const VERB: Readonly<Record<string, string>> = { pending: 'Waiting to start', creating: 'Creating', updating: 'Updating', stopping: 'Stopping', deleting: 'Deleting' };

/** Jobs that are operations on the account (not the simulator clock steps). */
const WORLD_JOB_OPS = new Set<string>([OP.world, OP.discover, OP.setCapacity, OP.provisionBucket, OP.provisionRds, OP.configureResource, OP.deleteResource]);
const byId = (a: Job, b: Job) => a.jobId.localeCompare(b.jobId, undefined, { numeric: true });

/** The sentence for a finished job: the change-set item that carried it, else what the job itself says. */
export function describeJob(view: StateView, job: Job, carried: ReadonlyMap<string, string>): string {
  const c = carried.get(job.jobId);
  if (c) return c;
  const input = (job.input ?? {}) as { observation?: { kind?: string; payload?: Record<string, unknown> }; asg?: string; size?: number; change?: string; name?: string; entityId?: string };
  const legacy: Record<string, string> = { [OP.provisionBucket]: 'Created S3 bucket', [OP.provisionRds]: 'Created database', [OP.configureResource]: 'Changed settings of', [OP.deleteResource]: 'Deleted' };
  if (legacy[job.operation]) return `${legacy[job.operation]} ${input.name ?? nameOf(view, input.entityId)}`.trim();
  if (job.operation === OP.discover) return 'Account discovered';
  if (job.operation === OP.setCapacity) return input.change === 'terminate' ? `Terminated an instance of ${nameOf(view, asgOfJob(job))}` : `Desired capacity of ${nameOf(view, asgOfJob(job))} set to ${input.size}`;
  const o = input.observation;
  const p = (o?.payload ?? {}) as Record<string, unknown>;
  const record = p['record'] as { name?: unknown } | undefined;
  const name = typeof record?.name === 'string' ? record.name : typeof p['name'] === 'string' ? p['name'] : nameOf(view, typeof p['entityId'] === 'string' ? p['entityId'] : undefined);
  switch (o?.kind) {
    case 'resource.created':
      return `Created ${name || 'a resource'}`;
    case 'resource.configured':
      return `Changed settings of ${name || 'a resource'}`;
    case 'resource.deleted':
      return `Deleted ${name || 'a resource'}`;
    case 'resource.invoked':
      return `Test invoked ${name || 'a function'}`;
    case 'resource.connected':
      return 'Connected resources';
    case 'resource.lifecycle': {
      const steps = Array.isArray(p['steps']) ? (p['steps'] as { lifecycle?: string }[]) : [];
      const end = steps.at(-1)?.lifecycle;
      const verb = end === 'stopped' ? 'Stopped' : end === 'deleted' ? 'Deleted' : p['lifecycle'] === 'pending' && end === 'available' ? 'Started' : '';
      return verb ? `${verb} ${name || 'a resource'}` : `${name || 'A resource'} changes state`;
    }
    default:
      return job.operation === OP.world ? 'Operation' : job.operation;
  }
}

const KEY = 'dc:aws:ops-cleared';
const loadCleared = (): Set<string> => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
};
const saveCleared = (s: ReadonlySet<string>) => {
  try {
    localStorage.setItem(KEY, JSON.stringify([...s].slice(-500)));
  } catch {
    /* view state only: a full or blocked store just means the list returns after a reload */
  }
};

function useAlerts(api: SurfaceApi, jobs: readonly Job[], entities: readonly Entity[], label: (j: Job) => string) {
  const failed = useRef<Set<string> | null>(null);
  const critical = useRef<Set<string> | null>(null);
  useEffect(() => {
    const nowFailed = new Set(jobs.filter((j) => j.state === 'failed').map((j) => j.jobId));
    const nowCritical = new Set(entities.filter((e) => e.props['health'] === 'critical').map((e) => e.id));
    // The first reading is the baseline (a reload must not re-announce old failures).
    if (failed.current && critical.current) {
      for (const j of jobs) if (nowFailed.has(j.jobId) && !failed.current.has(j.jobId)) api.notify({ text: `Operation failed: ${label(j)}${j.reason ? `. ${j.reason}` : ''}`, kind: 'warn', key: `aws-op-failed:${j.jobId}` });
      for (const e of entities) if (nowCritical.has(e.id) && !critical.current.has(e.id)) api.notify({ text: `${e.label ?? e.id} is in critical health`, kind: 'attack', entityId: e.id, key: `aws-critical:${e.id}` });
    }
    failed.current = nowFailed;
    critical.current = nowCritical;
  }, [jobs, entities]); // eslint-disable-line react-hooks/exhaustive-deps
}

export function OperationsPanel({ api }: SurfacePanelProps) {
  const view = api.view;
  const mode = selectMode(view);
  const [cleared, setCleared] = useState<Set<string>>(loadCleared);
  const initial = useRef(new Map<string, number>());

  const world = useMemo(() => view.entities({ domain: DOMAIN }), [view.state]);
  const operating = useMemo(() => world.filter((e) => isOperating(e) || (pendingOf(e)?.steps?.length ?? 0) > 0).sort((a, b) => a.id.localeCompare(b.id)), [world]);
  const jobs = useMemo(() => Object.values(view.state.jobs).filter((j) => WORLD_JOB_OPS.has(j.operation)).sort(byId), [view.state]);
  const carried = useMemo(() => {
    const m = new Map<string, string>();
    for (const cs of selectChangeSets(view)) {
      const st = storedChangeSet(view, cs.id);
      for (const it of cs.items) if (st?.jobs?.[it.id]) m.set(st.jobs[it.id]!, it.summary);
    }
    return m;
  }, [view.state]);
  const label = (j: Job) => describeJob(view, j, carried);
  const open = jobs.filter((j) => j.state === 'requested' || j.state === 'running');
  const finished = jobs.filter((j) => (j.state === 'confirmed' || j.state === 'failed') && !cleared.has(j.jobId)).reverse();
  const capJob = openCapacityJobOf(view);
  useAlerts(api, jobs, world, label);

  // Progress: the most steps a resource has had left, against what is left now.
  for (const e of operating) initial.current.set(e.id, Math.max(initial.current.get(e.id) ?? 0, pendingOf(e)?.steps?.length ?? 0));
  const clear = () => {
    const next = new Set([...cleared, ...jobs.filter((j) => j.state === 'confirmed' || j.state === 'failed').map((j) => j.jobId)]);
    setCleared(next);
    saveCleared(next);
  };

  const capAsg = capJob ? asgOfJob(capJob) : undefined;
  const fleet = capAsg ? readFleetOf(view, capAsg) : null;
  const size = (capJob?.input as { size?: number } | null)?.size;
  const busy = operating.length + (capJob ? 1 : 0) + open.filter((j) => j.operation === OP.discover).length;

  return (
    <section className="dc-panel awsui" role="region" aria-label="Operations" data-testid="aws-operations" data-busy={busy} style={{ padding: '6px 8px', flex: 'none' }}>
      <UiStyle />
      <h3 className="dc-title">Operations</h3>
      <SimulatorClockPanel api={api} />
      {busy === 0 && finished.length === 0 && (
        <p className="dim" data-testid="aws-ops-empty" style={{ margin: '4px 0 0' }}>
          Nothing is changing. Creating, updating, stopping or deleting a resource shows here until it settles{mode === 'live' ? '' : ', and in the Local simulator each press of Step moves it one step on'}.
        </p>
      )}
      {(busy > 0 || open.length > 0) && (
        <ul style={{ listStyle: 'none', padding: 0, margin: '4px 0 0' }} aria-label="In progress">
          {discoverRow(open)}
          {capJob && fleet && (
            <li className="box" data-testid="aws-op-row" data-kind="capacity" data-tone="warn">
              <strong>Auto Scaling group {nameOf(view, capAsg)}</strong>: {capacityLabel((capJob.input as { change?: string }).change ?? 'set-desired-capacity', { size })}
              <div className="dim">
                Waiting for {fleet.desired !== size && size !== undefined ? `the desired capacity to become ${size}` : `${Math.max(0, (size ?? fleet.desired) - fleet.inService.length)} more instance(s) to join and pass their health check`}. {fleet.inService.length} in service now.
              </div>
              <div className="progress" role="img" aria-label={`${fleet.inService.length} of ${size ?? fleet.desired} in service`}>
                <i style={{ width: `${Math.min(100, Math.round((fleet.inService.length / Math.max(1, size ?? fleet.desired)) * 100))}%` }} />
              </div>
            </li>
          )}
          {operating.map((e) => {
            const left = pendingOf(e)?.steps?.length ?? 0;
            const start = Math.max(initial.current.get(e.id) ?? left, left, 1);
            const next = pendingOf(e)?.steps?.[0]?.lifecycle;
            const lc = String(e.props['lifecycle'] ?? 'pending');
            return (
              <li key={e.id} className="box" data-testid="aws-op-row" data-kind="resource" data-lifecycle={lc} data-tone="warn">
                <button type="button" className="linkbtn" onClick={() => goTo(api, e.id)} aria-label={`Show ${e.label ?? e.id} on the map`}>
                  {e.label ?? e.id}
                </button>{' '}
                <span className="tag" data-tone="warn">
                  {VERB[lc] ?? lc}
                </span>
                <div className="dim">
                  {left > 0
                    ? mode === 'live'
                      ? `Waiting for AWS to report ${next ?? 'the next state'} (${plural(left, 'step')} left).`
                      : `Waiting for the next simulator step: it becomes ${next ?? 'ready'} (${plural(left, 'step')} left).`
                    : 'Waiting for AWS to report the result.'}
                </div>
                <div className="progress" role="progressbar" aria-label={`${e.label ?? e.id}: ${VERB[lc] ?? lc}`} aria-valuemin={0} aria-valuemax={start} aria-valuenow={start - left}>
                  <i style={{ width: `${Math.round(((start - left) / start) * 100)}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {finished.length > 0 && (
        <div data-testid="aws-ops-finished" style={{ marginTop: 4 }}>
          <div className="row">
            <strong>Finished</strong>
            <button type="button" className="dc-btn" data-testid="aws-ops-clear" onClick={clear}>
              Clear finished
            </button>
          </div>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }} aria-label="Finished operations">
            {finished.map((j) => (
              <li key={j.jobId} data-testid="aws-op-done" data-state={j.state} className={j.state === 'failed' ? 'bad' : undefined}>
                <span className="tag" data-tone={j.state === 'failed' ? 'bad' : 'ok'}>
                  {j.state === 'failed' ? 'Failed' : 'Done'}
                </span>{' '}
                {label(j)}
                {j.state === 'failed' && j.reason ? <div role="note">Reason: {j.reason}</div> : null}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function discoverRow(open: readonly Job[]) {
  const d = open.find((j) => j.operation === OP.discover);
  return d ? (
    <li key="discover" className="box" data-testid="aws-op-row" data-kind="discover" data-tone="warn">
      Discovering the account…
      <div className="dim">Waiting for the account listing to arrive.</div>
    </li>
  ) : null;
}
