import { useLayoutEffect } from 'react';
import { z } from 'zod';
import { defineCapability, type DomainRegistration, type Rect } from '@directorcraft/core';
import { surfaceHelp, surfaceProbe, surfaceRenderer, surfaceShortcut, type MinimapRenderer, type SurfaceRendererContract, type SurfaceRendererProps } from '@directorcraft/surface/registrations';

/**
 * IncidentCraft: a three-column incident board. It is the smallest complete app on the skeleton, kept as the worked example for
 * `docs/build-an-app.md`. It has an entity set, a target type, an undoable command with a selection rule, a job that needs a grant,
 * an adapter, an observation that confirms the job, a typed shortcut, help text, a read-only probe, and a DOM renderer. Everything is
 * imported from `@directorcraft/core` and the headless entry `@directorcraft/surface/registrations`, so registering needs no React shell.
 */
export const COLUMNS = ['open', 'doing', 'done'] as const;
export type Column = (typeof COLUMNS)[number];

export interface BoardState {
  readonly col: Readonly<Record<string, Column>>;
  readonly paged: Readonly<Record<string, boolean>>;
}

/** The grant an actor needs to page the on-call engineer (a job that leaves the app). */
export const PAGE_GRANT = 'board:page';

const ev = (type: string, payload: unknown) => ({ kind: 'domain' as const, domain: 'board', type, payload });
const HEADER = 46;
const ROW = 63;
const TICKET_H = 54;
const idsIn = (state: BoardState, column: Column) => Object.keys(state.col).filter((id) => state.col[id] === column);

/** The same lane and ticket bounds are used by the drawing, pointer and keyboard picks. */
function boardLayout(width: number) {
  const lane = width / COLUMNS.length;
  const inset = Math.min(16, lane * 0.06);
  return {
    lane, inset,
    ticket(state: BoardState, id: string): Rect {
      const column = state.col[id]!;
      return { x: COLUMNS.indexOf(column) * lane + inset, y: HEADER + idsIn(state, column).indexOf(id) * ROW, w: lane - 2 * inset, h: TICKET_H };
    },
  };
}

function boardContract(width: number): SurfaceRendererContract {
  const layout = boardLayout(width);
  return {
    hitTest(pt, view) {
      const state = view.domainState<BoardState>('board');
      return Object.keys(state.col).find((id) => {
        const t = layout.ticket(state, id);
        return pt.x >= t.x && pt.x < t.x + t.w && pt.y >= t.y && pt.y < t.y + t.h;
      }) ?? null;
    },
    entitiesInRect(r, view) {
      const state = view.domainState<BoardState>('board');
      return Object.keys(state.col).filter((id) => {
        const t = layout.ticket(state, id);
        const x = t.x + t.w / 2, y = t.y + t.h / 2;
        return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
      });
    },
    pick(type, pt) {
      const id = COLUMNS[Math.floor(pt.x / layout.lane)];
      return type === 'column' && id ? { type: 'column', id } : null;
    },
  };
}

const LANE_COLOR = { open: '--dc-accent', doing: '--dc-team-1', done: '--dc-ok' } as const;
const LANE_LABEL = { open: 'Open', doing: 'Doing', done: 'Done' } as const;

function Board({ size, view, bindContract, selection, hover, flagged }: SurfaceRendererProps) {
  const width = size.w || 600;
  const { lane, inset, ticket } = boardLayout(width);
  useLayoutEffect(() => {
    bindContract(boardContract(width));
    return () => bindContract(null);
  }, [bindContract, width]);
  const s = view.domainState<BoardState>('board');
  return (
    <svg data-testid="board" width="100%" height="100%" style={{
      display: 'block', backgroundColor: 'var(--dc-world-bg)',
      backgroundImage: 'radial-gradient(var(--dc-world-grid) 0.7px, transparent 0.8px)', backgroundSize: '14px 14px',
    }}>
      {COLUMNS.map((column, i) => (
        <g key={column} transform={`translate(${i * lane} 0)`} data-column={column}>
          <rect width={lane} height={HEADER - 8} fill="var(--dc-world-ground)" />
          <line x1={lane} x2={lane} y2="100%" stroke="var(--dc-world-grid)" />
          <path d={`M${inset} 14v11`} stroke={`var(${LANE_COLOR[column]})`} strokeWidth="3" />
          <text x={inset + 9} y="25" fontWeight="650" fontSize="15" fill="var(--dc-text)">{LANE_LABEL[column]}</text>
          <text x={lane - inset} y="25" textAnchor="end" fill="var(--dc-text-dim)" fontSize="12">{idsIn(s, column).length}</text>
        </g>
      ))}
      {view.entities({ archetype: 'ticket' }).map((e) => {
        const t = ticket(s, e.id);
        const selected = selection.includes(e.id);
        const edge = flagged?.includes(e.id) ? '--dc-bad' : selected ? '--dc-select' : e.id === hover ? '--dc-accent' : '--dc-panel-edge';
        return (
          <g key={e.id} transform={`translate(${t.x} ${t.y})`} data-testid={`ticket-${e.id}`} data-entity-id={e.id} data-col={s.col[e.id]} data-selected={String(selected)}>
            <path d={`M0 0 H${t.w - 8} L${t.w} 8 V${t.h} H0 Z`} fill="var(--dc-panel)" stroke={`var(${edge})`} strokeWidth={selected ? 2 : 1} />
            <path d={`M${t.w - 8} 1 v7 h7`} fill="none" stroke={`var(${edge})`} />
            <text x="9" y="18" fill="var(--dc-text-dim)" fontFamily="ui-monospace, monospace" fontSize="11">{e.id}{s.paged[e.id] ? ' · Paged' : ''}</text>
            <text x="9" y="39" fill="var(--dc-text)" fontWeight="600" fontSize={lane < 140 ? 13 : 16}>{e.label}</text>
          </g>
        );
      })}
    </svg>
  );
}

