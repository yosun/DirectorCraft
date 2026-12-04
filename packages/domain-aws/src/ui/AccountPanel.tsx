/**
 * Account panel (surface slot `side`): the "Discover account" action on the starter world, a summary once it lands (resources per type
 * and region, what was skipped and why, monthly cost), and Rescan, which reports drift (changed, appeared, vanished).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Entity, StateView } from '@directorcraft/core';
import type { SurfacePanelProps } from '@directorcraft/surface';
import { DOMAIN, OP, entityIdOf } from '../ids';
import { RESOURCE_TYPES, typeDef } from '../ontology';
import { planDiscovery } from '../live';
import { sandboxInventory } from '../world/sandboxAccount';
import { cfnTypeOf } from '../world/plan';
import { selectMode } from '../world/mode';
import { UiStyle, plural, usd } from './common';

/** Entities that are AWS resources of the account (not the Region/zone structure). */
export function accountResources(view: StateView): Entity[] {
  return view
    .entities({ domain: DOMAIN })
    .filter((e) => typeof e.props['cfnType'] === 'string' && typeof e.props['account'] === 'string' && !typeDef(cfnTypeOf(e))?.pseudo);
}
/** The starter environment carries the account facts too, so "discovered" is read from the journal: a discovery job that landed. */
export const isDiscovered = (view: StateView): boolean => Object.values(view.state.jobs).some((j) => j.operation === OP.discover && j.state === 'confirmed');

export interface Summary {
  readonly total: number;
  readonly regions: readonly { region: string; count: number; types: readonly { type: string; count: number }[] }[];
  readonly monthlyUsd: number;
}
export function summarize(view: StateView): Summary {
  const by = new Map<string, Map<string, number>>();
  let monthlyUsd = 0;
  const all = accountResources(view);
  for (const e of all) {
    const region = String(e.props['region'] ?? 'unknown');
    const t = typeDef(cfnTypeOf(e))?.name ?? cfnTypeOf(e);
    const m = by.get(region) ?? new Map<string, number>();
    m.set(t, (m.get(t) ?? 0) + 1);
    by.set(region, m);
    monthlyUsd += typeof e.props['monthlyCostUsd'] === 'number' ? e.props['monthlyCostUsd'] : 0;
  }
  const regions = [...by.entries()]
    .map(([region, m]) => ({ region, count: [...m.values()].reduce((a, b) => a + b, 0), types: [...m.entries()].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)) }))
    .sort((a, b) => a.region.localeCompare(b.region));
  return { total: all.length, regions, monthlyUsd: Math.round(monthlyUsd * 100) / 100 };
}

/** What a scan compares: the facts a resource reports about itself. */
const fingerprint = (e: Entity): Record<string, unknown> => ({ name: e.label, lifecycle: e.props['lifecycle'], health: e.props['health'], cost: e.props['monthlyCostUsd'], tags: e.props['tags'], config: e.props['config'] });
export type Snapshot = ReadonlyMap<string, { name: string; fp: Record<string, unknown> }>;
export const snapshotOf = (view: StateView): Snapshot => new Map(accountResources(view).map((e) => [e.id, { name: e.label ?? e.id, fp: fingerprint(e) }]));

export interface Drift {
  readonly changed: readonly { id: string; name: string; what: string[] }[];
  readonly appeared: readonly string[];
  readonly vanished: readonly string[];
  readonly unchanged: number;
}
const show = (v: unknown): string => (v === undefined ? 'none' : typeof v === 'object' ? JSON.stringify(v) : String(v));
export function driftBetween(before: Snapshot, after: Snapshot): Drift {
  const changed: { id: string; name: string; what: string[] }[] = [];
  const vanished: string[] = [];
  let unchanged = 0;
  for (const [id, b] of before) {
    const a = after.get(id);
    if (!a) {
      vanished.push(b.name);
      continue;
    }
    const what = Object.keys(b.fp).filter((k) => JSON.stringify(b.fp[k]) !== JSON.stringify(a.fp[k])).map((k) => `${k} ${show(b.fp[k])} → ${show(a.fp[k])}`);
    if (what.length) changed.push({ id, name: a.name, what });
    else unchanged++;
  }
  const appeared = [...after].filter(([id]) => !before.has(id)).map(([, a]) => a.name);
  return { changed, appeared: appeared.sort(), vanished: vanished.sort(), unchanged };
}

/** Resources of the Local simulator's account that this session removed: a later discovery does not bring them back. */
export const removedInSession = (view: StateView): string[] =>
  sandboxInventory()
    .filter((r) => !view.entity(entityIdOf(r)))
    .map((r) => r.name)
    .sort();

const latestDiscover = (view: StateView) => Object.values(view.state.jobs).filter((j) => j.operation === OP.discover).sort((a, b) => a.jobId.localeCompare(b.jobId, undefined, { numeric: true })).at(-1);
const open = (state: string | undefined) => state === 'requested' || state === 'running';

