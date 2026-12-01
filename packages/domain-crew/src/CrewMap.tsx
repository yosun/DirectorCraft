import { useEffect, useMemo } from 'react';
import type { StateView } from '@directorcraft/core';
import type { MinimapRenderer, SurfaceRendererProps } from '@directorcraft/surface';
import { MAP, OBJECTIVE_HALF, OBJECTIVE_POS, WORKER_POS, WORKER_RADIUS, bodies, createMapContract, layoutFor, toPx } from './map';
import { selectCrew, type AssignmentRow } from './model';
import { workerRefOf } from './workers';

const STATE_VAR: Record<string, string> = { queued: '--dc-warn', requested: '--dc-warn', running: '--dc-accent', confirmed: '--dc-ok', failed: '--dc-bad', unresolved: '--dc-warn' };

/** Work shown above each worker: the effective assignment's document and its state. */
function workOf(view: StateView): Map<string, { row: AssignmentRow; count: number }> {
  const m = new Map<string, { row: AssignmentRow; count: number }>();
  for (const a of selectCrew(view.state).effective) m.set(a.workerId, { row: a, count: (m.get(a.workerId)?.count ?? 0) + 1 });
  return m;
}

const SOFT = (token: string, pct: number, base = '--dc-world-ground') => `color-mix(in srgb, var(${token}) ${pct}%, var(${base}))`;
const SHADOW = 'color-mix(in srgb, var(--dc-text) 28%, transparent)';
/** Trees and rocks are placed in map units so the scene keeps its shape when the viewport resizes. */
const TREES: readonly [number, number, number][] = [[4, 8, 3.2], [10, 14, 2.6], [5, 70, 3.4], [14, 75, 2.6], [50, 74, 3], [60, 8, 2.8], [100, 10, 3.4], [112, 20, 2.8], [112, 72, 3.4], [66, 70, 2.6], [46, 20, 2.4]];

