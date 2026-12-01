import { useEffect, useRef } from 'react';
import { createFixtureDomain, type DomainRegistration, type FixtureHooks, type FxState, type Point, type StateView } from '@directorcraft/core';
import { surfacePanel, surfaceProbe, surfaceRenderer, surfaceShortcut, surfaceWidget, type SurfaceRendererContract, type SurfaceRendererProps, type SurfaceWidgetProps } from '../contract';

/**
 * Surface-local test domain: core's fixture domain ("fx") plus a DOM renderer, widget, panel, shortcut and probe.
 * It exercises every surface slot before the real domains land. It is NOT a product domain.
 */
const CELL = 80;
const SHORE_X = 300; // x >= SHORE_X is the "regional services shore"; left of it is the VPC zone
const MARKS: Record<string, { x: number; y: number }> = { A: { x: 0, y: 2 }, B: { x: 3, y: 2 } };

const center = (s: FxState, id: string): Point | null => {
  const p = s.positions[id];
  return p ? { x: p.x * CELL + 40, y: p.y * CELL + 40 } : null;
};
const buckets = (view: StateView) => view.entities({ archetype: 'bucket' });
const bucketCenter = (view: StateView, id: string): Point | null => {
  const i = buckets(view).findIndex((b) => b.id === id);
  return i < 0 ? null : { x: SHORE_X + 120, y: 50 + i * 60 };
};

const contract: SurfaceRendererContract = {
  hitTest(pt, view) {
    const s = view.domainState<FxState>('fx');
    for (const e of view.entities({ archetype: 'unit' })) {
      const c = center(s, e.id);
      if (c && Math.hypot(c.x - pt.x, c.y - pt.y) < 26) return e.id;
    }
    for (const b of buckets(view)) {
      const c = bucketCenter(view, b.id);
      if (c && Math.abs(c.x - pt.x) < 30 && Math.abs(c.y - pt.y) < 22) return b.id;
    }
    return null;
  },
  entitiesInRect(r, view) {
    const s = view.domainState<FxState>('fx');
    const inside = (c: Point | null) => !!c && c.x >= r.x && c.x <= r.x + r.w && c.y >= r.y && c.y <= r.y + r.h;
    return [
      ...view.entities({ archetype: 'unit' }).filter((e) => inside(center(s, e.id))).map((e) => e.id),
      ...buckets(view).filter((b) => inside(bucketCenter(view, b.id))).map((b) => b.id),
    ];
  },
  pick(targetType, pt) {
    if (targetType !== 'point') return null;
    return { x: Math.round((pt.x - 40) / CELL), y: Math.round((pt.y - 40) / CELL) };
  },
};

function FixtureStage(p: SurfaceRendererProps) {
  const s = p.view.domainState<FxState>('fx');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    p.bindContract(contract);
    return () => p.bindContract(null);
  }, [p]);
  return (
    <div ref={ref} data-testid="fx-stage" style={{ position: 'absolute', inset: 0, color: 'var(--dc-text)' }}>
      <div style={{ position: 'absolute', left: 0, top: 0, width: SHORE_X, bottom: 0, background: 'var(--dc-world-ground)', borderRight: '2px dashed var(--dc-world-grid)' }}>
        <small style={{ position: 'absolute', left: 6, bottom: 4, color: 'var(--dc-text-dim)' }}>VPC zone</small>
      </div>
      <small style={{ position: 'absolute', left: SHORE_X + 6, bottom: 4, color: 'var(--dc-text-dim)' }}>Regional services shore</small>
      {p.view.entities({ archetype: 'unit' }).map((e) => {
        const c = center(s, e.id)!;
        const sel = p.selection.includes(e.id);
        return (
          <div
            key={e.id}
            data-testid={`fx-unit-${e.id}`}
            data-entity-id={e.id}
            data-selected={String(sel)}
            style={{
              position: 'absolute', left: c.x - 22, top: c.y - 22, width: 44, height: 44, borderRadius: 8,
              background: 'var(--dc-unit)', border: `3px solid ${sel ? 'var(--dc-select)' : 'var(--dc-unit-edge)'}`, display: 'grid', placeItems: 'center',
              outline: p.hover === e.id ? '2px solid var(--dc-accent)' : 'none',
            }}
          >
            <span style={{ background: 'var(--dc-panel)', color: 'var(--dc-text)', padding: '0 3px', borderRadius: 3 }}>{e.id}</span>
          </div>
        );
      })}
      {buckets(p.view).map((b) => {
        const c = bucketCenter(p.view, b.id)!;
        const sel = p.selection.includes(b.id);
        return (
          <div key={b.id} data-testid={`fx-bucket-${b.label}`} data-entity-id={b.id} data-selected={String(sel)}
            style={{ position: 'absolute', left: c.x - 30, top: c.y - 20, width: 60, height: 40, border: `3px solid ${sel ? 'var(--dc-select)' : 'var(--dc-unit-edge)'}`, background: 'var(--dc-unit)', fontSize: 10, overflow: 'hidden' }}>
            <span style={{ background: 'var(--dc-panel)', color: 'var(--dc-text)', padding: '0 2px' }}>{b.label}</span>
          </div>
        );
      })}
      {p.placement?.point && (
        <div data-testid="fx-ghost" data-valid={String(p.placement.preview?.valid ?? false)}
          style={{ position: 'absolute', left: p.placement.point.x - 30, top: p.placement.point.y - 20, width: 60, height: 40, border: `2px dashed ${p.placement.preview?.valid ? 'var(--dc-ok)' : 'var(--dc-bad)'}`, pointerEvents: 'none' }} />
      )}
    </div>
  );
}

