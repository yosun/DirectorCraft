import { memo, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useVirtualWindow } from './virtual';

export interface EntityRow {
  readonly id: string;
  readonly name: string;
  /** Archetype name shown as the second line, e.g. "Performer". */
  readonly kind: string;
}

/**
 * Generic, domain-free alternative to every canvas (X8, X9): the entities as a keyboard-operable list.
 * Up/Down/Home/End move focus (one tab stop), Enter selects only this entity, Space adds or removes it,
 * Ctrl+A selects all. A click selects, Shift- or Ctrl-click toggles. View state only: it never dispatches a command.
 */
/** From this many entities the list renders only the rows in view (G-RTS-67). Below it every entity is a real element, as always. */
export const ENTITY_VIRTUAL_MIN = 100;
export const ENTITY_ROW_HEIGHT = 24;

export const EntityList = memo(function EntityList(props: {
  rows: readonly EntityRow[];
  selection: readonly string[];
  flagged: readonly string[];
  open: boolean;
  onToggleOpen: () => void;
  onSelect: (ids: readonly string[]) => void;
}) {
  const { rows, selection, flagged, open } = props;
  const [active, setActive] = useState<string | null>(null);
  const refs = useRef(new Map<string, HTMLLIElement>());
  const box = useRef<HTMLUListElement>(null);
  const virtual = rows.length >= ENTITY_VIRTUAL_MIN;
  const win = useVirtualWindow(rows.length, ENTITY_ROW_HEIGHT, box, virtual && open);
  const tabStop = rows.find((r) => r.id === active)?.id ?? rows.find((r) => selection.includes(r.id))?.id ?? rows[0]?.id;
  const wantFocus = useRef<string | null>(null);
  const focus = (id: string | undefined) => {
    if (!id) return;
    setActive(id);
    const el = refs.current.get(id);
    if (el) return el.focus();
    // The row is outside the rendered window: scroll it in, then focus it once it exists.
    wantFocus.current = id;
    win.reveal(rows.findIndex((r) => r.id === id));
  };
  useEffect(() => {
    const id = wantFocus.current;
    if (id && refs.current.has(id)) {
      wantFocus.current = null;
      refs.current.get(id)!.focus();
    }
  });
  const shown = virtual ? rows.slice(win.start, win.end) : rows;
  const tabRendered = !virtual || shown.some((r) => r.id === tabStop);
  const toggle = (id: string) => props.onSelect(selection.includes(id) ? selection.filter((s) => s !== id) : [...selection, id]);
  const onKey = (e: KeyboardEvent<HTMLLIElement>, i: number) => {
    const id = rows[i]!.id;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        return focus(rows[Math.min(rows.length - 1, i + 1)]?.id);
      case 'ArrowUp':
        e.preventDefault();
        return focus(rows[Math.max(0, i - 1)]?.id);
      case 'Home':
        e.preventDefault();
        return focus(rows[0]?.id);
      case 'End':
        e.preventDefault();
        return focus(rows.at(-1)?.id);
      case 'Enter':
        e.preventDefault();
        return props.onSelect([id]);
      case ' ':
        e.preventDefault();
        return toggle(id);
      case 'a':
      case 'A':
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          props.onSelect(rows.map((r) => r.id));
        }
    }
  };
  return (
    <section className="dc-panel dc-entities" aria-label="Entities" data-testid="entities">
      <h3 className="dc-title">
        <button id="dc-entities-toggle" className="dc-btn dc-entities-toggle" data-testid="entities-toggle" aria-expanded={open} aria-controls="dc-entity-list" onClick={props.onToggleOpen}>
          Entities ({rows.length})
        </button>
      </h3>
      {open && (
        <>
          <p className="dc-dim dc-entities-help" id="dc-entities-help">Up and Down move, Enter selects, Space adds or removes.</p>
          {rows.length === 0 ? (
            <p className="dc-dim" data-testid="entities-empty">Nothing to list yet. Use Build to add something, if this domain allows it.</p>
          ) : (
            <ul
              ref={box}
              id="dc-entity-list"
              role="listbox"
              aria-label="Entities"
              aria-multiselectable="true"
              aria-describedby="dc-entities-help"
              className="dc-entity-list dc-scroll"
              data-testid="entity-list"
              data-virtual={virtual ? 'true' : undefined}
              style={virtual ? { paddingTop: win.padTop, paddingBottom: win.padBottom } : undefined}
              onScroll={virtual ? win.onScroll : undefined}
              // A long list scrolls its rows out of the page; when the one tab stop is not drawn, the list itself takes the Tab and passes it on.
              tabIndex={tabRendered ? undefined : 0}
              onFocus={(e) => {
                if (!tabRendered && e.target === e.currentTarget) focus(tabStop);
              }}
            >
              {shown.map((r, k) => {
                const i = virtual ? win.start + k : k;
                return (
                <li
                  key={r.id}
                  ref={(el) => {
                    if (el) refs.current.set(r.id, el);
                    else refs.current.delete(r.id);
                  }}
                  role="option"
                  aria-selected={selection.includes(r.id)}
                  aria-setsize={virtual ? rows.length : undefined}
                  aria-posinset={virtual ? i + 1 : undefined}
                  style={virtual ? { height: ENTITY_ROW_HEIGHT, overflow: 'hidden' } : undefined}
                  tabIndex={r.id === tabStop ? 0 : -1}
                  className="dc-entity"
                  data-entity-id={r.id}
                  data-flagged={flagged.includes(r.id) ? 'true' : undefined}
                  onFocus={() => setActive(r.id)}
                  onKeyDown={(e) => onKey(e, i)}
                  onClick={(e) => (e.shiftKey || e.ctrlKey || e.metaKey ? toggle(r.id) : props.onSelect([r.id]))}
                >
                  <span>{r.name}</span> <small className="dc-dim">{r.kind}</small>
                </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
});
