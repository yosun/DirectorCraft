/**
 * Text search over a resource: name, id, ARN and tag values, case-insensitive, whole words and substrings.
 * Rank: exact (3) > prefix (2) > word start (1.5) > substring (1), scaled by where it matched (name > id > ARN > tag value).
 */
import type { Entity } from '@directorcraft/core';
import { worldProps } from './facets';

export interface Field {
  readonly text: string;
  readonly weight: number;
}

const FIELD_WEIGHT = { name: 1, id: 0.8, arn: 0.6, tag: 0.5, kind: 0.4 } as const;

/** The searchable fields of an entity, lower-cased. Entities without WorldProps are searchable by label, id and the legacy type names. */
export function searchFields(e: Entity): Field[] {
  const p = worldProps(e);
  const out: Field[] = [];
  const add = (v: unknown, weight: number) => {
    if (typeof v === 'string' && v !== '') out.push({ text: v.toLowerCase(), weight });
  };
  add(e.label, FIELD_WEIGHT.name);
  add(e.id, FIELD_WEIGHT.id);
  if (p) {
    add(p['resourceId'], FIELD_WEIGHT.id);
    add(p['arn'], FIELD_WEIGHT.arn);
    const tags = p['tags'];
    if (tags && typeof tags === 'object') for (const k of Object.keys(tags)) add((tags as Record<string, unknown>)[k], FIELD_WEIGHT.tag);
  } else {
    add(e.props['resourceType'], FIELD_WEIGHT.kind);
    add(e.props['service'], FIELD_WEIGHT.kind);
  }
  return out;
}

const WORD_START = /[^a-z0-9]/;

/** Best score of one lower-case token in one field, 0 when it does not occur. */
function tokenScore(field: string, token: string): number {
  if (field === token) return 3;
  if (field.startsWith(token)) return 2;
  const i = field.indexOf(token);
  if (i < 0) return 0;
  // A match that begins a word ("web" in "prod-web-1") ranks above one in the middle of a word.
  return i === 0 || WORD_START.test(field[i - 1]!) ? 1.5 : 1;
}

/** Score of `query` for an entity. 0 = no match. Every whitespace-separated token must match some field; the score is the mean of the tokens' best scores. */
export function textScore(e: Entity, query: string): number {
  return scoreFields(searchFields(e), query);
}

/** `textScore` over fields already read (the engine caches them per entity so several text filters read each entity once). */
export function scoreFields(fields: readonly Field[], query: string): number {
  const q = query.trim().toLowerCase();
  if (q === '') return 0;
  const score = (token: string) => fields.reduce((best, f) => Math.max(best, tokenScore(f.text, token) * f.weight), 0);
  // The whole query as one phrase ("web server") counts first, so a quoted phrase with a space is matched as written.
  const whole = score(q);
  if (whole > 0) return whole;
  const tokens = q.split(/\s+/);
  if (tokens.length < 2) return 0;
  let sum = 0;
  for (const t of tokens) {
    const s = score(t);
    if (s === 0) return 0;
    sum += s;
  }
  return sum / tokens.length;
}

export interface SearchHit {
  readonly id: string;
  readonly score: number;
}

/** Entities matching `query`, best first; ties break by name then id so the order is stable. */
export function searchEntities(entities: readonly Entity[], query: string, limit = 50): SearchHit[] {
  const hits: { id: string; score: number; name: string }[] = [];
  for (const e of entities) {
    const score = textScore(e, query);
    if (score > 0) hits.push({ id: e.id, score, name: (e.label ?? e.id).toLowerCase() });
  }
  hits.sort((a, b) => b.score - a.score || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return hits.slice(0, limit).map(({ id, score }) => ({ id, score }));
}
