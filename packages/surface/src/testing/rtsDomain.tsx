import { useEffect } from 'react';
import { z } from 'zod';
import { defineCapability, EngineSyncArgsSchema, type DomainRegistration, type Point, type StateView } from '@directorcraft/core';
import { surfacePanel, surfaceRenderer, type SurfaceApi, type SurfacePanelProps, type SurfaceRendererContract, type SurfaceRendererProps } from '../contract';
import { surfaceOptions, type SurfaceOptions } from '../options';

/**
 * Surface-local RTS-shaped test domain ("rts-t"): an engine registration, undoable:false orders with command-card metadata, a build page,
 * a placement archetype, fog flags and many entities. Used by the RTS surface tests. NOT a product domain and not exported from the package.
 */
export interface RtsTState {
  gold: number;
  pos: Record<string, Point>;
  /** Entity ids a player cannot see (fog). */
  hidden: string[];
  syncs: number;
}

export const CELL = 40;
export interface RtsTestCounters {
  renderer: number;
  panel: number;
}
export interface RtsTestOptions {
  /** Extra footmen f4..fN to scale the lists. */
  readonly extra?: number;
  /** Starting gold (default 100). */
  readonly gold?: number;
  /** Replace the renderer contract (e.g. one without snap or footprint). */
  readonly contract?: SurfaceRendererContract;
  /** Include the Town Hall (default true); without it Barracks has an unmet prerequisite. */
  readonly hall?: boolean;
  readonly counters?: RtsTestCounters;
  readonly options?: SurfaceOptions;
  readonly panels?: boolean;
  /** Receives the SurfaceApi handed to the test panel on every render (turns `panels` on). */
  readonly apiRef?: { current: SurfaceApi | null };
}

const at = (s: RtsTState, id: string): Point | null => s.pos[id] ?? null;

export const rtsContract: SurfaceRendererContract = {
  hitTest(pt, view) {
    const s = view.domainState<RtsTState>('rts-t');
    for (const e of view.entities({ domain: 'rts-t' })) {
      const c = at(s, e.id);
      if (c && Math.abs(c.x * CELL + CELL / 2 - pt.x) < CELL / 2 && Math.abs(c.y * CELL + CELL / 2 - pt.y) < CELL / 2) return e.id;
    }
    return null;
  },
  entitiesInRect(r, view) {
    const s = view.domainState<RtsTState>('rts-t');
    return view
      .entities({ domain: 'rts-t' })
      .filter((e) => {
        const c = at(s, e.id);
        return !!c && c.x * CELL + CELL / 2 >= r.x && c.x * CELL + CELL / 2 <= r.x + r.w && c.y * CELL + CELL / 2 >= r.y && c.y * CELL + CELL / 2 <= r.y + r.h;
      })
      .map((e) => e.id);
  },
  pick(targetType, pt) {
    return targetType === 'point' ? { x: Math.floor(pt.x / CELL), y: Math.floor(pt.y / CELL) } : null;
  },
  toWorld: (p) => ({ x: p.x / CELL, y: p.y / CELL }),
  locate: (id, view) => {
    const c = at(view.domainState<RtsTState>('rts-t'), id);
    return c ? { x: c.x * CELL + CELL / 2, y: c.y * CELL + CELL / 2 } : null;
  },
  snap: (w) => ({ x: Math.floor(w.x), y: Math.floor(w.y) }),
  toViewport: (w) => ({ x: w.x * CELL, y: w.y * CELL }),
  footprint: () => ({ w: CELL * 2, h: CELL * 2 }),
};

function makeStage(counters?: RtsTestCounters, contract: SurfaceRendererContract = rtsContract) {
  return function RtsStage(p: SurfaceRendererProps) {
    if (counters) counters.renderer++;
    useEffect(() => {
      p.bindContract(contract);
      return () => p.bindContract(null);
    }, [p.bindContract]);
    return (
      <div data-testid="rts-stage" data-cam={`${p.cameraState.x},${p.cameraState.y},${p.cameraState.zoom}`} style={{ position: 'absolute', inset: 0 }}>
        {p.placement?.world && <div data-testid="rts-ghost" data-valid={String(p.placement.preview?.valid ?? false)} data-x={p.placement.world.x} data-y={p.placement.world.y} />}
      </div>
    );
  };
}

