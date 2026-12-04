import type { z } from 'zod';
import type { CommandInput, CommandPayload, Effect, Edge, Entity, Job, JobRequest, Observation, OutcomeState } from '../schema';
import type { CoreState } from '../state';

/** Zod schema with any input type (so defaults/transforms are allowed). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Schema<T = unknown> = z.ZodType<T, any>;

export interface Point {
  readonly x: number;
  readonly y: number;
}
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Read-only helpers handed to executors, eligibility checks, projectors and renderers. */
export interface StateView {
  readonly state: CoreState;
  entity(id: string): Entity | undefined;
  entities(filter?: { archetype?: string; domain?: string }): Entity[];
  edges(filter?: { type?: string; from?: string; to?: string }): Edge[];
  /** Opaque per-domain state owned by the domain reducer. */
  domainState<T = unknown>(domain: string): T;
  job(id: string): Job | undefined;
}

// ---------------------------------------------------------------- target types
/** Distinct typed targets, e.g. `stage-point` vs `work-objective` (INV-008). */
export interface TargetTypeRegistration {
  readonly id: string;
  readonly label?: string;
  /** Validates the whole target object, including `type`. */
  readonly schema: Schema;
}

// ---------------------------------------------------------------- capabilities
export interface Prerequisite {
  readonly id: string;
  /** Return true, or a human reason string when the prerequisite is unmet. */
  check(ctx: CheckContext): true | string;
}

export interface SelectionRequirement {
  /** Selected entities must be of these archetypes (any if omitted). */
  readonly archetypes?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  /** Per-entity eligibility; return true or a reason. The whole group is rejected before any effect (INV-004). */
  readonly each?: (entity: Entity, view: StateView) => true | string;
}

export interface CheckContext {
  readonly command: Readonly<CommandPayload>;
  readonly args: unknown;
  readonly view: StateView;
  readonly actor: string;
}

export interface ExecContext<A = unknown> extends CheckContext {
  readonly commandId: string;
  readonly args: A;
  readonly now: number;
  /** Deterministic id for something this command creates: `${commandId}:${suffix}` (R-j). */
  derive(suffix: string): string;
}

export interface ExecResult {
  /** Authored state changes. Pure and deterministic: no clock, randomness or I/O. */
  readonly effects?: readonly Effect[];
  /** External work. Submitted to adapters only on a live dispatch, never on replay. */
  readonly jobs?: readonly JobRequest[];
  /** Outcome when the command has no jobs. Default: confirmed. */
  readonly outcome?: { state: OutcomeState; reason?: string };
}

export interface UndoContext<A = unknown> {
  readonly commandId: string;
  readonly command: Readonly<CommandPayload>;
  readonly args: A;
  readonly view: StateView;
  derive(suffix: string): string;
}

/** One cost line on a command-card button ("50 minerals"). `resource` is a domain id; the surface prints it as is. */
export interface CardCost {
  readonly resource: string;
  readonly amount: number;
}

/** One line of the "Requires" list in a button tooltip. `met` lets the surface colour it; without it the line is plain text. */
export interface CardRequirement {
  readonly label: string;
  readonly met?: (ctx: CardContext) => boolean;
}

/** What a card hook may read. Pure: no clock, no I/O. */
export interface CardContext {
  readonly view: StateView;
  /** Entity ids selected when the card is drawn or the command is issued (sorted, unique). */
  readonly entityIds: readonly string[];
  readonly actor: string;
}

/**
 * Optional command-card metadata (G-RTS-52). Everything is optional and display-oriented, except `disabledReason`, which the dispatcher
 * also enforces so a button, a hotkey and a typed command refuse with the same sentence. Core never reads the rest; the surface does.
 */
