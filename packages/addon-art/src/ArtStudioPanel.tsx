/**
 * Self-contained Art Studio panel. Props only: the host passes the slot list, style guide, state and handlers, and
 * mounts it wherever it likes. The panel itself makes NO network call, on mount or ever: every call happens in a
 * host handler after a button press. Colours come from CSS variables in artStudio.css.
 */
import { useId, useMemo, useRef, useState, type ChangeEvent, type ReactElement } from 'react';
import './artStudio.css';
import type { ArtLookup } from './cache';
import type { AnchorPlan, Plan, PipelineStatus, SlotState } from './pipeline';
import { HOSTED_HONEST_LINE } from './hosted';
import { groupOf, HONEST_LINE, LABEL_AI, type SlotSpec, type StyleGuide } from './types';

export interface ModelChoiceView {
  /** Step group, for example "anchor". Echoed back to onModelChange. */
  readonly role: string;
  readonly label: string;
  readonly options: readonly { readonly id: string; readonly label: string }[];
  readonly value: string;
}

/** What the person asked for. The host turns it into a GenerateRequest. */
export interface ArtStudioRequest {
  readonly mode: 'template' | 'freeform';
  readonly slotKeys: readonly string[];
  readonly freeformPrompt?: string;
}

export type DrawSource = 'own-key' | 'hosted';

/** Hosted generation, as the panel shows it. Absent: the panel is exactly the bring-your-own-key panel. */
export interface HostedPanelView {
  readonly source: DrawSource;
  readonly onSourceChange: (source: DrawSource) => void;
  /** False when this build has no accounts: the choice is shown but off, and `unavailableWhy` says why. */
  readonly available: boolean;
  readonly unavailableWhy?: string | undefined;
  /** `connecting`: the account service is loading. `failed`: it could not load (`problem` says why). */
  readonly phase: 'idle' | 'connecting' | 'ready' | 'failed';
  readonly signedIn: boolean;
  /** Micro-USD (1 USD = 1,000,000). Undefined until it has been read. */
  readonly balanceMicroUsd: number | undefined;
  /** Our price as a multiple of fal's (2 = twice). */
  readonly markup: number;
  /** Micro-USD charged so far by the batch that is running or ran last. */
  readonly chargedMicroUsd: number;
  /** Pictures drawn again for nothing in the batch that is running or ran last. */
  readonly freeRedraws?: number | undefined;
  readonly problem?: string | undefined;
  readonly onOpenAccount: () => void;
}

export interface ArtStudioPanelProps {
  readonly slots: readonly SlotSpec[];
  readonly style: StyleGuide;
  // credentials
  readonly hasKey: boolean;
  readonly keyRemembered: boolean;
  readonly proxyUrl?: string | undefined;
  /** Return a plain-words problem to show, or nothing on success. Never receives the key back. */
  readonly onSaveKey: (key: string, remember: boolean) => string | void;
  readonly onForgetKey: () => void;
  readonly onProxyChange?: ((url: string) => string | void) | undefined;
  /** Model ids to paste into the fal key dialog, shown on request. */
  readonly allowedModels?: readonly string[] | undefined;
  /** Hosted generation beside the bring-your-own-key path. Leave out for the key-only panel. */
  readonly hosted?: HostedPanelView | undefined;
  // generation
  readonly modelChoices: readonly ModelChoiceView[];
  readonly onModelChange: (role: string, modelId: string) => void;
  readonly spendCapUsd: number;
  readonly onSpendCapChange?: ((usd: number) => void) | undefined;
  readonly plan?: Plan | null | undefined;
  readonly anchorPlan?: AnchorPlan | null | undefined;
  readonly onEstimate: (req: ArtStudioRequest) => void;
  readonly onEstimateAnchors?: (() => void) | undefined;
  readonly onGenerate: (req: ArtStudioRequest, o: { confirmed: boolean }) => void;
  readonly onGenerateAnchors?: ((o: { confirmed: boolean }) => void) | undefined;
  readonly onCancel: () => void;
  readonly anchors?: readonly { readonly id: string; readonly src: string }[] | undefined;
  readonly chosenAnchorId?: string | undefined;
  readonly onChooseAnchor?: ((id: string) => void) | undefined;
  readonly status: PipelineStatus;
  // results
  readonly artLookup?: ArtLookup | undefined;
  readonly onExportPack: () => void;
  readonly onImportPack: (file: File) => void;
  /** Plain-words problem from the host (import failed, export stopped). */
  readonly error?: string | null | undefined;
}