function FixtureWidget({ api, close }: SurfaceWidgetProps) {
  return (
    <div>
      <label>
        playhead{' '}
        <input data-testid="fx-playhead" type="range" min={0} max={4} step={0.5} value={api.playhead} onChange={(e) => api.setPlayhead(Number(e.target.value))} />
      </label>{' '}
      <span data-testid="fx-playhead-value">{api.playhead}</span>{' '}
      <button className="dc-btn" data-testid="fx-widget-place" onClick={() => api.arm({ capability: 'move', label: 'Place at playhead', pick: 'point', needsPlayhead: true, origin: 'widget' })}>
        Place at playhead
      </button>{' '}
      <button className="dc-btn" onClick={close}>Done</button>
    </div>
  );
}

export function createSurfaceFixtureDomain(hooks: FixtureHooks = {}): DomainRegistration {
  const base = createFixtureDomain(hooks);
  return {
    ...base,
    archetypes: (base.archetypes ?? []).map((a) =>
      a.id === 'bucket'
        ? {
            ...a,
            placement: {
              kind: 'external' as const,
              preview: (pt, view, params) => {
                if (pt.x < SHORE_X) return { valid: false as const, reason: 'Inside the VPC zone: buckets live on the regional services shore.' };
                const name = (params as { name?: string })?.name;
                if (buckets(view).some((b) => b.props.name === name)) return { valid: false as const, reason: `Bucket name "${name}" already exists.` };
                return { valid: true as const };
              },
              toCommand: (_pt, params) => ({ domain: 'fx', capability: 'create-bucket', entityIds: [], args: params }),
            },
          }
        : a,
    ),
    renderers: [surfaceRenderer({
      id: 'fx-stage',
      component: FixtureStage,
      contract,
      minimap: (canvas, view) => {
        const g = canvas.getContext?.('2d');
        if (!g) return;
        g.clearRect(0, 0, canvas.width, canvas.height);
        const s = view.domainState<FxState>('fx');
        g.fillStyle = getComputedStyle(canvas).getPropertyValue('--dc-unit').trim() || '#888';
        for (const e of view.entities({ archetype: 'unit' })) {
          const c = center(s, e.id);
          if (c) g.fillRect(c.x / 4, c.y / 4, 6, 6);
        }
      },
    })],
    widgets: [surfaceWidget({
      id: 'fx-timeline',
      title: 'Fixture timeline',
      slot: 'timeline',
      component: FixtureWidget,
      provider: {
        id: 'fx-shot',
        duration: () => 4,
        tracks: () => [],
        retime: () => ({ domain: 'fx', capability: 'move', entityIds: [] }),
        commands: [{ capability: 'move', label: 'Place at playhead', needsPlayhead: true, arming: { pick: 'point' } }],
      },
    })],
    resources: [
      surfaceShortcut({
        id: 'fx-move',
        examples: ['move group 1 to mark B'],
        parse: (text, ctx) => {
          const m = /^move group (\d) to mark ([a-z])$/i.exec(text.trim());
          if (!m) return null;
          const ids = ctx.group(Number(m[1]));
          if (!ids.length) return { ok: false, error: `group ${m[1]} is empty` };
          const mark = MARKS[m[2]!.toUpperCase()];
          if (!mark) return { ok: false, error: `unknown mark ${m[2]}` };
          return { ok: true, command: { capability: 'move', entityIds: [...ids], target: { type: 'point', ...mark }, args: { duration: 4 } } };
        },
      }),
      surfaceProbe({ name: 'positionOf', fn: (view, id: string) => view.domainState<FxState>('fx').positions[id] ?? null }),
      surfacePanel({
        id: 'fx-clock',
        title: 'Fixture clock',
        slot: 'clock',
        component: ({ api }) => (
          <button className="dc-btn" data-testid="fx-step" onClick={() => api.setPlayhead(api.playhead + 1)}>
            Step
          </button>
        ),
      }),
    ],
  };
}
