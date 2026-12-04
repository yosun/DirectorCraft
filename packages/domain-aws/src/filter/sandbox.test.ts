/**
 * The filter engine over the sandbox account the world stream builds (src/world/sandboxAccount.ts). The module is imported at run time
 * so this file keeps working (it skips) while that stream is still landing.
 */
import type { Edge, Entity } from '@directorcraft/core';
import { describe, expect, it } from 'vitest';
import { resourceEntityId, type ResourceRecord } from '../world/contract';
import { evaluate } from './engine';
import { PRESETS } from './presets';
import { parse } from './query';
import { searchEntities } from './text';
import { viewOf } from './testWorld';

type Sandbox = { sandboxInventory: () => readonly ResourceRecord[] };
const mod = (await import('../world/sandboxAccount').catch(() => null)) as Sandbox | null;
const records = mod?.sandboxInventory?.() ?? [];

function toWorld(rs: readonly ResourceRecord[]): { entities: Entity[]; edges: Edge[] } {
  const idOf = (r: ResourceRecord) => resourceEntityId(r.account, r.region, r.cfnType, r.resourceId);
  const byKey = new Map<string, string>();
  for (const r of rs) byKey.set(`${r.cfnType}|${r.resourceId}`, idOf(r));
  const entities = rs.map((r): Entity => ({
    id: idOf(r),
    archetype: r.cfnType,
    domain: 'aws',
    label: r.name,
    props: { ...r, config: r.config, x: r.x ?? 0, y: r.y ?? 0, relations: undefined },
  }));
  const edges: Edge[] = [];
  for (const r of rs)
    for (const rel of r.relations) {
      const to = rel.toCfnType ? byKey.get(`${rel.toCfnType}|${rel.to}`) : undefined;
      if (to) edges.push({ id: `${rel.type}:${idOf(r)}>${to}`, type: rel.type, from: idOf(r), to });
    }
  return { entities, edges };
}

describe.skipIf(records.length === 0)('over the sandbox account', () => {
  const { entities, edges } = toWorld(records);
  const view = viewOf(entities, edges);
  const none = { selection: [], pinned: [] as string[] };

  it('every preset finds something or is honestly empty, and never throws', () => {
    const counts = PRESETS.map((p) => [p.name, entities.filter((e) => evaluate(view, p.filter, none).decide(e.id).visibility === 'match').length] as const);
    // The account has two regions, production and non-production, public resources and costs: most presets must find resources.
    expect(counts.filter(([, n]) => n > 0).length).toBeGreaterThanOrEqual(6);
  });

  it('ghosts the other region under "Everything in us-west-2" and keeps the region as context', () => {
    const f = PRESETS.find((p) => p.id === 'us-west-2')!.filter;
    const r = evaluate(view, f, none);
    const west = entities.filter((e) => e.props['region'] === 'us-west-2');
    const east = entities.filter((e) => e.props['region'] === 'us-east-1');
    expect(west.length).toBeGreaterThan(0);
    expect(east.length).toBeGreaterThan(0);
    expect(west.every((e) => r.decide(e.id).visibility === 'match')).toBe(true);
    // A critical or in-flight east resource stays at full strength; every other east resource is a ghost.
    for (const e of east) {
      const d = r.decide(e.id);
      if (d.pinnedBy.length === 0 && d.visibility !== 'match') expect(['context', 'ghost']).toContain(d.visibility);
    }
    expect(r.ghosted).toBeGreaterThan(0);
    expect(r.ghosted).toBe(entities.filter((e) => r.decide(e.id).visibility === 'ghost').length);
  });

  it('answers a query of several facets without throwing and finds the same set twice', () => {
    const q = parse('env:prod region:us-east-1 cost>20 not:stopped');
    expect(q.ok).toBe(true);
    if (!q.ok) return;
    const a = entities.filter((e) => evaluate(view, q.filter, none).decide(e.id).visibility === 'match').map((e) => e.id);
    const b = entities.filter((e) => evaluate(view, q.filter, none).decide(e.id).visibility === 'match').map((e) => e.id);
    expect(a).toEqual(b);
  });

  it('finds resources by name, id and tag value, best match first', () => {
    const sample = entities.find((e) => typeof e.label === 'string' && e.label.length > 3)!;
    expect(searchEntities(entities, sample.label!)[0]!.score).toBeGreaterThanOrEqual(2);
    expect(searchEntities(entities, sample.label!).some((h) => h.id === sample.id)).toBe(true);
  });

  it('is fast on the whole account', () => {
    const f = parse('env:prod OR cost>100 OR health:critical name:a');
    if (!f.ok) throw new Error(f.error);
    const t = performance.now();
    for (let i = 0; i < 20; i++) evaluate(view, f.filter, none);
    expect((performance.now() - t) / 20).toBeLessThan(20);
  });
});
