import { parse } from './query';
import type { Filter } from './types';

export interface Preset {
  readonly id: string;
  readonly name: string;
  readonly query: string;
  /** One line shown under the name. */
  readonly about: string;
  readonly filter: Filter;
}

const def = (id: string, name: string, query: string, about: string): Preset => {
  const r = parse(query);
  if (!r.ok) throw new Error(`preset ${id}: ${r.error}`);
  return { id, name, query, about, filter: r.filter };
};

/** Built-in filters. They are query text on purpose: pick one, then edit it in the query box. */
export const PRESETS: readonly Preset[] = [
  def('critical-or-degraded', 'Critical or degraded', 'health:critical OR lifecycle:degraded', 'Resources whose health is critical or whose lifecycle is degraded.'),
  def('production', 'Production', 'env:prod,production', 'Resources in an environment named prod or production.'),
  def('public-exposure', 'Public exposure', 'exposure:public', 'Resources reachable from the internet.'),
  def('idle', 'Idle (utilisation < 5%)', 'util<0.05', 'Resources that report utilisation under 5%.'),
  def('over-200', 'Over 200 USD a month', 'cost>200', 'Resources with a monthly cost above 200 USD.'),
  def('active-operations', 'Active operations', 'operation:true', 'Resources an operation is running on now.'),
  def('agent-activity', 'Agent activity', 'has:agent', 'Resources an agent is operating on or proposed a change for.'),
  def('us-west-2', 'Everything in us-west-2', 'region:us-west-2', 'Every resource in the us-west-2 region.'),
];
