import { createElement, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactElement } from 'react';
import type { SurfaceApi, SurfaceOverlayProps, SurfacePanelProps } from '@directorcraft/surface';
import type { Ruleset } from './ruleset';
import { ConnectedGameControls, ConnectedGameOver, ConnectedProductionPanel, ConnectedResearchPanel, ConnectedResourceBar, ConnectedSelectionPanel, alertFromEvent } from './panels';
import type { RtsRuntime, RuntimeStatus } from './runtime';
import { rejectedEventText, reasonWords } from './reasons-ui';
import { AI_PERSONALITIES } from './ai';
import { MAP_SIZES, MAX_AIS } from './skirmish';
import { downloadText, parseSave, saveFileName, saveSizeProblem, type SaveFile } from './save';
import { rulesetHash } from './sim';

/**
 * The panels, overlays and bridges the registration mounts in the surface's slots. Everything here reads the game through the
 * runtime's `EngineView` and sends every change through `api.dispatch` (the one dispatcher); nothing here touches the engine.
 */

export interface RtsUiHooks {
  /** Start over: the host runs its Reset (export the journal first, then a new session). Absent: the menu explains where Reset is. */
  onNewSkirmish?: () => void;
  /** A save file was chosen: the host puts it in a fresh store and remounts. Absent: Load is hidden and the menu says so. */
  onLoadSave?: (save: SaveFile) => void;
  /**
   * "Try again" in the Game panel calls this first, then `runtime.retry()`. A store that blocks itself after a failed write (the
   * host's IndexedDB journal) must be unblocked before the runtime can commit again. A rejection is shown by the runtime's own
   * message after `retry()` fails, so it is not thrown further. Absent: only `runtime.retry()` runs.
   */
  onRetryStorage?: () => Promise<void>;
}

export interface PanelDeps {
  readonly rt: RtsRuntime;
  readonly ruleset: Ruleset;
  readonly hooks: RtsUiHooks;
}

const send = (api: SurfaceApi, capability: string, entityIds: readonly string[], args: unknown = {}, origin: 'command-card' | 'typed' = 'command-card') =>
  api.dispatch({ capability, entityIds: [...entityIds], args }, { origin, quiet: false });

const useStatus = (rt: RtsRuntime): RuntimeStatus => useSyncExternalStore(rt.subscribeStatus.bind(rt), () => rt.status());

// ---------------------------------------------------------------------------------------------------------------------- bridges

/** Alerts from engine events to the surface feed. Renders nothing. */
function AlertBridge({ rt, api }: { rt: RtsRuntime; api: SurfaceApi }): null {
  const ref = useRef(api);
  ref.current = api;
  useEffect(
    () =>
      rt.view.subscribeEvents((ev) => {
        const local = rt.view.localPlayer();
        if (ev.type === 'rejected') {
          if (ev.player === local) ref.current.notify({ text: rejectedEventText(ev), kind: 'warn', key: `rej:${ev.command}:${ev.reason}` });
          return;
        }
        const item = alertFromEvent(ev, rt.view.state(), rt.ruleset, local, ev.tick);
        if (!item) return;
        ref.current.notify({ text: item.text, kind: item.severity === 'danger' ? 'attack' : item.severity === 'good' ? 'complete' : 'info', ...(item.at ? { at: { x: item.at.x / 1000, y: item.at.y / 1000 } } : {}) });
      }),
    [rt],
  );
  return null;
}

/**
 * A building that became its upgrade is a new thin core entity (the archetype is part of it, see `syncEntityEffects`), and removing the
 * old one drops it from the selection. This puts it back: when a selected building morphs, it is selected again as soon as its
 * successor exists, so the player keeps the building and sees its next card. Renders nothing.
 */
function MorphBridge({ rt, api }: { rt: RtsRuntime; api: SurfaceApi }): null {
  const waiting = useRef(new Set<string>());
  const ref = useRef(api);
  ref.current = api;
  useEffect(
    () =>
      rt.view.subscribeEvents((ev) => {
        if (ev.type !== 'custom' || ev.name !== 'morph') return;
        const key = `b${String(ev.data.id)}`;
        if (ref.current.selection.includes(key)) waiting.current.add(key);
      }),
    [rt],
  );
  useEffect(() => {
    for (const key of [...waiting.current]) {
      if (api.selection.includes(key)) continue;
      if (!api.view.entity(key)) continue; // between the removal and the new entity
      waiting.current.delete(key);
      api.select([...api.selection, key]);
    }
  });
  return null;
}

/**
 * Is the surface's help dialog on screen? The help is the surface's own view state and it offers no hook for a domain, so this reads the page:
 * the dialog has a fixed test id. The first-run help opens by itself, over the setup, and a first-time player reads it while the game would
 * otherwise run (F-10).
 */
