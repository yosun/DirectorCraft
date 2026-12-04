import { useEffect, useMemo } from 'react';
import type { StateView } from '@directorcraft/core';
import type { MinimapRenderer, SurfaceRendererProps } from '@directorcraft/surface';
import { GHOST, ghostPath } from '../art';
import { MAP, layoutFor, toPx } from '../map';
import '../crew.css';
import { createLiveContract, liveLayout, type LiveBody } from './layout';
import { UNFILED } from './sync';

const GHOST_FILL = 'var(--crew-ghost)';
const PLATE = 'var(--crew-plate)';
const SHADOW = 'var(--crew-shadow)';

/** One glyph per status so colour is never the only cue. */
const BADGE: Readonly<Record<string, { glyph: string; fill: string }>> = {
  'waiting-approval': { glyph: '!', fill: 'var(--dc-warn)' },
  error: { glyph: '×', fill: 'var(--dc-bad)' },
  stopped: { glyph: '■', fill: 'var(--dc-text-dim)' },
  running: { glyph: '…', fill: 'var(--crew-running)' },
};
const clip = (t: string, n: number): string => (t.length > n ? `${t.slice(0, Math.max(1, n - 1))}…` : t);

function Eyes({ cx, cy, r }: { cx: number; cy: number; r: number }) {
  return (
    <>
      {[-1, 1].map((side) => (
        <ellipse key={side} cx={cx + side * GHOST.eyeX * r} cy={cy + GHOST.eyeY * r} rx={GHOST.eyeRx * r} ry={GHOST.eyeRy * r} style={{ fill: 'var(--crew-eye)' }} />
      ))}
    </>
  );
}

