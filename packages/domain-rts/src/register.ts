import type { DomainRegistration, Entity, ResourceRegistration, StateView } from '@directorcraft/core';
import type { CommandShortcut, DomainHelp, DomainHotkey, RESOURCE_KIND, SurfaceApi, SurfaceOptions, SurfaceOverlaySpec, SurfacePanelSpec, SurfaceProbeSpec } from '@directorcraft/surface';
import { getRuleset, type RulesetId } from './ruleset';
import { archetypesOf, capabilitiesOf, TARGET_TYPES } from './capabilities';
import { CARD_COLUMNS, CARD_ROWS } from './capabilities-card';
import { createShortcuts } from './shortcuts';
import { domainEventRegistrations, initialRtsState, reduceRts } from './runtime-state';
import { createRtsRuntime, type RtsRuntime, type Scheduler } from './runtime';
import { componentsFor, type RtsUiHooks } from './register-panels';
import { MAX_ZOOM, MIN_ZOOM } from './render/camera';
import type { ArtImage, ArtPack } from './render/canvasTypes';
import type { RGB } from './render/color';
import { createRtsRenderer, type RtsRendererKit } from './render/RtsView';
import { parseEntityKey } from './sim';

/**
 * The two domain registrations (R3): RealmCraft (`rts-fantasy`) and OutpostCraft (`rts-scifi`). Each is a full registration of one
 * ruleset: thin archetypes per unit, building and resource node, the build palette with placement, one capability per player order
 * and the game-level ones, the map renderer and the panels of R4 in the surface's HUD slots, the typed shortcuts, help, probes
 * and the options that turn the surface into a real-time one.
 *
 * `registerRtsFantasy()` and `registerRtsScifi()` keep the shape the host already uses (no arguments, a fresh registration per call).
 * What the host needs in addition (a scheduler, the runtime to attach to the core, art, the new-game and load hooks) hangs off the
 * registration: `rtsHandleOf(registration)`. See `docs/rts/host-wiring.md`.
 *
 * The surface resource builders are inlined (same pattern as domain-aws) so registering imports nothing at runtime from the surface
 * package: headless core tests stay free of the React shell. The `satisfies` clauses fail typecheck if the kinds drift.
 */

const KIND = {
  panel: 'surface-panel' satisfies typeof RESOURCE_KIND.panel,
  shortcut: 'surface-shortcut' satisfies typeof RESOURCE_KIND.shortcut,
  probe: 'surface-probe' satisfies typeof RESOURCE_KIND.probe,
  help: 'surface-help' satisfies typeof RESOURCE_KIND.help,
  options: 'surface-options' satisfies typeof RESOURCE_KIND.options,
  overlay: 'surface-overlay' satisfies typeof RESOURCE_KIND.overlay,
};
const panel = (spec: SurfacePanelSpec): ResourceRegistration => ({ id: `panel:${spec.id}`, kind: KIND.panel, label: spec.title, data: spec });
const overlay = (spec: SurfaceOverlaySpec): ResourceRegistration => ({ id: `overlay:${spec.id}`, kind: KIND.overlay, label: spec.title, data: spec });
const shortcut = (spec: CommandShortcut): ResourceRegistration => ({ id: `shortcut:${spec.id}`, kind: KIND.shortcut, data: spec });
const probe = (spec: SurfaceProbeSpec): ResourceRegistration => ({ id: `probe:${spec.name}`, kind: KIND.probe, data: spec });
const help = (spec: DomainHelp): ResourceRegistration => ({ id: 'help:main', kind: KIND.help, data: spec });
const options = (spec: SurfaceOptions): ResourceRegistration => ({ id: 'options:main', kind: KIND.options, data: spec });

const LABELS: Readonly<Record<RulesetId, string>> = { 'rts-fantasy': 'RealmCraft', 'rts-scifi': 'OutpostCraft' };

/** `(image, team colour) => image`: what the renderer calls for each pack sprite that carries a team ramp. */
export type ArtRecolour = (img: ArtImage, team: RGB) => ArtImage;

export interface RtsRegisterOptions {
  /** Timer seam for `runtime.start()`. Absent: headless (tests step with `runtime.stepTicks` or `runtime.frame`). */
  readonly scheduler?: Scheduler;
  /** An existing runtime to use instead of making one (a test that shares it). */
  readonly runtime?: RtsRuntime;
  /** Decoded art pack lookup for the renderer (the host adapts addon-art, G-RTS-114). */
  readonly art?: ArtPack;
  /** What to call that art on screen ("AI generated (fal.ai)" for generated packs). */
  readonly artLabel?: string;
  /** Replaces the magenta team ramp of a pack image with a player's colour (the host answers with addon-art's `recolourTeam`). Absent: the image is drawn as it is. */
  readonly recolour?: ArtRecolour;
  /** Start over and load: the host's Reset and Load. */
  readonly hooks?: RtsUiHooks;
  /** Opt-in edge scrolling of the camera (off by default). */
  readonly edgeScroll?: boolean;
}

