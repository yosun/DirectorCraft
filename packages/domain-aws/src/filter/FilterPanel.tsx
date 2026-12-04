/**
 * Filter bar (surface slot `side`). Chips for the active filter, an "Add filter" form (field, operator, value, NOT, AND/OR), a query
 * field with the query language, saved filters, presets, the "N ghosted by filter" chip with Show all, and pin controls.
 * Everything here is view state: nothing reaches a command or a backend.
 */
import { useId, useMemo, useState } from 'react';
import type { SurfacePanelProps } from '@directorcraft/surface';
import { facetValues, listFacets, resolveFacet, tagKeys, type FacetDef } from './facets';
import { useFilterState, usePinState, useFilterView } from './hooks';
import { PRESETS } from './presets';
import { print } from './query';
import { filterStore, pinStore } from './stores';
import { FilterStyle, ReasonButton } from './ui';
import { and, facet, isEmptyFilter, not, or, related, text, NO_FILTER, type FacetOp, type FacetValue, type Filter } from './types';

/** The top-level terms of a filter and the word that joins them. */
export function termsOf(f: Filter): { terms: readonly Filter[]; join: 'AND' | 'OR' | null } {
  if (isEmptyFilter(f)) return { terms: [], join: null };
  if (f.kind === 'and') return { terms: f.args, join: 'AND' };
  if (f.kind === 'or') return { terms: f.args, join: 'OR' };
  return { terms: [f], join: null };
}
const fromTerms = (terms: readonly Filter[], join: 'AND' | 'OR' | null): Filter => (terms.length === 0 ? NO_FILTER : terms.length === 1 ? terms[0]! : join === 'OR' ? or(...terms) : and(...terms));

const EXAMPLES: readonly { q: string; about: string }[] = [
  { q: 'env:prod region:us-west-2', about: 'production in us-west-2' },
  { q: 'health:critical OR lifecycle:degraded', about: 'critical or degraded' },
  { q: 'cost>200 not:stopped', about: 'over 200 USD a month and not stopped' },
  { q: 'type:lambda tag:Owner=ana', about: 'Lambda functions tagged Owner=ana' },
  { q: 'depends:web hops:2', about: 'what depends on "web", up to 2 steps away' },
  { q: 'util<0.1 name:web', about: 'idle resources with "web" in the name' },
];

type FieldId = string; // 'text' | 'tag' | 'related:in' | 'related:out' | 'related:both' | a facet key
const OPS: Record<'string' | 'number' | 'boolean', readonly { id: string; label: string }[]> = {
  string: [{ id: 'eq', label: 'is' }, { id: 'in', label: 'is one of (comma separated)' }, { id: 'contains', label: 'contains' }, { id: 'exists', label: 'is known' }],
  number: [{ id: 'eq', label: 'equals' }, { id: 'gt', label: 'is more than' }, { id: 'gte', label: 'is at least' }, { id: 'lt', label: 'is less than' }, { id: 'lte', label: 'is at most' }, { id: 'exists', label: 'is known' }],
  boolean: [{ id: 'eq', label: 'is' }],
};

interface Draft {
  field: FieldId;
  op: string;
  value: string;
  tagKey: string;
  hops: string;
  negate: boolean;
  join: 'AND' | 'OR';
}
const FRESH: Draft = { field: 'region', op: 'eq', value: '', tagKey: '', hops: '1', negate: false, join: 'AND' };

