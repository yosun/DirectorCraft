import { memo, useEffect, useMemo, useRef } from 'react';
import type { Core, StateView } from '@directorcraft/core';
import { isFinishedRow, queueLabelOf, type QueueRow } from './logic';
import { useVirtualWindow } from './virtual';

/** Capability whose consecutive queue rows fold under the capacity row before them. shortcut: one fixed id, give capabilities a `fold` flag when a second domain needs it. */
export const FOLDED_CAPABILITY = 'advance-simulator';
function foldRows(rows: readonly QueueRow[]): QueueRow[][] {
  const out: QueueRow[][] = [];
  for (const r of rows) {
    const last = out.at(-1);
    if (r.capability === FOLDED_CAPABILITY && last?.[0]?.capability === FOLDED_CAPABILITY) last.push(r);
    else out.push([r]);
  }
  return out;
}

/** From this many rows the Queue renders only the rows in view (G-RTS-67). Below it every row is a real element, as always. */
export const QUEUE_VIRTUAL_MIN = 200;
/** Row height while virtualised: long enough for a title, state and the Undo button on one or two lines. */
export const QUEUE_ROW_HEIGHT = 56;

/** Row text: a domain 'surface-queue-label' sentence, else the capability label with the names of its entities. */
function describeRow(core: Core, domain: string, view: StateView, r: QueueRow): { title: string; detail: string } {
  const payload = core.getState().ledger.commands[r.commandId]?.payload;
  const spec = queueLabelOf(core, domain, r.capability);
  let custom: string | undefined;
  try {
    custom = payload && spec ? spec.describe({ entityIds: payload.entityIds, target: payload.target, args: payload.args, view }) : undefined;
  } catch {
    custom = undefined;
  }
  if (custom) return { title: custom, detail: '' };
  return { title: r.label, detail: r.entityIds.map((id) => view.entity(id)?.label ?? id).join(', ') };
}

function QueueItem({ row, core, text, onUndo }: { row: QueueRow; core: Core; text: { title: string; detail: string }; onUndo: (id: string) => void }) {
  const jobs = row.jobIds.map((id) => core.getState().jobs[id]).filter((j): j is NonNullable<typeof j> => !!j);
  return (
    <div className="dc-row" data-testid="queue-row" data-command-id={row.commandId} data-capability={row.capability} data-state={row.state} data-source={row.source} data-undone={String(row.undone)} title={row.entityIds.length ? `${row.commandId}: ${row.entityIds.join(', ')}` : row.commandId}>
      <span>
        <strong>{text.title}</strong> {text.detail && <small>{text.detail}</small>}
      </span>
      <span className="dc-chip" data-state={row.state}>{row.undone ? 'undone' : row.state}</span>
      <small>{row.source}{row.reason ? ` · ${row.reason}` : ''}</small>
      {row.undoable ? (
        <button className="dc-btn" data-testid="undo" onClick={() => onUndo(row.commandId)}>Undo</button>
      ) : (
        <span />
      )}
      {jobs.map((j) => (
        <small key={j.jobId} data-testid="job-row" data-job-id={j.jobId} data-state={j.state} data-source={j.source} style={{ gridColumn: '1 / -1' }}>
          work sent ({j.operation.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase()}): {j.state} · {j.source}
        </small>
      ))}
    </div>
  );
}

export interface QueuePanelProps {
  readonly core: Core;
  readonly domain: string;
  readonly view: StateView;
  /** Every row (also the hidden ones). */
  readonly rows: readonly QueueRow[];
  readonly hidden: readonly string[];
  readonly collapsed: boolean;
  readonly onUndo: (commandId: string) => void;
  readonly onHide: (ids: readonly string[]) => void;
  readonly onShowAll: () => void;
  readonly onToggleCollapse: () => void;
}

/** The Queue. A memo component: it re-renders when the journal, the hidden rows or the collapse flag change, not on a hover, a drag or a keystroke. */
export const QueuePanel = memo(function QueuePanel(p: QueuePanelProps) {
  const { core, rows, hidden, collapsed } = p;
  const box = useRef<HTMLElement>(null);
  const visible = useMemo(() => rows.filter((r) => !hidden.includes(r.commandId)), [rows, hidden]);
  const hiddenCount = rows.length - visible.length;
  const virtual = visible.length >= QUEUE_VIRTUAL_MIN;
  const win = useVirtualWindow(visible.length, QUEUE_ROW_HEIGHT, box, virtual && !collapsed);
  // Newest rows are at the bottom of a bounded list: keep them in view.
  useEffect(() => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [visible.length]);
  const groups = useMemo(() => (virtual ? visible.slice(win.start, win.end).map((r) => [r]) : foldRows(visible)), [virtual, visible, win.start, win.end]);
  return (
    <section className="dc-panel dc-queue dc-scroll" data-testid="queue" data-count={rows.length} data-visible={visible.length} data-collapsed={String(collapsed)} data-virtual={virtual ? 'true' : undefined} ref={box} onScroll={virtual ? win.onScroll : undefined}>
      <div className="dc-queue-head">
        <h3 className="dc-title">Queue <small data-testid="queue-count">({visible.length}{hiddenCount ? `, ${hiddenCount} hidden` : ''})</small></h3>
        <span className="dc-queue-actions">
          <button
            className="dc-btn"
            data-testid="queue-clear"
            disabled={!rows.some((r) => !hidden.includes(r.commandId) && isFinishedRow(r, core))}
            title="Hide finished rows from this list. The journal is not changed."
            onClick={() => p.onHide(rows.filter((r) => isFinishedRow(r, core)).map((r) => r.commandId))}
          >
            Clear finished
          </button>
          {hiddenCount > 0 && (
            <button className="dc-btn" data-testid="queue-show-all" onClick={p.onShowAll}>Show all</button>
          )}
          <button className="dc-btn" data-testid="queue-collapse" aria-expanded={!collapsed} onClick={p.onToggleCollapse}>
            {collapsed ? 'Expand' : 'Collapse'}
          </button>
        </span>
      </div>
      {!collapsed && visible.length === 0 && (
        <div className="dc-dim" data-testid="queue-empty">
          {rows.length ? 'All finished rows are hidden. Use Show all to see them again.' : 'Nothing has run yet. Select a unit, then pick a command or right-click the map: each command appears here with its result.'}
        </div>
      )}
      {!collapsed && (
        <div className="dc-queue-rows" style={virtual ? { paddingTop: win.padTop, paddingBottom: win.padBottom } : undefined}>
          {groups.map((g) =>
            virtual || (g.length === 1 && g[0]!.capability !== FOLDED_CAPABILITY) ? (
              <div key={g[0]!.commandId} className={virtual ? 'dc-queue-fixed' : undefined} style={virtual ? { height: QUEUE_ROW_HEIGHT } : undefined}>
                <QueueItem row={g[0]!} core={core} text={describeRow(core, p.domain, p.view, g[0]!)} onUndo={p.onUndo} />
              </div>
            ) : (
              <details key={g[0]!.commandId} className="dc-steps" data-testid="queue-steps" data-count={g.length}>
                <summary>{g.length} simulator step{g.length === 1 ? '' : 's'}</summary>
                {g.map((r) => (
                  <QueueItem key={r.commandId} row={r} core={core} text={describeRow(core, p.domain, p.view, r)} onUndo={p.onUndo} />
                ))}
              </details>
            ),
          )}
        </div>
      )}
    </section>
  );
});