export interface CommandCardMeta {
  /** Grid cell (0-based). A capability without a slot is placed by `order`, then by registration order. */
  readonly slot?: { readonly row: number; readonly col: number };
  readonly order?: number;
  /** Card page id for sub-menus such as "build". Absent means the root page. */
  readonly page?: string;
  /** Key chord as text, e.g. "A", "Shift+F2". The surface owns parsing and conflict checks. */
  readonly hotkey?: string;
  /** Icon reference (an art-manifest key or path). Falls back to `CapabilityRegistration.icon`. */
  readonly icon?: string;
  readonly cost?: readonly CardCost[];
  /** Duration in domain ticks, for the tooltip. Core does not interpret it. */
  readonly time?: number;
  /** Description text for the tooltip. */
  readonly tooltip?: string;
  readonly requirements?: readonly CardRequirement[];
  /**
   * Pure. Return true, or the plain-words reason the command cannot be issued now ("Not enough minerals"). Does not see the args.
   * Evaluated by the dispatcher after `prerequisites`, so a refusal is a `prerequisite_failed` rejection with this sentence.
   */
  readonly disabledReason?: (ctx: CardContext) => true | string;
}

export interface CapabilityRegistration<A = unknown> {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  /** Command-card metadata (grid slot, hotkey, cost, tooltip, requirements, disabled reason). Not the `card: false` switch below. */
  readonly commandCard?: CommandCardMeta;
  /**
   * `false` declares that this command is final by design (an RTS order): it registers no `undo` and says so on purpose.
   * A surface may hide Undo for a domain whose capabilities all say this; `undo()` refuses it with a "final by design" reason.
   * Registering `undoable: false` together with `undo` is a registration error.
   */
  readonly undoable?: false;
  /** Accepted target type ids. Empty/omitted = the command takes no target. */
  readonly acceptedTargets?: readonly string[];
  readonly targetOptional?: boolean;
  readonly selection?: SelectionRequirement;
  readonly argsSchema: Schema<A>;
  readonly prerequisites?: readonly Prerequisite[];
  /** Grants the session actor must hold (R-k). Checked before any effect or adapter call (INV-013). */
  readonly requires?: readonly string[];
  /** Label for results of this capability. Default "Local simulator". */
  readonly source?: string;
  /**
   * Pure, optional: fill args that depend on state at issue time (e.g. a formation anchor, R-c) so they are captured
   * in the immutable payload. Returns the args to use, or the input unchanged. Runs before eligibility, so it must
   * tolerate unknown or ineligible entities. Not run again when a recorded command id is repeated (INV-011).
   */
  readonly resolveArgs?: (ctx: { readonly args: unknown; readonly entityIds: readonly string[]; readonly view: StateView }) => unknown;
  /** Pure: effects (and job requests) for the resolved command. */
  readonly execute: (ctx: ExecContext<A>) => ExecResult;
  /**
   * Local blocking edits are undoable by a compensating event (R-h). Return effects, or a string reason if undo is not possible now.
   * Capabilities that submit jobs are never undoable.
   */
  readonly undo?: (ctx: UndoContext<A>) => readonly Effect[] | string;
  /**
   * Optional, pure: the text for one command of this capability, with its real arguments in it ("Reinforce to 4").
   * Surfaces use it for the result line, queue rows and the undo note; without it they show `label`. Must tolerate any args.
   */
  readonly describe?: (args: A) => string;
  /**
   * Optional: the sentence shown before the command runs when it cannot be undone (X5), e.g. "Cannot be undone. ...".
   * Display only: undo itself is decided by `undo`.
   */
  readonly irreversible?: string;
  /**
   * Optional: how far this command really goes in this build (`implemented`, `simulated`, `read-only`, `unsupported`) and one sentence saying so.
   * Display only: the surface shows it on the command card.
   */
  readonly support?: { readonly level: 'implemented' | 'simulated' | 'read-only' | 'unsupported'; readonly text: string };
  /** `false` keeps the capability off the surface's Commands card. It stays dispatchable from panels, right-click and typed input. */
  readonly card?: false;
  /** Command-card arming: after choosing the card, the surface asks for these before issuing (e.g. click a stage point). */
  readonly arming?: {
    readonly pick?: string;
    readonly prompt?: string;
    /** Command-card button text when the command still needs a target click, e.g. "Move to…". Defaults to `label`. */
    readonly cardLabel?: string;
  };
}