/** What the host gets besides the registration. */
export interface RtsHandle {
  readonly runtime: RtsRuntime;
  readonly renderer: RtsRendererKit;
  /** Replace the art pack (or clear it) after registration, with the recolour hook that goes with it (absent: none); takes effect on the next frame. */
  setArt(pack: ArtPack | undefined, recolour?: ArtRecolour): void;
  /** Hooks the host can set after registration (Reset and Load need the mounted core). */
  readonly hooks: RtsUiHooks;
}

const handles = new WeakMap<DomainRegistration, RtsHandle>();
/** The runtime, renderer and hooks behind a registration made by `registerRtsFantasy` or `registerRtsScifi`. */
export const rtsHandleOf = (reg: DomainRegistration): RtsHandle | undefined => handles.get(reg);

/** Own idle workers, army and bases, for the domain hotkeys. */
function selectBy(rt: RtsRuntime, pick: (e: ReturnType<typeof entitiesOf>[number], ruleset: RtsRuntime['ruleset']) => boolean): string[] {
  return entitiesOf(rt)
    .filter((e) => pick(e, rt.ruleset))
    .map((e) => `${e.kind === 'unit' ? 'u' : 'b'}${e.id}`);
}
const entitiesOf = (rt: RtsRuntime) => {
  const s = rt.state();
  const me = rt.localPlayer();
  return Object.values(s.entities).filter((e) => e.owner === me && (e.kind === 'unit' || e.kind === 'building') && e.hp > 0 && e.construction === null);
};

function hotkeys(rt: RtsRuntime): DomainHotkey[] {
  /** The next one after what is selected now, wrapping, so the key cycles. */
  const cycle = (api: SurfaceApi, ids: string[]): string | null => {
    if (ids.length === 0) {
      api.notify({ text: 'There is none to select.', kind: 'info' });
      return null;
    }
    const at = ids.findIndex((k) => api.selection.includes(k));
    const pick = ids[(at + 1) % ids.length]!;
    api.select([pick]);
    return pick;
  };
  return [
    { id: 'idle-worker', label: 'Select an idle worker (again: the next one)', chord: 'F6', run: (api) => cycle(api, selectBy(rt, (e, rs) => e.kind === 'unit' && e.role === 'worker' && e.orders.length === 0 && e.nav === null && rs.units.some((u) => u.id === e.defId))) },
    { id: 'army', label: 'Select the whole army', chord: 'F7', run: (api) => api.select(selectBy(rt, (e, rs) => e.kind === 'unit' && e.role !== 'worker' && !!rs.units.find((u) => u.id === e.defId)?.attack)) },
    {
      id: 'base',
      label: 'Select a town hall and centre the map on it (again: the next one)',
      chord: 'F8',
      run: (api) => {
        const hall = cycle(api, selectBy(rt, (e) => e.kind === 'building' && e.role === 'town-hall'));
        if (hall) api.camera.centerOnEntities([hall]);
      },
    },
    {
      // Space is taken twice (the surface's "jump to the last alert" and the map's select-at-crosshair, which runs first), and Pause is not on every
      // keyboard (a Mac has none), so this one is Ctrl+P (Cmd+P on a Mac; the hotkey layer stops the browser's print dialog).
      // It sends the same journaled pause and resume orders as the Pause button.
      id: 'pause-toggle',
      label: 'Pause or resume the game',
      chord: 'Ctrl+P',
      run: (api) => {
        const st = rt.status();
        if (st.kind !== 'running') return void api.notify({ text: 'There is no game to pause yet.', kind: 'info' });
        const r = api.dispatch({ capability: st.paused ? 'resume' : 'pause', entityIds: [], args: {} }, { origin: 'viewport' });
        if (!r.ok) api.notify({ text: r.rejection.reason, kind: 'info' });
      },
    },
  ];
}