/** The leaf a draft stands for, or the reason it is not ready. */
export function buildLeaf(d: Draft, def: FacetDef | undefined): { leaf: Filter } | { problem: string } {
  const value = d.value.trim();
  if (d.field === 'text') return value ? { leaf: text(value) } : { problem: 'Enter the text to look for.' };
  if (d.field.startsWith('related:')) {
    const hops = Number(d.hops);
    if (!value) return { problem: 'Enter the name or id of a resource.' };
    if (!Number.isInteger(hops) || hops < 1 || hops > 10) return { problem: 'Steps is a whole number from 1 to 10.' };
    return { leaf: related(value, d.field.slice('related:'.length) as 'in' | 'out' | 'both', hops) };
  }
  const isTag = d.field === 'tag';
  if (isTag && !d.tagKey.trim()) return { problem: 'Enter the tag key, for example Owner.' };
  const name = isTag ? `tag:${d.tagKey.trim()}` : def?.key;
  if (!name) return { problem: 'Pick what to filter by.' };
  const type = isTag ? 'string' : (def?.type ?? 'string');
  const op = d.op as FacetOp;
  if (op === 'exists') return { leaf: facet(name, 'exists') };
  if (!value) return { problem: 'Enter a value.' };
  const typed = (v: string): FacetValue | null => {
    if (type === 'number') return v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null;
    if (type === 'boolean') return v === 'true' ? true : v === 'false' ? false : null;
    return v;
  };
  if (op === 'in') {
    const parts = value.split(',').map((x) => x.trim()).filter(Boolean).map(typed);
    if (parts.length === 0 || parts.some((p) => p === null)) return { problem: 'Enter one or more values separated by commas.' };
    return { leaf: parts.length === 1 ? facet(name, 'eq', parts[0]!) : facet(name, 'in', parts as FacetValue[]) };
  }
  const v = typed(value);
  if (v === null) return { problem: type === 'number' ? 'Enter a number.' : 'Enter true or false.' };
  return { leaf: facet(name, op, v) };
}

const OPEN_KEY = 'dc:aws:filters-open';
/** The filter bar is collapsed by default (view state): its summary chip says what is active, and the map keeps its height. */
const readOpen = (): boolean => {
  try {
    return localStorage.getItem(OPEN_KEY) === '1';
  } catch {
    return false;
  }
};
const saveOpen = (on: boolean) => {
  try {
    localStorage.setItem(OPEN_KEY, on ? '1' : '0');
  } catch {
    /* view state only */
  }
};

