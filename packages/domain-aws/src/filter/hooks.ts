import { useMemo, useSyncExternalStore } from 'react';
import type { StateView } from '@directorcraft/core';
import type { EvaluatedFilter } from './engine';
import { currentFilterView, filterStore, pinStore, type FilterState, type PinState } from './stores';

export const useFilterState = (): FilterState => useSyncExternalStore(filterStore.subscribe, filterStore.get, filterStore.get);
export const usePinState = (): PinState => useSyncExternalStore(pinStore.subscribe, pinStore.get, pinStore.get);

/** The current filter applied to the world, re-evaluated when the world, the selection, the filter or the pins change. For the renderer and the panels. */
export function useFilterView(view: StateView, selection: readonly string[]): EvaluatedFilter {
  const filter = useFilterState().filter;
  const pins = usePinState();
  // filter and pins are read inside currentFilterView; they are listed so a change re-runs it.
  return useMemo(() => currentFilterView(view, selection), [view.state, selection.join('\u0000'), filter, pins]);
}