/** Live Kiro Crew map: a zone per folder, a ghost per session, small ghosts beside their parent for subagents. Colours come from CSS variables (crew.css). */
export function LiveMap(p: SurfaceRendererProps) {
  const { size, selection, hover, armed, view, bindContract } = p;
  const layout = useMemo(() => layoutFor(size), [size]);
  const contract = useMemo(() => createLiveContract(size), [size]);
  useEffect(() => {
    bindContract(contract);
    return () => bindContract(null);
  }, [contract, bindContract]);
  const live = useMemo(() => liveLayout(view), [view]);
  const s = layout.scale;
  const label = Math.max(10, 1.35 * s);
  const armedFolder = armed?.pick === 'crew-folder';
  const total = live.bodies.filter((b) => b.kind === 'session').length;

  const sessionPass = (b: LiveBody) => {
    const e = view.entity(b.id);
    if (!e) return null;
    const c = toPx(layout, b);
    const r = b.r * s;
    const status = String(e.props.status ?? 'idle');
    const selected = selection.includes(b.id);
    const hovered = hover === b.id;
    const running = status === 'running' || (b.kind === 'subagent' && status === 'running');
    const dim = status === 'stopped' || status === 'cancelled' || status === 'completed';
    const ring = selected ? 'var(--dc-select)' : GHOST_FILL;
    const feet = c.y + GHOST.bottom * r + 2;
    return (
      <g key={b.id} data-testid={`entity-${b.id}`} data-entity-id={b.id} data-kind={b.kind} data-status={status} data-selected={selected} opacity={dim ? 0.6 : 1}>
        <ellipse cx={c.x} cy={feet} rx={r * 0.95} ry={r * 0.3} style={{ fill: status === 'running' ? 'var(--crew-running)' : SHADOW }} opacity={status === 'running' ? 0.7 : 1} />
        {(selected || hovered) && <ellipse cx={c.x} cy={feet} rx={r * 1.25} ry={r * 0.45} fill="none" strokeWidth={3} style={{ stroke: ring }} opacity={selected ? 1 : 0.7} />}
        <g className={running ? 'crew-working' : undefined}>
          <path d={ghostPath(c.x, c.y, r)} style={{ fill: GHOST_FILL, filter: selected ? 'drop-shadow(0 0 5px var(--crew-ghost))' : undefined }} />
          <Eyes cx={c.x} cy={c.y} r={r} />
        </g>
      </g>
    );
  };

  const labelPass = (b: LiveBody) => {
    const e = view.entity(b.id);
    if (!e) return null;
    const c = toPx(layout, b);
    const r = b.r * s;
    const status = String(e.props.status ?? 'idle');
    const badge = BADGE[status];
    const name = clip(String(b.kind === 'session' ? e.props.title || 'Untitled' : e.props.label || 'Subagent'), b.kind === 'session' ? Math.max(5, Math.floor((b.r * 4.4 * s) / 6.4)) : 8);
    const feet = c.y + GHOST.bottom * r + 2;
    const showName = b.kind === 'session' && r >= 8;
    const activity = b.kind === 'session' && r >= 10 && e.props.activity ? clip(String(e.props.activity), Math.max(6, Math.floor((b.r * 5.6 * s) / 5.4))) : '';
    const bw = Math.max(13, r * 0.7);
    return (
      <g key={`label-${b.id}`} pointerEvents="none" data-label-for={b.id}>
        {badge && (
          <g data-badge={status}>
            <circle cx={c.x + r * 0.75} cy={c.y - r * 0.85} r={bw / 2} strokeWidth={1.5} style={{ fill: badge.fill, stroke: 'var(--crew-ink)' }} />
            <text x={c.x + r * 0.75} y={c.y - r * 0.85 + bw * 0.3} textAnchor="middle" fontSize={bw * 0.85} fontWeight={800} style={{ fill: 'var(--crew-ink)' }}>
              {badge.glyph}
            </text>
          </g>
        )}
        {showName && (
          <>
            <rect x={c.x - (name.length * 6.2 + 12) / 2} y={feet + r * 0.4} width={name.length * 6.2 + 12} height={15} rx={7.5} style={{ fill: PLATE }} />
            <text x={c.x} y={feet + r * 0.4 + 11} textAnchor="middle" fontSize={10.5} fontWeight={700} style={{ fill: GHOST_FILL }}>
              {name}
            </text>
          </>
        )}
        {activity && (
          <text x={c.x} y={feet + r * 0.4 + 27} textAnchor="middle" fontSize={9.5} style={{ fill: 'var(--dc-text)' }}>
            {activity}
          </text>
        )}
      </g>
    );
  };

  return (
    <svg data-testid="crew-map" data-live="true" className="crew-map" width={size.w} height={size.h} viewBox={`0 0 ${size.w} ${size.h}`} style={{ position: 'absolute', inset: 0, background: 'var(--dc-world-bg)', userSelect: 'none' }} role="img" aria-label="Project map">
      <rect width="100%" height="100%" fill="var(--crew-field)" />
      {live.zones.map((z) => {
        const a = toPx(layout, { x: z.x, y: z.y });
        const w = z.w * s;
        const h = z.h * s;
        const pill = z.id === UNFILED ? `${z.name} (${z.count})` : `${clip(z.name, 28)} (${z.count})`;
        return (
          <g key={z.id} data-testid={`zone-${z.id}`} data-zone={z.id} data-zone-name={z.name} data-count={z.count}>
            <rect x={a.x} y={a.y} width={w} height={h} rx={10} fill="var(--crew-kiro)" fillOpacity={0.14} strokeWidth={armedFolder ? 2.5 : 1.2} strokeDasharray={armedFolder ? '6 4' : '8 5'} style={{ stroke: armedFolder ? 'var(--dc-target)' : 'var(--crew-field-line)' }} />
            <rect x={a.x + 6} y={a.y + 5} width={pill.length * label * 0.6 + label} height={label * 1.55} rx={label * 0.78} style={{ fill: PLATE }} />
            <text x={a.x + 6 + label * 0.5} y={a.y + 5 + label * 1.1} fontSize={label} fontWeight={700} style={{ fill: GHOST_FILL }}>
              {pill}
            </text>
          </g>
        );
      })}
      {live.bodies.filter((b) => b.kind === 'subagent').map(sessionPass)}
      {live.bodies.filter((b) => b.kind === 'session').map(sessionPass)}
      {live.bodies.map(labelPass)}
      {total === 0 && live.bodies.length === 0 && (
        <text x={size.w / 2} y={size.h / 2} textAnchor="middle" fontSize={14} style={{ fill: 'var(--dc-text-dim)' }} data-testid="crew-live-empty">
          No sessions yet. Connect to your Kiro Crew in the Connect panel, or build a New session.
        </text>
      )}
    </svg>
  );
}

const cssVar = (el: Element, name: string, fallback = 'currentColor'): string => getComputedStyle(el).getPropertyValue(name).trim() || fallback;

export const liveMinimap: MinimapRenderer = (canvas, view, { selection }) => {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width: w, height: h } = canvas;
  const layout = layoutFor({ w, h });
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = cssVar(canvas, '--crew-field');
  ctx.fillRect(layout.ox, layout.oy, MAP.w * layout.scale, MAP.h * layout.scale);
  const { zones, bodies } = liveLayout(view);
  ctx.strokeStyle = cssVar(canvas, '--crew-field-line');
  for (const z of zones) {
    const a = toPx(layout, z);
    ctx.strokeRect(a.x, a.y, z.w * layout.scale, z.h * layout.scale);
  }
  for (const b of bodies) {
    const c = toPx(layout, b);
    const status = String(view.entity(b.id)?.props.status ?? '');
    ctx.fillStyle = cssVar(canvas, status === 'waiting-approval' ? '--dc-warn' : status === 'error' ? '--dc-bad' : '--dc-text');
    ctx.beginPath();
    ctx.arc(c.x, c.y, b.kind === 'session' ? 3 : 1.8, 0, Math.PI * 2);
    ctx.fill();
    if (selection.includes(b.id)) {
      ctx.strokeStyle = cssVar(canvas, '--dc-select');
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(c.x, c.y, 6, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
};

export type { StateView };
