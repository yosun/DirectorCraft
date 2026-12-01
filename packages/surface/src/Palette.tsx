import { useEffect, useMemo, useRef, useState } from 'react';
import { rememberFocus, restoreFocus, type FocusMemory } from './focusBack';
import type { Core, EntityArchetypeRegistration } from '@directorcraft/core';
import { initialValues, paramFields, parseParams } from './params';
import { ParamFields } from './ParamFields';
import type { SurfaceViewState } from './viewState';
import type { SurfaceCommand } from './contract';
import type { DispatchResult } from '@directorcraft/core';

type RawParams = Record<string, unknown>;

/**
 * Searchable build palette (INV-016). Lists archetypes that have a creation capability, collects their params,
 * then enters the domain's placement interaction (view state `placing`) or, without a placement contract, creates directly.
 */
export function Palette(props: {
  core: Core;
  domain: string;
  viewState: SurfaceViewState;
  placing: { archetypeId: string; params: unknown } | null;
  dispatchCreate: (cmd: SurfaceCommand) => DispatchResult;
  /** Plain-words reason an archetype cannot be built right now (its prerequisites, with the current selection as the builder), or null. */
  reasonOf?: (archetypeId: string) => string | null;
  onClose: () => void;
  /** Where focus goes when the palette closes by Esc, Close or Create and nothing outside it had focus when it opened: the map. */
  returnFocus?: () => void;
}) {
  const { core, domain, viewState, placing } = props;
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<string | null>(placing?.archetypeId ?? null);
  const [raw, setRaw] = useState<RawParams>({});
  const [nonce, setNonce] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // What had focus when the palette opened (G-RTS-177): the palette's own controls unmount when it closes, which would leave focus on <body>.
  const memory = useRef<FocusMemory | null>(null);
  useEffect(() => {
    memory.current = rememberFocus(rootRef.current);
    searchRef.current?.focus();
  }, []);
  const close = () => {
    if (memory.current) restoreFocus(memory.current, props.returnFocus);
    props.onClose();
  };
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [tried, setTried] = useState(false);
  const results = useMemo(() => core.registry.searchArchetypes(query, domain), [core, query, domain]);
  const arch: EntityArchetypeRegistration | undefined = chosen ? core.registry.archetype(domain, chosen) : undefined;
  const fields = useMemo(() => paramFields(arch?.paramsSchema), [arch]);
  const parsed = useMemo(() => (arch ? parseParams(arch.paramsSchema, raw) : null), [arch, raw]);

  // Enter / refresh the placement interaction whenever the params are valid.
  const parsedKey = parsed && parsed.ok ? JSON.stringify(parsed.value) : null;
  useEffect(() => {
    if (arch?.placement && parsed?.ok) viewState.set({ placing: { archetypeId: arch.id, params: parsed.value }, armed: null });
    else if (viewState.get().placing) viewState.set({ placing: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arch?.id, parsedKey, nonce]);
  useEffect(() => () => void (viewState.get().placing && viewState.set({ placing: null })), [viewState]);

  const choose = (id: string) => {
    setChosen(id);
    setRaw(initialValues(paramFields(core.registry.archetype(domain, id)?.paramsSchema)));
    setTouched(new Set());
    setTried(false);
    setNonce((n) => n + 1);
  };
  const cancel = () => {
    setChosen(null);
    setRaw({});
    viewState.set({ placing: null });
  };
  // Plain-words errors only for fields the user touched (or after pressing Create), so a fresh form starts clean.
  const shown: Record<string, string> = {};
  if (parsed && !parsed.ok) for (const [k, m] of Object.entries(parsed.fieldErrors)) if (tried || touched.has(k)) shown[k] = m;
  const needsInput = !!parsed && !parsed.ok && Object.keys(shown).length === 0;

  return (
    <div
      className="dc-panel dc-palette"
      ref={rootRef}
      data-testid="palette"
      data-chosen={chosen ?? ''}
      role="dialog"
      aria-label="Build palette"
      // The palette sits inside the viewport box: keep its pointer events away from the viewport gesture machine (and pointer capture).
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          cancel();
          close();
        }
      }}
    >
      <div className="dc-widget-head">
        <h3 className="dc-title">Build palette</h3>
        <button className="dc-btn" data-testid="palette-close" onClick={() => { cancel(); close(); }}>Close</button>
      </div>
      <input
        data-testid="palette-search"
        aria-label="Search archetypes"
        ref={searchRef}
        placeholder="Search (e.g. s3)"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <ul className="dc-palette-list" aria-label="Things you can build">
        {results.map(({ archetype }) => {
          const why = props.reasonOf?.(archetype.id) ?? null;
          return (
            <li key={archetype.id}>
              <button
                className="dc-btn"
                data-testid={`palette-item-${archetype.id}`}
                aria-pressed={chosen === archetype.id}
                aria-disabled={why ? true : undefined}
                aria-describedby={why ? `dc-palette-why-${archetype.id}` : undefined}
                onClick={() => !why && choose(archetype.id)}
                style={{ display: 'block', width: '100%', marginBottom: 3, textAlign: 'left' }}
              >
                {archetype.name}
                {why && <small id={`dc-palette-why-${archetype.id}`} data-testid={`palette-why-${archetype.id}`} className="dc-palette-why"> Not available: {why}</small>}
              </button>
            </li>
          );
        })}
        {results.length === 0 && <li data-testid="palette-empty">{query.trim() ? `Nothing matches “${query.trim()}”. Clear the search to see everything you can build.` : 'This domain has nothing to build yet.'}</li>}
      </ul>
      {arch && (
        <div data-testid="palette-config">
          <h4 className="dc-title">{arch.name}</h4>
          <ParamFields
            fields={fields}
            values={raw}
            testPrefix="param"
            errorTestId="param-error"
            errors={shown}
            onChange={(next) => {
              setTouched(new Set([...touched, ...Object.keys(next).filter((k) => next[k] !== raw[k])]));
              setRaw(next);
            }}
          />
          {needsInput && <div className="dc-dim" data-testid="palette-needs-input">Fill in the form above to place it.</div>}
          {parsed?.ok && arch.placement && (
            <div data-testid="palette-hint" data-kind={arch.placement.kind}>Placement active: move over the map, click to place. Esc cancels.</div>
          )}
          {parsed?.ok && !arch.placement && arch.createCapability && (
            <button className="dc-btn" data-testid="palette-create" onClick={() => {
              const res = props.dispatchCreate({ capability: arch.createCapability!, entityIds: [], args: parsed.value });
              if (res.ok) {
                cancel();
                close();
              }
            }}>
              Create {arch.name}
            </button>
          )}
          <button className="dc-btn" data-testid="palette-cancel" onClick={cancel}>Cancel placement</button>
        </div>
      )}
    </div>
  );
}
