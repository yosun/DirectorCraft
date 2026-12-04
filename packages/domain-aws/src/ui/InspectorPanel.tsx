/**
 * Generic inspector (surface slot `inspector`), driven by the ontology: one panel for every resource type.
 *   Overview       what it is and how it is doing: lifecycle, health, account, region, environment, application, tags, cost, utilisation, exposure, findings.
 *   Configuration  the settings as AWS reports them, an Edit mode built from the type's updatable properties (create-only ones are shown read-only with
 *                  the reason), and for resources made from the older Build flows their own edit and delete controls.
 *   Operations     every operation of the type with its support label and, when it cannot run, the reason on screen.
 *   Relationships  grouped by layer, each a button that flies the camera there and selects it; relations that cross a service are flagged.
 * A multi-selection shows counts by type, the facts the whole set shares, and only the commands valid for all of it.
 */
import { Fragment, forwardRef, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Entity, StateView } from '@directorcraft/core';
import type { SurfaceApi, SurfacePanelProps } from '@directorcraft/surface';
import { capabilities, deleteConfirmText } from '../capabilities';
import { EditFields, editorFor } from '../editors';
import { inspectorFields } from '../inspector';
import { ARCH } from '../ids';
import { RESOURCE_TYPES, relationsOf, typeDef } from '../ontology';
import { buildScene, layerOf } from '../render/scene';
import type { Layer, OperationDef } from '../world/contract';
import { LAYERS } from '../world/contract';
import { updateProblem, worldCapabilities } from '../world/capabilities';
import { selectMode } from '../world/mode';
import { cfnTypeOf, planOf } from '../world/plan';
import { AwsStyle } from '../panels';
import { commandsFor, fitOf } from './commands';
import { createOnlyKeys, fieldsOf, showValue, type ConfigField } from './config';
import { SupportTag, UiStyle, goTo, spacedType, usd } from './common';
import { Picture } from './Picture';
import { StorageInventory } from './StorageInventory';

const TABS = ['overview', 'configuration', 'operations', 'relationships'] as const;
type Tab = (typeof TABS)[number];
const TAB_TEXT: Readonly<Record<Tab, string>> = { overview: 'Overview', configuration: 'Configuration', operations: 'Operations', relationships: 'Relationships' };
const LAYER_TEXT: Readonly<Record<Layer, string>> = { containment: 'Containment', network: 'Network', membership: 'Membership', traffic: 'Traffic', data: 'Data', invocation: 'Invocation', security: 'Security' };

/** Operation id -> the capability that runs it for a selection. */
const CAPABILITY_OF: Readonly<Record<string, string>> = {
  start: 'start-instance',
  stop: 'stop-instance',
  invoke: 'invoke-lambda',
  delete: 'delete-resource',
  'set-desired-capacity': 'set-desired-capacity',
  'terminate-instance': 'terminate-instance',
  update: 'update-resource',
  'update-configuration': 'update-resource',
  'connect-trigger': 'connect-s3-trigger',
  'register-targets': 'register-target',
};
/** Operations the inspector can run with no further input. The others say where to run them. */
const RUNS_HERE: ReadonlySet<string> = new Set(['start', 'stop', 'delete', 'invoke']);
const WHERE: Readonly<Record<string, string>> = {
  'set-desired-capacity': 'Run it from the command card: select the group and press Set desired capacity (Options sets the size).',
  'terminate-instance': 'Run it from the command card with the instance selected.',
  update: 'Use Edit on the Configuration tab.',
  'update-configuration': 'Use Edit on the Configuration tab.',
  create: 'Use Build to place one on the map.',
  'connect-trigger': 'Run it from the command card with a bucket and a function selected.',
  'register-targets': 'Run it from the command card with an instance and a target group selected.',
};
const ALL_CAPS = [...capabilities, ...worldCapabilities] as unknown as { id: string; label: string; irreversible?: string; selection?: Parameters<typeof fitOf>[0]['selection'] }[];
const capOf = (id: string) => ALL_CAPS.find((c) => c.id === id);

