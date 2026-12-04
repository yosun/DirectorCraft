/**
 * The 3D objects add-on of FilmCraft, as registration parts: commands, the archetype, the "3D Objects" widget, queue labels and a
 * read-only probe. `register.tsx` spreads them into the film registration; `configureObjects` wires the host's store and generation
 * service (calls nothing).
 */
import type { StateView } from '@directorcraft/core';
import { surfaceProbe, surfaceQueueLabel, surfaceWidget } from '@directorcraft/surface';
import type { ImageStore, ObjectService } from '@directorcraft/shared';
import { objectArchetype, objectCapabilities } from './capabilities';
import { configureObjects } from './library';
import { objectsOf } from './model';
import { objectRenderStatus } from './Objects3D';
import { ObjectsWidget } from './ObjectsWidget';

export interface ObjectOptions {
  /** Makes objects from words or pictures (the host composes the fal.ai add-on). Without it, shapes, imports and the library still work. */
  readonly service?: ObjectService | undefined;
  /** Where object files are kept. Default: the service's store, else memory (files then last until the tab closes). */
  readonly store?: ImageStore | undefined;
}

const names = (view: StateView, ids: readonly string[]) => ids.map((id) => view.entity(id)?.label ?? id).join(', ');

export function objectParts(opts: ObjectOptions = {}) {
  configureObjects({ service: opts.service, store: opts.store });
  return {
    capabilities: objectCapabilities,
    archetypes: [objectArchetype],
    widgets: [surfaceWidget({ id: 'objects', title: '3D Objects', slot: 'objects', component: ObjectsWidget })],
    resources: [
      surfaceQueueLabel({ capabilityId: 'place-object', describe: ({ args }) => `Place ${(args as { name?: string }).name ?? 'a 3D object'}` }),
      surfaceQueueLabel({
        capabilityId: 'move-object',
        describe: ({ entityIds, target, view }) => {
          const t = target as { mark?: string; x?: number; y?: number } | undefined;
          return `Move ${names(view, entityIds)} to ${t?.mark ? `mark ${t.mark}` : `(${t?.x}, ${t?.y})`}`;
        },
      }),
      surfaceQueueLabel({
        capabilityId: 'remove-object',
        // The objects are gone once it ran, so the names come from what the command saved for undo.
        describe: ({ entityIds, args }) => {
          const saved = (args as { restore?: Record<string, { label?: string }> }).restore ?? {};
          return `Remove ${entityIds.map((id) => saved[id]?.label ?? id).join(', ') || 'object'}`;
        },
      }),
      surfaceProbe({ name: 'filmObjects', fn: (view: StateView) => objectsOf(view).map((o) => ({ ...o, render: objectRenderStatus.get()[o.id] ?? null })) }),
    ],
  };
}

export { configureObjects, objectLibrary, generation } from './library';
export { OBJECT_ARCHETYPE, objectsOf } from './model';
