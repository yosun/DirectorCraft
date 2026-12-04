/**
 * Search box (surface slot `toolbar`). Typing lists matching resources; arrow keys move, Enter flies the map to the resource and selects it,
 * Shift+Enter adds it to the selection, Esc clears. It never navigates away and never changes the filter unless the user presses
 * "Filter to these results". `/` focuses the box from anywhere on the map; `P` pins or unpins the selection.
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { SurfacePanelProps } from '@directorcraft/surface';
import { flyToEntity } from './cameraBridge';
import { worldProps } from './facets';
import { searchEntities } from './text';
import { filterStore, pinStore } from './stores';
import { text as textFilter } from './types';
import { FilterStyle, ReasonButton, ResourceIcon, typeLabel } from './ui';

export const SEARCH_LIMIT = 12;

/** Keystrokes that belong to a text field or a dialog: the map hotkeys leave them alone. */
function ownsKeys(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  if (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return true;
  const role = el.getAttribute?.('role');
  if (role === 'textbox' || role === 'combobox' || role === 'searchbox' || role === 'listbox' || role === 'option') return true;
  return !!el.closest?.('[role="dialog"],[role="alertdialog"],[aria-modal="true"]');
}

export function SearchPanel({ api }: SurfacePanelProps) {
  const uid = useId();
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [note, setNote] = useState('');
  const latest = useRef(api);
  latest.current = api;

  const worldState = api.view.state;
  // The world changes with `state`; core.view() itself is a new object on every call.
  const entities = useMemo(() => api.view.entities(), [worldState]);
  const hits = useMemo(() => (q.trim() ? searchEntities(entities, q, SEARCH_LIMIT) : []), [entities, q]);
  const byId = useMemo(() => new Map(entities.map((e) => [e.id, e] as const)), [entities]);
  const showList = open && q.trim() !== '' && hits.length > 0;
  const current = hits[Math.min(active, hits.length - 1)];

  // Pins of resources that have left the world are dropped (the store waits for ones it has not seen yet).
  useEffect(() => pinStore.prune(new Set(entities.map((e) => e.id))), [entities]);

  // `/` and `P` from the map. A key the surface already used is left alone.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || ownsKeys(e.target)) return;
      if (e.key === '/') {
        e.preventDefault();
        input.current?.focus();
        input.current?.select();
      } else if ((e.key === 'p' || e.key === 'P') && !e.shiftKey) {
        const sel = latest.current.selection;
        if (sel.length === 0) return;
        e.preventDefault();
        pinStore.toggle(sel);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const pick = (id: string, add: boolean) => {
    const a = latest.current;
    const flew = flyToEntity(a.view, id);
    a.select(add ? [...new Set([...a.selection, id])] : [id]);
    const name = byId.get(id)?.label ?? id;
    setNote(flew ? `${add ? 'Added' : 'Selected'} ${name}.` : `${add ? 'Added' : 'Selected'} ${name}. Map is not showing, so the view did not move.`);
    setOpen(false);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    switch (e.key) {
      case 'ArrowDown':
        if (hits.length === 0) return;
        e.preventDefault();
        if (!showList) return void (setOpen(true), setActive(0));
        return setActive((i) => (i + 1) % hits.length);
      case 'ArrowUp':
        if (hits.length === 0) return;
        e.preventDefault();
        if (!showList) return void (setOpen(true), setActive(hits.length - 1));
        return setActive((i) => (i - 1 + hits.length) % hits.length);
      case 'Enter':
        if (!current) return;
        e.preventDefault();
        return pick(current.id, e.shiftKey);
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        if (q !== '' || open) {
          setQ('');
          setOpen(false);
          setNote('');
        } else input.current?.blur();
        return;
      default:
    }
  };

  const status =
    note ||
    (q.trim() === '' ? '' : hits.length === 0 ? `No resources match "${q.trim()}".` : `${hits.length >= SEARCH_LIMIT ? `First ${hits.length}` : hits.length} ${hits.length === 1 ? 'result' : 'results'}. Up and Down to choose, Enter to go there, Shift+Enter to add to the selection.`);
  const filterReason = q.trim() === '' ? 'Type something to search for first.' : hits.length === 0 ? 'Nothing matches, so there is nothing to filter to.' : null;

  return (
    <div className="awf-search" data-testid="aws-search" role="search">
      <FilterStyle />
      <input
        ref={input}
        role="combobox"
        type="text"
        data-testid="aws-search-input"
        aria-label="Search resources by name, id, ARN or tag"
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={`${uid}-list`}
        aria-activedescendant={showList && current ? `${uid}-opt-${current.id}` : undefined}
        aria-describedby={`${uid}-status`}
        placeholder="Search resources  ( / )"
        autoComplete="off"
        spellCheck={false}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setActive(0);
          setNote('');
        }}
        onFocus={() => q.trim() && setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      <span id={`${uid}-status`} className="awf-sr" role="status" aria-live="polite" data-testid="aws-search-status">
        {status}
      </span>
      {open && q.trim() !== '' && (
        <div className="awf-pop" data-testid="aws-search-pop">
          <div className="awf-status" aria-hidden="true">
            {status}
          </div>
          <ReasonButton
            label="Filter to these results"
            testId="aws-search-to-filter"
            reason={filterReason}
            onClick={() => {
              filterStore.setFilter(textFilter(q.trim()));
              setNote(`Filter set to "${q.trim()}". Open Filters to change or clear it.`);
              setOpen(false);
            }}
          />
          <ul id={`${uid}-list`} role="listbox" aria-label="Search results" className="awf-results" data-testid="aws-search-results">
            {showList &&
              hits.map((h, i) => {
                const e = byId.get(h.id);
                if (!e) return null;
                const p = worldProps(e);
                const bits = [p?.['region'], p?.['environment'], p?.['lifecycle']].filter((x): x is string => typeof x === 'string' && x !== '');
                const health = typeof p?.['health'] === 'string' ? p['health'] : null;
                return (
                  <li
                    key={h.id}
                    id={`${uid}-opt-${h.id}`}
                    role="option"
                    aria-selected={i === Math.min(active, hits.length - 1)}
                    className="awf-result"
                    data-testid="aws-search-result"
                    data-entity={h.id}
                    onMouseDown={(ev) => ev.preventDefault()}
                    onMouseMove={() => setActive(i)}
                    onClick={(ev) => pick(h.id, ev.shiftKey)}
                  >
                    <ResourceIcon entity={e} />
                    <b>{e.label ?? e.id}</b>
                    <span className="awf-meta">
                      <span>{typeLabel(e)}</span>
                      {bits.map((b) => (
                        <span key={b}>{b}</span>
                      ))}
                      {health && health !== 'unknown' && (
                        <span className="awf-health" data-health={health}>
                          {health}
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
          </ul>
        </div>
      )}
    </div>
  );
}
