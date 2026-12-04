/// <reference path="./css.d.ts" />
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent as RPointerEvent } from 'react';
import type { CapabilityRegistration, Core, DispatchResult, PlacementPreview, Point, Rect, StorageLike } from '@directorcraft/core';
import { Art, SkeletalPortrait } from './art';
import {
  RESOURCE_KIND,
  type ArmedCommand,
  type PlacementFeedback,
  type RendererComponentSlot,
  type SurfaceApi,
  type SurfaceCommand,
  type SurfaceDispatchOptions,
  type SurfaceRendererContract,
  type SurfaceWidgetComponent,
  type ThemeId,
} from './contract';
import { resourcesOf, argsUiOf, commandLabel, defaultArgs, explainEligibility, helpOf, noteCommand, panelsOf, parseShortcut, inspectorSpecOf, probesOf, queueRows, shortcutsOf, sourceLabel, withIssues } from './logic';
import { computeHint, endSentence } from './hint';
import { HelpPanel } from './Help';
import { Palette } from './Palette';
import { ResetDialog } from './ResetDialog';
import { EntityList } from './EntityList';
import { QueuePanel } from './Queue';
import { PanelHost } from './RendererHost';
import { ShortcutsForm } from './ShortcutsForm';
import { planUndo, redoEntryOf, remapRedoIds } from './history';
import { CommandForm, draftOf, fieldsOf } from './CommandForm';
import { parseParams } from './params';
import { historyEnabled, isQuietSystem, optionsOf } from './options';
import { buildCard, commandEntities, hasCommandCard, parentPage, subgroupsOf, type CardCell } from './cardModel';
import { CommandCard } from './CommandCard';
import { buildKeymap, chordOfEvent, isActivationTarget, isTypingTarget } from './keymap';
import { builtinBindings, collectBindings, helpSections } from './keys';
import { RendererHost } from './RendererHost';
import { AlertsView, ClockControls, SELECTION_GRID_MAX, SelectionGrid } from './HudParts';
import { OverlayFrame, type SurfaceOverlaySpec } from './Overlay';
import { escapeTarget } from './escape';
import { clockOf } from './viewState';
import { edgeScrollVector, type SurfaceCamera } from './camera';
import { KeymapSettings } from './KeymapSettings';
import { acceptsQueue, DOUBLE_TAP_MS, withQueue } from './gestures';
import { createPointerMachine, type PointerAction } from './pointer';
import { createSurfaceViewState, type LastResult, type SurfaceViewState } from './viewState';
import './surface.css';
import './realtime.css';
import './hud.css';

export interface DirectorSurfaceProps {
  /** Exactly one domain registration per core instance (R-i). */
  readonly core: Core;
  readonly theme: ThemeId;
  /** Keep one per domain above the theme and domain switch so selection and groups survive. Created if omitted. */
  readonly viewState?: SurfaceViewState;
  /** Where control groups persist when `viewState` is not given. */
  readonly storage?: StorageLike;
  /** Selection to start from (the host restores it after a reload). Ids that no longer exist are dropped. Used only while nothing is selected yet. */
  readonly initialSelection?: readonly string[];
  /** Called after the selection changes (including when ids are pruned because entities disappeared). Not called for the initial value. */
  readonly onSelectionChange?: (ids: readonly string[]) => void;
  /**
   * Shows a Reset button when given. Pressing it opens a confirmation that first offers "Export journal"; on confirm the surface
   * calls this. The host does the work (R-m): wait for `core.settled()`, remove `dc:journal:<domain>` and `dc:groups:<domain>`,
   * drop the cached core and view state, remount with a new core. The surface never truncates the journal itself.
   */
  readonly onReset?: () => void;
  /**
   * Exact stored text (journal, quarantine) for the Reset export. Used when part of the journal cannot be read as events
   * (newer version, set-aside records, another tab changed it): Reset then stays disabled until that text has been exported (F-2).
   */
  readonly rawStored?: () => Readonly<Record<string, string | null>>;
  /** Reset button text. Default "Reset"; Film uses "Reset shot". */
  readonly resetLabel?: string;
  /**
   * The engine tick a player order belongs to (D2-7, INV-003). The surface stamps it on every command it dispatches (card, viewport, typed,
   * widget and `api.dispatch`) so replay re-applies the order at the same tick. Return undefined for no stamp (the default).
   */
  readonly tick?: () => number | undefined;
  /**
   * A counter the host bumps to open the same Reset dialog as the Reset button (H2-D2-3), for example from its game menu.
   * Opens when the value changes after mount (the value it mounts with is ignored). Does nothing without `onReset`.
   */
  readonly resetRequest?: number;
}

/** Deep copy of a probe result (structured clone; JSON for values it refuses, such as ones holding functions). */
function cloneResult(v: unknown): unknown {
  try {
    return structuredClone(v);
  } catch {
    return v === undefined ? v : JSON.parse(JSON.stringify(v));
  }
}

/** Own-property check: an entity id such as "constructor" or "__proto__" must never match a prototype member (A3-3). */
const hasEntity = (entities: object, id: string): boolean => Object.hasOwn(entities, id);

/** One shared empty list: a prop that is "nothing" must stay the same object between renders. */
const NO_IDS: readonly string[] = [];
const NOOP_CONTRACT: SurfaceRendererContract = { hitTest: () => null, entitiesInRect: () => [], pick: () => null };

declare global {
  interface Window {
    /** Read-only probe for tests (plan v). Never dispatches. */
    __dc?: Record<string, unknown>;
  }
}

/** Plain sentences for the Help panel, shown only on a surface that has these gestures switched on (real-time options). */
const GESTURE_HELP: readonly string[] = [
  'Hold Shift while you give an order (click its button, press its key, right-click or click the target) to queue it behind the current order.',
  'Double-click a unit, or Ctrl+click it, to select every unit of that kind on screen. Ctrl+Shift+click adds them to the selection.',
  'With several kinds selected, Tab on the map (or the kind buttons on the command card) switches which kind the card shows. Orders go to the units that can take them.',
  'Shift+1 to Shift+9 adds the selection to that group. Press a group key twice quickly to centre the camera on it.',
];

function pickTypeOf(cap: CapabilityRegistration): string | undefined {
  return cap.arming?.pick ?? cap.acceptedTargets?.[0];
}
function needsTarget(cap: CapabilityRegistration): boolean {
  return !!pickTypeOf(cap) && !cap.targetOptional;
}