const PRETTY_LIFE: Readonly<Record<string, string>> = { available: 'Available', pending: 'Pending', creating: 'Creating', updating: 'Updating', degraded: 'Degraded', stopping: 'Stopping', stopped: 'Stopped', deleting: 'Deleting', deleted: 'Deleted', failed: 'Failed', unknown: 'Unknown' };
const toneOfLife = (l: string): 'ok' | 'warn' | 'bad' | undefined => (l === 'available' ? 'ok' : l === 'failed' || l === 'degraded' ? 'bad' : l === 'stopped' ? undefined : 'warn');
const toneOfHealth = (h: string): 'ok' | 'warn' | 'bad' | undefined => (h === 'healthy' ? 'ok' : h === 'warning' ? 'warn' : h === 'critical' ? 'bad' : undefined);

/** Props the Overview already shows (or that are bookkeeping): the older per-type facts list must not repeat them. */
const HANDLED = new Set(['account', 'region', 'environment', 'application', 'exposure', 'findings', 'monthlyCostUsd', 'utilization', 'cfnType', 'lifecycle', 'resourceId', 'arn', 'origin', 'agent', 'modified', 'objectInventoryModified', 'operationId', 'status', 'name', 'tags', 'config', 'pending', 'service', 'createdBy']);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const p = (e: Entity, k: string): unknown => e.props[k];

// ------------------------------------------------------------------ relations
export interface Rel {
  readonly id: string;
  readonly other: string;
  readonly direction: 'out' | 'in';
  readonly layer: Layer;
  readonly sentence: string;
  readonly cross: boolean;
}
const REL_LABEL = new Map<string, { label: string; derivedFrom: string; cross: boolean }>();
for (const t of RESOURCE_TYPES) for (const r of t.relations) if (!REL_LABEL.has(r.type)) REL_LABEL.set(r.type, { label: r.label, derivedFrom: r.derivedFrom, cross: r.crossService });
const typeName = (e: Entity | undefined): string => (e ? (typeDef(cfnTypeOf(e))?.name ?? spacedType(cfnTypeOf(e))) : 'resource');
const serviceOf = (e: Entity | undefined): string => (e ? (typeDef(cfnTypeOf(e))?.service ?? '') : '');

/** The relations of an entity, as sentences: "Lambda function api reads from S3 Bucket assets via an environment variable". */
export function relationsOfEntity(view: StateView, e: Entity): Rel[] {
  const out: Rel[] = [];
  const add = (edge: { id: string; type: string; from: string; to: string }, dir: 'out' | 'in') => {
    const a = view.entity(edge.from);
    const b = view.entity(edge.to);
    const other = dir === 'out' ? b : a;
    if (!a || !b || !other) return;
    const meta = REL_LABEL.get(edge.type);
    const own = relationsOf(cfnTypeOf(a)).find((r) => r.type === edge.type);
    const verb = own?.label ?? meta?.label ?? edge.type.replace(/-/g, ' ');
    const cross = own?.crossService ?? (meta ? meta.cross && serviceOf(a) !== serviceOf(b) : serviceOf(a) !== serviceOf(b));
    const derived = own?.derivedFrom ?? meta?.derivedFrom ?? '';
    const via = cross && /Environment/i.test(derived) ? ' via an environment variable' : cross && derived && !/^an |edge|recorded/i.test(derived) ? ` via ${derived}` : '';
    out.push({ id: edge.id, other: other.id, direction: dir, layer: layerOf(edge.type), sentence: `${typeName(a)} ${a.label ?? a.id} ${verb} ${typeName(b)} ${b.label ?? b.id}${via}`, cross });
  };
  for (const x of view.edges({ from: e.id })) add(x, 'out');
  for (const x of view.edges({ to: e.id })) add(x, 'in');
  return out;
}

