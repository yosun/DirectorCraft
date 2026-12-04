import { useEffect, useId, useRef, type KeyboardEvent, type MouseEvent, type ReactElement } from 'react';
import './panels.css';
import type { AlertItem, GameOverModel, QueueModel, ResearchModel, ResourceBarModel, SelectionModel, SingleModel, Vital, WireRow } from './selectors';
import { relationWord } from './labels';

/**
 * RTS panels. Props only: each takes a view model from `selectors.ts` plus callbacks, and imports nothing from the surface
 * or the engine. Every control is a real button, has an accessible name, and a state that is shown in words as well as in
 * colour. Empty states say what to do next. `data-*` attributes are for tests.
 */

// ------------------------------------------------------------------------------------------------------- shared bits

const level = (pct: number): 'ok' | 'warn' | 'bad' => (pct > 60 ? 'ok' : pct > 30 ? 'warn' : 'bad');

/** A labelled bar. `role="progressbar"` with its numbers, so a screen reader hears "Hit points 45 of 60". */
function Bar({ label, v, kind = 'hp', text }: { label: string; v: Vital; kind?: 'hp' | 'shield' | 'energy' | 'progress'; text?: string }): ReactElement {
  return (
    <div className="rts-vital" data-vital={kind}>
      <span className="rts-dim">{label}</span>
      <div className="rts-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={v.max} aria-valuenow={v.now} aria-valuetext={text ?? `${v.now} of ${v.max}`} data-kind={kind} data-level={kind === 'hp' ? level(v.pct) : undefined}>
        <span style={{ width: `${v.pct}%` }} />
      </div>
      <span>{text ?? `${v.now} / ${v.max}`}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------- resource bar

export function ResourceBar({ model }: { model: ResourceBarModel }): ReactElement {
  const s = model.supply;
  return (
    <section className="rts-panel rts-resource-bar" aria-label="Resources and supply" data-testid="rts-resource-bar" data-supply-blocked={String(s.blocked)}>
      <ul aria-label="Resources">
        {model.resources.map((r) => (
          <li key={r.id} data-resource={r.id}>
            <span className="rts-dim">{r.name} </span>
            <span className="rts-amount">{r.amount}</span>
          </li>
        ))}
      </ul>
      <div className="rts-supply" role="status" data-testid="rts-supply" data-blocked={String(s.blocked)} data-used={s.used} data-cap={s.cap}>
        <span className="rts-dim">{s.name} </span>
        <span className="rts-amount">
          {s.used} / {s.cap}
        </span>
        {s.reserved > 0 ? <span className="rts-dim"> ({s.reserved} reserved)</span> : null}
        {s.blocked ? <span> (full)</span> : null}
        <span className="rts-dim" title={s.hint}> {s.short}</span>
      </div>
    </section>
  );
}

// -------------------------------------------------------------------------------------------------------- selection

export interface SelectionPanelProps {
  readonly model: SelectionModel;
  /** Click a wireframe: select only that unit. */
  readonly onSelectOnly?: (key: string) => void;
  /** Shift-click a wireframe: take that unit out of the selection. */
  readonly onRemove?: (key: string) => void;
  /** Ctrl-click a wireframe, or press a subgroup button: select every unit of that type in the selection. */
  readonly onSelectType?: (defId: string) => void;
  /** Choose which unit type the command card shows. */
  readonly onActiveGroup?: (defId: string) => void;
  /** Draw the wireframe grid. Turn it off where the surface already draws one (the `selection` HUD slot). Default true. */
  readonly grid?: boolean;
  /** Put one passenger of a transport down beside it. */
  readonly onUnloadUnit?: (transportKey: string, unitKey: string) => void;
  /** Switch a spell's auto-cast on or off for the selected caster. */
  readonly onToggleAuto?: (unitKey: string, spell: string, on: boolean) => void;
  /** Cancel the running upgrade of the selected building (the cost comes back). */
  readonly onCancelUpgrade?: (buildingKey: string) => void;
}

function Single({ m, p }: { m: SingleModel; p: SelectionPanelProps }): ReactElement {
  return (
    <div data-testid="rts-single" data-key={m.key} data-relation={m.relation}>
      <h3>{m.name}</h3>
      <p className="rts-dim" style={{ margin: 0 }}>
        {m.role}. {m.owner}.
      </p>
      {m.hp ? <Bar label="Hit points" v={m.hp} /> : null}
      {m.shield ? <Bar label="Shield" v={m.shield} kind="shield" /> : null}
      {m.energy ? <Bar label="Energy" v={m.energy} kind="energy" /> : null}
      {m.progress ? <Bar label={m.progress.label} v={m.progress} kind="progress" text={m.progress.label === 'Construction' ? `${m.progress.pct} percent` : `${m.progress.now} / ${m.progress.max}`} /> : null}
      {m.upgrade ? (
        <div data-testid="rts-upgrade" data-pct={m.upgrade.pct}>
          <Bar label={m.upgrade.label} v={m.upgrade} kind="progress" text={`${m.upgrade.pct} percent`} />
          <button type="button" aria-label={`Cancel ${m.upgrade.label}. You get ${m.upgrade.refund} back.`} onClick={() => p.onCancelUpgrade?.(m.key)}>
            Cancel upgrade
          </button>
        </div>
      ) : null}
      {m.stats.length > 0 ? (
        <dl className="rts-stats">
          {m.stats.map((s) => (
            <div key={s.label} style={{ display: 'contents' }}>
              <dt>{s.label}</dt>
              <dd>{s.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {m.cargo ? (
        <div data-testid="rts-cargo" data-count={m.cargo.items.length} data-capacity={m.cargo.capacity}>
          <h4>Passengers</h4>
          <p className="rts-dim" style={{ margin: 0 }}>
            {m.cargo.summary}
          </p>
          {m.cargo.items.length > 0 ? (
            <ul aria-label="Passengers">
              {m.cargo.items.map((c) => (
                <li key={c.key} data-testid={`rts-cargo-${c.key}`}>
                  <span>
                    {c.name} <span className="rts-dim">{c.hp} of {c.maxHp} hit points</span>
                  </span>{' '}
                  <button type="button" aria-label={`Unload ${c.name} ${c.key.slice(1)} next to the transport`} onClick={() => p.onUnloadUnit?.(m.key, c.key)}>
                    Unload
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {m.autos.length > 0 ? (
        <div data-testid="rts-autocast">
          <h4>Auto-cast</h4>
          <ul aria-label="Auto-cast">
            {m.autos.map((a) => (
              <li key={a.spell} data-testid={`rts-autocast-${a.spell}`} data-on={String(a.on)}>
                <button type="button" aria-pressed={a.on} onClick={() => p.onToggleAuto?.(m.key, a.spell, !a.on)}>
                  {a.name}: {a.on ? 'on' : 'off'}
                </button>{' '}
                <span className="rts-dim">{a.description}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <h4>Orders</h4>
      {m.orders.length > 0 ? (
        <ol aria-label="Orders" data-testid="rts-orders">
          {m.orders.map((o, i) => (
            <li key={i}>{o}</li>
          ))}
        </ol>
      ) : (
        <p className="rts-empty">No orders. Right-click the map to send it somewhere.</p>
      )}
      {m.status.length > 0 ? <p>Effects: {m.status.join(', ')}</p> : null}
      {m.note ? <p className="rts-dim">{m.note}</p> : null}
    </div>
  );
}

function Wire({ row, active, p }: { row: WireRow; active: boolean; p: SelectionPanelProps }): ReactElement {
  const click = (e: MouseEvent): void => {
    if (e.shiftKey) p.onRemove?.(row.key);
    else if (e.ctrlKey || e.metaKey) p.onSelectType?.(row.defId);
    else p.onSelectOnly?.(row.key);
  };
  return (
    <li>
      <button type="button" className="rts-wire" data-testid={`rts-wire-${row.key}`} data-key={row.key} data-subgroup={active ? 'active' : 'other'} data-relation={row.relation} aria-label={`${row.label}. Click to select only this one. Shift-click removes it. Ctrl-click selects all of this type.`} onClick={click}>
        <span className="rts-wire-name">{row.name}</span>
        <span className="rts-bar" aria-hidden="true" data-level={level(row.hpPct)}>
          <span style={{ width: `${row.hpPct}%` }} />
        </span>
      </button>
    </li>
  );
}

export function SelectionPanel(p: SelectionPanelProps): ReactElement {
  const m = p.model;
  const heading = useId();
  return (
    <section className="rts-panel rts-selection" aria-labelledby={heading} data-testid="rts-selection" data-count={m.count} data-active-group={m.activeGroup ?? ''}>
      <h3 id={heading} className="rts-dim">
        Selection
      </h3>
      {m.count === 0 ? <p className="rts-empty">Nothing is selected. Click a unit or building, or drag a box around several units.</p> : null}
      {m.single ? <Single m={m.single} p={p} /> : null}
      {m.count > 1 ? (
        <>
          <p style={{ margin: '0 0 4px' }} data-testid="rts-selection-summary">
            {m.summary}
          </p>
          {m.groups.length > 1 ? (
            <div className="rts-groups" role="group" aria-label="Unit types in the selection. The command card shows the highlighted type.">
              {m.groups.map((g) => (
                <button key={g.defId} type="button" aria-pressed={g.defId === m.activeGroup} data-group={g.defId} onClick={() => p.onActiveGroup?.(g.defId)}>
                  {g.name} ({g.count})
                </button>
              ))}
            </div>
          ) : null}
          {p.grid !== false ? (
            <ul className="rts-wire-grid" aria-label="Selected units" data-testid="rts-wire-grid">
              {m.rows.map((r) => (
                <Wire key={r.key} row={r} active={r.defId === m.activeGroup} p={p} />
              ))}
            </ul>
          ) : null}
          {p.grid !== false && m.overflow > 0 ? (
            <p className="rts-more" data-testid="rts-overflow">
              +{m.overflow} more selected
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

// ------------------------------------------------------------------------------------------------------ production

export interface ProductionPanelProps {
  readonly model: QueueModel;
  /** Cancel the item at this queue index (the cost comes back). */
  readonly onCancel?: (index: number) => void;
  /** Arm the rally point: the next map click sets it. */
  readonly onSetRally?: () => void;
}

export function ProductionPanel({ model, onCancel, onSetRally }: ProductionPanelProps): ReactElement {
  const heading = useId();
  return (
    <section className="rts-panel rts-queue" aria-labelledby={heading} data-testid="rts-queue" data-count={model.items.length}>
      <h3 id={heading} className="rts-dim">
        {model.name ? `${model.name}: production` : 'Production'}
      </h3>
      {model.items.length === 0 ? <p className="rts-empty" data-testid="rts-queue-empty">{model.empty}</p> : null}
      {model.items.length > 0 ? (
        <ol aria-label="Production queue">
          {model.items.map((it) => (
            <li key={`${it.index}-${it.name}`} className="rts-queue-item" data-active={String(it.active)} data-kind={it.kind} data-testid={`rts-queue-item-${it.index}`}>
              <span className="rts-queue-name">
                {it.name} <span className="rts-dim">{it.active ? `${it.pct} percent, ${it.secondsLeft} left` : 'waiting'}</span>
              </span>
              <button type="button" aria-label={`Cancel ${it.name}${it.refund !== 'free' ? `. You get ${it.refund} back.` : ''}`} onClick={() => onCancel?.(it.index)}>
                Cancel
              </button>
              <div className="rts-bar" role="progressbar" aria-label={`${it.name} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={it.pct} data-kind="progress">
                <span style={{ width: `${it.pct}%` }} />
              </div>
            </li>
          ))}
        </ol>
      ) : null}
      {model.mine && model.canRally ? (
        <div className="rts-rally">
          <button type="button" onClick={onSetRally} data-testid="rts-set-rally">
            Set rally point
          </button>
          <span className="rts-dim" data-testid="rts-rally-text">
            {model.rally ?? 'No rally point. New units stay beside the building.'}
          </span>
        </div>
      ) : null}
    </section>
  );
}

// -------------------------------------------------------------------------------------------------------- research

export interface ResearchPanelProps {
  readonly model: ResearchModel;
  readonly onResearch?: (id: string) => void;
}

const STATUS_TEXT: Readonly<Record<string, string>> = { available: 'Ready', researching: 'In progress', done: 'Done', locked: 'Locked', unaffordable: 'Cannot afford yet' };

export function ResearchPanel({ model, onResearch }: ResearchPanelProps): ReactElement {
  const heading = useId();
  return (
    <section className="rts-panel rts-research" aria-labelledby={heading} data-testid="rts-research">
      <h3 id={heading} className="rts-dim">
        {model.name ? `${model.name}: research` : 'Research'}
      </h3>
      {model.options.length === 0 ? <p className="rts-empty" data-testid="rts-research-empty">{model.empty}</p> : null}
      {model.options.length > 0 ? (
        <ul aria-label="Upgrades">
          {model.options.map((o) => {
            const can = o.status === 'available';
            const reasonId = `${heading}-${o.id}`;
            return (
              <li key={o.id} className="rts-option" data-status={o.status} data-testid={`rts-option-${o.id}`}>
                <span className="rts-option-name">{o.name}</span>
                <span className="rts-badge" data-status={o.status}>
                  {STATUS_TEXT[o.status]}
                </span>
                <div className="rts-dim">
                  {o.effect}. Costs {o.cost}, takes {o.time}.
                </div>
                {o.reason ? (
                  <div id={reasonId} data-testid={`rts-option-reason-${o.id}`}>
                    {o.reason}
                  </div>
                ) : null}
                {o.status !== 'done' && o.status !== 'researching' ? (
                  <button type="button" aria-disabled={!can} aria-describedby={o.reason ? reasonId : undefined} onClick={() => can && onResearch?.(o.id)}>
                    Research {o.name}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------- alerts

export interface AlertFeedProps {
  readonly items: readonly AlertItem[];
  /** Jump the camera to the place of an alert. */
  readonly onJump?: (item: AlertItem) => void;
}

export function AlertFeed({ items, onJump }: AlertFeedProps): ReactElement {
  const heading = useId();
  return (
    <section className="rts-panel rts-alerts" aria-labelledby={heading} data-testid="rts-alerts" data-count={items.length}>
      <h3 id={heading} className="rts-dim">
        Alerts
      </h3>
      {items.length === 0 ? <p className="rts-empty">No alerts yet. You are told here when you are attacked or something is finished.</p> : null}
      <div role="log" aria-live="polite" aria-label="Alert list" hidden={items.length === 0}>
        <ul>
        {items.map((a) => (
          <li key={a.id} className="rts-alert" data-severity={a.severity} data-testid={`rts-alert-${a.id}`}>
            <time>{a.time}</time>
            <span className="rts-alert-text">{a.text}</span>
            {a.at ? (
              <button type="button" onClick={() => onJump?.(a)} aria-label={`Go to the place of this alert: ${a.text}`}>
                Go there
              </button>
            ) : null}
          </li>
        ))}
        </ul>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------- game controls

export interface GameControlsProps {
  readonly paused: boolean;
  readonly speedPermille: number;
  /** Game time as text, for example "4:12". */
  readonly clock: string;
  readonly speeds?: readonly number[];
  readonly onPause: (paused: boolean) => void;
  readonly onSpeed: (permille: number) => void;
  /** Advance one tick while paused. Omit to hide the button. */
  readonly onStep?: () => void;
}

export const DEFAULT_SPEEDS: readonly number[] = [500, 1000, 2000, 3000, 4000];
const speedText = (p: number): string => `${p / 1000}\u00D7`;

export function GameControls({ paused, speedPermille, clock, speeds = DEFAULT_SPEEDS, onPause, onSpeed, onStep }: GameControlsProps): ReactElement {
  // Radio pattern: one tab stop (the checked speed), arrows move focus and choose, Home and End jump (G-RTS-165).
  const onRadioKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    const at = speeds.findIndex((s) => String(s) === (e.target as HTMLElement).dataset.speed);
    const to = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (at + 1) % speeds.length : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (at - 1 + speeds.length) % speeds.length : e.key === 'Home' ? 0 : e.key === 'End' ? speeds.length - 1 : -1;
    if (at < 0 || to < 0) return;
    e.preventDefault();
    e.stopPropagation();
    onSpeed(speeds[to]!);
    (e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[to])?.focus();
  };
  return (
    <div className="rts-panel rts-controls" role="group" aria-label="Game speed and pause" data-testid="rts-controls" data-paused={String(paused)} data-speed={speedPermille}>
      <button type="button" aria-pressed={paused} onClick={() => onPause(!paused)} data-testid="rts-pause">
        {paused ? 'Resume' : 'Pause'}
      </button>
      {paused && onStep ? (
        <button type="button" onClick={onStep} data-testid="rts-step">
          Step one tick
        </button>
      ) : null}
      <div role="radiogroup" aria-label="Game speed" onKeyDown={onRadioKey}>
        {speeds.map((s) => (
          <button key={s} type="button" role="radio" aria-checked={s === speedPermille} tabIndex={s === (speeds.includes(speedPermille) ? speedPermille : speeds[0]) ? 0 : -1} aria-label={`Speed ${speedText(s)}`} onClick={() => onSpeed(s)} data-speed={s}>
            {speedText(s)}
          </button>
        ))}
      </div>
      <span className="rts-clock" role="timer" aria-label={`Game time ${clock}`}>
        {clock}
      </span>
      <span className="rts-dim" role="status">
        {paused ? 'Paused' : `Speed ${speedText(speedPermille)}`}
      </span>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------- game over

export interface GameOverOverlayProps {
  readonly model: GameOverModel;
  readonly onPlayAgain: () => void;
  /** Keep looking at the map. Omit to hide the button. */
  readonly onClose?: () => void;
}

export function GameOverOverlay({ model, onPlayAgain, onClose }: GameOverOverlayProps): ReactElement {
  const title = useId();
  const desc = useId();
  const again = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => again.current?.focus(), []);
  // keep Tab inside the dialog
  const trap = (e: KeyboardEvent): void => {
    if (e.key !== 'Tab') return;
    const f = card.current?.querySelectorAll<HTMLElement>('button');
    if (!f || f.length === 0) return;
    const first = f[0] as HTMLElement;
    const last = f[f.length - 1] as HTMLElement;
    if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
    else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
  };
  return (
    <div className="rts-gameover" data-testid="rts-gameover" data-outcome={model.outcome}>
      <div ref={card} className="rts-gameover-card" role="dialog" aria-modal="true" aria-labelledby={title} aria-describedby={desc} data-outcome={model.outcome} onKeyDown={trap}>
        <h2 id={title}>{model.title}</h2>
        <p id={desc} data-testid="rts-gameover-reason">
          {model.reason}
        </p>
        <p className="rts-dim">Game length {model.length}.</p>
        <table>
          <caption className="rts-dim" style={{ textAlign: 'left' }}>
            How each side finished
          </caption>
          <thead>
            <tr>
              <th scope="col">Player</th>
              <th scope="col">Result</th>
              <th scope="col">Units left</th>
              <th scope="col">Buildings left</th>
            </tr>
          </thead>
          <tbody>
            {model.players.map((p) => (
              <tr key={p.id} data-player={p.id}>
                <th scope="row">
                  {p.name} <span className="rts-dim">({relationWord(p.relation)})</span>
                </th>
                <td>{model.winners.includes(p.name) ? 'Won' : p.alive ? 'Still standing' : 'Eliminated'}</td>
                <td>{p.units}</td>
                <td>{p.buildings}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <button ref={again} type="button" onClick={onPlayAgain} data-testid="rts-play-again">
          Play again
        </button>
        {onClose ? (
          <button type="button" onClick={onClose} data-testid="rts-keep-looking">
            Keep looking at the map
          </button>
        ) : null}
      </div>
    </div>
  );
}