export function AccountPanel({ api }: SurfacePanelProps) {
  const view = api.view;
  const discovered = isDiscovered(view);
  const job = latestDiscover(view);
  const scanning = open(job?.state);
  const summary = useMemo(() => summarize(view), [view.state]);
  const [before, setBefore] = useState<{ snap: Snapshot; jobs: ReadonlySet<string> } | null>(null);
  const [drift, setDrift] = useState<Drift | null>(null);
  const [said, setSaid] = useState('');
  const [err, setErr] = useState('');
  const mode = selectMode(view);

  // A rescan finishes when a discovery job that did not exist at the start has settled: then compare.
  useEffect(() => {
    if (!before || !job || before.jobs.has(job.jobId) || open(job.state)) return;
    if (job.state === 'failed') {
      setBefore(null);
      setErr(job.reason ? `The scan failed: ${job.reason}` : 'The scan failed.');
      return;
    }
    const d = driftBetween(before.snap, snapshotOf(view));
    setDrift(d);
    setBefore(null);
    setSaid(d.changed.length + d.appeared.length + d.vanished.length === 0 ? 'Rescan finished: no drift.' : `Rescan finished: ${d.changed.length} changed, ${d.appeared.length} appeared, ${d.vanished.length} vanished.`);
  }, [before, job, view]);
  // Say it when a discovery lands (not for the one already in the journal at mount, and not for a rescan: that reports drift instead).
  const seenJob = useRef<string | undefined>(job ? `${job.jobId}:${job.state}` : undefined);
  useEffect(() => {
    if (!job || job.state !== 'confirmed' || before || seenJob.current === `${job.jobId}:confirmed`) return;
    seenJob.current = `${job.jobId}:confirmed`;
    setSaid(`Discovery finished: ${plural(summarize(view).total, 'resource')}.`);
  }, [job?.jobId, job?.state, before]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = (rescan: boolean) => {
    setErr('');
    setDrift(null);
    const jobs = new Set(Object.values(view.state.jobs).filter((j) => j.operation === OP.discover).map((j) => j.jobId));
    const r = api.dispatch({ capability: 'discover-account', entityIds: [], args: {} });
    if (!r.ok) return void setErr(`Not done: ${r.rejection.reason}`);
    if (rescan) setBefore({ snap: snapshotOf(view), jobs });
    setSaid(rescan ? 'Rescanning the account…' : 'Discovering the account…');
  };

  const skipped = useMemo(() => planDiscovery(RESOURCE_TYPES).skipped.filter((s) => !typeDef(s.cfnType)?.pseudo), []);
  const removed = discovered && mode !== 'live' ? removedInSession(view) : [];

  return (
    <section className="dc-panel awsui" data-testid="aws-account" data-discovered={String(discovered)} aria-labelledby="aws-account-h" style={{ padding: '6px 8px', flex: 'none' }}>
      <UiStyle />
      <h3 className="dc-title" id="aws-account-h">
        Account
      </h3>
      {!discovered && !scanning && (
        <p className="dim" data-testid="aws-account-empty" style={{ margin: '0 0 4px' }}>
          The map shows only the starter environment. Discover the account to draw its resources, regions and relationships. Discovery is a read: it changes nothing in AWS.
        </p>
      )}
      <div className="row">
        <button type="button" className="dc-btn" data-testid="aws-discover" aria-disabled={scanning || undefined} disabled={scanning} onClick={() => run(false)} style={discovered ? undefined : { fontWeight: 700, borderColor: 'var(--dc-accent)' }}>
          {scanning && !before ? 'Discovering…' : 'Discover account'}
        </button>
        {discovered && (
          <button type="button" className="dc-btn" data-testid="aws-rescan" disabled={scanning} onClick={() => run(true)} title="Read the account again and report what changed, appeared or vanished">
            {before ? 'Rescanning…' : 'Rescan'}
          </button>
        )}
        <span className="dim">{mode === 'live' ? 'Live AWS: not verified' : 'Local simulator'}</span>
      </div>
      {err && (
        <div className="bad" role="alert" data-testid="aws-account-error">
          {err}
        </div>
      )}
      <div role="status" className="sr" data-testid="aws-account-status">
        {said}
      </div>
      {discovered && (
        <div data-testid="aws-account-summary" style={{ marginTop: 4 }}>
          <div>
            <strong>{plural(summary.total, 'resource')}</strong> in {plural(summary.regions.filter((r) => r.region !== 'global').length, 'region')}
            {summary.regions.some((r) => r.region === 'global') ? ' and the global services' : ''}, <strong>{usd(summary.monthlyUsd)}</strong> per month (estimated).
          </div>
          {summary.regions.map((r) => (
            <details key={r.region} data-testid={`aws-account-region-${r.region}`}>
              <summary>
                {r.region}: {plural(r.count, 'resource')}
              </summary>
              <ul>
                {r.types.map((t) => (
                  <li key={t.type}>
                    {t.count} {t.type}
                  </li>
                ))}
              </ul>
            </details>
          ))}
          <details data-testid="aws-account-skipped">
            <summary>Skipped and why ({removed.length + skipped.length})</summary>
            {removed.length + skipped.length === 0 && <p className="dim">Nothing was skipped: every resource type of the account was listed.</p>}
            <ul>
              {removed.length > 0 && (
                <li>
                  Removed in this session, so not drawn again: {removed.slice(0, 6).join(', ')}
                  {removed.length > 6 ? ` and ${removed.length - 6} more` : ''}.
                </li>
              )}
              {skipped.map((s) => (
                <li key={s.cfnType}>
                  {typeDef(s.cfnType)?.name ?? s.cfnType}: {s.reason} <span className="dim">(a Live scan skips it)</span>
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
      {drift && (
        <div className="box" data-testid="aws-drift" data-tone={drift.changed.length + drift.appeared.length + drift.vanished.length ? 'warn' : undefined}>
          <strong>Drift</strong>
          {drift.changed.length + drift.appeared.length + drift.vanished.length === 0 ? (
            <div>No drift: all {plural(drift.unchanged, 'resource')} match what was already known.</div>
          ) : (
            <ul>
              {drift.changed.map((c) => (
                <li key={c.id}>
                  Changed: {c.name} ({c.what.join('; ')})
                </li>
              ))}
              {drift.appeared.length > 0 && <li>Appeared: {drift.appeared.join(', ')}</li>}
              {drift.vanished.length > 0 && <li>Vanished: {drift.vanished.join(', ')}</li>}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
