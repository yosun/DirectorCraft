import { useSyncExternalStore } from 'react';
import { Art, Picture } from './art';
import type { Alert, AlertFeed } from './alerts';
import type { ThemeId } from './contract';

export const SELECTION_GRID_MAX = 24;

export interface SelectionCell {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly icon?: string | undefined;
  readonly flagged: boolean;
}

/**
 * What a cell shows: the unit's kind as the main word and the rest of its label (usually the id number) as a small second word.
 * Together they read exactly as the label, so the button's accessible name can start with what is on screen (WCAG 2.5.3).
 * A label that does not start with the kind is shown whole.
 */
export function cellWords(c: Pick<SelectionCell, 'name' | 'kind'>): { readonly main: string; readonly rest: string } {
  const kind = c.kind.trim();
  const rest = kind && c.name.startsWith(kind) ? c.name.slice(kind.length).trim() : '';
  return rest ? { main: kind, rest } : { main: c.name, rest: '' };
}

/**
 * The selection wireframes (G-RTS-59): one small button per selected entity, up to `max` (24 by default), then "+N more".
 * Click picks that one alone, Shift-click takes it out of the selection. Each button shows the unit's name (and its number) and is named
 * with the same words first, then what a click does. A picture, when the domain has one, is decoration before the words.
 */
export function SelectionGrid(props: {
  readonly cells: readonly SelectionCell[];
  readonly max: number;
  readonly columns: number;
  readonly theme?: ThemeId | undefined;
  readonly onPick: (id: string, shift: boolean) => void;
}) {
  const shown = props.cells.slice(0, props.max);
  const more = props.cells.length - shown.length;
  return (
    <div className="dc-selgrid" data-testid="selection-grid" data-count={props.cells.length} role="group" aria-label={`Selected: ${props.cells.length}`}>
      <ul style={{ gridTemplateColumns: `repeat(${props.columns}, minmax(0, 1fr))` }}>
        {shown.map((c) => {
          const words = cellWords(c);
          return (
            <li key={c.id}>
              <button
                type="button"
                className="dc-btn dc-selgrid-btn"
                data-testid={`selection-cell-${c.id}`}
                data-flagged={c.flagged ? 'true' : undefined}
                aria-label={`${c.name}. Click to select only this one, Shift-click to remove it.`}
                onClick={(e) => props.onPick(c.id, e.shiftKey)}
              >
                {props.theme ? (
                  <span className="dc-icon" aria-hidden="true">
                    <Art src={c.icon} label={c.name} seed={c.id} themeId={props.theme} kind="portrait" />
                  </span>
                ) : <Picture src={c.icon} />}
                <span className="dc-selgrid-name">{words.main}</span>
                {words.rest && (
                  <>
                    {' '}
                    <small className="dc-selgrid-id">{words.rest}</small>
                  </>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {more > 0 && (
        <p className="dc-dim" data-testid="selection-more">
          +{more} more
        </p>
      )}
    </div>
  );
}

const KIND_WORD: Record<string, string> = { attack: 'Attack', complete: 'Done', warn: 'Warning', info: 'Note' };

/** The alerts feed (G-RTS-60): the newest few alerts as a polite live region, with "Go" for those that have a place on the map. */
export function AlertsView(props: { readonly feed: AlertFeed; readonly onGo: (a: Alert) => void; readonly muted: boolean | null; readonly onMute: (muted: boolean) => void; readonly show: number }) {
  useSyncExternalStore(props.feed.subscribe, props.feed.version);
  const items = props.feed.list().slice(-props.show);
  return (
    <section className="dc-alerts" data-testid="alerts" aria-label="Alerts">
      <div role="log" aria-live="polite" aria-relevant="additions text" data-testid="alerts-list" className="dc-alerts-log">
      <ul>
        {items.map((a) => (
          <li key={a.id} data-kind={a.kind} data-testid="alert-row" data-count={a.count}>
            <strong>{KIND_WORD[a.kind]}:</strong> {a.text}
            {a.count > 1 ? ` (×${a.count})` : ''}{' '}
            {a.at && (
              <button type="button" className="dc-btn" data-testid="alert-go" aria-label={`Go to: ${a.text}`} onClick={() => props.onGo(a)}>
                Go
              </button>
            )}
          </li>
        ))}
      </ul>
      </div>
      {props.muted !== null && (
        <button type="button" className="dc-btn" data-testid="alerts-mute" aria-pressed={props.muted} onClick={() => props.onMute(!props.muted)}>
          {props.muted ? 'Sound off' : 'Sound on'}
        </button>
      )}
    </section>
  );
}

/** Pause and speed (G-RTS-50 time controls, surface part). The host driver reads the state; this only writes it. */
export function ClockControls(props: { readonly paused: boolean; readonly speed: number; readonly speeds: readonly number[]; readonly pausedByOverlay: boolean; readonly onPause: (p: boolean) => void; readonly onSpeed: (s: number) => void }) {
  return (
    <div className="dc-clock" role="group" aria-label="Game speed" data-testid="clock-controls" data-paused={String(props.paused)} data-speed={props.speed}>
      <button type="button" className="dc-btn" data-testid="clock-pause" aria-pressed={props.paused} onClick={() => props.onPause(!props.paused)} title={props.pausedByOverlay ? 'The game is paused while a menu is open' : undefined}>
        {props.paused ? 'Resume' : 'Pause'}
      </button>
      {props.speeds.map((s) => (
        <button key={s} type="button" className="dc-btn" data-testid={`clock-speed-${s}`} aria-pressed={props.speed === s} onClick={() => props.onSpeed(s)}>
          {s}×
        </button>
      ))}
    </div>
  );
}
