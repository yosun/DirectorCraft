/** Live backend: Cloud Control over a local bridge (stream LIVE). Nothing here runs unless the user switches to Live mode and pastes a bridge token. */
export { liveBackend, liveAdapters, LiveJobInputSchema, NOT_CONFIGURED_REASON } from './backend';
export type { DiscoveryResult, LiveBackend, LiveBackendOptions, LiveJobInput, LiveMode, TrackedOperation } from './backend';
export { BridgeError, DEFAULT_BRIDGE_URL, createBridgeClient } from './client';
export type { BridgeClient, BridgeClientOptions, BridgeErrorCode, CallOptions } from './client';
export { BRIDGE_PER_PARENT_TYPES, cloudControlToRecord, displayName, findTypeDef, lifecycleOf, planDiscovery, relationsOf, resolveTarget, tagsOf } from './mapping';
export type { DiscoveryPlan, LiveResource } from './mapping';
export { LIVE_KIND, LIVE_LABEL_UNVERIFIED, LIVE_LABEL_VERIFIED, LIVE_SRC, createObservationSource, entityIdOfRecord, reconcileScope } from './observations';
export * from './protocol';
export { LIVE_STATES, clearLiveClient, getLiveClient, liveBackendAvailable, liveStatus, refreshLiveStatus, setLiveClient, subscribeLiveStatus } from './session';
export type { LiveState, LiveStatus } from './session';
export { LiveUnsupportedError, toBridgeItem } from './translate';
export type { PlanTarget } from './translate';