// ------------------------------------------------------------------ pieces
function Header({ e, view }: { e: Entity; view: StateView }) {
  const cfn = cfnTypeOf(e);
  const def = typeDef(cfn);
  const life = String(p(e, 'lifecycle') ?? 'available');
  const health = String(p(e, 'health') ?? 'unknown');
  const service = str(p(e, 'service')) ?? def?.service ?? '';
  const artKey = def?.assetId ?? cfn;
  return (
    <div className="aws-insp-head2" data-testid="aws-inspector-head" data-service={service} data-parent-service={str(p(e, 'parentService')) ?? ''}>
      <Picture artKey={artKey} industrialVariant={buildScene(view).byId.get(e.id)?.industrialVariant} />
      <div style={{ minWidth: 0 }}>
        <div>
          <strong data-testid="aws-insp-name">{e.label ?? e.id}</strong>{' '}
          <span className="tag" data-testid="aws-insp-lifecycle" data-tone={toneOfLife(life)}>
            {PRETTY_LIFE[life] ?? life}
          </span>{' '}
          <span className="tag" data-testid="aws-insp-health" data-tone={toneOfHealth(health)}>
            Health: {health}
          </span>
        </div>
        <div className="dim" data-testid="aws-insp-type">
          <span className="aws-insp-chip">{service}</span> {service ? '/ ' : ''}
          {def?.name ?? spacedType(cfn)}
        </div>
      </div>
    </div>
  );
}

function Overview({ e, view }: { e: Entity; view: StateView }) {
  const tags = (p(e, 'tags') ?? {}) as Record<string, string>;
  const util = typeof p(e, 'utilization') === 'number' ? (p(e, 'utilization') as number) : undefined;
  const cost = typeof p(e, 'monthlyCostUsd') === 'number' ? (p(e, 'monthlyCostUsd') as number) : undefined;
  const findings = typeof p(e, 'findings') === 'number' ? (p(e, 'findings') as number) : 0;
  const rows: [string, string][] = [
    ['Account', str(p(e, 'account')) ?? 'not reported'],
    ['Region', str(p(e, 'region')) ?? 'not reported'],
    ['Environment', str(p(e, 'environment')) ?? 'not tagged'],
    ['Application', str(p(e, 'application')) ?? 'not tagged'],
    ['Monthly cost', cost === undefined ? 'not reported' : `${usd(cost)} (estimate)`],
    ['Utilisation', util === undefined ? 'not reported' : `${Math.round(util * 100)}%`],
    ['Exposure', str(p(e, 'exposure')) ?? 'unknown'],
    ['Open findings', String(findings)],
  ];
  const legacy = inspectorFields(e, view).filter((f) => (f.key === 'health' ? f.label === 'Target health' : !HANDLED.has(f.key)));
  const agent = str(p(e, 'agent'));
  return (
    <div data-testid="aws-insp-overview">
      <dl className="aws-insp-facts" aria-label={`${e.label ?? e.id} facts`}>
        {rows.map(([k, v]) => (
          <Fragment key={k}>
            <dt>{k}</dt>
            <dd data-testid={`aws-fact-${k.toLowerCase().replace(/ /g, '-')}`} className={k === 'Open findings' && findings > 0 ? 'bad' : undefined}>
              {v}
            </dd>
          </Fragment>
        ))}
        {legacy.map((f) => (
          <Fragment key={`legacy-${f.key}`}>
            <dt>{f.label}</dt>
            <dd>{f.value}</dd>
          </Fragment>
        ))}
        <dt>Tags</dt>
        <dd data-testid="aws-fact-tags">
          {Object.keys(tags).length === 0 ? (
            'none'
          ) : (
            <span className="row">
              {Object.entries(tags).map(([k, v]) => (
                <span key={k} className="tag">
                  {k}={v}
                </span>
              ))}
            </span>
          )}
        </dd>
      </dl>
      {agent && (
        <p className="box" data-tone="agent" role="note">
          Agent {agent} has proposed a change to this resource. It waits for a person: see Change sets.
        </p>
      )}
    </div>
  );
}

