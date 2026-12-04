/**
 * Change sets panel (surface slot `side`): every proposal with its author, state and items. Selecting one shows the preview a person
 * reads before deciding: per item the operation, target, support label, dependents with impact (each flies the camera), monthly cost
 * delta, irreversibility in words, permissions and warnings. Approve (one click after reading; a destructive set also needs the
 * "I understand" box; Live also needs the bridge plan and the typed resource name), Reject, Discard.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SurfaceApi, SurfacePanelProps } from '@directorcraft/surface';
import { getLiveClient, liveBackend, toBridgeItem, type PlanResponse } from '../live';
import type { ChangeSet, Mode, PlanDependent, PlanItem } from '../world/contract';
import { approvalCapability } from '../world/capabilities';
import { SOURCE_LABEL, selectMode } from '../world/mode';
import { typeDef } from '../ontology';
import { itemOutcomes, selectChangeSets, storedChangeSet } from '../world/plan';
import { SupportTag, UiStyle, goTo, nameOf, plural, signedMonthly, usd } from './common';

const IMPACT: Readonly<Record<PlanDependent['impact'], string>> = { breaks: 'stops working', degrades: 'is degraded', orphans: 'is left without it', none: 'is related' };
const STATE_TEXT: Readonly<Record<ChangeSet['state'], string>> = {
  proposed: 'Waiting for approval',
  approved: 'Approved',
  rejected: 'Rejected',
  applying: 'Applying',
  applied: 'Applied',
  partial: 'Partly applied',
  failed: 'Failed',
};
const TONE: Readonly<Record<ChangeSet['state'], string | undefined>> = { proposed: 'warn', approved: undefined, rejected: undefined, applying: 'warn', applied: 'ok', partial: 'bad', failed: 'bad' };
const DONE: ReadonlySet<ChangeSet['state']> = new Set(['rejected', 'applied', 'partial', 'failed']);

export const isAgent = (author: string): boolean => author.startsWith('agent:');
export const authorText = (author: string): string => (isAgent(author) ? `Agent ${author.slice(6)}` : 'You');
/** A change set needs the "I understand" box when any of its items destroys something or cannot be undone. */
export const needsAck = (cs: Pick<ChangeSet, 'items'>): boolean => cs.items.some((i) => i.destructive || !i.reversible);
export const destructiveNames = (api: Pick<SurfaceApi, 'view'>, cs: Pick<ChangeSet, 'items'>): string[] =>
  cs.items.filter((i) => i.destructive).map((i) => nameOf(api.view, i.entityId));

