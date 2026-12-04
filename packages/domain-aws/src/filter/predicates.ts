import type { Entity } from '@directorcraft/core';

/** A user predicate: pure, read-only, no clock. Registered by name so a filter (and a saved filter) stores only the name. */
export type CustomPredicate = (entity: Entity) => boolean;

const registry = new Map<string, { fn: CustomPredicate; label: string }>();

/** Register a predicate used as `is:<name>` in the query language. Returns a function that removes it. */
export function registerPredicate(name: string, fn: CustomPredicate, label = name): () => void {
  const entry = { fn, label };
  registry.set(name, entry);
  return () => {
    if (registry.get(name) === entry) registry.delete(name);
  };
}
export const getPredicate = (name: string): CustomPredicate | undefined => registry.get(name)?.fn;
export const predicateNames = (): string[] => [...registry.keys()].sort();
