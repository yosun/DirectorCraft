import { useEffect, useMemo } from 'react';
import type { StateView } from '@directorcraft/core';
import type { MinimapRenderer, SurfaceRendererProps } from '@directorcraft/surface';
import { MAP, OBJECTIVE_HALF, OBJECTIVE_POS, WORKER_RADIUS, bodies, createMapContract, layoutFor, toPx } from './map';
import { selectCrew, type AssignmentRow } from './model';
import { workerRefOf } from './workers';
import { LiveMap, liveMinimap } from './live/LiveMap';
import { isLiveMode } from './model';
import { GHOST, ghostPath } from './art';
import './crew.css';

const STATE_VAR: Record<string, string> = { queued: '--dc-warn', requested: '--dc-warn', running: '--crew-running', confirmed: '--dc-ok', failed: '--dc-bad', unresolved: '--dc-warn' };

/** Work shown above each worker: the effective assignment's document and its state. */
function workOf(view: StateView): Map<string, { row: AssignmentRow; count: number }> {
  const m = new Map<string, { row: AssignmentRow; count: number }>();
  for (const a of selectCrew(view.state).effective) m.set(a.workerId, { row: a, count: (m.get(a.workerId)?.count ?? 0) + 1 });
  return m;
}

const GHOST_FILL = 'var(--crew-ghost)';
const EYE = 'var(--crew-eye)';
const PLATE = 'var(--crew-plate)';
const SHADOW = 'var(--crew-shadow)';
const INK = 'var(--crew-ink)';

/** The two pill eyes of a ghost centred on (cx, cy) with unit size r. */
function Eyes({ cx, cy, r, fill = EYE }: { cx: number; cy: number; r: number; fill?: string }) {
  return (
    <>
      {[-1, 1].map((side) => (
        <ellipse key={side} cx={cx + side * GHOST.eyeX * r} cy={cy + GHOST.eyeY * r} rx={GHOST.eyeRx * r} ry={GHOST.eyeRy * r} style={{ fill }} />
      ))}
    </>
  );
}

/** Dark label pill with white text, readable on the purple tile in both themes. */
function Pill({ x, y, text, size, anchor = 'start' }: { x: number; y: number; text: string; size: number; anchor?: 'start' | 'middle' }) {
  const w = text.length * size * 0.6 + size;
  const left = anchor === 'middle' ? x - w / 2 : x;
  return (
    <g>
      <rect x={left} y={y - size * 1.05} width={w} height={size * 1.55} rx={size * 0.78} style={{ fill: PLATE }} />
      <text x={left + size * 0.5} y={y} fontSize={size} fontWeight={700} style={{ fill: GHOST_FILL }}>{text}</text>
    </g>
  );
}

/** Spatial project map on a Kiro Crew purple tile: workers are plump white ghosts, the report is a white page card. Colours come from CSS variables (crew.css). */
export function CrewMap(p: SurfaceRendererProps) {
  return isLiveMode(p.view.state) ? <LiveMap {...p} /> : <LocalCrewMap {...p} />;
}