// ---------------------------------------------------------------- archetypes / instances
export interface ArtRef {
  /** Asset reference strings (path or id) for the in-world body, portrait and inspector art. */
  readonly world: string;
  readonly portrait: string;
  readonly inspector: string;
}

export type PlacementPreview = { readonly valid: true } | { readonly valid: false; readonly reason: string };

/** What a placement may read besides the point: who is selected (the builder) and the state. */
export interface PlacementContext {
  /** Selected entity ids (sorted, unique). Empty when nothing is selected. */
  readonly selection: readonly string[];
  readonly view: StateView;
}

/** Domain-defined placement/configuration interaction (INV-016). Kind says what "place" means. */
export interface PlacementContract {
  readonly kind: 'spatial' | 'logical' | 'external';
  /** Called as the pointer moves while placing. Pure. `selection` is the current selection when the caller knows it (builder binding). */
  readonly preview: (point: Point, view: StateView, params: unknown, selection?: readonly string[]) => PlacementPreview;
  /**
   * Builds the command to dispatch on place. Goes through the same dispatcher as every authored edit.
   * `ctx` carries the selection and a read-only view so "worker W builds a Barracks here" can put W in `entityIds` (G-RTS-54).
   * Optional for callers that cannot supply it; a contract that needs the selection must handle `undefined`.
   */
  readonly toCommand: (point: Point, params: unknown, ctx?: PlacementContext) => Omit<CommandInput, 'commandId'>;
}

export interface EntityArchetypeRegistration {
  readonly id: string;
  readonly name: string;
  readonly keywords?: readonly string[];
  readonly art: ArtRef;
  /** Configuration parameters collected before placement (e.g. bucket name). */
  readonly paramsSchema?: Schema;
  readonly placement?: PlacementContract;
  /**
   * Enforced by the dispatcher: when a command runs this archetype's `createCapability`, every prerequisite is checked after the
   * capability's own, and the first unmet one rejects the command (`prerequisite_failed`) with its sentence. Not applied to entities
   * that effects create some other way (a skirmish setup or an observation projector may place a building without its tech).
   * `Registry.unmetPrerequisite` evaluates the same list for a build menu.
   */
  readonly prerequisites?: readonly Prerequisite[];
  /** Capability id that creates this archetype. Present = shows up in the build palette. */
  readonly createCapability?: string;
}

export interface EntityInstanceRegistration {
  readonly id: string;
  readonly archetype: string;
  readonly label?: string;
  readonly props?: Record<string, unknown>;
}

// ---------------------------------------------------------------- relationships
export interface RelationshipRegistration {
  readonly type: string;
  readonly label?: string;
  /** Allowed endpoint archetypes (any if omitted). */
  readonly from?: readonly string[];
  readonly to?: readonly string[];
  /** Domain-defined validation; return true or a reason. */
  readonly validate?: (edge: Edge, view: StateView) => true | string;
  /** Edges present in the seeded fixture. */
  readonly seed?: readonly Edge[];
}

// ---------------------------------------------------------------- resources, adapters, observations
export interface ResourceRegistration {
  readonly id: string;
  readonly kind: string;
  readonly label?: string;
  readonly data?: unknown;
}

export interface AdapterResponse {
  readonly state?: Exclude<OutcomeState, 'requested'>;
  readonly reason?: string;
  readonly observations?: readonly Observation[];
}

export interface AdapterRegistration {
  /** Also the observation `source` id this adapter may emit. */
  readonly id: string;
  /** Label shown on results ("Local simulator", "Live Kiro"). */
  readonly label: string;
  /** Called only on live dispatch after authorization. Never called on replay/restore. */
  readonly submit: (job: Readonly<Job>) => AdapterResponse | void | Promise<AdapterResponse | void>;
}

export interface ObservationKindRegistration {
  readonly kind: string;
  readonly schema: Schema;
  /** Pure projector: observation -> effects (including job.updated). Run once per (source, eventId), live only. */
  readonly project: (obs: Observation, payload: unknown, view: StateView) => readonly Effect[];
}

