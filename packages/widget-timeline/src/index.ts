import type { DomainRegistration } from '@directorcraft/core';
import { surfaceWidget } from '@directorcraft/surface';
import { Timeline } from './Timeline';

export { Timeline, SNAP, type DeletableTimedContent, type ExportableTimedContent, type KeyframeAddableTimedContent, type TimedContentExport } from './Timeline';
export const WIDGET_TIMELINE_PACKAGE = '@directorcraft/widget-timeline';

/**
 * Attaches the timeline component to every widget the domain registered in slot "timeline".
 * The domain supplies only data (a TimedContentProvider); this package knows no domain. The host composes the two:
 * `register: () => withTimelineWidget(registerFilm())`. Domains without a timeline widget are returned unchanged.
 */
export function withTimelineWidget(reg: DomainRegistration): DomainRegistration {
  if (!reg.widgets?.some((w) => w.slot === 'timeline')) return reg;
  return {
    ...reg,
    widgets: reg.widgets.map((w) =>
      w.slot === 'timeline' ? surfaceWidget({ id: w.id, title: w.title, slot: w.slot, ...(w.provider ? { provider: w.provider } : {}), component: Timeline }) : w,
    ),
  };
}