function LocalCrewMap(p: SurfaceRendererProps) {
  const { size, selection, hover, armed, view } = p;
  const layout = useMemo(() => layoutFor(size), [size]);
  const contract = useMemo(() => createMapContract(size), [size]);
  const { bindContract } = p;
  useEffect(() => {
    bindContract(contract);
    return () => bindContract(null);
  }, [contract, bindContract]);

  const work = workOf(view);
  const s = layout.scale;
  const armedObjective = armed?.pick === 'work-objective';
  const label = Math.max(11, 1.5 * s);
  const mapBodies = bodies(view, layout);
  const desk = toPx(layout, OBJECTIVE_POS);
  const zone = { fill: 'var(--crew-kiro)', fillOpacity: 0.14, stroke: 'var(--crew-field-line)' };

  /** Size, work and label geometry of a worker body; shared by the ghost pass and the label pass. */
  const workerLook = (b: { id: string; cx: number; cy: number }) => {
        const r = WORKER_RADIUS * s * 1.35;
        const w = work.get(b.id);
        const a = w?.row;
        const st = a?.state;
        const ref = workerRefOf(view, b.id);
        const full = view.entity(b.id)?.label ?? '';
        const named = /^Worker \d+$/.test(full) ? '' : full.slice(0, 12); // custom names only; fixtures read W1..W4
        const plate = named ? `${ref} ${named}` : ref;
        const plateW = Math.max(36, plate.length * 7 + 22);
        const stateVar = `var(${STATE_VAR[st ?? ''] ?? '--dc-text-dim'})`;
        const feet = b.cy + GHOST.bottom * r + 2;
    return { r, w, a, st, plate, plateW, stateVar, feet };
  };

  return (
    <svg data-testid="crew-map" className="crew-map" width={size.w} height={size.h} viewBox={`0 0 ${size.w} ${size.h}`} style={{ position: 'absolute', inset: 0, background: 'var(--dc-world-bg)', userSelect: 'none' }} role="img" aria-label="Project map">
      <defs>
        <pattern id="crew-map-grid" width={4 * s} height={4 * s} patternUnits="userSpaceOnUse" x={layout.ox} y={layout.oy}>
          <path d={`M0 ${4 * s}V0H${4 * s}`} fill="none" stroke="var(--crew-field-line)" strokeWidth={0.65} opacity={0.62} />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="var(--crew-field)" />
      <rect width="100%" height="100%" fill="url(#crew-map-grid)" />
      <g transform={`translate(${layout.ox} ${layout.oy}) scale(${s})`} strokeLinejoin="round">
        <path d="M5 25 11 20H36L43 27V62L37 68H11L5 62Z" style={zone} strokeWidth={0.4} />
        <path d="M63 9 67 5H91L96 10V21L91 26H68L63 21Z" style={zone} strokeWidth={0.4} />
        <path d="M72 39 76 35H107L112 40V63L107 68H77L72 63Z" style={zone} strokeWidth={0.4} />
        <path d="M42 54H55L62 47H72M83 26V35" fill="none" stroke="var(--crew-field-line)" strokeWidth={0.6} strokeDasharray="1.4 1.4" />
      </g>
      {/* Only effective assignments link a worker to the report. */}
      <g fill="none" strokeWidth={1.5} pointerEvents="none">
        {mapBodies.map((body) => {
          const assignment = work.get(body.id)?.row;
          if (!assignment) return null;
          const middle = (body.cx + desk.x) / 2;
          return <path key={body.id} d={`M${body.cx} ${body.cy} C${middle} ${body.cy}, ${middle} ${desk.y}, ${desk.x} ${desk.y}`}
            stroke={`var(${STATE_VAR[assignment.state] ?? '--dc-text-dim'})`} strokeDasharray={assignment.state === 'confirmed' ? undefined : '4 3'} />;
        })}
      </g>
      {/* region names, in screen px so they stay readable */}
      {([['Crew lawn', 8, 22], ['Standby yard', 66, 8], ['Report desk', 75, 41]] as const).map(([t, x, y]) => {
        const at = toPx(layout, { x, y });
        return <Pill key={t} x={at.x} y={at.y} text={t} size={label} />;
      })}
      {mapBodies.map((b) => {
        const selected = selection.includes(b.id);
        const hovered = hover === b.id;
        const ring = selected ? 'var(--dc-select)' : GHOST_FILL;
        if (b.kind === 'objective') {
          const hw = OBJECTIVE_HALF.w * s;
          const hh = OBJECTIVE_HALF.h * s;
          const L = b.cx - hw;
          const T = b.cy - hh * 1.05;
          const W = 2 * hw;
          const H = hh * 2.05;
          const gr = hh * 0.62;
          return (
            <g key={b.id} data-testid={`entity-${b.id}`} data-entity-id={b.id} data-kind="objective" data-selected={selected} data-armed-target={armedObjective}>
              {armedObjective && <rect x={L - 8} y={T - 8} width={W + 16} height={H + 16} rx={hh * 0.7} fill="none" strokeDasharray="6 4" strokeWidth={2.5} style={{ stroke: 'var(--dc-target)' }} />}
              {(selected || hovered) && <rect x={L - 5} y={T - 5} width={W + 10} height={H + 10} rx={hh * 0.6} fill="none" strokeWidth={3} style={{ stroke: ring }} />}
              <rect x={L + 2} y={T + 5} width={W} height={H} rx={hh * 0.5} style={{ fill: SHADOW }} />
              <rect x={L} y={T} width={W} height={H} rx={hh * 0.5} style={{ fill: GHOST_FILL }} />
              <path d={ghostPath(L + W * 0.3, T + H * 0.55, gr)} style={{ fill: 'var(--crew-kiro)' }} />
              <Eyes cx={L + W * 0.3} cy={T + H * 0.55} r={gr} fill={GHOST_FILL} />
              <path d={`M${L + W * 0.55} ${T + H * 0.3}h${W * 0.3}M${L + W * 0.55} ${T + H * 0.5}h${W * 0.3}M${L + W * 0.55} ${T + H * 0.7}h${W * 0.18}`} fill="none" strokeWidth={Math.max(2, hh * 0.14)} strokeLinecap="round" style={{ stroke: 'var(--crew-kiro)' }} opacity={0.55} />
              <Pill x={b.cx} y={T + H + 8 + label} text="Report" size={label} anchor="middle" />
              {(armedObjective || hovered) && <Pill x={b.cx} y={T + H + 8 + label * 3} text={armedObjective ? 'Click to assign here' : 'Right-click to assign documents'} size={label} anchor="middle" />}
            </g>
          );
        }
        const { r, a, st, stateVar, feet } = workerLook(b);
        const decoy = b.id === 'W4';
        return (
          <g key={b.id} data-testid={`entity-${b.id}`} data-entity-id={b.id} data-kind="worker" data-selected={selected} data-doc={a?.docRef ?? ''} data-work-state={st ?? ''} opacity={decoy ? 0.8 : 1}>
            <ellipse cx={b.cx} cy={feet} rx={r * 0.95} ry={r * 0.3} style={{ fill: st ? stateVar : SHADOW }} opacity={st ? 0.6 : 1} />
            {(selected || hovered) && <ellipse cx={b.cx} cy={feet} rx={r * 1.25} ry={r * 0.45} fill="none" strokeWidth={3} style={{ stroke: ring }} opacity={selected ? 1 : 0.7} />}
            {/* Kiro Crew agent: a plump white ghost with two pill eyes, no outline */}
            <path d={ghostPath(b.cx, b.cy, r)} style={{ fill: GHOST_FILL, filter: selected ? 'drop-shadow(0 0 5px var(--crew-ghost))' : undefined }} />
            <Eyes cx={b.cx} cy={b.cy} r={r} />
          </g>
        );
      })}
      {/* labels last, so a neighbouring ghost never hides a name plate or document badge */}
      {mapBodies.map((b) => {
        if (b.kind !== 'worker') return null;
        const selected = selection.includes(b.id);
        const { r, w, a, st, plate, plateW, stateVar, feet } = workerLook(b);
        return (
          <g key={`label-${b.id}`} pointerEvents="none" data-label-for={b.id}>
            {/* name plate with a state pip */}
            <rect x={b.cx - plateW / 2} y={feet + r * 0.45} width={plateW} height={17} rx={8.5} style={{ fill: PLATE }} />
            <circle cx={b.cx - plateW / 2 + 9} cy={feet + r * 0.45 + 8.5} r={3.5} style={{ fill: stateVar }} />
            <text x={b.cx + 5} y={feet + r * 0.45 + 12.5} textAnchor="middle" fontSize={11} fontWeight={700} style={{ fill: GHOST_FILL }}>{plate}</text>
            {a && st && (
              <g>
                <rect x={b.cx - (w!.count > 1 ? 26 : 16)} y={b.cy - r * 1.05 - 22} width={w!.count > 1 ? 52 : 32} height={18} rx={9} strokeWidth={2} style={{ fill: GHOST_FILL, stroke: stateVar }} />
                <text x={b.cx} y={b.cy - r * 1.05 - 9} textAnchor="middle" fontSize={11} fontWeight={700} style={{ fill: INK }}>{a.docRef}{w!.count > 1 ? ` +${w!.count - 1}` : ''}</text>
              </g>
            )}
          </g>
        );
      })}
    </svg>
  );
}

const cssVar = (el: Element, name: string, fallback = 'currentColor'): string => getComputedStyle(el).getPropertyValue(name).trim() || fallback;

/** Renderer-provided tactical minimap (plan X6). Reads theme tokens through computed style. */
export const crewMinimap: MinimapRenderer = (canvas, view, ctxArg) => {
  if (isLiveMode(view.state)) return liveMinimap(canvas, view, ctxArg);
  const { selection } = ctxArg;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width: w, height: h } = canvas;
  const layout = layoutFor({ w, h });
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = cssVar(canvas, '--crew-field');
  ctx.fillRect(layout.ox, layout.oy, MAP.w * layout.scale, MAP.h * layout.scale);
  for (const b of bodies(view, layout)) {
    ctx.fillStyle = cssVar(canvas, b.kind === 'objective' ? '--dc-accent' : '--dc-text');
    ctx.beginPath();
    ctx.arc(b.cx, b.cy, b.kind === 'objective' ? 4 : 3, 0, Math.PI * 2);
    ctx.fill();
    if (selection.includes(b.id)) {
      ctx.strokeStyle = cssVar(canvas, '--dc-select');
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(b.cx, b.cy, 6, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
};