const effect = (type: string, payload: unknown) => ({ kind: 'domain' as const, domain: 'rts-t', type, payload });

export function createRtsTestDomain(o: RtsTestOptions = {}): DomainRegistration {
  const extra = o.extra ?? 0;
  const entities = [
    { id: 'w1', archetype: 'worker', label: 'Worker 1' },
    { id: 'w2', archetype: 'worker', label: 'Worker 2' },
    { id: 'f1', archetype: 'footman', label: 'Footman 1' },
    { id: 'f2', archetype: 'footman', label: 'Footman 2' },
    { id: 'f3', archetype: 'footman', label: 'Footman 3' },
    ...(o.hall === false ? [] : [{ id: 'h1', archetype: 'hall', label: 'Town Hall' }]),
    ...Array.from({ length: extra }, (_, i) => ({ id: `x${i + 1}`, archetype: 'footman', label: `Extra ${i + 1}` })),
  ];
  const pos: Record<string, Point> = {};
  entities.forEach((e, i) => (pos[e.id] = { x: i % 20, y: Math.floor(i / 20) }));
  const art = (n: string) => ({ world: `${n}.svg`, portrait: `${n}-p.svg`, inspector: `${n}-i.svg` });
  const gold = (view: StateView) => view.domainState<RtsTState>('rts-t').gold;
  const Panel = ({ api }: SurfacePanelProps) => {
    if (o.counters) o.counters.panel++;
    if (o.apiRef) o.apiRef.current = api;
    return <span data-testid="rts-panel">panel</span>;
  };
  return {
    domain: 'rts-t',
    label: 'RTS test',
    engine: { sync: 'engine-sync' },
    initialState: (): RtsTState => ({ gold: o.gold ?? 100, pos, hidden: [], syncs: 0 }),
    domainEvents: [
      { type: 'synced', schema: z.object({ tick: z.number() }) },
      { type: 'moved', schema: z.object({ id: z.string() }) },
      { type: 'spent', schema: z.object({ amount: z.number() }) },
      { type: 'hidden-set', schema: z.object({ ids: z.array(z.string()) }) },
    ],
    reduce: (s, e) => {
      const st = s as RtsTState;
      if (e.type === 'synced') return { ...st, syncs: st.syncs + 1 };
      if (e.type === 'spent') return { ...st, gold: st.gold - (e.payload as { amount: number }).amount };
      if (e.type === 'hidden-set') return { ...st, hidden: (e.payload as { ids: string[] }).ids };
      return st;
    },
    targetTypes: [{ id: 'point', schema: z.object({ type: z.literal('point'), x: z.number(), y: z.number() }) }],
    archetypes: [
      { id: 'worker', name: 'Worker', art: art('worker') },
      { id: 'footman', name: 'Footman', art: art('footman') },
      { id: 'hall', name: 'Town Hall', art: art('hall') },
      {
        id: 'barracks',
        name: 'Barracks',
        art: art('barracks'),
        createCapability: 'build-barracks',
        prerequisites: [{ id: 'hall', check: (c) => (c.view.entities({ archetype: 'hall' }).length ? true : 'Build a Town Hall first') }],
        placement: {
          kind: 'spatial',
          preview: (pt, view, _params, selection) => {
            if (!selection?.some((id) => view.entity(id)?.archetype === 'worker')) return { valid: false, reason: 'Select a worker to build with.' };
            return pt.x < 0 || pt.y < 0 || pt.x > 10 ? { valid: false, reason: 'That spot is off the map.' } : { valid: true };
          },
          toCommand: (pt, _params, ctx) => ({ domain: 'rts-t', capability: 'build-barracks', entityIds: (ctx?.selection ?? []).filter((id) => ctx?.view.entity(id)?.archetype === 'worker').slice(0, 1), target: { type: 'point', x: pt.x, y: pt.y }, args: {} }),
        },
      },
    ],
    entities,
    capabilities: [
      defineCapability({
        id: 'stop',
        label: 'Stop',
        undoable: false,
        selection: { archetypes: ['worker', 'footman'], min: 1 },
        argsSchema: z.object({}).default({}),
        commandCard: { slot: { row: 0, col: 2 }, hotkey: 'S', tooltip: 'Stop what you are doing.' },
        execute: () => ({ effects: [] }),
      }),
      defineCapability({
        id: 'move',
        label: 'Move',
        undoable: false,
        acceptedTargets: ['point'],
        selection: { archetypes: ['worker', 'footman'], min: 1 },
        argsSchema: z.object({ queue: z.boolean().optional() }).default({}),
        commandCard: { slot: { row: 0, col: 0 }, hotkey: 'M', tooltip: 'Move to a spot. Hold Shift to queue.' },
        arming: { pick: 'point', prompt: 'Click where to move' },
        execute: (ctx) => ({ effects: ctx.command.entityIds.map((id) => effect('moved', { id })) }),
      }),
      defineCapability({
        id: 'attack',
        label: 'Attack',
        undoable: false,
        acceptedTargets: ['point'],
        selection: { archetypes: ['footman'], min: 1 },
        argsSchema: z.object({ queue: z.boolean().optional() }).default({}),
        commandCard: {
          slot: { row: 0, col: 1 },
          hotkey: 'A',
          tooltip: 'Attack what is there.',
          requirements: [{ label: 'A town hall', met: (c) => c.view.entities({ archetype: 'hall' }).length > 0 }],
        },
        arming: { pick: 'point', prompt: 'Click what to attack' },
        execute: () => ({ effects: [] }),
      }),
      defineCapability({
        id: 'burn',
        label: 'Burn it down',
        undoable: false,
        irreversible: 'Cannot be undone. The building is gone for good.',
        selection: { archetypes: ['worker'], min: 1 },
        argsSchema: z.object({}).default({}),
        commandCard: { slot: { row: 1, col: 2 }, hotkey: 'X', tooltip: 'Destroy your own building.' },
        execute: () => ({ effects: [] }),
      }),
      defineCapability({
        id: 'build-barracks',
        label: 'Build Barracks',
        undoable: false,
        acceptedTargets: ['point'],
        selection: { archetypes: ['worker'], min: 1 },
        argsSchema: z.object({}).default({}),
        commandCard: {
          page: 'build',
          slot: { row: 0, col: 0 },
          hotkey: 'B',
          icon: 'barracks.svg',
          cost: [{ resource: 'ore', amount: 50 }],
          time: 300,
          tooltip: 'A building that trains footmen.',
          requirements: [{ label: 'Town Hall', met: (c) => c.view.entities({ archetype: 'hall' }).length > 0 }],
          disabledReason: (c) => (gold(c.view) < 50 ? 'Not enough gold: you need 50.' : true),
        },
        execute: (ctx) => ({
          effects: [
            effect('spent', { amount: 50 }),
            { kind: 'entity.created' as const, entity: { id: ctx.derive('barracks'), archetype: 'barracks', domain: 'rts-t', label: 'Barracks', props: {}, createdBy: ctx.commandId } },
          ],
        }),
      }),
      // A command that runs at once from a card page (a train or research order): after it the card leaves the page (F-12).
      defineCapability({
        id: 'train-footman',
        label: 'Train Footman',
        undoable: false,
        selection: { archetypes: ['worker'], min: 1 },
        argsSchema: z.object({}).default({}),
        commandCard: { page: 'build', slot: { row: 0, col: 1 }, hotkey: 'T', tooltip: 'Train a footman.' },
        execute: () => ({ effects: [effect('spent', { amount: 10 })] }),
      }),
      defineCapability({
        id: 'engine-sync',
        label: 'Engine sync',
        card: false,
        argsSchema: EngineSyncArgsSchema,
        execute: (ctx) => ({ effects: [effect('synced', { tick: ctx.args.tick })] }),
      }),
      defineCapability({
        id: 'set-hidden',
        label: 'Set fog',
        card: false,
        argsSchema: z.object({ ids: z.array(z.string()) }),
        execute: (ctx) => ({ effects: [effect('hidden-set', { ids: ctx.args.ids })] }),
      }),
    ],
    renderers: [surfaceRenderer({ id: 'rts-stage', component: makeStage(o.counters, o.contract ?? rtsContract), contract: o.contract ?? rtsContract })],
    resources: [
      surfaceOptions(o.options ?? {}),
      ...(o.panels || o.apiRef ? [surfacePanel({ id: 'rts-panel', title: 'Panel', slot: 'side', component: Panel })] : []),
    ],
  };
}
