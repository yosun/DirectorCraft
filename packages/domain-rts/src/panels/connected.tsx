import { useEffect, useRef, useState, type ReactElement } from 'react';
import type { EngineView } from '../render/engineView';
import { clockText } from './labels';
import { AlertFeed, GameControls, GameOverOverlay, ProductionPanel, ResearchPanel, ResourceBar, SelectionPanel, type AlertFeedProps, type GameControlsProps, type GameOverOverlayProps, type ProductionPanelProps, type ResearchPanelProps, type SelectionPanelProps } from './panels';
import { alertFromEvent, gameOverModel, queueModel, researchModel, resourceBarModel, selectionModel, type AlertItem } from './selectors';

/**
 * Connected panels: each re-reads its model when the engine ticks, and re-renders only when the model changed. They add the
 * engine to the props-only panels. Commands stay with the caller: pass the callbacks (R3 wires them to the dispatcher).
 */
export function useEngineModel<T>(engine: EngineView, select: (e: EngineView) => T, deps: readonly unknown[] = []): T {
  const [v, setV] = useState<T>(() => select(engine));
  const sel = useRef(select);
  sel.current = select;
  useEffect(() => {
    const update = (): void => setV((prev) => {
      const next = sel.current(engine);
      return JSON.stringify(next) === JSON.stringify(prev) ? prev : next;
    });
    update();
    return engine.subscribe(update);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, ...deps]);
  return v;
}

const local = (e: EngineView): number => e.localPlayer();

export function ConnectedResourceBar({ engine }: { engine: EngineView }): ReactElement {
  return <ResourceBar model={useEngineModel(engine, (e) => resourceBarModel(e.state(), e.ruleset, local(e)))} />;
}

export function ConnectedSelectionPanel({ engine, selection, activeGroup = null, ...cb }: { engine: EngineView; selection: readonly string[]; activeGroup?: string | null } & Omit<SelectionPanelProps, 'model'>): ReactElement {
  const key = selection.join(',');
  return <SelectionPanel model={useEngineModel(engine, (e) => selectionModel(e.state(), e.ruleset, selection, local(e), activeGroup), [key, activeGroup])} {...cb} />;
}

export function ConnectedProductionPanel({ engine, building, ...cb }: { engine: EngineView; building: string | null } & Omit<ProductionPanelProps, 'model'>): ReactElement {
  return <ProductionPanel model={useEngineModel(engine, (e) => queueModel(e.state(), e.ruleset, building, local(e)), [building])} {...cb} />;
}

export function ConnectedResearchPanel({ engine, building, ...cb }: { engine: EngineView; building: string | null } & Omit<ResearchPanelProps, 'model'>): ReactElement {
  return <ResearchPanel model={useEngineModel(engine, (e) => researchModel(e.state(), e.ruleset, building, local(e)), [building])} {...cb} />;
}

/** The feed keeps the last `max` alerts, newest first. It listens to engine events from mount on. */
export function ConnectedAlertFeed({ engine, max = 8, ...cb }: { engine: EngineView; max?: number } & Omit<AlertFeedProps, 'items'>): ReactElement {
  const [items, setItems] = useState<readonly AlertItem[]>([]);
  const n = useRef(0);
  useEffect(
    () =>
      engine.subscribeEvents((ev) => {
        const item = alertFromEvent(ev, engine.state(), engine.ruleset, engine.localPlayer(), ++n.current);
        if (item) setItems((prev) => [item, ...prev].slice(0, max));
      }),
    [engine, max],
  );
  return <AlertFeed items={items} {...cb} />;
}

export function ConnectedGameControls({ engine, ...cb }: { engine: EngineView } & Omit<GameControlsProps, 'paused' | 'speedPermille' | 'clock'>): ReactElement {
  const m = useEngineModel(engine, (e) => ({ ...e.clock(), clock: clockText(e.tick(), e.state().ticksPerSecond) }));
  return <GameControls paused={m.paused} speedPermille={m.speedPermille} clock={m.clock} {...cb} />;
}

/** Renders nothing while the game runs. */
export function ConnectedGameOver({ engine, ...cb }: { engine: EngineView } & Omit<GameOverOverlayProps, 'model'>): ReactElement | null {
  const m = useEngineModel(engine, (e) => gameOverModel(e.state(), e.ruleset, local(e)));
  return m ? <GameOverOverlay model={m} {...cb} /> : null;
}