function ItemView({ api, item, outcome, mode }: { api: SurfaceApi; item: PlanItem; outcome?: { state: string; reason?: string } | undefined; mode: Mode }) {
  const target = item.entityId ? api.view.entity(item.entityId) : undefined;
  return (
    <li className="box" data-testid="aws-cs-item" data-tone={outcome?.state === 'failed' ? 'bad' : item.destructive ? 'warn' : undefined}>
      <div>
        <strong>{item.summary}</strong> <SupportTag support={item.support} />
      </div>
      <div className="dim">
        Operation {item.operation} on {typeDef(item.cfnType)?.name ?? item.cfnType.replace('AWS::', '')}
        {target ? (
          <>
            :{' '}
            <button type="button" className="linkbtn" onClick={() => goTo(api, target.id)} aria-label={`Show ${target.label ?? target.id} on the map`}>
              {target.label ?? target.id}
            </button>
          </>
        ) : null}
      </div>
      <div className="dim" data-testid="aws-cs-backend">
        Runs in: {SOURCE_LABEL[mode]}.{item.support === 'implemented' ? ' Implemented for Live AWS, which is not verified: no real account has answered.' : item.support === 'simulated' ? ' Simulated: it has no Live implementation in this build.' : ''}
      </div>
      {outcome && (
        <div data-testid="aws-cs-outcome" data-state={outcome.state} className={outcome.state === 'failed' ? 'bad' : outcome.state === 'confirmed' ? 'ok' : 'warn'}>
          {outcome.state === 'confirmed' ? 'Done' : outcome.state === 'failed' ? `Failed: ${outcome.reason ?? 'no reason was given'}` : outcome.state === 'running' ? 'Running' : 'Waiting for its turn'}
        </div>
      )}
      {item.dependents.length > 0 ? (
        <div>
          <span>Affects {plural(item.dependents.length, 'resource')}:</span>
          <ul>
            {item.dependents.map((d) => (
              <li key={d.entityId} data-impact={d.impact}>
                <button type="button" className="linkbtn" onClick={() => goTo(api, d.entityId)} aria-label={`Show ${d.label} on the map`}>
                  {d.label}
                </button>{' '}
                <span className={d.impact === 'breaks' ? 'bad' : 'warn'}>{IMPACT[d.impact]}</span>: it {d.via}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="dim">No other resource depends on it.</div>
      )}
      <div>Monthly cost: {signedMonthly(item.costDeltaMonthlyUsd)}</div>
      <div className={item.reversible ? 'ok' : 'bad'}>{item.reversible ? 'Can be reversed in AWS.' : 'Cannot be undone.'}</div>
      {item.warnings.filter((w) => w !== 'Cannot be undone.').map((w) => (
        <div key={w} className="warn" role="note">
          {w}
        </div>
      ))}
      {item.permissions.length > 0 && (
        <details>
          <summary>Permissions needed ({item.permissions.length})</summary>
          <ul>
            {item.permissions.map((p) => (
              <li key={p}>
                <code>{p}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}

export function ChangeSetsPanel({ api }: SurfacePanelProps) {
  const view = api.view;
  const mode = selectMode(view);
  const sets = useMemo(() => selectChangeSets(view), [view.state]);
  const newestFirst = [...sets].reverse();
  const [pick, setPick] = useState<string | null>(null);
  const waiting = sets.filter((s) => s.state === 'proposed').at(-1);
  const cs = sets.find((s) => s.id === pick) ?? waiting ?? sets.at(-1);
  // The confirmations belong to one change set. They are keyed by its id (not reset in an effect, which can run after a click on a busy page and wipe it).
  const [confState, setConf] = useState<{ id?: string; ack: boolean; typed: Record<string, string>; costOk: boolean }>({ ack: false, typed: {}, costOk: false });
  const conf = confState.id === cs?.id ? confState : { ack: false, typed: {} as Record<string, string>, costOk: false };
  const { ack, typed, costOk } = conf;
  const setAck = (v: boolean) => setConf({ ...conf, id: cs?.id, ack: v });
  const setTyped = (f: (t: Record<string, string>) => Record<string, string>) => setConf({ ...conf, id: cs?.id, typed: f(typed) });
  const setCostOk = (v: boolean) => setConf({ ...conf, id: cs?.id, costOk: v });
  const [plans, setPlans] = useState<Record<string, PlanResponse>>({});
  const [note, setNote] = useState('');
  const [said, setSaid] = useState('');
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const seen = useRef(new Map<string, string>());
  const panel = useRef<HTMLElement>(null);
  // A change set that waits for a decision is what the person must read next: bring the panel into view (the side column scrolls).
  useEffect(() => {
    if (waiting) panel.current?.scrollIntoView?.({ block: 'start' });
  }, [waiting?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Another change set starts without a note.
  useEffect(() => {
    setNote('');
  }, [cs?.id]);
  // Announce every change of state (politely), including an agent's new proposal.
  useEffect(() => {
    const lines: string[] = [];
    for (const s of sets) {
      const prev = seen.current.get(s.id);
      if (prev !== s.state) {
        const first = `${s.items[0]?.summary ?? s.id}${s.items.length > 1 ? ` and ${s.items.length - 1} more` : ''}`;
        lines.push(prev === undefined ? `${authorText(s.author)} proposed a change set: ${first}. ${STATE_TEXT[s.state]}.` : `Change set ${first}: ${STATE_TEXT[s.state]}.`);
        if (prev === undefined && isAgent(s.author) && s.state === 'proposed') api.notify({ text: `${authorText(s.author)} proposed: ${first}. It waits for your approval.`, kind: 'warn', key: `aws-cs:${s.id}` });
      }
      seen.current.set(s.id, s.state);
    }
    if (lines.length) setSaid(lines.join(' '));
  }, [sets]); // eslint-disable-line react-hooks/exhaustive-deps

  const focusRow = (id: string) => setTimeout(() => rows.current.get(id)?.focus(), 0);
  const stored = cs ? storedChangeSet(view, cs.id) : undefined;
  const outcomes = stored && cs && !['proposed', 'rejected'].includes(cs.state) ? new Map(itemOutcomes(view, stored).map((o) => [o.itemId, o])) : null;
  const names = cs ? destructiveNames(api, cs) : [];
  const live = mode === 'live';
  const plan = cs ? plans[cs.id] : undefined;

  const planWithBridge = async () => {
    if (!cs) return;
    const client = getLiveClient();
    if (!client) return void setNote('No bridge is connected. Open Live in the mode bar to connect.');
    try {
      const items = cs.items.map((i) => {
        const e = i.entityId ? view.entity(i.entityId) : undefined;
        const region = String(e?.props['region'] ?? i.args['region'] ?? 'us-east-1');
        const resourceId = typeof e?.props['resourceId'] === 'string' ? (e.props['resourceId'] as string) : undefined;
        return toBridgeItem(i, { region, ...(resourceId ? { resourceId } : {}) });
      });
      const p = await liveBackend(client).plan(items, 'live');
      setPlans((x) => ({ ...x, [cs.id]: p }));
      setNote(p.applicable ? '' : 'The bridge cannot apply this plan: ' + (p.writable ? 'it was made for Planning mode.' : 'it was started read-only (no --allow-write).'));
    } catch (e) {
      setNote(e instanceof Error ? e.message : 'The bridge could not plan this change set.');
    }
  };

  /** Why Approve is off right now, or null. Shown on screen next to the button. */
  const why = (): string | null => {
    if (!cs || cs.state !== 'proposed') return null;
    if (mode === 'planning') return 'Planning only proposes changes. Switch to Sandbox to approve and apply.';
    if (needsAck(cs) && !ack) return 'Tick "I understand this cannot be undone" to approve.';
    if (live) {
      if (!plan) return 'Plan this change set with the bridge first.';
      if (!plan.applicable) return 'The bridge cannot apply this plan (it is read-only or was planned for Planning mode).';
      const missing = names.find((n) => typed[n] !== n);
      if (missing !== undefined) return `Type the resource name "${missing}" to approve its destruction.`;
      if (plan.requiresConfirmCost && !costOk) return `This plan costs more than the ${usd(plan.maxMonthlyUsd)} per month cap: confirm the cost.`;
    }
    return null;
  };
  const blocked = why();

  const approve = () => {
    if (!cs) return;
    const args: Record<string, unknown> = { id: cs.id };
    if (live && plan) {
      args['planHash'] = plan.planHash;
      args['confirmNames'] = names;
      if (plan.requiresConfirmCost) args['confirmCost'] = costOk;
    }
    const r = api.dispatch({ capability: approvalCapability(cs.items), entityIds: [], args });
    if (!r.ok) return void setNote(`Not approved: ${r.rejection.reason}`);
    setNote('');
    focusRow(cs.id);
  };
  const decide = (capability: 'reject-change-set' | 'discard-change-set') => {
    if (!cs) return;
    const r = api.dispatch({ capability, entityIds: [], args: { id: cs.id } });
    if (!r.ok) return void setNote(`Not done: ${r.rejection.reason}`);
    setNote('');
    if (capability === 'reject-change-set') focusRow(cs.id);
    else setPick(null);
  };

  return (
    <section ref={panel} className="dc-panel awsui" role="region" aria-label="Change sets" data-testid="aws-changesets" data-count={sets.length} data-waiting={sets.filter((s) => s.state === 'proposed').length} style={{ padding: '6px 8px', flex: 'none' }}>
      <UiStyle />
      <h3 className="dc-title">Change sets</h3>
      <div role="status" aria-live="polite" className="sr" data-testid="aws-cs-status">
        {said}
      </div>
      {sets.length === 0 ? (
        <p className="dim" data-testid="aws-cs-empty" style={{ margin: 0 }}>
          None yet. Deleting or terminating a resource, any change in Planning mode, and anything an agent proposes appears here first, with its dependents and cost, and waits for your decision.
        </p>
      ) : (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0 }} aria-label="Change sets, newest first">
          {newestFirst.map((s) => (
            <li key={s.id} style={{ margin: '2px 0' }}>
              <button
                type="button"
                ref={(el) => void (el ? rows.current.set(s.id, el) : rows.current.delete(s.id))}
                className="dc-btn"
                data-testid="aws-cs-row"
                data-state={s.state}
                data-author={isAgent(s.author) ? 'agent' : 'user'}
                aria-pressed={cs?.id === s.id}
                onClick={() => setPick(s.id)}
                style={{ width: '100%', textAlign: 'left' }}
              >
                <span className="row">
                  <span className="tag" data-tone={isAgent(s.author) ? 'agent' : undefined} data-testid="aws-cs-author">
                    {authorText(s.author)}
                  </span>
                  <span className="tag" data-tone={TONE[s.state]} data-testid="aws-cs-state">
                    {STATE_TEXT[s.state]}
                  </span>
                  <span>
                    {s.items[0]?.summary ?? 'Empty'}
                    {s.items.length > 1 ? ` and ${s.items.length - 1} more` : ''}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {cs && (
        <div role="region" aria-label={`Preview of change set: ${cs.items[0]?.summary ?? cs.id}`} data-testid="aws-cs-preview" data-state={cs.state} style={{ marginTop: 4 }}>
          <div className="row">
            <strong>{plural(cs.items.length, 'item')}</strong>
            <span className="tag" data-tone={isAgent(cs.author) ? 'agent' : undefined}>
              {authorText(cs.author)}
            </span>
            <span className="tag" data-tone={TONE[cs.state]}>
              {STATE_TEXT[cs.state]}
            </span>
            <span className="dim">proposed in {cs.mode} mode</span>
          </div>
          {isAgent(cs.author) && cs.state === 'proposed' && (
            <p className="box" data-tone="agent" role="note" data-testid="aws-cs-agent-note" style={{ margin: '4px 0' }}>
              {authorText(cs.author)} proposed this. Nothing happens until you approve it.
            </p>
          )}
          <ol style={{ listStyle: 'none', padding: 0 }}>
            {cs.items.map((i) => (
              <ItemView key={i.id} api={api} item={i} outcome={outcomes?.get(i.id)} mode={cs.mode} />
            ))}
          </ol>
          <div data-testid="aws-cs-total">
            <strong>Total: {signedMonthly(cs.totalCostDeltaMonthlyUsd)}</strong>
            {needsAck(cs) ? <span className="bad"> · Cannot be undone</span> : <span className="ok"> · Can be reversed</span>}
          </div>
          {cs.state === 'proposed' && (
            <div style={{ marginTop: 4 }}>
              {needsAck(cs) && (
                <label className="row" style={{ margin: '2px 0' }}>
                  <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} data-testid="aws-cs-ack" /> I understand this cannot be undone
                </label>
              )}
              {live && (
                <div data-testid="aws-cs-live">
                  <button type="button" className="dc-btn" onClick={() => void planWithBridge()} data-testid="aws-cs-plan">
                    {plan ? 'Plan again with the bridge' : 'Plan with the bridge'}
                  </button>
                  {plan && (
                    <div className="dim">
                      Bridge plan {plan.planHash.slice(0, 8)}: {signedMonthly(plan.totalCostDeltaMonthlyUsd)}, cap {usd(plan.maxMonthlyUsd)} per month.
                    </div>
                  )}
                  {names.map((n) => (
                    <label key={n} className="field">
                      <span>Type the name {n}</span>
                      <input value={typed[n] ?? ''} onChange={(e) => setTyped((t) => ({ ...t, [n]: e.target.value }))} autoComplete="off" spellCheck={false} aria-label={`Type the resource name ${n} to confirm`} />
                    </label>
                  ))}
                  {plan?.requiresConfirmCost && (
                    <label className="row">
                      <input type="checkbox" checked={costOk} onChange={(e) => setCostOk(e.target.checked)} /> I accept the cost of {signedMonthly(plan.totalCostDeltaMonthlyUsd)}
                    </label>
                  )}
                </div>
              )}
              <div className="row" style={{ marginTop: 4 }}>
                <button type="button" className="dc-btn" data-testid="aws-cs-approve" aria-disabled={blocked !== null || undefined} aria-describedby="aws-cs-why" onClick={() => (blocked ? setNote(blocked) : approve())} style={{ fontWeight: 700 }}>
                  Approve
                </button>
                <button type="button" className="dc-btn" data-testid="aws-cs-reject" onClick={() => decide('reject-change-set')}>
                  Reject
                </button>
              </div>
              <p id="aws-cs-why" className="dim" data-testid="aws-cs-why" style={{ margin: '2px 0 0' }}>
                {blocked ?? 'Read the preview above, then approve or reject.'}
              </p>
            </div>
          )}
          {DONE.has(cs.state) && (
            <div className="row" style={{ marginTop: 4 }}>
              <button type="button" className="dc-btn" data-testid="aws-cs-discard" onClick={() => decide('discard-change-set')}>
                Discard
              </button>
              <span className="dim">Removes it from this list.</span>
            </div>
          )}
          {cs.state === 'applying' && <p className="dim">Applying: the Operations panel shows each step.</p>}
        </div>
      )}
      {note && (
        <div className="bad" role="alert" data-testid="aws-cs-note">
          {note}
        </div>
      )}
    </section>
  );
}