/** Spatial project map: terrain regions, a road to the report hall, workers as characters with foot rings and state badges. Colours are theme CSS variables only. */
export function CrewMap(p: SurfaceRendererProps) {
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
  const label = Math.max(11, 1.6 * s);
  const road = `M${WORKER_POS.W3!.x + 6} ${WORKER_POS.W3!.y} C 48 58, 60 60, ${OBJECTIVE_POS.x - 14} ${OBJECTIVE_POS.y + 4}`;

  return (
    <svg data-testid="crew-map" width={size.w} height={size.h} viewBox={`0 0 ${size.w} ${size.h}`} style={{ position: 'absolute', inset: 0, background: 'var(--dc-world-bg)', userSelect: 'none' }} role="img" aria-label="Project map">
      <g transform={`translate(${layout.ox} ${layout.oy}) scale(${s})`}>
        <rect width={MAP.w} height={MAP.h} rx={3} style={{ fill: 'var(--dc-world-ground)', stroke: 'var(--dc-panel-edge)' }} strokeWidth={0.6} />
        {/* terrain regions */}
        <path d="M6 24 Q24 18 42 26 Q48 46 40 66 Q22 72 8 66 Q2 46 6 24Z" style={{ fill: SOFT('--dc-unit', 30), stroke: SOFT('--dc-unit', 60) }} strokeWidth={0.5} strokeDasharray="2 1.2" />
        <path d="M64 5 Q82 2 96 8 Q98 20 90 26 Q74 28 64 22Z" style={{ fill: SOFT('--dc-warn', 22), stroke: SOFT('--dc-warn', 50) }} strokeWidth={0.5} strokeDasharray="2 1.2" />
        <path d="M74 38 L110 38 Q114 52 108 66 L76 66 Q72 52 74 38Z" style={{ fill: SOFT('--dc-panel-edge', 30), stroke: SOFT('--dc-panel-edge', 70) }} strokeWidth={0.5} />
        {/* tiled plaza */}
        {[0, 1, 2, 3, 4].map((i) => (
          <path key={i} d={`M${76 + i * 7} 38 L${76 + i * 7} 66`} style={{ stroke: SOFT('--dc-panel-edge', 45) }} strokeWidth={0.25} />
        ))}
        {[0, 1, 2, 3].map((i) => (
          <path key={i} d={`M75 ${43 + i * 7} L110 ${43 + i * 7}`} style={{ stroke: SOFT('--dc-panel-edge', 45) }} strokeWidth={0.25} />
        ))}
        {/* road from the lawn to the report hall */}
        <path d={road} fill="none" strokeWidth={4.4} strokeLinecap="round" style={{ stroke: SOFT('--dc-panel-edge', 55) }} />
        <path d={road} fill="none" strokeWidth={0.4} strokeDasharray="1.6 1.6" strokeLinecap="round" style={{ stroke: 'var(--dc-text-dim)' }} />
        {/* scenery */}
        {TREES.map(([x, y, r]) => (
          <g key={`${x}-${y}`}>
            <ellipse cx={x + 0.6} cy={y + r * 0.9} rx={r * 0.9} ry={r * 0.35} style={{ fill: SHADOW }} />
            <rect x={x - 0.4} y={y + r * 0.2} width={0.8} height={r * 0.8} style={{ fill: SOFT('--dc-panel-edge', 70, '--dc-panel-lo') }} />
            <circle cx={x} cy={y} r={r} style={{ fill: SOFT('--dc-unit', 55, '--dc-world-ground'), stroke: SOFT('--dc-unit', 85) }} strokeWidth={0.3} />
            <circle cx={x - r * 0.3} cy={y - r * 0.3} r={r * 0.45} style={{ fill: SOFT('--dc-unit', 80), opacity: 0.55 }} />
          </g>
        ))}
        <g>
          <rect x={92} y={13} width={4} height={3} rx={0.5} style={{ fill: SOFT('--dc-panel-edge', 60, '--dc-panel-lo'), stroke: 'var(--dc-panel-edge)' }} strokeWidth={0.25} />
          <rect x={86} y={19} width={3.4} height={3} rx={0.5} style={{ fill: SOFT('--dc-panel-edge', 50, '--dc-panel-lo'), stroke: 'var(--dc-panel-edge)' }} strokeWidth={0.25} />
        </g>
      </g>
      {/* region names, in screen px so they stay readable */}
      {([['West lawn', 8, 22.5], ['North yard', 70, 9], ['Report desk', 75.5, 41.5]] as const).map(([t, x, y]) => {
        const at = toPx(layout, { x, y });
        return (
          <text key={t} x={at.x} y={at.y} fontSize={label} fontWeight={700} letterSpacing={1.2} style={{ fill: 'var(--dc-text-dim)', textTransform: 'uppercase' }} opacity={0.85}>
            {t}
          </text>
        );
      })}
      {bodies(view, layout).map((b) => {
        const selected = selection.includes(b.id);
        const hovered = hover === b.id;
        if (b.kind === 'objective') {
          const hw = OBJECTIVE_HALF.w * s;
          const hh = OBJECTIVE_HALF.h * s;
          const roofH = hh * 0.8;
          const dx = hw * 0.35; // oblique offset of the roof and the side wall
          const L = b.cx - hw;
          const R = b.cx + hw;
          const T = b.cy - hh * 0.2; // top edge of the front wall
          const B = b.cy + hh;
          return (
            <g key={b.id} data-testid={`entity-${b.id}`} data-entity-id={b.id} data-kind="objective" data-selected={selected} data-armed-target={armedObjective}>
              {armedObjective && <rect x={L - 8} y={b.cy - hh - roofH - 8} width={2 * hw + dx + 16} height={2 * hh + roofH + 16} rx={6} fill="none" strokeDasharray="6 4" strokeWidth={2} style={{ stroke: 'var(--dc-target)' }} />}
              {(selected || hovered) && <ellipse cx={b.cx + dx / 2} cy={B + 2} rx={hw * 1.35} ry={hh * 0.45} fill="none" strokeWidth={3} style={{ stroke: selected ? 'var(--dc-select)' : 'var(--dc-accent)' }} />}
              <ellipse cx={b.cx + dx / 2} cy={B + 2} rx={hw * 1.25} ry={hh * 0.35} style={{ fill: SHADOW }} />
              {/* side wall, front wall, roof */}
              <path d={`M${R} ${T} L${R + dx} ${T - roofH * 0.45} L${R + dx} ${B - roofH * 0.45} L${R} ${B}Z`} strokeWidth={1.5} style={{ fill: 'var(--dc-panel-lo)', stroke: 'var(--dc-panel-edge)' }} />
              <rect x={L} y={T} width={2 * hw} height={B - T} strokeWidth={2} style={{ fill: 'var(--dc-panel)', stroke: 'var(--dc-panel-edge)' }} />
              <path d={`M${L - 4} ${T} L${L + dx} ${T - roofH} L${R + dx + 4} ${T - roofH} L${R + 4} ${T}Z`} strokeWidth={2} strokeLinejoin="round" style={{ fill: SOFT('--dc-accent', 55, '--dc-panel'), stroke: 'var(--dc-panel-edge)' }} />
              <rect x={b.cx - hw * 0.18} y={B - (B - T) * 0.55} width={hw * 0.36} height={(B - T) * 0.55} rx={2} style={{ fill: 'var(--dc-panel-lo)', stroke: 'var(--dc-panel-edge)' }} />
              <path d={`M${L + hw * 0.15} ${T + (B - T) * 0.25}h${hw * 0.45}M${L + hw * 0.15} ${T + (B - T) * 0.5}h${hw * 0.45}M${R - hw * 0.6} ${T + (B - T) * 0.25}h${hw * 0.45}M${R - hw * 0.6} ${T + (B - T) * 0.5}h${hw * 0.3}`} fill="none" strokeWidth={2} strokeLinecap="round" style={{ stroke: 'var(--dc-text-dim)' }} />
              <path d={`M${b.cx + dx} ${T - roofH} V${T - roofH - hh * 0.9}`} strokeWidth={2} style={{ stroke: 'var(--dc-panel-edge)' }} />
              <path d={`M${b.cx + dx} ${T - roofH - hh * 0.9} h${hw * 0.5} l-${hw * 0.12} ${hh * 0.22} l${hw * 0.12} ${hh * 0.22} h-${hw * 0.5}Z`} style={{ fill: 'var(--dc-target)' }} />
              <text x={b.cx + dx / 2} y={B + 18} textAnchor="middle" fontSize={label} fontWeight={700} style={{ fill: 'var(--dc-text)' }}>Report</text>
              {(armedObjective || hovered) && <text x={b.cx + dx / 2} y={B + 18 + label * 1.3} textAnchor="middle" fontSize={label} fontWeight={700} style={{ fill: 'var(--dc-target)' }}>{armedObjective ? 'Click to assign here' : 'Right-click to assign documents'}</text>}
            </g>
          );
        }
        const r = WORKER_RADIUS * s;
        const w = work.get(b.id);
        const a = w?.row;
        const st = a?.state;
        const ref = workerRefOf(view, b.id);
        const full = view.entity(b.id)?.label ?? '';
        const named = /^Worker \d+$/.test(full) ? '' : full.slice(0, 12); // custom names only; fixtures read W1..W4
        const plate = named ? `${ref} ${named}` : ref;
        const plateW = Math.max(34, plate.length * 7 + 20);
        const decoy = b.id === 'W4';
        const stateVar = `var(${STATE_VAR[st ?? ''] ?? '--dc-text-dim'})`;
        const feet = b.cy + r * 0.85;
        return (
          <g key={b.id} data-testid={`entity-${b.id}`} data-entity-id={b.id} data-kind="worker" data-selected={selected} data-doc={a?.docRef ?? ''} data-work-state={st ?? ''} opacity={decoy ? 0.75 : 1}>
            <ellipse cx={b.cx} cy={feet} rx={r * 1.1} ry={r * 0.38} style={{ fill: SHADOW }} />
            {(selected || hovered) && <ellipse cx={b.cx} cy={feet} rx={r * 1.45} ry={r * 0.55} fill="none" strokeWidth={3} style={{ stroke: selected ? 'var(--dc-select)' : 'var(--dc-accent)' }} />}
            {/* character: legs, torso, head with a hard hat */}
            <rect x={b.cx - r * 0.42} y={b.cy + r * 0.35} width={r * 0.3} height={r * 0.5} rx={2} style={{ fill: 'var(--dc-panel-lo)' }} />
            <rect x={b.cx + r * 0.12} y={b.cy + r * 0.35} width={r * 0.3} height={r * 0.5} rx={2} style={{ fill: 'var(--dc-panel-lo)' }} />
            <rect x={b.cx - r * 0.62} y={b.cy - r * 0.3} width={r * 1.24} height={r * 0.85} rx={r * 0.3} strokeWidth={2} style={{ fill: 'var(--dc-unit)', stroke: 'var(--dc-unit-edge)' }} />
            <circle cx={b.cx} cy={b.cy - r * 0.62} r={r * 0.42} strokeWidth={1.5} style={{ fill: 'var(--dc-bone)', stroke: 'var(--dc-unit-edge)' }} />
            <path d={`M${b.cx - r * 0.46} ${b.cy - r * 0.72}a${r * 0.46} ${r * 0.4} 0 0 1 ${r * 0.92} 0z`} style={{ fill: 'var(--dc-accent)', stroke: 'var(--dc-unit-edge)' }} strokeWidth={1} />
            <path d={`M${b.cx - r * 0.5} ${b.cy - r * 0.05}h${r}`} strokeWidth={2} style={{ stroke: stateVar }} />
            {/* name plate with a state pip */}
            <rect x={b.cx - plateW / 2} y={feet + r * 0.5} width={plateW} height={16} rx={3} strokeWidth={1.5} style={{ fill: 'var(--dc-panel)', stroke: selected ? 'var(--dc-select)' : 'var(--dc-panel-edge)' }} />
            <circle cx={b.cx - plateW / 2 + 8} cy={feet + r * 0.5 + 8} r={3} style={{ fill: stateVar }} />
            <text x={b.cx + 4} y={feet + r * 0.5 + 12} textAnchor="middle" fontSize={11} fontWeight={700} style={{ fill: 'var(--dc-text)' }}>{plate}</text>
            {a && st && (
              <g>
                <rect x={b.cx - 14} y={b.cy - r * 1.3 - 18} width={w!.count > 1 ? 40 : 28} height={16} rx={3} strokeWidth={1.5} style={{ fill: 'var(--dc-panel)', stroke: stateVar }} transform={w!.count > 1 ? `translate(-6 0)` : undefined} />
                <text x={b.cx} y={b.cy - r * 1.3 - 6} textAnchor="middle" fontSize={11} fontWeight={700} style={{ fill: 'var(--dc-text)' }}>{a.docRef}{w!.count > 1 ? ` +${w!.count - 1}` : ''}</text>
              </g>
            )}
          </g>
        );
      })}
    </svg>
  );
}

const cssVar = (el: Element, name: string): string => getComputedStyle(el).getPropertyValue(name).trim() || 'currentColor';

/** Renderer-provided tactical minimap (plan X6). Reads theme tokens through computed style. */
export const crewMinimap: MinimapRenderer = (canvas, view, { selection }) => {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width: w, height: h } = canvas;
  const layout = layoutFor({ w, h });
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = cssVar(canvas, '--dc-world-ground');
  ctx.fillRect(layout.ox, layout.oy, MAP.w * layout.scale, MAP.h * layout.scale);
  for (const b of bodies(view, layout)) {
    ctx.fillStyle = cssVar(canvas, b.kind === 'objective' ? '--dc-target' : '--dc-unit');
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
