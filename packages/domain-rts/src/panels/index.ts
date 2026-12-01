/**
 * RTS panels (R4). Props-only components, the view-model functions behind them, and connected wrappers that read an
 * `EngineView`. The package root does not re-export this yet (R3 owns it).
 */
export { AlertFeed, DEFAULT_SPEEDS, GameControls, GameOverOverlay, ProductionPanel, ResearchPanel, ResourceBar, SelectionPanel } from './panels';
export type { AlertFeedProps, GameControlsProps, GameOverOverlayProps, ProductionPanelProps, ResearchPanelProps, SelectionPanelProps } from './panels';
export { MinimapFrame, type MinimapFrameProps } from './MinimapFrame';
export { ConnectedAlertFeed, ConnectedGameControls, ConnectedGameOver, ConnectedProductionPanel, ConnectedResearchPanel, ConnectedResourceBar, ConnectedSelectionPanel, useEngineModel } from './connected';
export { WIREFRAME_MAX, alertFromEvent, gameOverModel, queueModel, researchModel, resourceBarModel, selectionModel } from './selectors';
export type { AlertItem, GameOverModel, QueueModel, ResearchModel, ResourceBarModel, SelectionModel, SingleModel, WireRow } from './selectors';
export { activityText, clockText, costText, entityLabel, entityName, orderText, relationTo, roleLabel } from './labels';
export type { Relation } from './labels';