// ---------------------------------------------------------------- widgets
export interface TimelineKeyframe {
  readonly id: string;
  readonly time: number;
  readonly label?: string;
}
export interface TimelineClip {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly label?: string;
}
export interface TimelineTrack {
  readonly id: string;
  readonly label: string;
  readonly entityId?: string;
  readonly clips: readonly TimelineClip[];
  readonly keyframes: readonly TimelineKeyframe[];
}

/** Data contract between a domain with timed content and the optional timeline widget (INV-009). */
export interface TimedContentProvider {
  readonly id: string;
  readonly duration: (view: StateView) => number;
  readonly tracks: (view: StateView) => readonly TimelineTrack[];
  /** Builds the retime command: identifies shot, cue and new time. The widget dispatches it. */
  readonly retime: (args: { trackId: string; keyframeId: string; time: number }) => Omit<CommandInput, 'commandId'>;
  /** Commands the widget contributes to the command card (e.g. "Place at playhead"), armed like any card. */
  readonly commands?: readonly { capability: string; label: string; needsPlayhead?: boolean; arming?: { pick?: string } }[];
}

export interface WidgetRegistration {
  readonly id: string;
  readonly title: string;
  /** Surface slot name, e.g. "timeline". */
  readonly slot: string;
  /** Opaque to core. The surface/widget package defines the React component type. */
  readonly component?: unknown;
  readonly provider?: TimedContentProvider;
}

// ---------------------------------------------------------------- renderers (types-only contract)
export interface RendererContract {
  /** Entity under the point, if any. */
  hitTest(point: Point, view: StateView): string | null;
  /** Entities whose body intersects the rect (box select). */
  entitiesInRect(rect: Rect, view: StateView): string[];
  /** Resolve a click to a typed target (stage point, work objective, ...). */
  pick(targetType: string, point: Point, view: StateView): Record<string, unknown> | null;
  /** Renderer-provided tactical minimap. */
  renderMinimap?(canvas: unknown, view: StateView): void;
  /** Placement preview under the pointer. */
  previewPlacement?(point: Point, archetypeId: string, params: unknown, view: StateView): PlacementPreview;
}

export interface RendererRegistration {
  readonly id: string;
  /** Opaque to core: the React component the surface mounts in the viewport. */
  readonly component?: unknown;
  readonly contract: RendererContract;
}

// ---------------------------------------------------------------- domain registration
export interface DomainEventRegistration {
  readonly type: string;
  readonly schema: Schema;
}

/**
 * A domain that runs a deterministic engine outside the journal (real-time play, G-RTS-50). Names the two capabilities a driver
 * journals through `core.engine(domain)`; both must be registered in the same domain and take `EngineSyncArgsSchema` arguments
 * (`{ tick, hash, data? }`). Their reducers decide what a sync or snapshot does to domain state.
 */
export interface EngineRegistration {
  readonly sync: string;
  readonly snapshot?: string;
}

export interface DomainRegistration {
  readonly domain: string;
  readonly label?: string;
  readonly engine?: EngineRegistration;
  /** Initial opaque domain state. Pure. */
  readonly initialState?: () => unknown;
  /** Registered DomainEvent types and the pure reducer that applies them. */
  readonly domainEvents?: readonly DomainEventRegistration[];
  readonly reduce?: (state: unknown, event: { type: string; payload: unknown; commandId?: string }) => unknown;

  readonly targetTypes?: readonly TargetTypeRegistration[];
  readonly archetypes?: readonly EntityArchetypeRegistration[];
  readonly entities?: readonly EntityInstanceRegistration[];
  readonly relationships?: readonly RelationshipRegistration[];
  readonly capabilities?: readonly CapabilityRegistration<never>[];
  readonly resources?: readonly ResourceRegistration[];
  readonly adapters?: readonly AdapterRegistration[];
  readonly observations?: readonly ObservationKindRegistration[];
  readonly widgets?: readonly WidgetRegistration[];
  readonly renderers?: readonly RendererRegistration[];
}

/** Type-safe capability builder; erases A so heterogeneous capabilities fit one array. */
export function defineCapability<A>(cap: CapabilityRegistration<A>): CapabilityRegistration<never> {
  return cap as unknown as CapabilityRegistration<never>;
}