export function useHelpOpen(): boolean {
  const [open, setOpen] = useState(() => typeof document !== 'undefined' && document.querySelector('[data-testid="help-panel"]') !== null);
  useEffect(() => {
    const look = (): void => setOpen(document.querySelector('[data-testid="help-panel"]') !== null);
    look();
    const mo = new MutationObserver(look);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, []);
  return open;
}

/** Opens the setup when there is no game, the result when the game ends, and holds the game while an overlay or the help is open. */
function FlowBridge({ rt, api }: { rt: RtsRuntime; api: SurfaceApi }): null {
  const status = useStatus(rt);
  const opened = useRef<string | null>(null);
  const ref = useRef(api);
  ref.current = api;
  const helpOpen = useHelpOpen();
  useEffect(() => rt.setHold(api.clock.paused || helpOpen), [rt, api.clock.paused, helpOpen]);
  useEffect(() => {
    if (status.kind === 'idle' && opened.current !== 'setup' && ref.current.overlay.current === null) {
      opened.current = 'setup';
      ref.current.overlay.open('skirmish-setup');
    } else if (status.kind === 'ended' && opened.current !== 'over') {
      opened.current = 'over';
      ref.current.overlay.open('game-over');
    } else if (status.kind === 'running') opened.current = null;
  }, [status.kind]);
  return null;
}

// ------------------------------------------------------------------------------------------------------------------- the panels

export function ControlsPanel({ deps, api }: { deps: PanelDeps; api: SurfaceApi }): ReactElement {
  const { rt } = deps;
  const status = useStatus(rt);
  return (
    <div data-testid="rts-controls-panel" data-status={status.kind} data-diverged={String(status.diverged)}>
      <AlertBridge rt={rt} api={api} />
      <MorphBridge rt={rt} api={api} />
      <FlowBridge rt={rt} api={api} />
      {status.kind === 'idle' ? (
        <p className="dc-dim" data-testid="rts-no-game">
          No game yet.{' '}
          <button type="button" className="dc-btn" onClick={() => api.overlay.open('skirmish-setup')}>
            New skirmish
          </button>
        </p>
      ) : (
        <ConnectedGameControls
          engine={rt.view}
          onPause={(p) => void send(api, p ? 'pause' : 'resume', [])}
          onSpeed={(permille) => void send(api, 'set-speed', [], { speed: permille / 1000 })}
          onStep={() => void rt.stepTicks(1)}
        />
      )}
      {status.kind === 'storage-failed' ? (
        <div role="alert" data-testid="rts-storage-failed" className="dc-panel">
          <p>{status.message}</p>
          <button
            type="button"
            className="dc-btn"
            onClick={() => {
              const again = (): void => void rt.retry();
              const unblock = deps.hooks.onRetryStorage?.();
              if (!unblock) return again();
              unblock.then(again, again);
            }}
          >
            Try again
          </button>
        </div>
      ) : null}
      {status.kind === 'unavailable' ? (
        <p role="alert" data-testid="rts-unavailable">
          {status.message}
        </p>
      ) : null}
    </div>
  );
}

export function ResourcesPanel({ deps }: { deps: PanelDeps }): ReactElement {
  return <ConnectedResourceBar engine={deps.rt.view} />;
}

export function SelectionDetail({ deps, api }: { deps: PanelDeps; api: SurfaceApi }): ReactElement {
  const sel = api.selection;
  return (
    <ConnectedSelectionPanel
      engine={deps.rt.view}
      selection={sel}
      grid={false}
      onSelectOnly={(k) => api.select([k])}
      onRemove={(k) => api.select(sel.filter((x) => x !== k))}
      onSelectType={(defId) => api.select(sel.filter((k) => api.view.entity(k)?.archetype === defId))}
      onUnloadUnit={(ship, unit) => void send(api, 'unload', [ship], { unit })}
      onToggleAuto={(unit, spell, on) => void send(api, `autocast-${spell}`, [unit], { on })}
      onCancelUpgrade={(b) => void send(api, 'cancel-train', [b], { index: deps.rt.state().entities[Number(b.slice(1))]?.queue.findIndex((q) => q.kind === 'upgrade') ?? -1 })}
    />
  );
}

/** Queue and research of the selected building (hidden while none is selected). */
export function ProductionSide({ deps, api }: { deps: PanelDeps; api: SurfaceApi }): ReactElement | null {
  const building = api.selection.find((k) => k.startsWith('b')) ?? null;
  if (!building) return null;
  return (
    <div data-testid="rts-production-side">
      <ConnectedProductionPanel engine={deps.rt.view} building={building} onCancel={(index) => void send(api, 'cancel-train', [building], { index })} onSetRally={() => api.arm({ capability: 'rally', label: 'Rally point', pick: 'map-point', prompt: 'Click where new units should gather.', entityIds: [building] })} />
      <ConnectedResearchPanel engine={deps.rt.view} building={building} onResearch={(id) => void send(api, `research-${id}`, [building])} />
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------------------- overlays

export function SkirmishSetup({ deps, api, close }: { deps: PanelDeps } & SurfaceOverlayProps): ReactElement {
  const { ruleset } = deps;
  const f0 = ruleset.factions[0]!.id;
  const f1 = ruleset.factions[ruleset.factions.length - 1]!.id;
  const [seed, setSeed] = useState(1);
  const [mapSize, setMapSize] = useState<number>(64);
  const [faction, setFaction] = useState(f0);
  const [opp, setOpp] = useState(f1);
  const [difficulty, setDifficulty] = useState<'easy' | 'normal' | 'hard'>('normal');
  const [ais, setAis] = useState(1);
  const [personality, setPersonality] = useState<(typeof AI_PERSONALITIES)[number]>('balanced');
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const randomSeed = (): void => {
    const buf = new Uint32Array(1);
    globalThis.crypto?.getRandomValues?.(buf);
    setSeed(buf[0] ?? Math.floor(Math.random() * 4294967295));
  };
  const start = (): void => {
    const r = api.dispatch({ capability: 'start-skirmish', entityIds: [], args: { seed, mapSize, faction, opponentFaction: opp, difficulty, personality, aiCount: ais } }, { origin: 'command-card', quiet: false });
    if (r.ok) return close();
    setError([r.rejection.reason, ...(r.rejection.issues ?? [])].join(' '));
  };
  return (
    <form
      className="rts-setup"
      data-testid="rts-skirmish-setup"
      onSubmit={(e) => {
        e.preventDefault();
        start();
      }}
    >
      <p className="rts-setup-intro"><strong>{ruleset.name}</strong><span>Set up a game against the computer.</span></p>
      <div className="rts-setup-field rts-setup-faction">
        <label htmlFor={`${id}-faction`}>Your faction</label>
        <select id={`${id}-faction`} aria-describedby={`${id}-faction-info`} value={faction} onChange={(e) => setFaction(e.target.value)}>
          {ruleset.factions.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
        <small id={`${id}-faction-info`}>{ruleset.factions.find((f) => f.id === faction)?.blurb}</small>
      </div>
      <label className="rts-setup-field" htmlFor={`${id}-opp`}>
        Opponent faction
        <select id={`${id}-opp`} value={opp} onChange={(e) => setOpp(e.target.value)}>
          {ruleset.factions.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </label>
      <label className="rts-setup-field" htmlFor={`${id}-ais`}>
        Computer players
        <select id={`${id}-ais`} value={ais} onChange={(e) => setAis(Number(e.target.value))}>
          {Array.from({ length: MAX_AIS + 1 }, (_, i) => i).map((n) => (
            <option key={n} value={n}>
              {n === 0 ? '0 (a practice target that never acts)' : n}
            </option>
          ))}
        </select>
      </label>
      <label className="rts-setup-field" htmlFor={`${id}-diff`}>
        Difficulty
        <select id={`${id}-diff`} value={difficulty} onChange={(e) => setDifficulty(e.target.value as 'easy' | 'normal' | 'hard')}>
          <option value="easy">Easy</option>
          <option value="normal">Normal</option>
          <option value="hard">Hard</option>
        </select>
      </label>
      <label className="rts-setup-field" htmlFor={`${id}-style`}>
        Computer style
        <select id={`${id}-style`} value={personality} onChange={(e) => setPersonality(e.target.value as (typeof AI_PERSONALITIES)[number])}>
          {AI_PERSONALITIES.map((p) => (
            <option key={p} value={p}>
              {p.charAt(0).toUpperCase() + p.slice(1)}
            </option>
          ))}
        </select>
      </label>
      <label className="rts-setup-field" htmlFor={`${id}-size`}>
        Map size
        <select id={`${id}-size`} value={mapSize} onChange={(e) => setMapSize(Number(e.target.value))}>
          {MAP_SIZES.map((n) => (
            <option key={n} value={n}>
              {n} by {n} tiles
            </option>
          ))}
        </select>
      </label>
      <div className="rts-setup-field rts-setup-seed">
        <label htmlFor={`${id}-seed`}>Map seed (the same seed gives the same map)</label>
        <span>
          <input id={`${id}-seed`} type="number" min={0} max={4294967295} step={1} value={seed} onChange={(e) => setSeed(Number(e.target.value))} />{' '}
          <button type="button" className="dc-btn" onClick={randomSeed}>
            Random seed
          </button>
        </span>
      </div>
      {error ? (
        <p role="alert" data-testid="rts-setup-error">
          {error}
        </p>
      ) : null}
      <p className="rts-setup-start">
        <button type="submit" className="dc-btn">
          Start skirmish
        </button>
      </p>
    </form>
  );
}

export function GameMenu({ deps, api, close }: { deps: PanelDeps } & SurfaceOverlayProps): ReactElement {
  const { rt, hooks, ruleset } = deps;
  const status = useStatus(rt);
  const [note, setNote] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const running = status.kind === 'running';
  return (
    <div data-testid="rts-game-menu">
      <p>
        <button type="button" className="dc-btn" onClick={close}>
          Back to the game
        </button>
      </p>
      <p>
        <button
          type="button"
          className="dc-btn"
          disabled={status.kind === 'idle'}
          aria-describedby="rts-save-note"
          onClick={() => {
            const text = rt.exportSave();
            if (!text) return setNote(reasonWords('no-game'));
            downloadText(saveFileName(ruleset.id), text);
            setNote('The game was saved to a file in your downloads.');
          }}
        >
          Save game to a file
        </button>
        <span id="rts-save-note" className="dc-dim">
          {' '}
          The file holds the whole journal and can be loaded again.
        </span>
      </p>
      {hooks.onLoadSave ? (
        <p>
          <button type="button" className="dc-btn" onClick={() => file.current?.click()}>
            Load a saved game
          </button>
          <input
            ref={file}
            type="file"
            accept="application/json,.json"
            hidden
            aria-label="Saved game file"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              // size first: `text()` reads the whole file, and a 2 GB file would freeze the tab
              const tooBig = saveSizeProblem(f.size);
              if (tooBig) return setNote(tooBig);
              const parsed = parseSave(await f.text(), { rulesetId: ruleset.id, rulesetHash: rulesetHash(ruleset) });
              if (!parsed.ok) return setNote(parsed.error);
              hooks.onLoadSave?.(parsed.save);
            }}
          />
        </p>
      ) : null}
      <p>
        {hooks.onNewSkirmish ? (
          <button type="button" className="dc-btn" onClick={() => hooks.onNewSkirmish?.()}>
            New skirmish (start over)
          </button>
        ) : (
          <span className="dc-dim">To start a new skirmish use Reset on the page. It offers to export this game first.</span>
        )}
      </p>
      <p>
        {confirm ? (
          <>
            <span>Resigning destroys everything you own and cannot be undone. </span>
            <button
              type="button"
              className="dc-btn"
              onClick={() => {
                const r = send(api, 'resign', []);
                setConfirm(false);
                if (r.ok) close();
                else setNote([r.rejection.reason, ...(r.rejection.issues ?? [])].join(' '));
              }}
            >
              Yes, resign
            </button>{' '}
            <button type="button" className="dc-btn" onClick={() => setConfirm(false)}>
              No, keep playing
            </button>
          </>
        ) : (
          <button type="button" className="dc-btn" disabled={!running} onClick={() => setConfirm(true)}>
            Resign
          </button>
        )}
      </p>
      {note ? (
        <p role="status" data-testid="rts-menu-note">
          {note}
        </p>
      ) : null}
    </div>
  );
}

export function GameOverResult({ deps, api, close }: { deps: PanelDeps } & SurfaceOverlayProps): ReactElement {
  const { hooks } = deps;
  const again = useMemo(() => (hooks.onNewSkirmish ? () => hooks.onNewSkirmish?.() : () => api.overlay.open('game-menu')), [hooks, api]);
  return <ConnectedGameOver engine={deps.rt.view} onPlayAgain={again} onClose={close} />;
}


// ------------------------------------------------------------------------------------------------------------------- components

export interface RtsComponents {
  readonly controls: ComponentType<SurfacePanelProps>;
  readonly resources: ComponentType<SurfacePanelProps>;
  readonly selection: ComponentType<SurfacePanelProps>;
  readonly production: ComponentType<SurfacePanelProps>;
  readonly setup: ComponentType<SurfaceOverlayProps>;
  readonly menu: ComponentType<SurfaceOverlayProps>;
  readonly over: ComponentType<SurfaceOverlayProps>;
}

/** One stable component per slot for a registration (the surface memoises panels by identity). `bind` hands the surface API to code outside React (the minimap's right-click). */
export function componentsFor(deps: PanelDeps, bind: (api: SurfaceApi) => void): RtsComponents {
  return {
    controls: (p) => {
      useEffect(() => bind(p.api));
      return createElement(ControlsPanel, { deps, api: p.api });
    },
    resources: () => createElement(ResourcesPanel, { deps }),
    selection: (p) => createElement(SelectionDetail, { deps, api: p.api }),
    production: (p) => createElement(ProductionSide, { deps, api: p.api }),
    setup: (p) => createElement(SkirmishSetup, { deps, ...p }),
    menu: (p) => createElement(GameMenu, { deps, ...p }),
    over: (p) => createElement(GameOverResult, { deps, ...p }),
  };
}