export function DirectorSurface({ core, theme, viewState: given, storage, initialSelection, onSelectionChange, onReset, rawStored, resetLabel = 'Reset', tick, resetRequest }: DirectorSurfaceProps) {
  const reg = core.registry.registrations[0]!;
  const domain = reg.domain;
  /** G-RTS-51: system-origin commands stay out of the result line, redo stack and Queue (domains with an engine, or `quietSystem`). */
  const quiet = isQuietSystem(core, domain);
  /** G-RTS-63: false when the domain's commands are all final by design (or it says so): no Undo, no Redo, Ctrl+Z is left to the browser. */
  const histOn = historyEnabled(core, domain);
  const options = optionsOf(core, domain);
  const cardMode = hasCommandCard(reg);
  /** Any opt-in real-time feature: gestures with timing and modifiers, hotkeys, mixed-selection orders. A domain that registered none keeps the plain surface. */
  const realtimeMode = cardMode || !!options;
  const [confirmCap, setConfirmCap] = useState<string | null>(null);
  const [keysOpen, setKeysOpen] = useState(false);
  const lastGroupKey = useRef<{ n: number; t: number } | null>(null);
  const tickRef = useRef(tick);
  tickRef.current = tick;
  const ownVs = useMemo(() => given ?? createSurfaceViewState(domain, storage), [given, domain, storage]);
  // Restore the host's saved selection before the first read of the view state, so the first render already shows it.
  const restored = useRef(false);
  if (!restored.current) {
    restored.current = true;
    if (initialSelection?.length && ownVs.get().selection.length === 0) {
      const keep = [...new Set(initialSelection)].filter((id) => hasEntity(core.getState().entities, id));
      if (keep.length) ownVs.set({ selection: keep });
    }
  }
  const vs = useSyncExternalStore(ownVs.subscribe, ownVs.get);
  const coreState = useSyncExternalStore(core.subscribe, core.getState);
  const view = useMemo(() => core.view(), [core, coreState]);
  const rows = useMemo(() => queueRows(core, { skipSystem: quiet }), [core, coreState, quiet]);
  // Engine health is its own channel (core-driver.md section 5): a mismatch notifies subscribers without changing core state, so read it by signature.
  const engineSig = useSyncExternalStore(core.subscribe, () => {
    const h = core.engine(domain)?.health();
    return h ? `${h.status}:${h.mismatches.length}` : '';
  });
  const engineIssue = engineSig.startsWith('mismatch') ? core.engine(domain)?.health() : undefined;

  const rootRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const minimapRef = useRef<HTMLCanvasElement>(null);
  const boundContract = useRef<SurfaceRendererContract | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState<string | null>(null);
  const [dragRect, setDragRect] = useState<Rect | null>(null);
  // Pointer events can arrive faster than frames (high-rate mice): the box is redrawn once per frame with the newest rectangle (G-RTS-67).
  const dragFrame = useRef<{ rect: Rect | null; raf: number }>({ rect: null, raf: 0 });
  const scheduleDrag = (rect: Rect | null) => {
    const d = dragFrame.current;
    if (rect === null || typeof window.requestAnimationFrame !== 'function') {
      if (d.raf) window.cancelAnimationFrame(d.raf);
      d.raf = 0;
      setDragRect(rect);
      return;
    }
    d.rect = rect;
    if (!d.raf)
      d.raf = window.requestAnimationFrame(() => {
        d.raf = 0;
        setDragRect(d.rect);
      });
  };
  useEffect(() => () => void (dragFrame.current.raf && window.cancelAnimationFrame(dragFrame.current.raf)), []);
  const [placePoint, setPlacePoint] = useState<Point | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  /** RTS layout: which secondary panels are open in the drawer beside the map (all closed at first, so the map has the window). */
  const [drawer, setDrawer] = useState({ orders: false, queue: false, entities: false, details: false });
  const lastResetRequest = useRef(resetRequest);
  useEffect(() => {
    if (resetRequest === lastResetRequest.current) return;
    lastResetRequest.current = resetRequest;
    if (onReset) setResetOpen(true);
  }, [resetRequest, onReset]);
  // Keyboard crosshair on the map (X8): arrow keys move it, Enter does what a click would. Viewport-local px.
  const [kb, setKb] = useState<Point | null>(null);
  const [kbShown, setKbShown] = useState(false);
  // The result stays in the hint bar until the selection changes. Derived during render (no effect lag, so no flash of the idle hint).
  const selectionKey = vs.selection.join(',');
  const resultAt = useRef<{ last: LastResult | null; key: string }>({ last: vs.last, key: selectionKey });
  if (resultAt.current.last !== vs.last) resultAt.current = { last: vs.last, key: selectionKey };
  const shownResult = vs.last && resultAt.current.key === selectionKey ? vs.last : null;

  // A failure stays on screen near where it happened until the selection changes (the same rule as the hint bar).
  const failure = shownResult && !shownResult.ok ? shownResult : null;
  const flagged = failure?.entityIds ?? NO_IDS;

  const rendererReg = reg.renderers?.[0];
  const slot = rendererReg?.component as RendererComponentSlot | undefined;
  const Renderer = slot && typeof slot.render === 'function' ? slot.render : undefined;
  const staticContract = (rendererReg?.contract as SurfaceRendererContract | undefined) ?? NOOP_CONTRACT;
  const contract = (): SurfaceRendererContract => boundContract.current ?? staticContract;
  const bindContract = useCallback((c: SurfaceRendererContract | null) => void (boundContract.current = c), []);
  const minimapCanvas = useCallback(() => minimapRef.current, []);
  const setPlayheadStable = useCallback((t: number) => ownVs.set({ playhead: t }), [ownVs]);

  const archName = (id: string) => core.registry.archetype(domain, id)?.name ?? id;
  // Capabilities a widget registered with `needsPlayhead` capture the playhead as shotTime: probe, arm and run them with it.
  const playheadCaps = useMemo(() => new Set((reg.widgets ?? []).flatMap((w) => w.provider?.commands ?? []).filter((c) => c.needsPlayhead).map((c) => c.capability)), [reg]);
  const explain = (cap: CapabilityRegistration, ids: readonly string[], v = view) =>
    explainEligibility(cap, ids, v, domain, core.getSession().actor, archName, playheadCaps.has(cap.id) ? ownVs.get().playhead : undefined);
  const pointerAt = useRef<Point>({ x: 0, y: 0 });

  // Latest values for the long-lived pointer machine and the probe.
  const live = useRef({ view, vs, contract, core });
  const probeExtra = useRef<{ card: ReturnType<typeof buildCard> | null; keys: ReturnType<typeof buildKeymap>; chord: (c: CardCell) => string | undefined }>({ card: null, keys: buildKeymap([]), chord: () => undefined });
  live.current = { view, vs, contract, core };
  const themeRef = useRef(theme);
  themeRef.current = theme;

  // ---------------------------------------------------------------- selection: restore, prune, report (host persists it)
  // Entities can disappear (removed performer, scaled-in unit): drop their ids from the selection and the saved groups (R-i).
  useEffect(() => {
    const gone = (id: string) => !hasEntity(coreState.entities, id);
    const cur = ownVs.get().selection;
    if (cur.some(gone)) ownVs.set({ selection: cur.filter((id) => !gone(id)) });
    for (const [n, ids] of Object.entries(ownVs.groups())) if (ids.some(gone)) ownVs.setGroup(Number(n), ids.filter((id) => !gone(id)));
  }, [coreState, ownVs]);
  const reported = useRef<string | null>(null);
  if (reported.current === null) reported.current = ownVs.get().selection.join('\u0000');
  useEffect(() => {
    const key = vs.selection.join('\u0000');
    if (key === reported.current) return;
    reported.current = key;
    onSelectionChange?.(vs.selection);
  }, [vs.selection, onSelectionChange]);

  // ---------------------------------------------------------------- dispatch + last result
  const setLast = (last: LastResult) => ownVs.set({ last });
  const record = (res: DispatchResult, capId: string, origin?: string, args?: unknown): LastResult => {
    const cap = core.registry.capability(domain, capId);
    const id = res.ok ? res.outcome.commandId : res.rejection.commandId;
    const label = commandLabel(cap, core.getState().ledger.commands[id]?.payload?.args ?? args, capId);
    return res.ok
      ? { ok: true, commandId: res.outcome.commandId, capability: capId, label, state: res.outcome.state, source: res.outcome.source, reason: res.outcome.reason, origin }
      : { ok: false, commandId: res.rejection.commandId, capability: capId, label, state: 'rejected', source: sourceLabel(core, domain, cap), reason: withIssues(res.rejection.reason, res.rejection.issues), origin };
  };
  const dispatch = useCallback(
    (cmd: SurfaceCommand, origin: SurfaceCommand['origin'] = 'viewport', keepRedo = false, silent = false): DispatchResult => {
      const commandId = core.newCommandId('cmd');
      noteCommand(core, commandId, cmd.capability);
      const stamp = cmd.tick === undefined ? tickRef.current?.() : undefined;
      const res = core.dispatch({ commandId, domain, origin, ...cmd, ...(stamp !== undefined && Number.isInteger(stamp) && stamp >= 0 ? { tick: stamp } : {}) });
      if (silent) return res;
      // Any new accepted authored command clears the redo stack (R-n). A rejected one changes nothing.
      const cap = core.registry.capability(domain, cmd.capability);
      const why = !res.ok && cap ? explain(cap as unknown as CapabilityRegistration, cmd.entityIds ?? [], live.current.view) : null;
      ownVs.set({ last: { ...record(res, cmd.capability, origin, cmd.args), ...(why && !why.ok ? { entityIds: why.entityIds } : {}) }, ...(res.ok && !keepRedo && ownVs.get().redo.length ? { redo: [] } : {}) });
      return res;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [core, domain, ownVs],
  );

  /** Entities the player may select: they exist and, in a domain with fog, the domain says they are visible (G-RTS-61). */
  const selectable = useCallback(
    (id: string): boolean => {
      const e = core.getState().entities[id];
      if (!e || !hasEntity(core.getState().entities, id)) return false;
      const vis = optionsOf(core, domain)?.visibleTo;
      return !vis || vis(e, core.view());
    },
    [core, domain],
  );
  const select = useCallback((ids: readonly string[]) => ownVs.set({ selection: [...new Set(ids)].filter(selectable) }), [ownVs, selectable]);
  const disarm = useCallback(() => ownVs.set({ armed: null }), [ownVs]);
  /** F-12: after an order was sent or cancelled the command card shows its root page. A failed order does not call this. */
  const backToRootPage = () => {
    if (ownVs.get().cardPage) ownVs.set({ cardPage: null });
  };

  const runArmed = (armed: ArmedCommand, target: { type: string; [k: string]: unknown } | null) => {
    const v = ownVs.get();
    const res = dispatch(
      {
        capability: armed.capability,
        entityIds: [...(armed.entityIds ?? v.selection)],
        ...(target ? { target } : {}),
        args: armed.args ?? (core.registry.capability(domain, armed.capability) ? (defaultArgs(core.registry.capability(domain, armed.capability)!) as { args?: unknown }).args : undefined),
        ...(armed.needsPlayhead ? { shotTime: v.playhead } : {}),
      },
      armed.origin,
    );
    // A finished order leaves the card on its root page, so the next hotkey means what it meant before (F-12). Shift keeps the command armed, and the page with it.
    if (res.ok && !ownVs.get().armed) backToRootPage();
    return res;
  };

  /** Args for a card or right-click: what the user set in the command form (if valid), else the schema defaults. */
  const argsFor = (cap: CapabilityRegistration): { ok: true; args: unknown } | { ok: false } => {
    const draft = ownVs.get().argDrafts[cap.id];
    if (draft) {
      const p = parseParams(cap.argsSchema, draftOf(cap, ownVs.get().argDrafts));
      if (p.ok) return { ok: true, args: p.value };
    }
    return defaultArgs(cap);
  };

  const arm = useCallback(
    (a: Omit<ArmedCommand, 'origin'> & { origin?: ArmedCommand['origin'] }) => {
      const armed: ArmedCommand = { origin: 'command-card', ...a };
      if (!armed.pick) {
        runArmed(armed, null);
        return;
      }
      ownVs.set({ armed, placing: null });
      rootRef.current?.focus();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ownVs, core],
  );

  const undo = useCallback(
    (commandId: string): DispatchResult => {
      const payload = core.getState().ledger.commands[commandId]?.payload;
      const res = core.undo(core.newCommandId('undo'), commandId);
      const target = payload?.capability ?? 'undo';
      ownVs.set({
        last: { ...record(res, target, 'undo'), label: `Undo ${commandLabel(core.registry.capability(domain, target), payload?.args, target)}` },
        ...(res.ok && payload ? { redo: [...ownVs.get().redo, redoEntryOf(core, payload, commandId)] } : {}),
      });
      return res;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [core, domain, ownVs],
  );

  /** The `SurfaceDispatch` handed to panels (default origin 'sdk') and renderers (default 'viewport'): an origin string or `{origin, quiet}`. */
  const dispatchFrom = (fallback: NonNullable<SurfaceCommand['origin']>): SurfaceApi['dispatch'] => (cmd, o) => {
    const opts: SurfaceDispatchOptions = typeof o === 'object' && o !== null ? o : { origin: o };
    const origin = opts.origin ?? fallback;
    return dispatch(cmd, origin, false, opts.quiet ?? (quiet && origin === 'system'));
  };
  const hideRows = useCallback((ids: readonly string[]) => ownVs.set({ queueHidden: [...new Set([...ownVs.get().queueHidden, ...ids])] }), [ownVs]);
  const showAllRows = useCallback(() => ownVs.set({ queueHidden: [] }), [ownVs]);
  const toggleQueue = useCallback(() => ownVs.set({ queueCollapsed: !ownVs.get().queueCollapsed }), [ownVs]);

  // ---------------------------------------------------------------- camera and alerts (G-RTS-58, G-RTS-60)
  const cameraStore = ownVs.camera;
  const alerts = ownVs.alerts;
  useMemo(() => {
    cameraStore.configure({ ...(options?.camera?.zoom ? { zoom: options.camera.zoom } : {}), ...(options?.camera?.start ? { start: options.camera.start } : {}) });
    alerts.configure({ ...(options?.alerts?.dedupeMs !== undefined ? { dedupeMs: options.alerts.dedupeMs } : {}), sound: options?.alerts?.sound });
  }, [cameraStore, alerts, options]);
  alerts.setMuted(ownVs.settings.get().muted);
  /** World position of an entity: the domain's `locate`, else the renderer's. */
  const locate = (id: string): Point | null => {
    const l = live.current;
    return options?.locate?.(id, l.view) ?? l.contract().locate?.(id, l.view) ?? null;
  };
  const camera: SurfaceCamera = useMemo(
    () => ({
      ...cameraStore,
      limits: cameraStore.limits,
      centerOnEntities: (ids) => {
        const pts = ids.map(locate).filter((p): p is Point => !!p);
        if (!pts.length) return false;
        cameraStore.centerOn({ x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length });
        return true;
      },
      centerOnSelection: () => camera.centerOnEntities(live.current.vs.selection),
      jumpToAlert: () => {
        const j = alerts.nextJump();
        if (!j) return false;
        cameraStore.centerOn(j.at);
        return true;
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cameraStore, alerts, options],
  );
  const overlaySpecs = useMemo(() => resourcesOf<SurfaceOverlaySpec>(core, domain, RESOURCE_KIND.overlay), [core, domain]);
  const openOverlay = (id: string) => {
    const spec = overlaySpecs.find((o) => o.id === id);
    if (spec) ownVs.set({ overlay: id, overlayPauses: !!spec.pauseClock, armed: null, placing: null });
  };
  const clockNow = clockOf(vs);
  // The api object keeps its identity until something it carries changes, so a panel does not re-render for a hover, a drag or a keystroke (G-RTS-67).
  // Functions inside it call through `latest`, so they always run the newest closure.
  const latest = useRef({ sdk: dispatchFrom('sdk'), viewport: dispatchFrom('viewport'), openOverlay });
  latest.current = { sdk: dispatchFrom('sdk'), viewport: dispatchFrom('viewport'), openOverlay };
  const engineHandle = useMemo(() => core.engine(domain), [core, domain]);
  const api: SurfaceApi = useMemo(
    () => ({
      clock: {
        paused: clockNow.paused,
        speed: clockNow.speed,
        setPaused: (paused) => ownVs.set({ paused }),
        setSpeed: (speed) => ownVs.set({ speed: Number.isFinite(speed) && speed > 0 ? speed : 1 }),
      },
      overlay: { current: vs.overlay, open: (id) => latest.current.openOverlay(id), close: () => ownVs.set({ overlay: null, overlayPauses: false }) },
      camera,
      alerts,
      notify: (a) => alerts.notify(a),
      domain,
      view,
      selection: vs.selection,
      playhead: vs.playhead,
      setPlayhead: (t) => ownVs.set({ playhead: t }),
      themeId: theme,
      dispatch: (cmd, o) => latest.current.sdk(cmd, o),
      engine: engineHandle,
      engineHealth: () => engineHandle?.health(),
      arm,
      disarm,
      armed: vs.armed,
      select,
      undo,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [domain, view, vs.selection, vs.playhead, vs.armed, vs.overlay, theme, clockNow.paused, clockNow.speed, camera, alerts, engineHandle, arm, disarm, select, undo, ownVs],
  );
  const viewportDispatch = useCallback<SurfaceApi['dispatch']>((cmd, o) => latest.current.viewport(cmd, o), []);

  // ---------------------------------------------------------------- undo / redo (R-n)
  const undoPlan = useMemo(() => planUndo(core, { skipSystem: quiet }), [core, coreState, quiet]);
  const notDone = (label: string, state: string, reason: string) =>
    setLast({ ok: false, capability: label.toLowerCase(), label, state, source: 'Operator edit', reason, origin: 'undo' });
  const undoLast = () => {
    const p = planUndo(core, { skipSystem: quiet });
    if (p.kind === 'undo') undo(p.commandId);
    else notDone('Undo', 'not undone', p.reason);
  };
  const redoLast = () => {
    const top = ownVs.get().redo.at(-1);
    if (!top) return notDone('Redo', 'not redone', 'Nothing to redo.');
    const res = dispatch(top.command, 'sdk', true);
    if (res.ok) ownVs.set({ redo: remapRedoIds(ownVs.get().redo.slice(0, -1), top.commandId, res.outcome.commandId), last: { ...record(res, top.command.capability, 'sdk'), label: `Redo ${top.label}` } });
  };

  // A button that disables itself when pressed (Undo or Redo reaching the end of its stack) drops focus to the page body, where the
  // surface's own key handler no longer hears Ctrl+Z / Ctrl+Shift+Z. Keep those two shortcuts working there.
  const historyKeys = useRef({ undoLast, redoLast });
  historyKeys.current = { undoLast, redoLast };
  useEffect(() => {
    const onBody = (e: globalThis.KeyboardEvent) => {
      if (!histOn) return;
      if (e.target !== document.body || !(e.ctrlKey || e.metaKey) || e.altKey || !/^[zy]$/i.test(e.key)) return;
      e.preventDefault();
      if (e.key.toLowerCase() === 'y' || e.shiftKey) historyKeys.current.redoLast();
      else historyKeys.current.undoLast();
    };
    window.addEventListener('keydown', onBody);
    return () => window.removeEventListener('keydown', onBody);
  }, []);

  // ---------------------------------------------------------------- placement
  const archetype = vs.placing ? core.registry.archetype(domain, vs.placing.archetypeId) : undefined;
  const toWorld = (p: Point): Point => contract().toWorld?.(p, view) ?? p;
  /** The world point a viewport point stands for once the renderer has snapped it to its grid (G-RTS-54). */
  const worldAt = (p: Point): Point => {
    const w = toWorld(p);
    return vs.placing && archetype ? (contract().snap?.(w, { archetypeId: archetype.id, params: vs.placing.params, view }) ?? w) : w;
  };
  /** Valid or not, in plain words: the archetype's own prerequisites first, then the renderer's or the archetype's placement rules. Both see who is selected (the builder). */
  const judge = (world: Point): PlacementPreview | null => {
    if (!vs.placing || !archetype) return null;
    const createCap = archetype.createCapability;
    const unmet = createCap
      ? core.registry.unmetPrerequisite(domain, archetype.id, { command: { domain, capability: createCap, entityIds: [...vs.selection], args: {} }, args: {}, view, actor: core.getSession().actor })
      : null;
    if (unmet) return { valid: false, reason: unmet };
    return contract().previewPlacement?.(world, archetype.id, vs.placing.params, view) ?? archetype.placement?.preview(world, view, vs.placing.params, vs.selection) ?? null;
  };
  const placement: PlacementFeedback | null = useMemo(() => {
    if (!vs.placing || !archetype) return null;
    const world = placePoint ? worldAt(placePoint) : null;
    return { archetypeId: archetype.id, params: vs.placing.params, point: placePoint, world, preview: world ? judge(world) : null, keep: !!vs.placing.keep };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vs.placing, archetype, placePoint, view, vs.selection]);

  const place = (point: Point, shift = false) => {
    if (!vs.placing || !archetype?.placement) return;
    const world = worldAt(point);
    const preview = judge(world) ?? { valid: true as const };
    const capId = archetype.createCapability ?? 'create';
    if (!preview.valid) {
      setLast({ ok: false, capability: capId, label: `Place ${archetype.name}`, state: 'not placed', source: sourceLabel(core, domain, core.registry.capability(domain, capId)), reason: preview.reason, origin: 'viewport' });
      return;
    }
    const cmd = archetype.placement.toCommand(world, vs.placing.params, { selection: [...vs.selection].sort(), view });
    const res = dispatch({ ...cmd, domain: cmd.domain ?? domain });
    if (res.ok) {
      const keep = vs.placing.keep || shift;
      if (keep) return; // Shift keeps placing: same building, same builder, ready for the next click
      const created = Object.values(core.getState().entities).filter((e) => e.createdBy === res.outcome.commandId).map((e) => e.id);
      ownVs.set({ placing: null, cardPage: null, ...(created.length && !cardMode ? { selection: created } : {}) });
      setPlacePoint(null);
      setPaletteOpen(false);
    }
  };

  // ---------------------------------------------------------------- pointer
  const machine = useMemo(
    () =>
      createPointerMachine({
        hitTest: (p) => live.current.contract().hitTest(p, live.current.view),
        entitiesInRect: (r) => live.current.contract().entitiesInRect(r, live.current.view),
        mode: () => (live.current.vs.placing ? 'placing' : live.current.vs.armed?.pick ? 'armed' : 'select'),
        // Only where the domain has a command that points at the map does a drag from a selected unit carry the selection.
        carries: (id) => live.current.vs.selection.includes(id) && (live.current.core.registry.registrations[0]?.capabilities ?? []).some((c) => !!pickTypeOf(c as unknown as CapabilityRegistration)),
      }),
    [],
  );

  const contextAction = (point: Point, shift = false) => {
    const sel = ownVs.get().selection;
    const blocked: { label: string; reason: string; ids: readonly string[] }[] = [];
    let anyTarget = false;
    let firstPrompt: string | undefined;
    for (const cap of reg.capabilities ?? []) {
      const c = cap as unknown as CapabilityRegistration;
      const pt = pickTypeOf(c);
      if (!pt || reg.archetypes?.some((a) => a.createCapability === c.id)) continue;
      firstPrompt ??= c.arming?.prompt;
      const target = contract().pick(pt, point, view);
      if (!target) continue;
      anyTarget = true;
      // A mixed selection (G-RTS-62): in an RTS surface the order goes to the units that can take it instead of failing for all of them.
      const ids = realtimeMode && sel.length ? commandEntities(c, sel, view, ownVs.get().subgroup) : sel;
      if (realtimeMode && sel.length && !ids.length) continue;
      const el = explain(c, ids);
      if (!el.ok) {
        blocked.push({ label: c.label, reason: el.reason, ids: el.entityIds });
        continue;
      }
      const a = argsFor(c);
      if (!a.ok) {
        blocked.push({ label: c.label, reason: `${c.label} needs options first: open its card in the Commands box and fill them in.`, ids: [] });
        continue;
      }
      runArmed({ capability: c.id, label: c.label, pick: pt, args: withQueue(c, a.args, shift), origin: 'viewport', ...(realtimeMode ? { entityIds: ids } : {}) }, { type: pt, ...target });
      return;
    }
    const fail = (reason: string, ids: readonly string[] = []) =>
      setLast({ ok: false, capability: '-', label: 'Right-click', state: 'not sent', source: sourceLabel(core, domain, undefined), reason, origin: 'viewport', entityIds: ids });
    if (!sel.length) return fail('Nothing is selected. Click a unit or drag a box around some, then right-click where they should go.');
    if (blocked.length) {
      const [first, ...rest] = blocked;
      const more = rest.length ? ` Other commands here: ${rest.map((r) => `${r.label}: ${r.reason}`).join(' ')}` : '';
      return fail(`${first!.label} cannot run: ${first!.reason}${more}`, [...new Set(blocked.flatMap((r) => r.ids))]);
    }
    fail(anyTarget ? 'No command applies to that target.' : `There is nothing to command at that spot. ${firstPrompt ?? 'Right-click a target on the map.'}`);
  };

  const apply = (actions: PointerAction[]) => {
    for (const a of actions) {
      switch (a.type) {
        case 'select':
          select(a.ids);
          break;
        case 'add':
          select([...ownVs.get().selection, ...a.ids]);
          break;
        case 'toggle': {
          const cur = ownVs.get().selection;
          select(cur.includes(a.id) ? cur.filter((x) => x !== a.id) : [...cur, a.id]);
          break;
        }
        case 'clear':
          ownVs.set({ selection: [] });
          break;
        case 'drag':
          scheduleDrag(a.rect);
          break;
        case 'hover':
          setHover(a.id);
          break;
        case 'placeMove':
          setPlacePoint(a.point);
          break;
        case 'place':
          place(a.point, !!a.shift);
          break;
        case 'cancel':
          ownVs.set({ placing: null, cardPage: null });
          break;
        case 'context':
          contextAction(a.point, !!a.shift);
          break;
        case 'selectType': {
          const e = view.entity(a.id);
          if (!e) break;
          // "On screen": what the renderer says lies inside the viewport box (the whole box when its size is not known yet).
          const box = { x: 0, y: 0, w: size.w || 1e9, h: size.h || 1e9 };
          const same = contract().entitiesInRect(box, view).filter((id) => view.entity(id)?.archetype === e.archetype && (!options?.visibleTo || options.visibleTo(view.entity(id)!, view)));
          select(a.add ? [...ownVs.get().selection, ...same] : same);
          break;
        }
        case 'drop': {
          // Carry the selection to the point when some command can target it; otherwise this was an ordinary box select.
          const pointed = (reg.capabilities ?? []).some((c) => {
            const pt = pickTypeOf(c as unknown as CapabilityRegistration);
            return !!pt && !!contract().pick(pt, a.point, view);
          });
          if (pointed) contextAction(a.point);
          else select([...new Set(contract().entitiesInRect(a.rect, view))]);
          break;
        }
        case 'pick': {
          const armed = ownVs.get().armed;
          if (!armed?.pick) break;
          const t = contract().pick(armed.pick, a.point, view);
          if (!t) {
            const pickWord = armed.pick.replace(/-/g, ' ');
            setLast({ ok: false, capability: armed.capability, label: armed.label, state: 'not sent', source: sourceLabel(core, domain, core.registry.capability(domain, armed.capability)), reason: `Nothing to target at that spot. ${endSentence(armed.prompt ?? `Click a ${pickWord}`)} Esc cancels.`, origin: armed.origin, near: 'viewport' });
            break;
          }
          // Shift on the target click queues the order behind the current one and keeps the command armed for the next click (RTS surfaces).
          const armedCap = core.registry.capability(domain, armed.capability) as CapabilityRegistration | undefined;
          const queued = a.shift && armedCap && acceptsQueue(armedCap) ? { ...armed, args: withQueue(armedCap, armed.args ?? (defaultArgs(armedCap) as { args?: unknown }).args ?? {}, true) } : armed;
          ownVs.set({ armed: a.shift && realtimeMode ? armed : null });
          const res = runArmed(queued, { type: armed.pick, ...t });
          if (!res.ok && ownVs.get().last) ownVs.set({ last: { ...ownVs.get().last!, near: 'viewport' } });
          if (res.ok && ownVs.get().formCap === armed.capability) ownVs.set({ formCap: null });
          break;
        }
      }
    }
  };

  const local = (e: RPointerEvent | { clientX: number; clientY: number; shiftKey: boolean; ctrlKey?: boolean; metaKey?: boolean }) => {
    const r = boxRef.current?.getBoundingClientRect();
    const point = { x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0) };
    pointerAt.current = point;
    return { point, shift: e.shiftKey, ...(realtimeMode ? { ctrl: !!(e as { ctrlKey?: boolean }).ctrlKey || !!(e as { metaKey?: boolean }).metaKey, t: Date.now() } : {}) };
  };

  // ---------------------------------------------------------------- keyboard (control groups only while the surface has focus)
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return;
    if (handleHotkey(e)) return;
    if (e.key === 'Escape') {
      const v = ownVs.get();
      // One ordered list decides where Esc goes (escape.ts): placement, then menus and dialogs, then the overlay, then the selection.
      const target = escapeTarget({
        placing: !!v.placing,
        armed: !!v.armed,
        formOpen: !!v.formCap,
        helpOpen: v.helpOpen,
        keysOpen,
        confirming: !!confirmCap,
        cardPage: !!v.cardPage,
        overlayOpen: v.overlay !== null,
        selectionCount: v.selection.length,
        realtime: realtimeMode,
        hasEscMenu: !!options?.escOverlay && overlaySpecs.some((o) => o.id === options.escOverlay),
      });
      if (target === 'placing' || target === 'armed') ownVs.set({ armed: null, placing: null, cardPage: null });
      else if (target === 'keys') setKeysOpen(false);
      else if (target === 'form') closeForm();
      else if (target === 'help') ownVs.setHelp(false);
      else if (target === 'confirm') setConfirmCap(null);
      else if (target === 'page') ownVs.set({ cardPage: parentPage(options?.commandCard?.pages ?? [], v.cardPage!) || null });
      else if (target === 'overlay') ownVs.set({ overlay: null, overlayPauses: false });
      else if (target === 'selection') ownVs.set({ selection: [], subgroup: null });
      else if (target === 'open-menu') openOverlay(options!.escOverlay!);
      return;
    }
    if (histOn && (e.ctrlKey || e.metaKey) && !e.altKey && /^[zy]$/i.test(e.key)) {
      e.preventDefault();
      if (e.key.toLowerCase() === 'y' || e.shiftKey) redoLast();
      else undoLast();
      return;
    }
    // Shift+digit gives "!" in e.key, so an RTS surface (which uses Shift+N to add to a group) reads the digit from the key chord.
    const digit = realtimeMode ? chordOfEvent(e.nativeEvent).key : e.key;
    if (!/^[0-9]$/.test(digit) || e.altKey || e.metaKey) return;
    const n = Number(digit);
    if (e.ctrlKey) {
      e.preventDefault();
      if (ownVs.get().selection.length) ownVs.setGroup(n, ownVs.get().selection);
    } else if (e.shiftKey) {
      if (!realtimeMode) return;
      e.preventDefault();
      if (ownVs.get().selection.length) ownVs.setGroup(n, [...ownVs.group(n), ...ownVs.get().selection]);
    } else {
      const ids = ownVs.group(n);
      if (ids.length) select(ids);
      // A second press of the same group key inside the double-tap window centres the camera on the group (G-RTS-58).
      if (realtimeMode && ids.length) {
        const now = Date.now();
        const prev = lastGroupKey.current;
        lastGroupKey.current = { n, t: now };
        if (prev && prev.n === n && now - prev.t <= DOUBLE_TAP_MS) onGroupDoubleTap(ids);
      }
    }
  };

  // ---------------------------------------------------------------- keyboard on the map (the viewport box itself has focus)
  const kbMove = (p: Point) => {
    // shortcut: size 0 (no layout, e.g. jsdom) skips the clamp; real browsers always measure.
    const q = size.w > 0 ? { x: Math.max(0, Math.min(size.w, p.x)), y: Math.max(0, Math.min(size.h, p.y)) } : p;
    setKb(q);
    setHover(contract().hitTest(q, view));
    if (ownVs.get().placing) apply([{ type: 'placeMove', point: q }]);
  };
  const onMapKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Tab' && realtimeMode) {
      // Tab cycles the active subgroup of a mixed selection (G-RTS-62). With one kind selected it is the normal focus key, so keyboard users are never trapped.
      const subs = subgroupsOf(ownVs.get().selection, view);
      if (subs.length > 1) {
        e.preventDefault();
        const cur = ownVs.get().subgroup;
        const i = cur ? subs.indexOf(cur) : -1;
        ownVs.set({ subgroup: subs[(i + (e.shiftKey ? -1 : 1) + subs.length) % subs.length]! });
        return;
      }
    }
    const dir: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const cur = kb ?? { x: size.w / 2, y: size.h / 2 };
    const d = dir[e.key];
    if (d) {
      e.preventDefault();
      const step = e.shiftKey ? 96 : 24;
      kbMove({ x: cur.x + d[0] * step, y: cur.y + d[1] * step });
      return;
    }
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    const v = ownVs.get();
    if (v.placing) return apply([{ type: 'place', point: cur, ...(e.shiftKey ? { shift: true as const } : {}) }]);
    if (v.armed?.pick) return apply([{ type: 'pick', point: cur, button: 'left' }]);
    const id = contract().hitTest(cur, view);
    if (id) return select(e.shiftKey ? (v.selection.includes(id) ? v.selection.filter((x) => x !== id) : [...v.selection, id]) : [id]);
    pointerAt.current = cur;
    contextAction(cur); // like a right-click: send the selection to this spot
  };

  // ---------------------------------------------------------------- edge scroll (opt-in, G-RTS-58)
  const edgeOpt = options?.camera?.edgeScroll;
  const edgeOn = !!edgeOpt;
  const edgeCfg = typeof edgeOpt === 'object' ? edgeOpt : {};
  const over = useRef(false);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const edgeLoop = useRef<{ start(): void } | null>(null);
  useEffect(() => {
    if (!edgeOn) return;
    const margin = edgeCfg.margin ?? 24;
    const speed = edgeCfg.speed ?? 600;
    let raf = 0;
    let last: number | null = null;
    let running = false;
    const frame = (t: number) => {
      raf = 0;
      const v = edgeScrollVector(pointerAt.current, sizeRef.current, margin);
      // Only while the pointer is over the viewport and at an edge; the loop stops itself otherwise and restarts on the next move.
      if (!over.current || (!v.x && !v.y)) {
        running = false;
        last = null;
        return;
      }
      const dt = last === null ? 0 : Math.min(0.1, (t - last) / 1000);
      last = t;
      const z = cameraStore.get().zoom;
      cameraStore.panBy((v.x * speed * dt) / z, (v.y * speed * dt) / z);
      raf = window.requestAnimationFrame(frame);
    };
    edgeLoop.current = {
      start() {
        if (running || !over.current) return;
        running = true;
        last = null;
        raf = window.requestAnimationFrame(frame);
      },
    };
    const leave = () => void (over.current = false);
    window.addEventListener('blur', leave);
    return () => {
      window.removeEventListener('blur', leave);
      if (raf) window.cancelAnimationFrame(raf);
      over.current = false;
      edgeLoop.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edgeOn, edgeCfg.margin, edgeCfg.speed, cameraStore]);

  // ---------------------------------------------------------------- resize, minimap, probe
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const c = minimapRef.current;
    if (c && slot?.minimap) slot.minimap(c, view, { selection: vs.selection, themeId: theme });
  }, [slot, view, vs.selection, theme]);

  useEffect(() => {
    const probe: Record<string, unknown> = {
      domain: () => domain,
      state: () => JSON.parse(JSON.stringify(live.current.core.probe.state())),
      hash: () => live.current.core.probe.hash(),
      fullHash: () => live.current.core.probe.fullHash(),
      stats: () => ({ ...live.current.core.probe.stats() }),
      selection: () => [...ownVs.get().selection],
      groups: () => JSON.parse(JSON.stringify(ownVs.groups())),
      queue: () => JSON.parse(JSON.stringify(queueRows(live.current.core, { skipSystem: quiet }))),
      theme: () => themeRef.current,
      armed: () => JSON.parse(JSON.stringify(ownVs.get().armed ?? null)),
      placement: () => JSON.parse(JSON.stringify(ownVs.get().placing ?? null)),
      widgets: () => [...ownVs.get().openWidgets],
      playhead: () => ownVs.get().playhead,
      last: () => JSON.parse(JSON.stringify(ownVs.get().last ?? null)),
      // RTS surface state, read-only, for e2e (G-RTS-69): what the camera, clock, overlay, alerts, command card and keymap say now.
      surfaceCamera: () => ({ ...ownVs.camera.get() }),
      surfaceClock: () => ({ ...clockOf(ownVs.get()) }),
      surfaceOverlay: () => ownVs.get().overlay,
      surfaceAlerts: () => ownVs.alerts.list().map((a) => ({ text: a.text, kind: a.kind, count: a.count, at: a.at ?? null })),
      surfaceCard: () => {
        const c = probeExtra.current.card;
        return c ? { page: c.page, columns: c.columns, cells: c.cells.map((x) => ({ id: x.id, label: x.label, row: x.row, col: x.col, hotkey: probeExtra.current.chord(x) ?? null, reason: x.reason, entityIds: [...x.entityIds] })) } : null;
      },
      surfaceKeys: () => probeExtra.current.keys.bindings.map((b) => ({ id: b.id, chord: b.current, conflict: b.conflict })),
    };
    // Domain probes are read-only: they get a view, never a dispatcher. Built-in names win.
    // Results are cloned like the built-in names: a returned array or object must never be a live reference to authored state (F-4).
    for (const p of probesOf(core, domain)) if (!(p.name in probe)) probe[p.name] = (...args: unknown[]) => cloneResult(p.fn(live.current.core.view(), ...args));
    window.__dc = Object.freeze(probe);
    return () => {
      if (window.__dc === probe) delete window.__dc;
    };
  }, [core, domain, ownVs]);

  // ---------------------------------------------------------------- derived UI data
  const entitySel = vs.selection.map((id) => view.entity(id)).filter((e): e is NonNullable<typeof e> => !!e);
  const first = entitySel[0];
  const firstArch = first ? core.registry.archetype(domain, first.archetype) : undefined;
  const widgets = reg.widgets ?? [];
  const panels = panelsOf(core, domain);
  const shortcuts = shortcutsOf(core, domain);
  const help = helpOf(core, domain);
  const inspectorSpec = inspectorSpecOf(core, domain);
  const actor = core.getSession().actor;
  const creationCaps = new Set((reg.archetypes ?? []).map((a) => a.createCapability).filter(Boolean));
  const caps = useMemo(
    () => (reg.capabilities ?? []).map((c) => c as unknown as CapabilityRegistration).filter((c) => !new Set((reg.archetypes ?? []).map((a) => a.createCapability).filter(Boolean)).has(c.id) && c.card !== false),
    [reg],
  );
  // An empty palette is hidden (X2): nothing in this domain can be created.
  const canBuild = core.registry.searchArchetypes('', domain).length > 0;
  // Fog (G-RTS-61): the list shows only what the domain says the player can see.
  const entityRows = useMemo(
    () =>
      view
        .entities({ domain })
        .filter((e) => !options?.visibleTo || options.visibleTo(e, view))
        .map((e) => ({ id: e.id, name: e.label ?? e.id, kind: core.registry.archetype(domain, e.archetype)?.name ?? e.archetype })),
    [view, domain, options, core],
  );
  const toggleEntities = useCallback(() => ownVs.set({ entitiesOpen: !ownVs.get().entitiesOpen }), [ownVs]);
  const formCapReg = vs.formCap ? caps.find((c) => c.id === vs.formCap) : undefined;
  const openWidgetCmds = widgets.filter((w) => vs.openWidgets.includes(w.id)).flatMap((w) => w.provider?.commands ?? []);

  const setDraft = (cap: CapabilityRegistration, next: Record<string, unknown>) => ownVs.set({ argDrafts: { ...vs.argDrafts, [cap.id]: next } });
  const closeForm = () => ownVs.set({ formCap: null, armed: vs.armed && vs.armed.capability === vs.formCap ? null : vs.armed });
  /** Run (or arm) with validated args from the command form. */
  const submitForm = (cap: CapabilityRegistration, args: unknown) => {
    if (needsTarget(cap)) {
      arm({ capability: cap.id, label: cap.label, pick: pickTypeOf(cap), prompt: cap.arming?.prompt, args, origin: 'command-card', ...(playheadCaps.has(cap.id) ? { needsPlayhead: true } : {}) });
      return;
    }
    const res = dispatch({ capability: cap.id, entityIds: [...vs.selection], args }, 'command-card');
    if (res.ok) ownVs.set({ formCap: null });
  };
  /** The card needs its form first when the domain supplied its own argument UI, or when the schema has required fields. */
  const needsForm = (cap: CapabilityRegistration): boolean => !!argsUiOf(core, domain, cap.id) || (!argsFor(cap).ok && fieldsOf(cap).length > 0);
  const onCard = (cap: CapabilityRegistration) => {
    if (needsForm(cap)) {
      ownVs.set({ formCap: vs.formCap === cap.id ? null : cap.id });
      return;
    }
    const a = argsFor(cap);
    if (needsTarget(cap)) {
      arm({ capability: cap.id, label: cap.label, pick: pickTypeOf(cap), prompt: cap.arming?.prompt, args: a.ok ? a.args : undefined, origin: 'command-card', ...(playheadCaps.has(cap.id) ? { needsPlayhead: true } : {}) });
      return;
    }
    dispatch({ capability: cap.id, entityIds: [...vs.selection], args: a.ok ? a.args : undefined }, 'command-card');
  };

  // ---------------------------------------------------------------- RTS command card (G-RTS-52)
  // The disabled reasons on the card come from the live engine, which moves between journal syncs (a Train is paid at once, the next sync is
  // up to 2 s of game time away). So the card is also rebuilt when the engine tick moves, at most four times a second and never while paused.
  const [cardTick, setCardTick] = useState(0);
  useEffect(() => {
    if (!cardMode) return undefined;
    let last = tickRef.current?.();
    const id = window.setInterval(() => {
      const t = tickRef.current?.();
      if (t !== last) {
        last = t;
        setCardTick(t ?? -1);
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [cardMode]);
  const makeCard = () =>
    cardMode
      ? buildCard({
          reg,
          options,
          view,
          selection: vs.selection,
          actor,
          page: vs.cardPage,
          subgroup: vs.subgroup,
          archetypeName: archName,
          explain: (cap, ids) => explain(cap, ids),
          unmetArchetype: (a, ids) =>
            core.registry.unmetPrerequisite(domain, a.id, { command: { domain, capability: a.createCapability ?? '', entityIds: [...ids], args: {} }, args: {}, view, actor }),
        })
      : null;
  const makeCardRef = useRef(makeCard);
  makeCardRef.current = makeCard;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const cardModel = useMemo(makeCard, [cardMode, reg, options, view, vs.selection, vs.cardPage, vs.subgroup, cardTick]);
  // A card page belongs to the kind of unit it was opened for: when the selection changes to other kinds the card shows the root page again,
  // so a stale page never shows only "Back" (G-RTS-151). Same kinds, more or fewer units: the page stays.
  const selectedKinds = cardMode ? [...subgroupsOf(vs.selection, view)].sort().join('\u0000') : '';
  const kindsBefore = useRef(selectedKinds);
  useEffect(() => {
    if (kindsBefore.current === selectedKinds) return;
    kindsBefore.current = selectedKinds;
    if (ownVs.get().cardPage) ownVs.set({ cardPage: null });
  }, [selectedKinds, ownVs]);
  // A card page change unmounts the button that had focus, which would drop focus to <body> and kill every hotkey (G-RTS-152).
  const pageBefore = useRef(vs.cardPage);
  useEffect(() => {
    if (pageBefore.current === vs.cardPage) return;
    pageBefore.current = vs.cardPage;
    const at = document.activeElement;
    if (!at || at === document.body || rootRef.current?.querySelector('[data-testid="cc"]')?.contains(at)) rootRef.current?.focus();
  }, [vs.cardPage]);
  // The plain card checks every capability against the selection: do it once per journal change and selection, not once per render (G-RTS-67).
  const eligibilityMap = useMemo(
    () => (cardModel ? null : new Map(caps.map((c) => [c.id, explain(c, vs.selection)] as const))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cardModel, caps, view, vs.selection, vs.playhead],
  );
  // When several cards need exactly the same selection, explain the next step once above them.
  const sharedSelectionReason = useMemo(() => {
    if (realtimeMode || !eligibilityMap) return;
    const blocked = [...eligibilityMap.values()].filter((e) => !e.ok);
    const firstReason = blocked[0]?.reason;
    if (blocked.length > 1 && blocked.every((e) => e.fromSelection && e.reason === firstReason)) return firstReason;
  }, [eligibilityMap, realtimeMode]);

  // ---------------------------------------------------------------- hotkey layer (G-RTS-53, G-RTS-73)
  const keyLayer = realtimeMode;
  const onGroupDoubleTap = (ids: readonly string[]): void => void camera.centerOnEntities(ids);
  const settingsData = useSyncExternalStore(ownVs.settings.subscribe, ownVs.settings.get);
  const keySpecs = useMemo(
    () => (keyLayer ? collectBindings(reg, options, { history: histOn, extra: builtinBindings(options) }) : []),
    [keyLayer, reg, options],
  );
  const keymap = useMemo(() => buildKeymap(keySpecs, settingsData.keymap[domain] ?? {}), [keySpecs, settingsData, domain]);
  probeExtra.current = { card: cardModel, keys: keymap, chord: (c) => chordOfCell(c) };
  const activateCell = (cell: CardCell, mods: { shift: boolean }) => {
    if (cell.kind === 'back') return ownVs.set({ cardPage: parentPage(options?.commandCard?.pages ?? [], vs.cardPage ?? '') || null });
    if (cell.kind === 'page') return ownVs.set({ cardPage: cell.page!.id });
    const cap = cell.cap!;
    if (cap.irreversible && confirmCap !== cap.id) return setConfirmCap(cap.id);
    setConfirmCap(null);
    const a0 = argsFor(cap);
    const a = a0.ok ? { ok: true as const, args: withQueue(cap, a0.args, mods.shift) } : a0;
    const arch = (reg.archetypes ?? []).find((x) => x.createCapability === cap.id && x.placement);
    if (arch) {
      const params = parseParams(arch.paramsSchema, {});
      if (!params.ok) return setLast({ ok: false, capability: cap.id, label: cap.label, state: 'not placed', source: sourceLabel(core, domain, cap), reason: `${arch.name} needs options first: use the Build button.`, origin: 'command-card' });
      return ownVs.set({ placing: { archetypeId: arch.id, params: params.value, ...(mods.shift ? { keep: true } : {}) }, armed: null });
    }
    if (needsForm(cap)) return ownVs.set({ formCap: vs.formCap === cap.id ? null : cap.id });
    if (needsTarget(cap)) {
      return arm({ capability: cap.id, label: cap.label, pick: pickTypeOf(cap), prompt: cap.arming?.prompt, args: a.ok ? a.args : undefined, entityIds: cell.entityIds, origin: 'command-card' });
    }
    if (dispatch({ capability: cap.id, entityIds: [...cell.entityIds], args: a.ok ? a.args : undefined }, 'command-card').ok) backToRootPage();
  };
  const chordOfCell = (c: CardCell): string | undefined => {
    if (c.kind === 'back') return 'Esc';
    const b = keymap.bindings.find((x) => x.id === (c.kind === 'page' ? c.id : `card:${c.id}`));
    return b && !b.conflict ? b.current : undefined;
  };
  /** The surface's own keys: camera locations, go to selection, jump to alert, pan, zoom. */
  const runBuiltin = (id: string) => {
    const loc = /^builtin:camera-(save|recall)-(\d+)$/.exec(id);
    if (loc) {
      const n = Number(loc[2]);
      if (loc[1] === 'save') {
        camera.save(n);
        alerts.notify({ text: `Camera location ${n} saved.` });
      } else if (!camera.recall(n)) alerts.notify({ text: `Camera location ${n} is empty. Save the view you are looking at with ${keymap.bindings.find((b) => b.id === `builtin:camera-save-${n}`)?.current ?? 'Shift+F' + (n + 1)}.` });
      return;
    }
    const step = 120 / camera.get().zoom;
    switch (id) {
      case 'builtin:camera-center':
        if (!camera.centerOnSelection()) alerts.notify({ text: vs.selection.length ? 'The selection has no place on the map to go to.' : 'Nothing is selected to go to. Select a unit first.' });
        break;
      case 'builtin:camera-alert':
        if (!camera.jumpToAlert()) alerts.notify({ text: 'No alert has a place on the map to jump to.' });
        break;
      case 'builtin:camera-left':
        camera.panBy(-step, 0);
        break;
      case 'builtin:camera-right':
        camera.panBy(step, 0);
        break;
      case 'builtin:camera-up':
        camera.panBy(0, -step);
        break;
      case 'builtin:camera-down':
        camera.panBy(0, step);
        break;
      case 'builtin:camera-zoom-in':
        camera.zoomBy(camera.limits.step);
        break;
      case 'builtin:camera-zoom-out':
        camera.zoomBy(1 / camera.limits.step);
        break;
      case 'builtin:clock-toggle':
        ownVs.set({ paused: !ownVs.get().paused });
        break;
    }
  };
  /** Turns a keydown into the command it means. Returns true when it was used (the caller then stops). */
  const handleHotkey = (e: KeyboardEvent<HTMLDivElement>): boolean => {
    if (!keyLayer || e.defaultPrevented || isTypingTarget(e.target)) return false;
    if (vs.helpOpen || vs.formCap || resetOpen || keysOpen) return false; // a dialog has the keyboard
    const chord = chordOfEvent(e.nativeEvent);
    if ((chord.key === 'space' || chord.key === 'enter') && isActivationTarget(e.target)) return false;
    const ctxs = ['global', `page:${vs.cardPage ?? ''}`];
    let b = keymap.lookup(chord, ctxs);
    let queued = false;
    if (!b && chord.shift) {
      // Shift + a command's key queues it behind the current order (G-RTS-57).
      const plain = keymap.lookup({ ...chord, shift: false }, ctxs);
      if (plain?.id.startsWith('card:')) (b = plain), (queued = true);
    }
    if (!b || b.fixed) return false;
    if (b.id.startsWith('builtin:')) runBuiltin(b.id);
    else if (b.id.startsWith('domain:')) {
      options?.hotkeys?.find((h) => `domain:${h.id}` === b!.id)?.run(api);
    } else {
      const cellOf = (m: typeof cardModel) => m?.cells.find((c) => (c.kind === 'page' ? c.id : `card:${c.id}`) === b!.id);
      let cell = cellOf(cardModel);
      // A refusal on the card may be older than the engine (a Train was paid after the card was built): ask the live engine once more.
      if (cell?.reason) cell = cellOf(makeCardRef.current()) ?? cell;
      if (!cell) return false; // not on the card for this selection: the key does nothing
      if (cell.reason) {
        setLast({ ok: false, capability: cell.id, label: cell.label, state: 'not sent', source: sourceLabel(core, domain, cell.cap), reason: cell.reason, origin: 'command-card', entityIds: cell.entityIds });
      } else activateCell(cell, { shift: queued });
    }
    e.preventDefault();
    return true;
  };

  const submitTyped = (text: string) => {
    const r = parseShortcut(text, shortcuts, { view, selection: vs.selection, group: (n) => ownVs.group(n).filter(selectable), playhead: vs.playhead });
    if (r.kind === 'select') select(r.ids);
    else if (r.kind === 'command') {
      if (r.result.ok) dispatch(r.result.command, 'typed');
      else setLast({ ok: false, capability: '-', label: 'Command shortcut', state: 'rejected', source: sourceLabel(core, domain, undefined), reason: r.result.error, origin: 'typed' });
    } else setLast({ ok: false, capability: '-', label: 'Command shortcut', state: 'not sent', source: sourceLabel(core, domain, undefined), reason: `“${text}” is not a command shortcut.${shortcuts.flatMap((x) => x.examples)[0] ? ` Try: ${shortcuts.flatMap((x) => x.examples)[0]}` : ' Try: group 1'}`, origin: 'typed' });
  };
  const submitRef = useRef(submitTyped);
  submitRef.current = submitTyped;
  const onSubmitTyped = useCallback((text: string) => submitRef.current(text), []);

  const toggleWidget = (id: string) => ownVs.set({ openWidgets: vs.openWidgets.includes(id) ? vs.openWidgets.filter((w) => w !== id) : [...vs.openWidgets, id] });
  // HUD sizing (G-RTS-59): the minimap box and the selection grid come from the domain's options.
  const miniCfg = options?.hud?.minimap;
  const mini = { w: miniCfg?.width ?? 160, h: Math.round((miniCfg?.width ?? 160) / (miniCfg?.aspect ?? 4 / 3)) };
  const gridCfg = typeof options?.hud?.selectionGrid === 'object' ? options.hud.selectionGrid : {};
  const gridOn = !!options?.hud?.selectionGrid;
  const hudStyle = options?.hud ? ({ '--dc-minimap-w': `${mini.w + 20}px`, '--dc-minimap-h': `${mini.h}px`, '--dc-minimap-ar': String(mini.w / mini.h) } as React.CSSProperties) : undefined;
  const renderPanels = (slotName: string) =>
    panels.filter((p) => p.slot === slotName).map((p) => (
      <div key={p.id} data-testid={`panel-${p.id}`} data-slot={slotName}>
        <PanelHost Comp={p.component} api={api} />
      </div>
    ));

  const last = vs.last;
  const hint = computeHint({
    selectionCount: vs.selection.length,
    armed: vs.armed?.pick ? { label: vs.armed.label, prompt: vs.armed.prompt, pick: vs.armed.pick } : null,
    placing: vs.placing ? (archetype?.name ?? vs.placing.archetypeId) : null,
    result: shownResult,
    help,
  });
  const armedCap = vs.armed?.pick ? core.registry.capability(domain, vs.armed.capability) : undefined;
  const armedLabel = vs.armed?.pick ? `${vs.armed.label}: ${vs.armed.prompt ?? `click a ${vs.armed.pick}`}${armedCap?.irreversible ? ` ${armedCap.irreversible}` : ''}` : null;

  /** RTS layout: the map fills the window, resources on top, minimap, selection and commands in a bottom band, the rest in a drawer. */
  const layoutRealtime = !!options && options.layout !== 'stacked';
  // On a narrow stage, read the guide first. Mounting the domain dialog afterwards also gives it keyboard focus.
  const guideCoversStage = vs.helpOpen && (size.w ? size.w <= 760 : globalThis.matchMedia?.('(max-width: 760px)').matches);
  const helpToggle = (
    <button className="dc-btn dc-help-btn" data-testid="help-toggle" aria-label="Help" aria-pressed={vs.helpOpen} title="How to select and command units" onClick={() => ownVs.setHelp(!vs.helpOpen)}>?</button>
  );
  const hintBar = (withHelp: boolean) => (
    <div className="dc-panel dc-hint" data-testid="hint-bar" data-hint-kind={hint.kind} data-hint-source={hint.source} aria-live="polite">
      {withHelp && <span className="dc-hint-mode">{{ idle: 'Select', selected: 'Direct', armed: 'Target', placing: 'Place', result: 'Result' }[hint.kind]}</span>}
      <span className="dc-hint-text" data-testid="hint-text">{hint.text}</span>
      {(hint.kind === 'armed' || hint.kind === 'placing') && (
        <button className="dc-btn" data-testid="hint-cancel" onClick={() => ownVs.set({ armed: null, placing: null, cardPage: null })}>Cancel</button>
      )}
      {withHelp && helpToggle}
    </div>
  );
  const inspectorEl = (
    <div className="dc-panel dc-inspector" data-testid="inspector" data-entity-id={first?.id ?? ''} data-selected-ids={vs.selection.join(',')}>
      <h3 className="dc-title">Inspector</h3>
      {first ? (
        <>
          {entitySel.length > 1 && (
            <div data-testid="inspector-multi">
              {realtimeMode && entitySel.length > 8 ? `${entitySel.slice(0, 8).map((e) => e.label ?? e.id).join(', ')} and ${entitySel.length - 8} more` : entitySel.map((e) => e.label ?? e.id).join(', ')}
            </div>
          )}
          <dl className="dc-kv" hidden={inspectorSpec.hideGrid}>
            {!inspectorSpec.hideId && (
              <>
                <dt>id</dt>
                <dd data-testid="inspector-id">{inspectorSpec.displayId?.(first, view) ?? first.id}</dd>
              </>
            )}
            <dt>name</dt>
            <dd>{first.label ?? first.id}</dd>
            <dt>type</dt>
            <dd>{firstArch?.name ?? first.archetype}</dd>
            {Object.entries(first.props)
              .filter(([k]) => !inspectorSpec.hideProps?.includes(k))
              .map(([k, v]) => (
                <Prop key={k} k={k} v={v} />
              ))}
            {view.edges({ from: first.id }).map((e) => (
              <Prop key={e.id} k={e.type} v={`-> ${e.to}`} />
            ))}
            {view.edges({ to: first.id }).map((e) => (
              <Prop key={e.id} k={`${e.type} (in)`} v={`<- ${e.from}`} />
            ))}
          </dl>
        </>
      ) : (
        <p className="dc-inspector-empty dc-dim" data-testid="inspector-empty">Select an entity on the map or in the Entities list to inspect it.</p>
      )}
      {renderPanels('inspector')}
    </div>
  );
  const drawerItem = (id: keyof typeof drawer, node: React.ReactNode) =>
    layoutRealtime ? (
      <div className="dc-drawer-item" id={`dc-drawer-${id}`} data-open={String(drawer[id])}>
        {node}
      </div>
    ) : (
      node
    );
  const alertsView = realtimeMode && (
    <AlertsView
      feed={alerts}
      show={options?.alerts && !layoutRealtime ? 4 : 3}
      muted={options?.alerts?.sound ? settingsData.muted : null}
      onMute={(m) => ownVs.settings.setMuted(m)}
      onGo={(a) => a.at && cameraStore.centerOn(a.at)}
    />
  );
  const engineBanner = engineIssue && (
    <div className="dc-panel dc-banner-row" role="alert" data-testid="engine-banner">
      <strong>The game and its saved record disagree.</strong> {engineIssue.message ?? 'The saved record is kept as the truth and play continues from it.'}
    </div>
  );
  const hudTopPanels = panels.some((p) => p.slot === 'hud-top');
  const resultEl = (
    <div
      className="dc-result"
      data-testid="result"
      data-ok={last ? String(last.ok) : ''}
      data-outcome={last?.state ?? ''}
      data-source={last?.source ?? ''}
      data-capability={last?.capability ?? ''}
      data-origin={last?.origin ?? ''}
      role="status"
      tabIndex={last && !layoutRealtime ? 0 : undefined}
      aria-label={last && !layoutRealtime ? 'Command result' : undefined}
    >
      {last ? (
        <>
          <strong>{last.label}</strong> · {last.state} · <span data-testid="result-source">{last.source}</span>
          {last.reason ? <> · <span data-testid="result-reason">{last.reason}</span></> : null}
        </>
      ) : layoutRealtime ? (
        <span style={{ color: 'var(--dc-text-dim)' }}>No commands yet. Select a unit, then use the Commands box or right-click the map.</span>
      ) : null}
    </div>
  );
  const historyNote = !histOn && (
    <small className="dc-dim" data-testid="history-off" title="Orders in this game cannot be taken back.">
      Orders are final here, so there is no Undo.
    </small>
  );

  return (
    <div
      ref={rootRef}
      className="dc-surface"
      tabIndex={0}
      role="region"
      aria-label={`${reg.label ?? domain} control surface`}
      data-testid="surface"
      data-theme={theme}
      data-layout={layoutRealtime ? 'realtime' : undefined}
      data-domain={domain}
      data-selected-ids={vs.selection.join(',')}
      data-armed={vs.armed?.pick ? vs.armed.capability : ''}
      data-hint={hint.kind}
      data-flagged-ids={flagged.join(',')}
      onKeyDown={onKeyDown}
      // A browser allows sound only after the player has used the page: remember the first press or key.
      onPointerDownCapture={() => alerts.markGesture()}
      onKeyDownCapture={() => alerts.markGesture()}
    >
      <header className="dc-top dc-panel" data-testid="toolbar">
        <strong className="dc-world-name">{slot?.title ?? reg.label ?? domain}</strong>
        {canBuild && (
          <button className="dc-btn" data-testid="palette-toggle" aria-pressed={paletteOpen} onClick={() => setPaletteOpen((o) => !o)}>
            Build
          </button>
        )}
        <div data-testid="widget-toolbar" style={{ display: 'flex', gap: 4 }}>
          {widgets.map((w) => (
            <button key={w.id} className="dc-btn" data-testid={`widget-toggle-${w.id}`} aria-pressed={vs.openWidgets.includes(w.id)} onClick={() => toggleWidget(w.id)}>
              {w.title}
            </button>
          ))}
        </div>
        {!layoutRealtime && historyNote}
        {histOn && (
        <div className="dc-undo" role="group" aria-label="Undo and redo">
          <button className="dc-btn" data-testid="undo-last" disabled={undoPlan.kind !== 'undo'} onClick={undoLast} title="Undo the last command (Ctrl+Z)">
            Undo
          </button>
          <button className="dc-btn" data-testid="redo-last" disabled={vs.redo.length === 0} onClick={redoLast} title="Redo (Ctrl+Shift+Z)">
            Redo
          </button>
          <small className="dc-dim" data-testid="undo-note" data-undo={undoPlan.kind}>
            {undoPlan.kind === 'undo' ? `Undo: ${undoPlan.label}` : undoPlan.reason}
            {vs.redo.length ? ` · Redo: ${vs.redo.at(-1)!.label}` : ''}
          </small>
        </div>
        )}
        {keyLayer && (
          <button className="dc-btn" data-testid="keys-open" aria-haspopup="dialog" title="See and change the keys" onClick={() => setKeysOpen(true)}>
            Keys
          </button>
        )}
        {renderPanels('toolbar')}
        {options?.clock && (
          <ClockControls
            paused={clockNow.paused}
            speed={clockNow.speed}
            speeds={typeof options.clock === 'object' ? (options.clock.speeds ?? [1, 2, 4]) : [1, 2, 4]}
            pausedByOverlay={!vs.paused && clockNow.paused}
            onPause={(p) => ownVs.set({ paused: p })}
            onSpeed={(sp) => api.clock.setSpeed(sp)}
          />
        )}
        {renderPanels('controls')}
        {layoutRealtime && hudTopPanels && <div className="dc-hudtop" data-testid="hud-top">{renderPanels('hud-top')}</div>}
        <span className="dc-spacer" />
        {layoutRealtime && (
          <div className="dc-drawer-toggles" role="group" aria-label="Panels">
            {(
              [
                ['orders', 'Orders', 'Type an order, and read the last result'],
                ['queue', 'Queue', 'Every command and how it went'],
                ['entities', 'Units', 'List of units and buildings, a keyboard way to select'],
                ['details', 'Details', 'Facts about the first selected unit'],
              ] as const
            ).map(([id, label, hintText]) => (
              <button
                key={id}
                type="button"
                className="dc-btn"
                data-testid={`drawer-toggle-${id}`}
                aria-pressed={drawer[id]}
                aria-controls={`dc-drawer-${id}`}
                title={hintText}
                onClick={() => {
                  const on = !drawer[id];
                  setDrawer({ ...drawer, [id]: on });
                  if (on && id === 'entities') ownVs.set({ entitiesOpen: true });
                  if (on && id === 'queue') ownVs.set({ queueCollapsed: false });
                }}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {layoutRealtime && helpToggle}
        {onReset && (
          <button className="dc-btn" data-testid="reset-open" aria-haspopup="dialog" title="Start a new session in this domain (asks first)" onClick={() => setResetOpen(true)}>
            {resetLabel}
          </button>
        )}
        <div data-testid="clock-slot" style={{ display: 'flex', gap: 4 }}>{renderPanels('clock')}</div>
      </header>

      {layoutRealtime ? null : realtimeMode || engineIssue ? (
        // Strips share the second grid row, so the surface layout does not shift when one appears.
        <div className="dc-strips">
          {hudTopPanels && (
            <div className="dc-panel dc-hudtop" data-testid="hud-top">
              {renderPanels('hud-top')}
            </div>
          )}
          {hintBar(true)}
          {alertsView}
          {engineBanner}
        </div>
      ) : (
        hintBar(true)
      )}
      {vs.helpOpen && (
        <HelpPanel
          domainLabel={reg.label ?? domain}
          help={help}
          shortcuts={shortcuts}
          onClose={() => ownVs.setHelp(false)}
          returnFocus={() => boxRef.current?.focus()}
          history={histOn}
          {...(keyLayer ? { gestures: GESTURE_HELP } : {})}
          {...(keyLayer ? { keys: helpSections(keymap.bindings, (pg) => options?.commandCard?.pages?.find((x) => x.id === pg)?.label ?? pg), onOpenKeys: () => (ownVs.setHelp(false), setKeysOpen(true)) } : {})}
        />
      )}
      {keysOpen && <KeymapSettings domain={domain} specs={keySpecs} keymap={keymap} settings={ownVs.settings} onClose={() => setKeysOpen(false)} returnFocus={() => boxRef.current?.focus()} />}

      <div className="dc-main" data-drawer={layoutRealtime ? String(Object.values(drawer).some(Boolean)) : undefined}>
        <div className="dc-center">
          <div
            ref={boxRef}
            id="dc-map"
            className="dc-viewport dc-panel"
            data-testid="viewport"
            data-armed={vs.armed?.pick ? 'true' : 'false'}
            data-placing={vs.placing ? 'true' : 'false'}
            data-hover={hover ?? ''}
            tabIndex={0}
            role="group"
            aria-roledescription="map"
            aria-label={`${reg.label ?? domain} map. Arrow keys move the crosshair, Enter selects or commands, Shift+Enter adds to the selection, Escape cancels. The Entities list is a keyboard alternative.`}
            onKeyDown={onMapKey}
            onFocus={(e) => {
              if (e.target !== e.currentTarget) return;
              let visible = true;
              try {
                visible = e.currentTarget.matches(':focus-visible');
              } catch {
                /* old engines: show it */
              }
              setKbShown(visible);
              if (visible && !kb) setKb({ x: size.w / 2, y: size.h / 2 });
            }}
            onBlur={(e) => {
              if (e.target === e.currentTarget) setKbShown(false);
            }}
            onPointerDown={(e) => {
              rootRef.current?.focus({ preventScroll: true });
              if (e.button !== 0) return;
              try {
                e.currentTarget.setPointerCapture?.(e.pointerId);
              } catch {
                /* synthetic pointers have no capture */
              }
              apply(machine.down(local(e)));
            }}
            onPointerEnter={() => {
              over.current = true;
            }}
            onPointerMove={(e) => {
              apply(machine.move(local(e)));
              if (edgeOn) {
                over.current = true;
                const v = edgeScrollVector(pointerAt.current, sizeRef.current, edgeCfg.margin ?? 24);
                if (v.x || v.y) edgeLoop.current?.start();
              }
            }}
            onPointerUp={(e) => {
              if (e.button === 0) apply(machine.up(local(e)));
            }}
            onPointerLeave={() => {
              over.current = false;
              apply(machine.leave());
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              apply(machine.contextmenu(local(e)));
            }}
          >
            <div className="dc-viewport-inner">
              {Renderer ? (
                <Suspense fallback={null}>
                <RendererHost
                  Renderer={Renderer}
                  store={cameraStore}
                  view={view}
                  domain={domain}
                  selection={vs.selection}
                  hover={hover}
                  flagged={flagged}
                  dragRect={dragRect}
                  armed={vs.armed}
                  placement={placement}
                  playhead={vs.playhead}
                  setPlayhead={setPlayheadStable}
                  themeId={theme}
                  size={size}
                  pointer={kbShown ? kb : null}
                  bindContract={bindContract}
                  dispatch={viewportDispatch}
                  minimapCanvas={minimapCanvas}
                  camera={camera}
                  alerts={alerts}
                />
                </Suspense>
              ) : (
                <div data-testid="no-renderer" style={{ padding: 12 }}>No viewport renderer registered for {domain}.</div>
              )}
            </div>
            {kbShown && kb && <div className="dc-kbcursor" data-testid="kb-cursor" aria-hidden="true" style={{ left: kb.x, top: kb.y }} />}
            {dragRect && <div className="dc-dragbox" data-testid="dragbox" style={{ left: dragRect.x, top: dragRect.y, width: dragRect.w, height: dragRect.h }} />}
            {armedLabel && (
              <div className="dc-panel dc-banner" data-testid="armed-banner" data-capability={vs.armed?.capability}>
                {armedLabel} (Esc cancels)
              </div>
            )}
            {placement?.world && archetype && contract().toViewport && contract().footprint && (() => {
              // The surface draws the ghost when the renderer says where and how big (toViewport + footprint); otherwise the renderer draws it from `placement`.
              const at = contract().toViewport!(placement.world!, view);
              const box = contract().footprint!(archetype.id, placement.params, view);
              return <div className="dc-ghost" data-testid="placement-ghost" data-valid={String(!!placement.preview?.valid)} aria-hidden="true" style={{ left: at.x, top: at.y, width: box.w, height: box.h }} />;
            })()}
            {placement && (
              <div className="dc-panel dc-banner" data-testid="placement-preview" data-valid={placement.preview ? String(placement.preview.valid) : 'pending'} style={{ top: armedLabel ? 36 : 8 }}>
                {placement.preview ? (placement.preview.valid ? 'Valid placement' : `Invalid: ${placement.preview.reason}`) : 'Move over the map to preview'}
              </div>
            )}
            {failure && (failure.origin === 'viewport' || failure.near === 'viewport') && (
              <div
                className="dc-panel dc-toast"
                role="alert"
                data-testid="failure-toast"
                style={{ left: Math.max(8, Math.min(pointerAt.current.x + 12, Math.max(8, size.w - 300))), top: Math.max(8, Math.min(pointerAt.current.y + 12, Math.max(8, size.h - 90))) }}
              >
                <strong>{failure.label}: {failure.state}.</strong> {failure.reason}
              </div>
            )}
            {!guideCoversStage && vs.overlay && overlaySpecs.find((o) => o.id === vs.overlay) && (
              <OverlayFrame
                key={vs.overlay}
                spec={overlaySpecs.find((o) => o.id === vs.overlay)!}
                api={api}
                close={api.overlay.close}
                returnFocus={() => boxRef.current?.focus()}
              />
            )}
            {paletteOpen && (
              <Palette
                reasonOf={(id) =>
                  core.registry.unmetPrerequisite(domain, id, { command: { domain, capability: core.registry.archetype(domain, id)?.createCapability ?? '', entityIds: [...vs.selection], args: {} }, args: {}, view, actor: core.getSession().actor })
                }
                core={core}
                domain={domain}
                viewState={ownVs}
                placing={vs.placing}
                dispatchCreate={(c) => dispatch(c, 'command-card')}
                onClose={() => setPaletteOpen(false)}
                returnFocus={() => boxRef.current?.focus()}
              />
            )}
          </div>

          <div className="dc-widgets" data-testid="widgets">
            {widgets
              .filter((w) => vs.openWidgets.includes(w.id))
              .map((w) => {
                const W = w.component as SurfaceWidgetComponent | undefined;
                return (
                  <section key={w.id} className="dc-panel dc-widget" data-testid={`widget-${w.id}`} data-slot={w.slot}>
                    <div className="dc-widget-head">
                      <h3 className="dc-title">{w.title}</h3>
                      <button className="dc-btn" data-testid={`widget-close-${w.id}`} onClick={() => toggleWidget(w.id)}>Close</button>
                    </div>
                    {W ? <W api={api} provider={w.provider} close={() => toggleWidget(w.id)} /> : <div>Widget {w.id} has no component.</div>}
                  </section>
                );
              })}
          </div>

          {layoutRealtime ? (
            // RTS layout: the last result and the hint are drawn over the foot of the map (a log of messages); the typed box lives in the drawer.
            <div className="dc-msgs" data-testid="messages">
              {engineBanner}
              {alertsView}
              {resultEl}
              {hintBar(false)}
            </div>
          ) : (
            <div className="dc-panel dc-shortcut-console">
              <ShortcutsForm placeholder={shortcuts.flatMap((x) => x.examples)[0] ?? 'group 1'} onSubmit={onSubmitTyped} />
              {resultEl}
            </div>
          )}
        </div>

        <aside className="dc-side" role="complementary" aria-label="Queue, entities and domain panels" data-open={layoutRealtime ? String(Object.values(drawer).some(Boolean)) : undefined}>
          {layoutRealtime &&
            drawerItem('orders', (
              <div className="dc-panel dc-orders">
                <h3 className="dc-title">Orders</h3>
                {historyNote}
                <ShortcutsForm placeholder={shortcuts.flatMap((x) => x.examples)[0] ?? 'group 1'} onSubmit={onSubmitTyped} />
              </div>
            ))}
          {layoutRealtime && drawerItem('details', inspectorEl)}
          {drawerItem('queue', (
          <QueuePanel
            core={core}
            domain={domain}
            view={view}
            rows={rows}
            hidden={vs.queueHidden}
            collapsed={vs.queueCollapsed}
            onUndo={undo}
            onHide={hideRows}
            onShowAll={showAllRows}
            onToggleCollapse={toggleQueue}
          />
          ))}
          {drawerItem('entities', (
          <EntityList
            rows={entityRows}
            selection={vs.selection}
            flagged={flagged}
            open={vs.entitiesOpen}
            onToggleOpen={toggleEntities}
            onSelect={select}
          />
          ))}
          {renderPanels('side')}
        </aside>
      </div>

      <footer className="dc-hud" data-testid="hud" data-hud={realtimeMode ? 'realtime' : undefined} data-selected-count={vs.selection.length} style={hudStyle}>
        <div className="dc-panel dc-minimap" data-testid="minimap">
          <h3 className="dc-title">Minimap</h3>
          <canvas ref={minimapRef} width={mini.w} height={mini.h} role="img" aria-label="Minimap of the whole map" />
          {renderPanels('minimap-extra')}
        </div>
        <div
          className="dc-panel dc-portrait"
          data-testid="portrait"
          data-entity-id={first?.id ?? ''}
          // The band is a fixed height, so a long unit description scrolls here: a scrolling box has to be reachable by keyboard.
          {...(layoutRealtime ? { tabIndex: 0, role: 'group', 'aria-label': 'Selection' } : {})}
        >
          {!layoutRealtime && <h3 className="dc-title">{entitySel.length > 1 ? `${entitySel.length} selected` : 'Selection'}</h3>}
          {(gridOn || !realtimeMode) && entitySel.length > 1 ? (
            <SelectionGrid
              cells={entitySel.map((e) => ({ id: e.id, name: e.label ?? e.id, kind: archName(e.archetype), icon: core.registry.archetype(domain, e.archetype)?.art.portrait, flagged: flagged.includes(e.id) }))}
              max={gridCfg.max ?? SELECTION_GRID_MAX}
              columns={gridCfg.columns ?? (realtimeMode ? 6 : 1)}
              theme={realtimeMode ? undefined : theme}
              onPick={(id, shift) => select(shift ? vs.selection.filter((x) => x !== id) : [id])}
            />
          ) : first ? (
            <>
              <Art src={firstArch?.art.portrait} label={first.label ?? first.id} seed={first.id} themeId={theme} kind="portrait" />
              <strong>{first.label ?? first.id}</strong>
              <small>{entitySel.length > 1 ? `${entitySel.length} selected` : (firstArch?.name ?? first.archetype)}</small>
            </>
          ) : (
            <>
              <span className="dc-art" data-art="portrait">
                {theme === 'skeleton-crew' ? <SkeletalPortrait seed="idle" /> : <span className="dc-art-initials">-</span>}
              </span>
              <small>No selection</small>
            </>
          )}
          {renderPanels('selection')}
        </div>
        {!layoutRealtime && inspectorEl}
        <div className="dc-panel dc-card" data-testid="command-card" data-selected={vs.selection.length} aria-label="Commands">
          <h3 className="dc-title dc-card-title">Commands</h3>
          {sharedSelectionReason && <p className="dc-card-guidance">{sharedSelectionReason}</p>}
          {failure && failure.origin !== 'viewport' && failure.near !== 'viewport' && failure.origin !== 'typed' && (
            <div className="dc-err dc-card-note" role="alert" data-testid="card-note">
              {failure.label}: {failure.reason}
            </div>
          )}
          {cardModel && (
            <CommandCard
              model={cardModel}
              chordOf={chordOfCell}
              confirming={confirmCap}
              armed={vs.armed?.capability ?? null}
              archetypeName={archName}
              ticksPerSecond={options?.commandCard?.ticksPerSecond}
              onActivate={activateCell}
              onSubgroup={(a) => ownVs.set({ subgroup: a })}
            />
          )}
          {!cardModel && caps.map((cap) => {
            const ex = eligibilityMap?.get(cap.id) ?? explain(cap, vs.selection);
            const elig: true | string = ex.ok ? true : ex.reason;
            const a = argsFor(cap);
            const custom = !!argsUiOf(core, domain, cap.id);
            const form = needsForm(cap);
            const fields = fieldsOf(cap);
            const targetless = !needsTarget(cap);
            const unusable = targetless && !a.ok && !form;
            const label = needsTarget(cap) ? (cap.arming?.cardLabel ?? `${cap.label}…`) : form ? `${cap.label}…` : cap.label;
            const sharesReason = !ex.ok && !!sharedSelectionReason;
            return (
              <span className="dc-card-cell" key={cap.id}>
                <button
                  className="dc-btn"
                  data-testid={`card-${cap.id}`}
                  data-eligible={String(elig === true)}
                  data-armed={String(vs.armed?.capability === cap.id)}
                  data-reason={elig === true ? undefined : elig}
                  aria-label={sharesReason ? `${label} Unavailable${cap.irreversible ? ' Cannot be undone' : ''}. ${sharedSelectionReason}` : undefined}
                  aria-expanded={form ? vs.formCap === cap.id : undefined}
                  // A card that opens a form is switched off while the selection cannot work with it; the reason is printed on the card and in the tooltip (X3).
                  disabled={unusable || (form && !ex.ok && !!ex.fromSelection)}
                  title={
                    elig !== true
                      ? `Not available yet: ${elig}`
                      : cap.irreversible
                        ? `${cap.label}. ${cap.irreversible}`
                      : unusable
                        ? 'This command needs details the card cannot collect; use the domain panel'
                        : form
                          ? `${cap.label}: opens a form for its options`
                          : needsTarget(cap)
                            ? (cap.arming?.prompt ?? `${cap.label}: click, then click a ${pickTypeOf(cap)}`)
                            : cap.label
                  }
                  onClick={() => onCard(cap)}
                >
                  {label}
                  <small hidden={sharesReason}>{elig === true ? (unusable ? 'needs options' : form ? 'set options first' : needsTarget(cap) ? 'then click the target' : 'ready') : elig}</small>
                  {sharesReason && <small>Unavailable</small>}
                  {cap.irreversible && <small className="dc-irrev" data-testid={`card-irreversible-${cap.id}`}>Cannot be undone</small>}
                </button>
                {fields.length > 0 && !custom && !form && (
                  <button
                    className="dc-btn dc-opts"
                    data-testid={`card-options-${cap.id}`}
                    aria-label={`Options for ${cap.label}`}
                    aria-pressed={vs.formCap === cap.id}
                    title={`Set options for ${cap.label} before running it`}
                    onClick={() => ownVs.set({ formCap: vs.formCap === cap.id ? null : cap.id })}
                  >
                    Options
                  </button>
                )}
              </span>
            );
          })}
          {openWidgetCmds.map((c) => (
            <button
              key={`w-${c.capability}`}
              className="dc-btn"
              data-testid={`card-widget-${c.capability}`}
              data-eligible="true"
              data-armed={String(vs.armed?.capability === c.capability)}
              onClick={() => arm({ capability: c.capability, label: c.label, pick: c.arming?.pick, needsPlayhead: c.needsPlayhead, origin: 'widget' })}
            >
              {c.label}
              <small>widget</small>
            </button>
          ))}
        </div>
      </footer>
      {resetOpen && onReset && (
        <ResetDialog
          core={core}
          domain={domain}
          label={resetLabel}
          {...(rawStored ? { rawStored } : {})}
          onCancel={() => {
            setResetOpen(false);
            rootRef.current?.focus();
          }}
          onConfirm={() => {
            setResetOpen(false);
            rootRef.current?.focus();
            onReset();
          }}
        />
      )}
      {formCapReg && (
        <CommandForm
          key={formCapReg.id}
          cap={formCapReg}
          custom={argsUiOf(core, domain, formCapReg.id)}
          api={api}
          view={view}
          selection={vs.selection}
          values={draftOf(formCapReg, vs.argDrafts)}
          onChange={(next) => setDraft(formCapReg, next)}
          pick={needsTarget(formCapReg) ? pickTypeOf(formCapReg) : undefined}
          armedPick={vs.armed?.capability === formCapReg.id ? vs.armed.pick : undefined}
          blocked={(() => {
            const e = explain(formCapReg, vs.selection);
            return e.ok ? undefined : e.reason;
          })()}
          onSubmit={(args) => submitForm(formCapReg, args)}
          onClose={closeForm}
        />
      )}
    </div>
  );
}

function Prop({ k, v }: { k: string; v: unknown }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd>
    </>
  );
}