/** Settings view and Edit mode. */
function Configuration({ api, e }: { api: SurfaceApi; e: Entity }) {
  const cfn = cfnTypeOf(e);
  const def = typeDef(cfn);
  const fields = fieldsOf(e);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Record<string, string | boolean>>({});
  const [note, setNote] = useState('');
  const first = useRef<HTMLElement | null>(null);
  const editBtn = useRef<HTMLButtonElement>(null);
  const id = useId();
  const cfg = (p(e, 'config') ?? {}) as Record<string, unknown>;
  const legacyEdit = editorFor(e);
  useEffect(() => {
    setEditing(false);
    setDraft({});
    setNote('');
  }, [e.id]);

  const changes = useMemo(() => {
    const out: Record<string, unknown> = {};
    const bad: string[] = [];
    for (const f of fields) {
      if (!(f.key in draft)) continue;
      const v = draft[f.key]!;
      if (f.kind === 'number') {
        if (typeof v === 'string' && v.trim() !== '' && !/^-?\d+$/.test(v.trim())) {
          bad.push(`${f.label}: enter a whole number`);
          continue;
        }
        if (typeof v === 'string' && v.trim() === '') continue;
      }
      if (f.kind === 'select' && v === '') continue;
      if (String(v) === String(f.read(e) ?? '')) continue;
      out[f.key] = f.write(typeof v === 'string' && f.kind === 'number' ? v.trim() : v);
    }
    return { out, bad };
  }, [draft, fields, e]);
  // Derived while rendering (not in an effect), so Save never acts on the previous keystroke's verdict.
  const problem = !editing ? '' : changes.bad.length ? changes.bad[0]! : Object.keys(changes.out).length === 0 ? 'Nothing to change yet: edit a value first.' : (updateProblem(e, changes.out) ?? '');

  const save = () => {
    if (problem) return setNote(problem);
    const r = api.dispatch({ capability: 'update-resource', entityIds: [e.id], args: { changes: changes.out } });
    if (!r.ok) return setNote(`Not saved: ${r.rejection.reason}`);
    setNote(selectMode(api.view) === 'sandbox' ? 'Saved. The resource shows Updating until the next simulator step settles it.' : 'Proposed as a change set. Nothing is applied until you approve it in Change sets.');
    setEditing(false);
    setDraft({});
    setTimeout(() => editBtn.current?.focus(), 0);
  };

  const createOnly = createOnlyKeys(cfn).filter((k) => k in cfg);
  const configRows = Object.entries(cfg).filter(([k]) => !['Tags'].includes(k));
  return (
    <div data-testid="aws-insp-config">
      {legacyEdit ? <LegacyEditor api={api} e={e} /> : null}
      {!legacyEdit && (
        <>
          {configRows.length === 0 ? (
            <p className="dim" data-testid="aws-config-empty">
              No configuration was reported for this resource{p(e, 'origin') === 'discovered' ? '' : ' (it is part of the starter environment: discover the account to read its full configuration)'}.
            </p>
          ) : (
            <dl className="aws-insp-facts" aria-label="Configuration">
              {configRows.map(([k, v]) => {
                const f = fields.find((x) => x.key === k);
                const co = createOnly.includes(k);
                return (
                  <Fragment key={k}>
                    <dt>{f?.label ?? k}</dt>
                    <dd data-testid={`aws-config-${k}`}>
                      {f?.kind === 'vars' ? f.read(e) || 'none' : showValue(v)}
                      {co && <span className="dim" title="Changing this replaces the resource"> (read-only: changing this replaces the resource)</span>}
                    </dd>
                  </Fragment>
                );
              })}
            </dl>
          )}
          {fields.length === 0 ? (
            <p className="dim" data-testid="aws-edit-none">
              {def?.name ?? 'This resource'} has no settings that can be changed here. {def && def.updatableProps.length ? `AWS allows changing ${def.updatableProps.join(', ')}; this build does not offer it yet.` : 'AWS does not allow changing it in place.'}
            </p>
          ) : !editing ? (
            <button type="button" ref={editBtn} className="dc-btn" data-testid="aws-edit" onClick={() => setEditing(true)}>
              Edit settings
            </button>
          ) : (
            <form
              aria-label={`Edit ${e.label ?? e.id}`}
              data-testid="aws-edit-form"
              onSubmit={(ev) => {
                ev.preventDefault();
                save();
              }}
            >
              {fields.map((f, i) => (
                <FieldRow key={f.key} f={f} e={e} idp={`${id}-${f.key}`} value={draft[f.key]} onChange={(v) => setDraft((d) => ({ ...d, [f.key]: v }))} ref={i === 0 ? first : undefined} />
              ))}
              {createOnly.length > 0 && (
                <p className="dim">Read-only: {createOnly.map((k) => k).join(', ')}. Changing these replaces the resource.</p>
              )}
              <p className="dim">Names never change. {def?.operations.find((o) => o.id === 'update' || o.id === 'update-configuration')?.reversible === false ? 'This change cannot be undone.' : 'You can change it back later.'}</p>
              {problem && (
                <div className="err" role="alert" data-testid="aws-edit-problem">
                  {problem}
                </div>
              )}
              <div className="row">
                <button type="submit" className="dc-btn" data-testid="aws-edit-save" aria-disabled={!!problem || undefined}>
                  Save changes
                </button>
                <button
                  type="button"
                  className="dc-btn"
                  onClick={() => {
                    setEditing(false);
                    setDraft({});
                    setTimeout(() => editBtn.current?.focus(), 0);
                  }}
                >
                  Cancel
                </button>
                {problem && <span className="dim">Save is off: {problem}</span>}
              </div>
            </form>
          )}
        </>
      )}
      {note && (
        <div role="status" data-testid="aws-edit-note" className={note.startsWith('Not') ? 'bad' : 'ok'}>
          {note}
        </div>
      )}
    </div>
  );
}

