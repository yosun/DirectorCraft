import { useId, useState, type KeyboardEvent } from 'react';
import { Icon } from './art';
import type { CardCell, CardModel } from './cardModel';

export interface CommandCardProps {
  readonly model: CardModel;
  /** Hotkey text for a cell as the keymap resolved it (remaps applied), if any. */
  readonly chordOf: (cell: CardCell) => string | undefined;
  /** The cell waiting for a second press (an irreversible command), or null. */
  readonly confirming: string | null;
  /** The cell whose target click is pending, or null. */
  readonly armed: string | null;
  readonly archetypeName: (id: string) => string;
  readonly ticksPerSecond: number | undefined;
  readonly onActivate: (cell: CardCell, mods: { readonly shift: boolean }) => void;
  readonly onSubgroup: (archetype: string | null) => void;
}

const costText = (c: { resource: string; amount: number }) => `${c.amount} ${c.resource}`;
const timeText = (ticks: number, perSecond: number | undefined) => (perSecond ? `${Math.round((ticks / perSecond) * 10) / 10} s` : `${ticks} ticks`);

/**
 * The RTS command card (G-RTS-52): a grid of icon buttons with a hotkey badge, cost, a tooltip that opens on hover and on keyboard focus,
 * and the reason on screen when a command is off. A button that is off stays focusable (aria-disabled) so its reason can be reached.
 * Icons are decoration; every button has a text name.
 */
const SUPPORT_NAME = { implemented: 'Implemented', simulated: 'Simulated', 'read-only': 'Read-only', unsupported: 'Unsupported' } as const;