export function FilterPanel({ api }: SurfacePanelProps) {
  const uid = useId();
  const state = useFilterState();
  const pins = usePinState();
  const fv = useFilterView(api.view, api.selection);
  const worldState = api.view.state;
  const entities = useMemo(() => api.view.entities(), [worldState]);
  const [open, setOpen] = useState(readOpen);
  const toggle = () => {
    setOpen((o) => {
      saveOpen(!o);
      return !o;
    });
  };
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<Draft>(FRESH);
  const [saveName, setSaveName] = useState('');
  const set = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));

  const facets = listFacets();
  const def = draft.field === 'tag' || draft.field === 'text' || draft.field.startsWith('related:') ? undefined : resolveFacet(draft.field);
  const kind: 'string' | 'number' | 'boolean' = draft.field === 'tag' ? 'string' : (def?.type ?? 'string');
  const showsOps = !(draft.field === 'text' || draft.field.startsWith('related:'));
  const suggestions = useMemo(() => (def ? facetValues(def, entities) : []), [def, entities, draft.field]);
  const tagOptions = useMemo(() => tagKeys(entities), [entities]);
  const built = buildLeaf(draft, def);
  const problem = 'problem' in built ? built.problem : null;

  const { terms, join } = termsOf(state.filter);
  const selection = api.selection;
  const allPinned = selection.length > 0 && selection.every((i) => pins.set.has(i));
  const names = (id: string) => api.view.entity(id)?.label ?? id;
  const pinnedHere = pins.ids.filter((i) => api.view.entity(i));
  const saveReason = isEmptyFilter(state.filter) ? 'Set a filter first, then save it.' : null;
  const totalEntities = entities.length;

  const add = () => {
    if ('problem' in built) return;
    const term = draft.negate ? not(built.leaf) : built.leaf;
    const cur = termsOf(state.filter);
    // Same joiner as the filter now: extend its list. Otherwise the whole current filter becomes one side of the new AND/OR.
    const next = cur.terms.length === 0 ? [term] : cur.join === draft.join ? [...cur.terms, term] : [state.filter, term];
    filterStore.setFilter(fromTerms(next, draft.join));
    setDraft((d) => ({ ...FRESH, field: d.field, join: d.join }));
  };

  return (
    <section className="awf-bar" data-testid="aws-filter-bar" aria-label="Filters" data-active={fv.active ? 'yes' : 'no'}>
      <FilterStyle />
      <div className="awf-row" data-testid="aws-filter-head">
        <h4>
          <button type="button" className="dc-btn awf-toggle" data-testid="aws-filter-toggle" aria-expanded={open} aria-controls={`${uid}-body`} onClick={toggle}>
            <span aria-hidden="true">{open ? '▾' : '▸'}</span> Filters
          </button>
        </h4>
        <span className="awf-summary" data-testid="aws-filter-summary" title={fv.active ? print(state.filter) : 'No filter is set: every resource is shown'}>
          {fv.active ? `Filter: ${print(state.filter)}` : 'No filter'}
        </span>
        {fv.active && (
          <>
            <span className="awf-ghost" role="status" data-testid="aws-ghost-chip">
              {fv.ghosted} ghosted by filter
            </span>
            <button type="button" className="dc-btn" data-testid="aws-show-all" onClick={() => filterStore.clear()}>
              Show all
            </button>
          </>
        )}
      </div>

      {open && (
      <div id={`${uid}-body`} data-testid="aws-filter-body">
      {state.notice && (
        <div className="awf-error" role="status">
          {state.notice}{' '}
          <button type="button" className="dc-btn" onClick={() => filterStore.dismissNotice()}>
            Dismiss
          </button>
        </div>
      )}
      {pins.notice && (
        <div className="awf-error" role="status">
          {pins.notice}
        </div>
      )}

      <div>
        <label htmlFor={`${uid}-q`} className="awf-hint">
          Query
        </label>
        <input
          id={`${uid}-q`}
          type="text"
          className="awf-query"
          data-testid="aws-filter-query"
          placeholder="env:prod region:us-west-2 health:critical"
          autoComplete="off"
          spellCheck={false}
          value={state.text}
          aria-invalid={state.error ? true : undefined}
          aria-describedby={state.error ? `${uid}-err` : `${uid}-help`}
          onChange={(e) => filterStore.setQuery(e.target.value)}
        />
        {state.error ? (
          <div id={`${uid}-err`} className="awf-error" role="alert" data-testid="aws-filter-error">
            {state.error.message} (at character {state.error.at + 1}). The map keeps the last filter that worked.
          </div>
        ) : (
          <span id={`${uid}-help`} className="awf-hint">
            Words are ANDed; use OR, NOT and ( ). Quote values with spaces.
          </span>
        )}
        <details>
          <summary>Query examples</summary>
          <ul className="awf-list">
            {EXAMPLES.map((x) => (
              <li key={x.q}>
                <button type="button" className="dc-btn" onClick={() => filterStore.setQuery(x.q)} title={x.about}>
                  {x.q}
                </button>
              </li>
            ))}
          </ul>
          <p className="awf-hint">Filters: env, app, region, account, type, service, family, health, lifecycle, cost, util, exposure, findings, operation, agent, scope, name, id, arn, tag:Key=value. Also has:findings, depends:name hops:2 (what depends on name), uses:name (what name depends on), near:name.</p>
        </details>
      </div>

      {terms.length > 0 && (
        <div className="awf-row" role="group" aria-label="Active filters" data-testid="aws-filter-chips">
          {terms.map((t, i) => (
            <span key={`${i}:${print(t)}`} className="awf-row">
              {i > 0 && join && (
                <span className="awf-join" aria-hidden="true">
                  {join}
                </span>
              )}
              <span className="awf-chip" data-testid="aws-filter-chip">
                <span title={print(t)}>{print(t)}</span>
                <button type="button" aria-label={`Remove filter ${print(t)}`} onClick={() => filterStore.setFilter(fromTerms(terms.filter((_, k) => k !== i), join))}>
                  ×
                </button>
              </span>
            </span>
          ))}
        </div>
      )}

      {fv.active && fv.matched === 0 && (
        <div className="awf-empty" data-testid="aws-filter-empty">
          No resource matches this filter. Remove a chip, edit the query, or press Show all.{' '}
          <button type="button" className="dc-btn" onClick={() => filterStore.clear()}>
            Show all
          </button>
        </div>
      )}
      {totalEntities === 0 && (
        <div className="awf-empty" data-testid="aws-filter-nothing">
          There are no resources in the world yet. Discover an account or create a resource, then use filters to find things.
        </div>
      )}

      <div>
        <button type="button" className="dc-btn" data-testid="aws-add-filter" aria-expanded={adding} aria-controls={`${uid}-add`} onClick={() => setAdding((a) => !a)}>
          Add filter
        </button>
        {adding && (
          <form
            id={`${uid}-add`}
            className="awf-form"
            data-testid="aws-add-filter-form"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setAdding(false);
              }
            }}
          >
            <label htmlFor={`${uid}-f`}>Filter by</label>
            <select
              id={`${uid}-f`}
              value={draft.field}
              onChange={(e) => {
                const field = e.target.value;
                const d = field === 'tag' || field === 'text' || field.startsWith('related:') ? undefined : resolveFacet(field);
                set({ field, value: '', op: d?.type === 'number' ? 'eq' : d?.defaultOp === 'contains' ? 'contains' : 'eq' });
              }}
            >
              <option value="text">Any text (name, id, ARN, tag value)</option>
              {facets.map((f) => (
                <option key={f.key} value={f.key}>
                  {f.label}
                </option>
              ))}
              <option value="tag">Tag</option>
              <option value="related:in">Depends on (resources that depend on…)</option>
              <option value="related:out">Uses (what … depends on)</option>
              <option value="related:both">Near (either direction)</option>
            </select>
            {draft.field === 'tag' && (
              <>
                <label htmlFor={`${uid}-k`}>Tag key</label>
                <input id={`${uid}-k`} type="text" list={`${uid}-tags`} value={draft.tagKey} onChange={(e) => set({ tagKey: e.target.value })} />
                <datalist id={`${uid}-tags`}>
                  {tagOptions.map((k) => (
                    <option key={k} value={k} />
                  ))}
                </datalist>
              </>
            )}
            {showsOps && (
              <>
                <label htmlFor={`${uid}-o`}>Operator</label>
                <select id={`${uid}-o`} value={draft.op} onChange={(e) => set({ op: e.target.value })}>
                  {OPS[kind].map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </>
            )}
            {(!showsOps || draft.op !== 'exists') && (
              <>
                <label htmlFor={`${uid}-v`}>{draft.field.startsWith('related:') ? 'Resource' : 'Value'}</label>
                {kind === 'boolean' && showsOps ? (
                  <select id={`${uid}-v`} value={draft.value} onChange={(e) => set({ value: e.target.value })}>
                    <option value="">Choose…</option>
                    <option value="true">true</option>
                    <option value="false">false</option>
                  </select>
                ) : (
                  <>
                    <input id={`${uid}-v`} type="text" list={`${uid}-vals`} autoComplete="off" value={draft.value} onChange={(e) => set({ value: e.target.value })} data-testid="aws-add-filter-value" />
                    <datalist id={`${uid}-vals`}>
                      {(draft.field.startsWith('related:') ? entities.slice(0, 200).map((e) => e.label ?? e.id) : suggestions).map((v) => (
                        <option key={v} value={v} />
                      ))}
                    </datalist>
                  </>
                )}
              </>
            )}
            {draft.field.startsWith('related:') && (
              <>
                <label htmlFor={`${uid}-h`}>Steps</label>
                <input id={`${uid}-h`} type="text" inputMode="numeric" value={draft.hops} onChange={(e) => set({ hops: e.target.value })} />
              </>
            )}
            <label htmlFor={`${uid}-n`}>Exclude</label>
            <span>
              <input id={`${uid}-n`} type="checkbox" checked={draft.negate} onChange={(e) => set({ negate: e.target.checked })} /> <span className="awf-hint">NOT: show what does not match</span>
            </span>
            {terms.length > 0 && (
              <>
                <label htmlFor={`${uid}-j`}>Combine with</label>
                <select id={`${uid}-j`} value={draft.join} onChange={(e) => set({ join: e.target.value as 'AND' | 'OR' })}>
                  <option value="AND">AND (must also match)</option>
                  <option value="OR">OR (either one)</option>
                </select>
              </>
            )}
            <span />
            <span>
              <ReasonButton label="Add" testId="aws-add-filter-submit" reason={problem} onClick={add} />{' '}
              <button type="button" className="dc-btn" onClick={() => setAdding(false)}>
                Close
              </button>
              {problem && (
                <span className="awf-hint" data-testid="aws-add-filter-problem">
                  {' '}
                  {problem}
                </span>
              )}
            </span>
          </form>
        )}
      </div>

      <div>
        <h5>Saved filters</h5>
        <div className="awf-row">
          <label htmlFor={`${uid}-s`} className="awf-sr">
            Name for the saved filter
          </label>
          <input id={`${uid}-s`} type="text" placeholder="Name (optional)" value={saveName} onChange={(e) => setSaveName(e.target.value)} />
          <ReasonButton
            label="Save current"
            testId="aws-save-filter"
            reason={saveReason}
            onClick={() => {
              if (filterStore.save(saveName)) setSaveName('');
            }}
          />
        </div>
        {saveReason && <span className="awf-hint">{saveReason}</span>}
        {state.saved.length === 0 ? (
          !saveReason && <span className="awf-hint">Saved filters appear here.</span>
        ) : (
          <ul className="awf-list" data-testid="aws-saved-filters">
            {state.saved.map((s) => (
              <li key={s.id}>
                <button type="button" className="dc-btn" title={print(s.filter)} onClick={() => filterStore.apply(s.id)}>
                  {s.name}
                </button>
                <button type="button" className="dc-btn" aria-label={`Delete saved filter ${s.name}`} onClick={() => filterStore.remove(s.id)}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h5>Presets</h5>
        <ul className="awf-list" data-testid="aws-presets">
          {PRESETS.map((p) => (
            <li key={p.id}>
              <button type="button" className="dc-btn" aria-pressed={print(state.filter) === print(p.filter)} title={`${p.about} Query: ${p.query}`} onClick={() => filterStore.setFilter(p.filter)}>
                {p.name}
              </button>
            </li>
          ))}
        </ul>
      </div>

      <div>
        <h5>Pins</h5>
        <div className="awf-row">
          <ReasonButton
            label={selection.length === 0 ? 'Pin selected (P)' : `${allPinned ? 'Unpin' : 'Pin'} ${selection.length} selected (P)`}
            testId="aws-pin"
            pressed={selection.length > 0 ? allPinned : undefined}
            reason={selection.length === 0 ? 'Select a resource first. A pinned resource is never ghosted by a filter.' : null}
            onClick={() => pinStore.toggle(selection)}
          />
          <ReasonButton label="Clear pins" testId="aws-clear-pins" reason={pinnedHere.length === 0 ? 'Nothing is pinned.' : null} onClick={() => pinStore.clear()} />
        </div>
        {selection.length === 0 && <span className="awf-hint">Select a resource first. A pinned resource is never ghosted by a filter.</span>}
        {pinnedHere.length > 0 && (
          <ul className="awf-list" data-testid="aws-pinned">
            {pinnedHere.map((id) => (
              <li key={id}>
                <button type="button" className="dc-btn" title="Select this resource" onClick={() => api.select([id])}>
                  {names(id)}
                </button>
                <button type="button" className="dc-btn" aria-label={`Unpin ${names(id)}`} onClick={() => pinStore.unpin([id])}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      </div>
      )}
    </section>
  );
}