const FieldRow = forwardRef<HTMLElement, { f: ConfigField; e: Entity; idp: string; value: string | boolean | undefined; onChange: (v: string | boolean) => void }>(function FieldRow({ f, e, idp, value, onChange }, ref) {
  const now = f.read(e);
  const shown = value ?? now ?? (f.kind === 'bool' ? false : '');
  const common = { id: idp, 'aria-describedby': f.hint ? `${idp}-hint` : undefined };
  return (
    <div className="field">
      <label htmlFor={idp}>{f.label}</label>
      {f.kind === 'select' ? (
        <select {...common} ref={ref as React.Ref<HTMLSelectElement>} value={String(shown)} onChange={(ev) => onChange(ev.target.value)}>
          {now === undefined && <option value="">Not reported: choose</option>}
          {f.options?.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      ) : f.kind === 'bool' ? (
        <input {...common} ref={ref as React.Ref<HTMLInputElement>} type="checkbox" checked={Boolean(shown)} onChange={(ev) => onChange(ev.target.checked)} />
      ) : (
        <input {...common} ref={ref as React.Ref<HTMLInputElement>} type="text" inputMode={f.kind === 'number' ? 'numeric' : undefined} value={String(shown)} onChange={(ev) => onChange(ev.target.value)} spellCheck={false} autoComplete="off" />
      )}
      {f.hint && (
        <span id={`${idp}-hint`} className="why">
          {f.hint}
        </span>
      )}
    </div>
  );
});

/** The edit and delete controls of a bucket or database made from the Build palette (their own capabilities and labels). */
function LegacyEditor({ api, e }: { api: SurfaceApi; e: Entity }) {
  const ed = editorFor(e)!;
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => {
    setDraft({});
    setConfirming(false);
    setNote('');
  }, [e.id]);
  const say = (r: ReturnType<SurfaceApi['dispatch']>) => setNote(r.ok ? '' : `Not done: ${r.rejection.reason}${r.rejection.issues?.length ? ` (${r.rejection.issues.join('; ')})` : ''}`);
  const preview = (() => {
    const plan = planOf(api.view, [{ operation: 'delete', cfnType: cfnTypeOf(e), entityId: e.id, args: {}, commandId: 'preview' }], 'user', (x) => `preview:${x}`);
    const item = plan.items[0]!;
    return [
      ...item.dependents.map((d) => `${d.label} ${d.impact === 'breaks' ? 'stops working' : d.impact === 'degrades' ? 'is degraded' : 'is left without it'}: it ${d.via}`),
      ...(item.costDeltaMonthlyUsd ? [`Monthly cost changes by ${item.costDeltaMonthlyUsd.toFixed(2)} USD`] : []),
      ...item.warnings,
    ];
  })();
  return (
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
          <ul data-testid="aws-delete-preview">
            {preview.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <button
            type="button"
            className="dc-btn"
            onClick={() => {
              // This button is the approval of a delete the person has just read the preview of.
              const proposed = api.dispatch({ capability: 'delete-resource', entityIds: [e.id], args: {} });
              if (!proposed.ok) say(proposed);
              else say(api.dispatch({ capability: 'approve-change-set', entityIds: [], args: {} }));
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
  );
}

interface OpRow {
  readonly op: OperationDef;
  readonly reason: string | null;
  readonly capId: string | undefined;
}
export function operationRows(e: Entity, view: StateView): OpRow[] {
  const def = typeDef(cfnTypeOf(e));
  if (!def) return [];
  return def.operations
    .filter((o) => o.kind !== 'list' && o.kind !== 'read')
    .map((op) => {
      const capId = CAPABILITY_OF[op.id];
      let reason: string | null = null;
      if (op.support === 'unsupported') reason = op.note ?? 'Not supported for this type.';
      else if (op.support === 'read-only') reason = op.note ?? 'AWS lets this be observed here, not changed.';
      else if (capId && op.kind !== 'create') {
        const cap = capOf(capId);
        if (cap) reason = fitOf(cap as never, [e], view);
        else reason = 'This build has no command for it yet.';
      }
      return { op, reason, capId };
    });
}

function Operations({ api, e }: { api: SurfaceApi; e: Entity }) {
  const rows = operationRows(e, api.view);
  const [note, setNote] = useState('');
  useEffect(() => setNote(''), [e.id]);
  const run = (row: OpRow) => {
    if (!row.capId) return;
    const r = api.dispatch({ capability: row.capId, entityIds: [e.id], args: {} });
    if (!r.ok) return setNote(`Not done: ${r.rejection.reason}`);
    setNote(row.op.id === 'delete' ? 'Proposed as a change set: preview and approve it in Change sets.' : `${row.op.label}: submitted.`);
  };
  return (
    <div data-testid="aws-insp-ops">
      {rows.length === 0 && <p className="dim">This type has no operations in the ontology.</p>}
      <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {rows.map(({ op, reason, capId }) => {
          const can = reason === null;
          return (
            <li key={op.id} className="box" data-testid="aws-op-def" data-op={op.id} data-support={op.support} data-available={String(can)}>
              <div className="row">
                <strong>{op.label}</strong> <SupportTag support={op.support} />
                {op.destructive ? <span className="tag" data-tone="bad">destructive</span> : null}
                {!op.reversible && op.kind !== 'read' ? <span className="tag" data-tone="warn">Cannot be undone</span> : null}
              </div>
              {reason && (
                <div className="dim" data-testid="aws-op-reason">
                  Not available: {reason}
                </div>
              )}
              {can && op.note && <div className="dim">{op.note}</div>}
              {can && !RUNS_HERE.has(op.id) && WHERE[op.id] && <div className="dim">{WHERE[op.id]}</div>}
              {can && RUNS_HERE.has(op.id) && capId && (
                <button type="button" className="dc-btn" data-testid={`aws-run-${op.id}`} onClick={() => run({ op, reason, capId })} aria-label={`${op.label}${op.id === 'delete' ? ' (proposes a change set)' : ''}: ${e.label ?? e.id}`}>
                  {op.id === 'delete' ? `${op.label}…` : op.label}
                </button>
              )}
              {op.permissions.length > 0 && (
                <details>
                  <summary className="dim">Permissions ({op.permissions.length})</summary>
                  <ul>
                    {op.permissions.map((x) => (
                      <li key={x}>
                        <code>{x}</code>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </li>
          );
        })}
      </ul>
      {note && (
        <div role="status" data-testid="aws-ops-note" className={note.startsWith('Not') ? 'bad' : 'ok'}>
          {note}
        </div>
      )}
    </div>
  );
}

function Relationships({ api, e }: { api: SurfaceApi; e: Entity }) {
  const rels = relationsOfEntity(api.view, e);
  const by = new Map<Layer, Rel[]>();
  for (const r of rels) by.set(r.layer, [...(by.get(r.layer) ?? []), r]);
  const broken = Array.isArray(p(e, 'broken')) ? (p(e, 'broken') as { id: string; label: string; cfnType: string; via: string; impact: string }[]) : [];
  if (rels.length === 0 && broken.length === 0)
    return (
      <p className="dim" data-testid="aws-rel-empty">
        No relationships are recorded for this resource. Discover the account to read them from AWS.
      </p>
    );
  return (
    <div data-testid="aws-insp-rels">
      {broken.length > 0 && (
        <section aria-label="Broken relationships" data-layer="broken">
          <h4>Broken</h4>
          <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 4px' }}>
            {broken.map((b) => (
              <li key={b.id} data-testid="aws-rel-broken">
                {typeDef(b.cfnType)?.name ?? spacedType(b.cfnType)} {b.label} was deleted. Broken relationship: {e.label ?? e.id} {b.via.replace(/\b(its|it)\b/g, (w) => (w === 'its' ? `${b.label}'s` : b.label))}. <span className="tag" data-tone="bad">{b.impact}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {LAYERS.filter((l) => by.has(l)).map((l) => (
        <section key={l} aria-label={`${LAYER_TEXT[l]} relationships`} data-layer={l}>
          <h4>{LAYER_TEXT[l]}</h4>
          <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 4px' }}>
            {by.get(l)!.map((r) => (
              <li key={`${r.id}-${r.direction}`} data-testid="aws-rel" data-cross={String(r.cross)}>
                <button type="button" className="linkbtn" onClick={() => goTo(api, r.other)} aria-label={`${r.sentence}. Show ${api.view.entity(r.other)?.label ?? r.other} on the map`}>
                  {r.sentence}
                </button>
                {r.cross && (
                  <>
                    {' '}
                    <span className="tag" data-tone="agent" title="This relationship crosses a service boundary">
                      crosses services
                    </span>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ multi-selection
function Many({ api, ids }: { api: SurfaceApi; ids: readonly string[] }) {
  const ents = ids.map((i) => api.view.entity(i)).filter((x): x is Entity => !!x);
  const byType = new Map<string, number>();
  for (const e of ents) byType.set(typeName(e), (byType.get(typeName(e)) ?? 0) + 1);
  const same = (k: string): string => {
    const vs = new Set(ents.map((e) => String(p(e, k) ?? 'not reported')));
    return vs.size === 1 ? [...vs][0]! : `mixed (${[...vs].slice(0, 3).join(', ')}${vs.size > 3 ? ', …' : ''})`;
  };
  const cost = ents.reduce((s, e) => s + (typeof p(e, 'monthlyCostUsd') === 'number' ? (p(e, 'monthlyCostUsd') as number) : 0), 0);
  const fits = commandsFor(ents, api.view);
  const valid = fits.filter((c) => c.reason === null);
  return (
    <div data-testid="aws-insp-many" data-count={ents.length}>
      <div className="aws-insp-head2" data-testid="aws-inspector-head">
        <strong>{ents.length} selected</strong>
        <span className="dim">{[...byType].map(([t, n]) => `${n} ${t}`).join(', ')}</span>
      </div>
      <dl className="aws-insp-facts" aria-label="Facts shared by the selection">
        {(['region', 'environment', 'application', 'lifecycle', 'health'] as const).map((k) => (
          <Fragment key={k}>
            <dt>{k[0]!.toUpperCase() + k.slice(1)}</dt>
            <dd>{same(k)}</dd>
          </Fragment>
        ))}
        <dt>Monthly cost</dt>
        <dd>{usd(Math.round(cost * 100) / 100)} together (estimate)</dd>
      </dl>
      <h4>Commands valid for all {ents.length}</h4>
      {valid.length === 0 ? (
        <p className="dim" data-testid="aws-many-none">
          No command works on this whole mix. Select one kind of resource, or press Tab on the map to switch between the kinds you selected.
        </p>
      ) : (
        <ul data-testid="aws-many-commands" aria-label="Commands valid for the whole selection">
          {valid.map((c) => (
            <li key={c.id} data-command={c.id}>
              {c.label}
              {c.irreversible && !/cannot be undone/i.test(c.label) ? <span className="dim"> (cannot be undone)</span> : null}
            </li>
          ))}
        </ul>
      )}
      <p className="dim">Run them from the command card. Commands that do not fit every selected resource are not offered here.</p>
    </div>
  );
}

// ------------------------------------------------------------------ the panel
export function AwsInspectorPanel({ api }: SurfacePanelProps) {
  const sel = api.selection;
  const e = sel.length === 1 ? api.view.entity(sel[0]!) : undefined;
  const [tab, setTab] = useState<Tab>('overview');
  const tabs = useRef(new Map<Tab, HTMLButtonElement>());
  const idp = useId();
  useEffect(() => setTab('overview'), [e?.id]);
  const onKey = (ev: React.KeyboardEvent) => {
    const i = TABS.indexOf(tab);
    const next = ev.key === 'ArrowRight' ? TABS[(i + 1) % TABS.length] : ev.key === 'ArrowLeft' ? TABS[(i + TABS.length - 1) % TABS.length] : ev.key === 'Home' ? TABS[0] : ev.key === 'End' ? TABS[TABS.length - 1] : undefined;
    if (!next) return;
    ev.preventDefault();
    setTab(next);
    tabs.current.get(next)?.focus();
  };

  return (
    <div role="region" aria-label="Selected resource" data-testid="aws-inspector" data-service={e ? (str(p(e, 'service')) ?? typeDef(cfnTypeOf(e))?.service ?? '') : ''} data-parent-service={e ? (str(p(e, 'parentService')) ?? '') : ''} className="awsui">
      <AwsStyle />
      <UiStyle />
      <style>{INSPECTOR_CSS}</style>
      {sel.length > 1 && <Many api={api} ids={sel} />}
      {e && (
        <>
          <Header e={e} view={api.view} />
          <div role="tablist" aria-label="Inspector sections" className="aws-tabs" onKeyDown={onKey}>
            {TABS.map((t) => (
              <button
                key={t}
                ref={(el) => void (el ? tabs.current.set(t, el) : tabs.current.delete(t))}
                type="button"
                role="tab"
                id={`${idp}-tab-${t}`}
                aria-selected={tab === t}
                aria-controls={`${idp}-panel`}
                tabIndex={tab === t ? 0 : -1}
                className="tab"
                data-testid={`aws-tab-${t}`}
                onClick={() => setTab(t)}
              >
                {TAB_TEXT[t]}
              </button>
            ))}
          </div>
          <div role="tabpanel" id={`${idp}-panel`} aria-labelledby={`${idp}-tab-${tab}`} tabIndex={0} className="aws-tabpanel">
            {tab === 'overview' && <><Overview e={e} view={api.view} />{cfnTypeOf(e) === 'AWS::S3::Bucket' && <StorageInventory key={e.id} e={e} api={api} />}</>}
            {tab === 'configuration' && <Configuration api={api} e={e} />}
            {tab === 'operations' && <Operations api={api} e={e} />}
            {tab === 'relationships' && <Relationships api={api} e={e} />}
          </div>
        </>
      )}
    </div>
  );
}

const INSPECTOR_CSS = `
.aws-insp-head2 { display: flex; align-items: center; gap: 8px; margin: 0 0 3px; min-width: 0; }
.aws-tabs { display: flex; gap: 2px; border-bottom: 1px solid var(--dc-panel-edge); margin-bottom: 3px; flex-wrap: wrap; }
.aws-tabs .tab { background: var(--dc-world-bg); color: var(--dc-text); border: 1px solid var(--dc-panel-edge); border-bottom: 0; border-radius: var(--dc-radius) var(--dc-radius) 0 0; padding: 1px 8px; cursor: pointer; font: inherit; }
.aws-tabs .tab[aria-selected='true'] { background: var(--dc-accent); color: var(--dc-bg); font-weight: 700; }
.aws-tabpanel:focus-visible { outline: 2px solid var(--dc-select); outline-offset: 1px; }
.aws-pic { width: 40px; height: 40px; flex: none; display: block; }
.aws-pic svg, .aws-pic img { width: 100%; height: 100%; display: block; }
`;