export function CommandCard(p: CommandCardProps) {
  const { model } = p;
  const base = useId();
  const [tip, setTip] = useState<string | null>(null);
  // The tooltip is fixed to the screen: the HUD panels clip overflow, so an absolutely placed tip would be cut off.
  // It sits above the whole card grid (below it when there is no room above), never over a card cell, so the cell under or next to the
  // pointer is never covered (G-RTS-170). The CSS also gives it pointer-events: none, so it cannot be hovered or take a click.
  const [tipAt, setTipAt] = useState<{ left: number; top?: number; bottom?: number }>({ left: 0 });
  const show = (id: string, el: Element) => {
    const r = el.getBoundingClientRect();
    const g = (el.closest('.dc-cc-grid') ?? el).getBoundingClientRect();
    const [w, h] = typeof window === 'undefined' ? [r.left + 248, g.bottom + 200] : [window.innerWidth, window.innerHeight];
    const left = Math.max(4, Math.min(r.left, w - 248));
    // shortcut: 160 px is a rough height for a tooltip with a cost, a requirement list and a reason; measure it when a domain's tips grow past that.
    setTipAt(g.top < 160 && h - g.bottom > g.top ? { left, top: g.bottom + 4 } : { left, bottom: h - g.top + 4 });
    setTip(id);
  };
  const [clicked, setClicked] = useState<string | null>(null);
  const shown = model.cells.find((c) => c.id === (tip ?? clicked));
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    // WCAG 1.4.13: the tooltip can be dismissed without moving focus.
    if (e.key === 'Escape' && tip) {
      e.stopPropagation();
      setTip(null);
    }
  };
  return (
    <div className="dc-cc" data-testid="cc" data-page={model.page} onKeyDown={onKey}>
      {model.subgroups.length > 1 && (
        <div className="dc-cc-subs" role="group" aria-label="Selected kinds. Tab on the map switches between them.">
          <button type="button" className="dc-btn" aria-pressed={model.activeSubgroup === null} data-testid="cc-sub-all" onClick={() => p.onSubgroup(null)}>
            All
          </button>
          {model.subgroups.map((a) => (
            <button key={a} type="button" className="dc-btn" aria-pressed={model.activeSubgroup === a} data-testid={`cc-sub-${a}`} onClick={() => p.onSubgroup(a)}>
              {p.archetypeName(a)}
            </button>
          ))}
        </div>
      )}
      {model.cells.length === 0 ? (
        <p className="dc-dim" data-testid="cc-empty">{model.empty}</p>
      ) : (
        <div className="dc-cc-grid" role="group" aria-label="Command card" style={{ gridTemplateColumns: `repeat(${model.columns}, minmax(0, 1fr))` }}>
          {model.cells.map((c) => {
            const chord = p.chordOf(c);
            const off = !!c.reason;
            const confirm = p.confirming === c.id;
            const tipId = `${base}-${c.id}`;
            return (
              <div key={c.id} className="dc-cc-cell" style={{ gridRow: c.row + 1, gridColumn: c.col + 1 }} onMouseEnter={(e) => show(c.id, e.currentTarget)} onMouseLeave={() => setTip((t) => (t === c.id ? null : t))}>
                <button
                  type="button"
                  className="dc-btn dc-cc-btn"
                  data-testid={`cc-${c.id}`}
                  data-kind={c.kind}
                  data-eligible={String(!off)}
                  data-armed={String(p.armed === c.id)}
                  data-confirming={confirm ? 'true' : undefined}
                  aria-disabled={off || undefined}
                  aria-keyshortcuts={chord ? chord.replace(/Ctrl/g, 'Control') : undefined}
                  aria-describedby={`${tipId}-sr`}
                  onFocus={(e) => show(c.id, e.currentTarget.parentElement ?? e.currentTarget)}
                  onBlur={() => setTip((t) => (t === c.id ? null : t))}
                  onClick={(e) => {
                    setClicked(c.id);
                    if (off) return;
                    p.onActivate(c, { shift: e.shiftKey });
                  }}
                >
                  <Icon src={c.icon} label={c.label} />
                  <span className="dc-cc-label">{confirm ? `Confirm ${c.label}` : c.kind === 'page' ? `${c.label}…` : c.label}</span>
                  {chord && <kbd className="dc-cc-key" aria-hidden="true">{chord}</kbd>}
                  {c.cost.length > 0 && <span className="dc-cc-cost" aria-hidden="true">{c.cost.map(costText).join(', ')}</span>}
                </button>
                <span id={`${tipId}-sr`} className="dc-sr-only">
                  {[chord ? `Key ${chord}.` : '', c.cost.length ? `Costs ${c.cost.map(costText).join(', ')}.` : '', c.tooltip ?? '', c.support ? `${SUPPORT_NAME[c.support.level]}: ${c.support.text}` : '', c.irreversible ?? '', off ? `Not available: ${c.reason}` : ''].filter(Boolean).join(' ')}
                </span>
                {tip === c.id && (
                  <div role="tooltip" className="dc-panel dc-cc-tip" data-testid={`cc-tip-${c.id}`} style={tipAt}>
                    <strong>
                      {c.label}
                      {chord ? <> <kbd>{chord}</kbd></> : null}
                    </strong>
                    {c.tooltip && <p>{c.tooltip}</p>}
                    {(c.cost.length > 0 || c.time !== undefined) && (
                      <p className="dc-cc-meta">
                        {c.cost.length > 0 && <span>Cost: {c.cost.map(costText).join(', ')}. </span>}
                        {c.time !== undefined && <span>Takes {timeText(c.time, p.ticksPerSecond)}.</span>}
                      </p>
                    )}
                    {c.requirements.length > 0 && (
                      <ul className="dc-cc-req" aria-label="Requires">
                        {c.requirements.map((r) => (
                          <li key={r.label} data-met={r.met === undefined ? undefined : String(r.met)}>
                            {r.met === undefined ? '' : r.met ? 'Have: ' : 'Missing: '}
                            {r.label}
                          </li>
                        ))}
                      </ul>
                    )}
                    {c.support && (
                      <p className="dc-cc-support" data-support={c.support.level}>
                        <b>{SUPPORT_NAME[c.support.level]}:</b> {c.support.text}
                      </p>
                    )}
                    {c.irreversible && <p className="dc-cc-warn">{c.irreversible}</p>}
                    {off && <p className="dc-cc-why">Not available: {c.reason}</p>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className="dc-cc-status" data-testid="cc-status" aria-live="polite">
        {shown?.reason ? `${shown.label}: ${shown.reason}` : p.confirming ? 'Press the button again to confirm, or Esc to cancel.' : ''}
      </div>
    </div>
  );
}