function registerRuleset(id: RulesetId, opts: RtsRegisterOptions): DomainRegistration {
  const ruleset = getRuleset(id);
  const rt = opts.runtime ?? createRtsRuntime({ rulesetId: id, ...(opts.scheduler ? { scheduler: opts.scheduler } : {}) });
  const { capabilities, plan } = capabilitiesOf(rt, ruleset);
  const hooksObj: RtsUiHooks = { ...(opts.hooks ?? {}) };
  let artPack: ArtPack | undefined = opts.art;
  let artRecolour: ArtRecolour | undefined = opts.recolour;
  let boundApi: SurfaceApi | null = null;

  const kit = createRtsRenderer({
    engine: rt.view,
    art: (slot): ArtImage | undefined => artPack?.(slot),
    // always passed, answers with the image itself when the host gave no hook (the renderer only calls it for a pack sprite with a team)
    recolour: (img, team) => (artRecolour ? artRecolour(img, team) : img),
    ...(opts.artLabel ? { artLabel: opts.artLabel } : {}),
    // right-click on the minimap: send the selected units there (a move order through the one dispatcher)
    onMinimapOrder: (p) => {
      const api = boundApi;
      if (!api) return;
      const ids = api.selection.filter((k) => k.startsWith('u'));
      if (ids.length === 0) return;
      api.dispatch({ capability: 'move', entityIds: ids, target: { type: 'map-point', x: p.x, y: p.y, tx: Math.floor(p.x / 1000), ty: Math.floor(p.y / 1000) }, args: { queue: false } }, { origin: 'viewport' });
    },
    ...(opts.edgeScroll ? { edgeScroll: true } : {}),
  });

  const ui = componentsFor({ rt, ruleset, hooks: hooksObj }, (api) => void (boundApi = api));
  const factionNames = ruleset.factions.map((f) => f.name).join(' and ');

  const visibleTo = (e: Entity, _view: StateView): boolean => {
    if (!rt.hasGame()) return true;
    const p = parseEntityKey(e.id);
    const sim = p ? rt.state().entities[p.id] : undefined;
    return !sim || rt.view.entityVisibility(sim) !== 'hidden';
  };

  const reg: DomainRegistration = {
    domain: id,
    label: LABELS[id],
    engine: { sync: 'engine-sync', snapshot: 'engine-snapshot' },
    initialState: () => initialRtsState(id),
    domainEvents: domainEventRegistrations,
    reduce: reduceRts,
    targetTypes: TARGET_TYPES,
    archetypes: archetypesOf({ rt, ruleset, domain: id }, plan),
    capabilities,
    renderers: [kit.registration],
    resources: [
      options({
        commandCard: {
          columns: CARD_COLUMNS,
          rows: CARD_ROWS,
          ticksPerSecond: ruleset.ticksPerSecond,
          pages: plan.pages.map((p) => ({ id: p.id, label: p.label, hotkey: p.hotkey, slot: p.slot, tooltip: p.tooltip })),
        },
        hotkeys: hotkeys(rt),
        // Edge scrolling is the renderer's (RtsView): it knows when a dialog is open and when the pointer is over the map itself. The surface's own loop stays off so the camera does not move twice as fast.
        camera: { zoom: { min: MIN_ZOOM, max: MAX_ZOOM, initial: 1 }, edgeScroll: false, locations: 3 },
        hud: { minimap: { width: 200, aspect: 1 }, selectionGrid: { max: 24, columns: 8 } },
        alerts: { dedupeMs: 8000 },
        escOverlay: 'game-menu',
        visibleTo,
        history: { enabled: false },
      }),
      help({
        line: `${LABELS[id]} (${factionNames}): select units with a click or a box, right-click to give orders, use the command card or its keys, and hold Shift to queue an order. Orders are final: there is no undo. The typed box takes command shortcuts such as "train 3 workers" or "move group 1 to 40, 22" (fixed phrases, not an AI). Esc opens the game menu.`,
        idle: 'Click a unit or building, or drag a box around several to select them. Shift-click adds one. Press F6 to find an idle worker.',
        selected: 'Right-click the map to move or attack, or choose a command on the card. Hold Shift to queue the order.',
      }),
      panel({ id: 'rts-resources', title: 'Resources', slot: 'hud-top', component: ui.resources }),
      panel({ id: 'rts-selection', title: 'Selection', slot: 'selection', component: ui.selection }),
      panel({ id: 'rts-controls', title: 'Game', slot: 'controls', component: ui.controls }),
      panel({ id: 'rts-production', title: 'Production', slot: 'side', component: ui.production }),
      overlay({ id: 'skirmish-setup', title: 'New skirmish', component: ui.setup }),
      overlay({ id: 'game-menu', title: 'Game menu', pauseClock: true, component: ui.menu }),
      overlay({ id: 'game-over', title: 'Game over', pauseClock: true, component: ui.over }),
      ...createShortcuts(rt, ruleset).map(shortcut),
      probe({ name: 'rts', fn: () => rt.probe() }),
    ],
  };
  handles.set(reg, { runtime: rt, renderer: kit, setArt: (p, recolour) => {
      artPack = p;
      artRecolour = recolour;
    }, hooks: hooksObj });
  return reg;
}

export const registerRtsFantasy = (opts: RtsRegisterOptions = {}): DomainRegistration => registerRuleset('rts-fantasy', opts);
export const registerRtsScifi = (opts: RtsRegisterOptions = {}): DomainRegistration => registerRuleset('rts-scifi', opts);

export type { DomainHotkey };
