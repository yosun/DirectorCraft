/** Semantic filter engine, search and filter panel (stream FILTER). Registered by src/index.ts through `filterResources`. */
import type { DomainRegistration } from '@directorcraft/core';
import { panel } from '../resources';
import { FilterPanel } from './FilterPanel';
import { SearchPanel } from './SearchPanel';

type Resources = NonNullable<DomainRegistration['resources']>;
export const filterResources: Resources = [
  panel({ id: 'aws-search', title: 'Search', slot: 'toolbar', component: SearchPanel }),
  panel({ id: 'aws-filters', title: 'Filters', slot: 'side', component: FilterPanel }),
];

// Engine (pure, headless)
export { evaluate, pinnedReasons, resolveTarget, CONTAINMENT_EDGES } from './engine';
export type { EvaluatedFilter, FilterContext, WorldLike } from './engine';
export { parse, print } from './query';
export type { ParseResult } from './query';
export { and, or, not, facet, text, related, custom, isEmptyFilter, NO_FILTER, FACET_OPS } from './types';
export type { FacetOp, FacetValue, Filter, RelDirection } from './types';
export { listFacets, registerFacet, resolveFacet, facetValues, tagKeys } from './facets';
export type { FacetDef } from './facets';
export { registerPredicate, predicateNames } from './predicates';
export { searchEntities, textScore } from './text';
export type { SearchHit } from './text';
export { PRESETS } from './presets';
export type { Preset } from './presets';

// Stores (view state) and what the renderer reads
export { filterStore, pinStore, createFilterStore, createPinStore, currentFilterView, visibilityOf } from './stores';
export type { FilterState, PinState, SavedFilter } from './stores';
export { useFilterState, usePinState, useFilterView } from './hooks';

// Camera bridge: the renderer registers, search calls
export { registerFlyTo, flyToEntity, hasFlyTo, positionOf } from './cameraBridge';