const STATE_TEXT: Readonly<Record<SlotState, string>> = {
  queued: 'Waiting',
  running: 'Drawing',
  'cache-hit': 'Reused from this device',
  accepted: 'Done',
  rejected: 'Needs a look',
  failed: 'Failed',
  skipped: 'Skipped',
  cancelled: 'Cancelled',
  derived: 'Flipped copy',
};
const money = (n: number): string => `$${n.toFixed(2)}`;
const microMoney = (n: number): string => `${n < 0 ? '-' : ''}$${(Math.abs(n) / 1_000_000).toFixed(2)}`;
const PREVIEW_PAGE = 48;

export function ArtStudioPanel(p: ArtStudioPanelProps): ReactElement {
  const uid = useId();
  const id = (s: string): string => `${uid}-${s}`;
  const [keyText, setKeyText] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [remember, setRemember] = useState(false);
  const [keyProblem, setKeyProblem] = useState<string | undefined>();
  const [proxyText, setProxyText] = useState(p.proxyUrl ?? '');
  const [proxyProblem, setProxyProblem] = useState<string | undefined>();
  const [mode, setMode] = useState<'template' | 'freeform'>('template');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [freeSlot, setFreeSlot] = useState('');
  const [freeText, setFreeText] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [anchorConfirmed, setAnchorConfirmed] = useState(false);
  const [estimatedFor, setEstimatedFor] = useState<string | undefined>();
  const [shown, setShown] = useState(PREVIEW_PAGE);
  const fileRef = useRef<HTMLInputElement>(null);

  const groups = useMemo(() => {
    const m = new Map<string, { key: string; label: string; count: number }>();
    for (const s of p.slots) {
      const g = groupOf(s);
      const cur = m.get(g);
      if (cur) cur.count++;
      else m.set(g, { key: g, label: `${s.faction ? `${s.faction}: ` : ''}${s.roleLabel}`, count: 1 });
    }
    return [...m.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
  }, [p.slots]);

  const slotKeys = useMemo(() => (mode === 'freeform' ? (freeSlot ? [freeSlot] : []) : p.slots.filter((s) => selected.has(groupOf(s))).map((s) => s.key)), [mode, freeSlot, p.slots, selected]);
  const request: ArtStudioRequest = { mode, slotKeys, ...(mode === 'freeform' ? { freeformPrompt: freeText } : {}) };
  // The estimate only counts for the choices it was made with.
  const signature = JSON.stringify([mode, slotKeys, freeText, p.modelChoices.map((m) => m.value), p.spendCapUsd, p.chosenAnchorId ?? '']);
  const fresh = estimatedFor === signature;
  const plan = fresh ? p.plan : null;
  const running = p.status.phase === 'running' || p.status.phase === 'cancelling';
  const needsConfirm = !!plan?.requiresConfirmation;
  const h = p.hosted;
  const hostedOn = h?.source === 'hosted';
  /** Hosted shows our price: the pipeline counts in fal dollars, so every amount the person reads is scaled by the markup. */
  const mult = hostedOn ? h.markup : 1;
  const usd = (n: number): string => money(n * mult);
  const balance = h?.balanceMicroUsd;
  const hostedReady = hostedOn && h.phase === 'ready' && h.signedIn && balance !== undefined && balance > 0;
  const ready = hostedOn ? hostedReady : p.hasKey;
  const hostedWhy = !hostedOn
    ? ''
    : h.phase === 'connecting' || h.phase === 'idle'
      ? 'Generate stays off while your account loads.'
      : h.phase === 'failed'
        ? 'Generate stays off because your account could not load. Press Try again above.'
        : !h.signedIn
          ? 'Generate stays off until you sign in under Account.'
          : balance === undefined
            ? 'Generate stays off until your balance has loaded.'
            : `Your balance is ${microMoney(balance)}. Generate stays off until you add credit under Account.`;
  const canGenerate = ready && !running && !!plan && !plan.blockedReason && slotKeys.length > 0 && (!needsConfirm || confirmed);
  const entries = Object.entries(p.status.slots);
  const finished = entries.filter(([, s]) => ['accepted', 'rejected', 'failed', 'skipped', 'cancelled', 'derived', 'cache-hit'].includes(s.state) && s.state !== 'running').length;

  const previewSlots = useMemo(() => (mode === 'freeform' ? p.slots.filter((s) => s.key === freeSlot) : p.slots.filter((s) => selected.size === 0 || selected.has(groupOf(s)))), [mode, p.slots, freeSlot, selected]);

  const saveKey = (): void => {
    const problem = p.onSaveKey(keyText, remember);
    if (typeof problem === 'string') return setKeyProblem(problem);
    setKeyProblem(undefined);
    setKeyText('');
    setShowKey(false);
  };
  const toggle = (g: string): void => {
    setSelected((cur) => {
      const n = new Set(cur);
      if (!n.delete(g)) n.add(g);
      return n;
    });
    setConfirmed(false);
  };
  const onFile = (e: ChangeEvent<HTMLInputElement>): void => {
    const f = e.target.files?.[0];
    if (f) p.onImportPack(f);
    e.target.value = '';
  };

  return (
    <section className="art-studio" aria-labelledby={id('title')}>
      <h2 id={id('title')} className="art-studio__title">Art Studio</h2>
      <p className="art-studio__honest">{hostedOn ? HOSTED_HONEST_LINE : HONEST_LINE}</p>
      {p.error ? <p role="alert" className="art-studio__error">{p.error}</p> : null}

      {h ? (
        <fieldset className="art-studio__box">
          <legend>Where the pictures are drawn</legend>
          <div role="radiogroup" aria-label="Where the pictures are drawn" className="art-studio__row">
            <label className="art-studio__check"><input type="radio" name={id('source')} checked={!hostedOn} disabled={running} onChange={() => { h.onSourceChange('own-key'); setConfirmed(false); }} /> Use my own key</label>
            <label className="art-studio__check"><input type="radio" name={id('source')} checked={hostedOn} disabled={running || !h.available} aria-describedby={id('hostednote')} onChange={() => { h.onSourceChange('hosted'); setConfirmed(false); }} /> Hosted: we draw it, you pay with credit</label>
          </div>
          <p id={id('hostednote')} className="art-studio__hint">
            {!h.available
              ? (h.unavailableWhy ?? 'Hosted drawing is not available in this build.')
              : running
                ? 'The choice is locked while a batch runs.'
                : hostedOn
                  ? `Hosted drawing costs ${h.markup} times fal's price, shown before each batch.`
                  : 'Your own key stays the default: nothing leaves this browser except to fal, and no account is needed.'}
          </p>
        </fieldset>
      ) : null}

      {hostedOn ? (
        <fieldset className="art-studio__box" aria-live="polite">
          <legend>Hosted drawing</legend>
          {h.phase === 'connecting' || h.phase === 'idle' ? <p role="status" className="art-studio__empty">Loading your account.</p> : null}
          {h.phase === 'failed' ? (
            <div>
              <p role="alert" className="art-studio__error">{h.problem ?? 'Your account could not load. Check the connection.'}</p>
              <button type="button" onClick={() => h.onSourceChange('hosted')}>Try again</button>
            </div>
          ) : null}
          {h.phase === 'ready' && !h.signedIn ? (
            <div>
              <p>You are not signed in. Sign in to draw with hosted generation.</p>
              <button type="button" onClick={h.onOpenAccount}>Open Account</button>
            </div>
          ) : null}
          {h.phase === 'ready' && h.signedIn ? (
            <div>
              <p>
                Balance: <strong>{balance === undefined ? 'loading' : microMoney(balance)}</strong>.{' '}
                <button type="button" onClick={h.onOpenAccount}>{balance !== undefined && balance <= 0 ? 'Add credit' : 'Open Account'}</button>
              </p>
              {balance !== undefined && balance <= 0 ? <p className="art-studio__empty">You have no credit. Add credit under Account, then come back.</p> : null}
            </div>
          ) : null}
          {h.chargedMicroUsd > 0 ? <p role="status">Charged in this batch so far: <strong>{microMoney(h.chargedMicroUsd)}</strong>.{h.freeRedraws ? ` ${h.freeRedraws} ${h.freeRedraws === 1 ? 'redraw was' : 'redraws were'} free.` : ''}</p> : null}
          {h.phase === 'ready' && h.problem ? <p role="alert" className="art-studio__error">{h.problem}</p> : null}
        </fieldset>
      ) : (
      <fieldset className="art-studio__box">
        <legend>Your fal key</legend>
        {p.hasKey ? (
          <p>
            A key is set{p.keyRemembered ? ' and remembered on this device' : ' for this visit only'}. It is hidden and is only sent to fal.{' '}
            <button type="button" onClick={() => { p.onForgetKey(); setConfirmed(false); }}>Forget key</button>
          </p>
        ) : (
          <>
            <p className="art-studio__hint" id={id('keyhint')}>Paste a dedicated key made for this. It stays in this browser and is sent only to fal. Use a key that expires and is limited to the models below.</p>
            <label htmlFor={id('key')}>fal key</label>
            <div className="art-studio__row">
              <input id={id('key')} type={showKey ? 'text' : 'password'} value={keyText} onChange={(e) => setKeyText(e.target.value)} autoComplete="off" spellCheck={false} aria-describedby={id('keyhint')} />
              <button type="button" aria-pressed={showKey} onClick={() => setShowKey((v) => !v)}>{showKey ? 'Hide' : 'Show'}</button>
            </div>
            <label className="art-studio__check"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember on this device</label>
            <button type="button" disabled={keyText.trim().length === 0} onClick={saveKey}>Save key</button>
            {keyProblem ? <p role="alert" className="art-studio__error">{keyProblem}</p> : null}
            <p className="art-studio__empty">Add your fal key to generate. Nothing works without it.</p>
          </>
        )}
        {p.onProxyChange ? (
          <div className="art-studio__proxy">
            <label htmlFor={id('proxy')}>Proxy address (optional)</label>
            <div className="art-studio__row">
              <input id={id('proxy')} type="url" value={proxyText} onChange={(e) => setProxyText(e.target.value)} placeholder="https://your-proxy.example/fal" autoComplete="off" />
              <button type="button" onClick={() => { const r = p.onProxyChange?.(proxyText); setProxyProblem(typeof r === 'string' ? r : undefined); }}>Save proxy</button>
            </div>
            {proxyProblem ? <p role="alert" className="art-studio__error">{proxyProblem}</p> : null}
          </div>
        ) : null}
        {p.allowedModels?.length ? (
          <details>
            <summary>Models to allow on your key</summary>
            <ul className="art-studio__models">{p.allowedModels.map((m) => <li key={m}><code>{m}</code></li>)}</ul>
          </details>
        ) : null}
      </fieldset>
      )}

      <fieldset className="art-studio__box">
        <legend>What to draw</legend>
        <div role="radiogroup" aria-label="Mode" className="art-studio__row">
          <label className="art-studio__check"><input type="radio" name={id('mode')} checked={mode === 'template'} onChange={() => { setMode('template'); setConfirmed(false); }} /> Template: the whole slot list</label>
          <label className="art-studio__check"><input type="radio" name={id('mode')} checked={mode === 'freeform'} onChange={() => { setMode('freeform'); setConfirmed(false); }} /> Freeform: one picture from your words</label>
        </div>
        <p className="art-studio__hint">Style: {p.style.name}. Every picture is drawn to match it.</p>

        <div className="art-studio__anchor">
          <h3>Style anchor</h3>
          <p className="art-studio__hint">Pick the one picture the rest should look like.</p>
          {p.onGenerateAnchors ? (
            <div className="art-studio__row">
              {p.onEstimateAnchors ? <button type="button" disabled={!ready || running} onClick={() => p.onEstimateAnchors?.()}>Estimate anchor cost</button> : null}
              <button type="button" disabled={!ready || running || (!!p.anchorPlan?.requiresConfirmation && !anchorConfirmed)} onClick={() => p.onGenerateAnchors?.({ confirmed: anchorConfirmed })}>Generate style anchor options</button>
            </div>
          ) : null}
          {p.anchorPlan ? <p>Anchor options: about {usd(p.anchorPlan.estimate.usd)} for {p.anchorPlan.count} pictures (estimate).</p> : null}
          {p.anchorPlan?.requiresConfirmation ? (
            <label className="art-studio__check"><input type="checkbox" checked={anchorConfirmed} onChange={(e) => setAnchorConfirmed(e.target.checked)} /> This is more than {usd(p.anchorPlan.spendCapUsd)}. I want to spend about {usd(p.anchorPlan.estimate.usd)}.</label>
          ) : null}
          {p.anchors?.length ? (
            <div role="radiogroup" aria-label="Style anchor options" className="art-studio__anchors">
              {p.anchors.map((a, i) => (
                <label key={a.id} className="art-studio__anchor-item">
                  <input type="radio" name={id('anchor')} checked={p.chosenAnchorId === a.id} onChange={() => p.onChooseAnchor?.(a.id)} />
                  <img src={a.src} alt={`Style anchor option ${i + 1}`} />
                </label>
              ))}
            </div>
          ) : (
            <p className="art-studio__empty">No style anchor yet. Generate options, or import an art pack that has one.</p>
          )}
        </div>

        {p.slots.length === 0 ? (
          <p className="art-studio__empty">There are no slots to draw yet. The game supplies this list when a ruleset is loaded.</p>
        ) : mode === 'template' ? (
          <fieldset className="art-studio__groups">
            <legend>Groups to draw</legend>
            <div className="art-studio__row">
              <button type="button" onClick={() => { setSelected(new Set(groups.map((g) => g.key))); setConfirmed(false); }}>Select all</button>
              <button type="button" onClick={() => { setSelected(new Set()); setConfirmed(false); }}>Select none</button>
            </div>
            <ul className="art-studio__list">
              {groups.map((g) => (
                <li key={g.key}>
                  <label className="art-studio__check"><input type="checkbox" checked={selected.has(g.key)} onChange={() => toggle(g.key)} /> {g.label} ({g.count} {g.count === 1 ? 'slot' : 'slots'})</label>
                </li>
              ))}
            </ul>
            {slotKeys.length === 0 ? <p className="art-studio__empty">Pick at least one group.</p> : null}
          </fieldset>
        ) : (
          <div className="art-studio__free">
            <label htmlFor={id('slot')}>Slot</label>
            <select id={id('slot')} value={freeSlot} onChange={(e) => { setFreeSlot(e.target.value); setConfirmed(false); }}>
              <option value="">Choose a slot</option>
              {p.slots.map((s) => <option key={s.key} value={s.key}>{s.faction ? `${s.faction}: ` : ''}{s.roleLabel} ({s.state}{s.direction !== 'none' ? `, ${s.direction}` : ''})</option>)}
            </select>
            <label htmlFor={id('prompt')}>Describe the picture</label>
            <textarea id={id('prompt')} rows={3} value={freeText} onChange={(e) => { setFreeText(e.target.value); setConfirmed(false); }} />
            <p className="art-studio__hint">The style anchor and style guide are added for you. Describe only what is different. Original ideas only: no names from other games.</p>
          </div>
        )}
      </fieldset>

      <fieldset className="art-studio__box">
        <legend>Models</legend>
        {p.modelChoices.map((m) => (
          <div key={m.role} className="art-studio__model">
            <label htmlFor={id(`model-${m.role}`)}>{m.label}</label>
            <select id={id(`model-${m.role}`)} value={m.value} onChange={(e) => { p.onModelChange(m.role, e.target.value); setConfirmed(false); }}>
              {m.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
          </div>
        ))}
      </fieldset>

      <fieldset className="art-studio__box" aria-live="polite">
        <legend>Cost</legend>
        {p.onSpendCapChange ? (
          <div className="art-studio__row">
            <label htmlFor={id('cap')}>Ask me first above (US dollars{hostedOn ? ', our price' : ''})</label>
            <input id={id('cap')} type="number" min={0} step={1} value={Math.round(p.spendCapUsd * mult * 100) / 100} onChange={(e) => p.onSpendCapChange?.(Math.max(0, Number(e.target.value) || 0) / mult)} />
          </div>
        ) : null}
        <button type="button" disabled={running || slotKeys.length === 0} onClick={() => { setEstimatedFor(signature); setConfirmed(false); p.onEstimate(request); }}>Estimate cost</button>
        {!fresh && p.plan ? <p className="art-studio__hint">Your choices changed. Estimate again before generating.</p> : null}
        {plan?.blockedReason ? <p role="alert" className="art-studio__error">{plan.blockedReason}</p> : null}
        {plan && !plan.blockedReason ? (
          <div>
            {hostedOn ? (
              <p><strong>Our price: about {usd(plan.estimate.usd)}</strong> for about {plan.estimate.calls} {plan.estimate.calls === 1 ? 'picture' : 'pictures'} ({mult} times fal's price of about {money(plan.estimate.usd)}). At worst about {usd(plan.estimate.maxUsd)}. This is an estimate: each picture is charged at the service's price when it is accepted, and a picture that fails is returned to you. When a picture fails the automatic check and is drawn again, the redraw is free (up to 2 per picture, within the limits of the service), so you pay for a picture once. The "at worst" figure counts redraws as if they were charged.</p>
            ) : (
              <p><strong>About {money(plan.estimate.usd)}</strong> for about {plan.estimate.calls} {plan.estimate.calls === 1 ? 'picture' : 'pictures'}. At worst about {money(plan.estimate.maxUsd)}. This is an estimate: {plan.estimate.label}.</p>
            )}
            {hostedOn && balance !== undefined && balance > 0 && plan.estimate.usd * mult * 1_000_000 > balance ? (
              <p className="art-studio__hint">Your balance is {microMoney(balance)}, less than this estimate. If your credit runs out the batch stops there and the pictures that finished are kept.</p>
            ) : null}
            {plan.warnings.map((w) => <p key={w} className="art-studio__hint">{w}</p>)}
            {needsConfirm ? (
              <label className="art-studio__check"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> This is more than {usd(plan.spendCapUsd)}. I want to spend up to about {usd(plan.estimate.maxUsd)}.</label>
            ) : null}
          </div>
        ) : !p.plan ? <p className="art-studio__empty">Press Estimate cost to see the price before anything is sent.</p> : null}
        <div className="art-studio__row">
          <button type="button" disabled={!canGenerate} onClick={() => p.onGenerate(request, { confirmed })}>Generate</button>
          {running ? <button type="button" onClick={p.onCancel}>{p.status.phase === 'cancelling' ? 'Cancelling' : 'Cancel'}</button> : null}
        </div>
        {!ready ? <p className="art-studio__hint">{hostedOn ? hostedWhy : 'Generate stays off until a key is set.'}</p> : null}
      </fieldset>

      <section className="art-studio__box" aria-labelledby={id('progress')}>
        <h3 id={id('progress')}>Progress</h3>
        {entries.length === 0 ? <p className="art-studio__empty">Nothing has run yet.</p> : (
          <>
            <p role="status">{finished} of {entries.length} done. {hostedOn ? `Charged ${microMoney(h.chargedMicroUsd)} so far.` : `Spent about ${money(p.status.spentUsd)}${p.status.budgetUsd !== undefined ? ` of ${money(p.status.budgetUsd)}` : ''} (estimate).`}{p.status.message ? ` ${p.status.message}` : ''}</p>
            <ul className="art-studio__list">
              {entries.map(([key, s]) => (
                <li key={key} className={`art-studio__slot art-studio__slot--${s.state}`}>
                  <span className="art-studio__slot-key">{key}</span> <span>{STATE_TEXT[s.state]}{s.attempt && s.attempt > 1 ? `, try ${s.attempt}` : ''}</span>
                  {s.message ? <span> {s.message}</span> : null}
                  {s.reasons?.length ? <ul>{s.reasons.map((r) => <li key={r.code + r.message}>{r.message}</li>)}</ul> : null}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="art-studio__box" aria-labelledby={id('previews')}>
        <h3 id={id('previews')}>Preview</h3>
        {previewSlots.length === 0 ? <p className="art-studio__empty">Choose what to draw to see its slots here.</p> : (
          <>
            <ul className="art-studio__grid">
              {previewSlots.slice(0, shown).map((s) => {
                const ref = p.artLookup?.(s.key);
                const label = `${s.roleLabel} ${s.state}${s.direction !== 'none' ? ` ${s.direction}` : ''}`;
                return (
                  <li key={s.key} className="art-studio__cell" aria-label={`${label}: ${ref ? LABEL_AI : 'placeholder'}`}>
                    <div className="art-studio__sprite" style={{ width: s.size.w, height: s.size.h, ...(ref ? { backgroundImage: `url("${ref.src}")`, backgroundSize: `${ref.frames * 100}% 100%`, transform: ref.mirrored ? 'scaleX(-1)' : undefined } : {}) }} role="img" aria-label={ref ? `${label}, ${LABEL_AI}` : `${label}, placeholder`} />
                    <span className={`art-studio__badge ${ref ? 'art-studio__badge--ai' : 'art-studio__badge--placeholder'}`}>{ref ? LABEL_AI : 'Placeholder'}</span>
                    <span className="art-studio__cap">{label}</span>
                  </li>
                );
              })}
            </ul>
            {previewSlots.length > shown ? <button type="button" onClick={() => setShown((n) => n + PREVIEW_PAGE)}>Show more ({previewSlots.length - shown} left)</button> : null}
          </>
        )}
      </section>

      <div className="art-studio__row">
        <button type="button" onClick={p.onExportPack}>Export art pack</button>
        <button type="button" onClick={() => fileRef.current?.click()}>Import art pack</button>
        <input ref={fileRef} type="file" accept="application/json,.json" onChange={onFile} className="art-studio__file" aria-label="Choose an art pack file" tabIndex={-1} />
      </div>
    </section>
  );
}