const boardMinimap: MinimapRenderer = (canvas, view, { selection }) => {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const style = getComputedStyle(canvas);
  const color = (token: string) => style.getPropertyValue(token).trim();
  const state = view.domainState<BoardState>('board');
  const lane = canvas.width / COLUMNS.length;
  ctx.fillStyle = color('--dc-minimap-bg');
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  COLUMNS.forEach((column, i) => {
    const left = i * lane;
    ctx.fillStyle = color('--dc-world-grid');
    ctx.fillRect(left, 0, 1, canvas.height);
    ctx.fillStyle = color(LANE_COLOR[column]);
    ctx.fillRect(left + 3, 4, lane - 6, 2);
    idsIn(state, column).forEach((id, row) => {
      ctx.fillStyle = color(selection.includes(id) ? '--dc-select' : '--dc-text-dim');
      ctx.fillRect(left + 4, 13 + row * 12, lane - 8, 8);
    });
  });
};

export function registerBoard(): DomainRegistration {
  return {
    domain: 'board',
    label: 'IncidentCraft',
    initialState: (): BoardState => ({ col: { i1: 'open', i2: 'open', i3: 'doing' }, paged: {} }),
    domainEvents: [
      { type: 'moved', schema: z.object({ id: z.string(), col: z.enum(COLUMNS) }) },
      { type: 'paged', schema: z.object({ id: z.string() }) },
    ],
    reduce: (st, e) => {
      const s = st as BoardState;
      const p = e.payload as { id: string; col: Column };
      if (e.type === 'moved') return { ...s, col: { ...s.col, [p.id]: p.col } };
      if (e.type === 'paged') return { ...s, paged: { ...s.paged, [p.id]: true } };
      return s;
    },
    targetTypes: [{ id: 'column', schema: z.object({ type: z.literal('column'), id: z.enum(COLUMNS) }) }],
    archetypes: [{ id: 'ticket', name: 'Ticket', art: { world: 'ticket.svg', portrait: 'ticket-p.svg', inspector: 'ticket-i.svg' } }],
    entities: [
      { id: 'i1', archetype: 'ticket', label: 'DB latency' },
      { id: 'i2', archetype: 'ticket', label: 'Login 500s' },
      { id: 'i3', archetype: 'ticket', label: 'Disk 90%' },
    ],
    capabilities: [
      defineCapability({
        id: 'move-ticket',
        label: 'Move to column',
        acceptedTargets: ['column'],
        selection: {
          archetypes: ['ticket'],
          min: 1,
          each: (e, view) => (view.domainState<BoardState>('board').col[e.id] === 'done' ? `${e.label} is closed and cannot be reopened` : true),
        },
        argsSchema: z.object({ from: z.record(z.string(), z.string()).default({}) }),
        // Captured at issue time so undo and replay never depend on later state.
        resolveArgs: ({ entityIds, view }) => ({ from: Object.fromEntries(entityIds.map((id) => [id, view.domainState<BoardState>('board').col[id]])) }),
        execute: (ctx) => ({ effects: ctx.command.entityIds.map((id) => ev('moved', { id, col: (ctx.command.target as unknown as { id: Column }).id })) }),
        undo: (ctx) => ctx.command.entityIds.map((id) => ev('moved', { id, col: ctx.args.from[id] })),
      }),
      defineCapability({
        id: 'page-oncall',
        label: 'Page on-call',
        requires: [PAGE_GRANT],
        argsSchema: z.object({}).default({}),
        execute: (ctx) => ({ jobs: ctx.command.entityIds.map((id) => ({ adapter: 'pager', operation: 'page', input: { id } })) }),
      }),
    ],
    adapters: [{ id: 'pager', label: 'Local simulator', submit: () => ({ state: 'running' as const }) }],
    observations: [
      {
        kind: 'acked',
        schema: z.object({ id: z.string() }),
        project: (o, p) => [ev('paged', { id: (p as { id: string }).id }), ...(o.linkedJobId ? [{ kind: 'job.updated' as const, jobId: o.linkedJobId, state: 'confirmed' as const }] : [])],
      },
    ],
    renderers: [surfaceRenderer({ id: 'board', title: 'Incident board', component: Board, contract: boardContract(600), minimap: boardMinimap })],
    resources: [
      surfaceHelp({
        idle: 'Click a ticket, or drag a box around several. Shift-click adjusts the selection.',
        selected: 'Choose Move to column and click a destination lane, or Page on-call to contact the on-call engineer.',
        line: 'Select a ticket, choose Move to column, then click its destination. Type "move i1 to done" for the same thing. "Page on-call" sends a page and waits for the pager to answer.',
      }),
      surfaceShortcut({
        id: 'board-move',
        examples: ['move i1 to doing', 'move group 1 to done'],
        parse: (text, ctx) => {
          const m = /^move\s+(i\d+|group\s+\d)\s+to\s+(open|doing|done)$/i.exec(text.trim());
          if (!m) return null;
          const who = m[1]!.toLowerCase();
          const ids = who.startsWith('group') ? [...ctx.group(Number(who.slice(-1)))] : [who];
          if (!ids.length) return { ok: false, error: `${who} is empty` };
          return { ok: true, command: { capability: 'move-ticket', entityIds: ids, target: { type: 'column', id: m[2]!.toLowerCase() } } };
        },
      }),
      surfaceProbe({ name: 'board', fn: (view) => view.domainState<BoardState>('board') }),
    ],
  };
}
