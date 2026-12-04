import type { DomainRegistration, StateView } from '@directorcraft/core';
import { filmMinimap } from './stage/minimap';
import { surfaceArgs, surfaceHelp, surfaceInspector, surfacePanel, surfaceProbe, surfaceQueueLabel, surfaceRenderer, surfaceShortcut, surfaceWidget } from '@directorcraft/surface';
import { makeCasterWidget } from './caster/CasterWidget';
import type { ImageService } from '@directorcraft/shared';
import { filmLook } from './film';
import { describeLook, HAIR_STYLE_LABEL, HEADWEAR_LABEL, POSE_LABEL, type LookPatch } from './cast';
import { filmBase, filmState } from './film';
import { cameraView, directorView, renderedPositions, scenePlayer, stageStatus } from './player';
import { performerPositionAt } from './shot';
import { MOVE_EXAMPLES, parseMove } from './shortcuts';
import { makeStageContract } from './stage/geometry';
import { Stage } from './stage/Stage';
import { Transport } from './Transport';
import { CameraPanel, CuePicker, ShotPanel, WaypointsPanel } from './panels';
import { objectParts, type ObjectOptions } from './objects';

const moveShortcut = surfaceShortcut({ id: 'film-move', examples: MOVE_EXAMPLES, parse: parseMove });

// Read-only probes: positions come from the shot model, never from canvas pixels.
const probes = [
  surfaceProbe({ name: 'shotPositionAt', fn: (view: StateView, performerId: string, t: number) => performerPositionAt(filmState(view), performerId, t) }),
  surfaceProbe({ name: 'shotCues', fn: (view: StateView, performerId: string) => filmState(view).cues[performerId] ?? [] }),
  surfaceProbe({ name: 'stageRendered', fn: (_view: StateView, performerId: string) => renderedPositions[performerId] ?? null }),
  surfaceProbe({ name: 'stageReady', fn: () => stageStatus.ready }),
  surfaceProbe({ name: 'filmCamera', fn: () => ({ ...cameraView.get(), director: directorView.get() }) }),
  surfaceProbe({ name: 'filmPlayer', fn: () => ({ playing: scenePlayer.isPlaying(), time: scenePlayer.time(), looping: scenePlayer.isLooping() }) }),
  surfaceProbe({ name: 'filmLook', fn: (view: StateView, performerId: string) => filmLook(view, performerId) }),
];

export interface FilmOptions {
  /** 3D objects (double-click the floor): `service` makes them from words or pictures (the host composes the fal.ai add-on), `store` keeps the files. Shapes and imports work without either. */
  readonly objects?: ObjectOptions | undefined;
  /** Picture service for the Character Caster (the host composes the fal.ai add-on). Without it, looks and poses still work and designs can be uploaded. */
  readonly images?: ImageService | undefined;
}

/** Complete FilmCraft registration: shot model + capabilities (film.ts) plus the R3F stage, transport, shortcut and probes. */
export function buildFilmRegistration(opts: FilmOptions = {}): DomainRegistration {
  const base = filmBase();
  const objects = objectParts(opts.objects);
  return {
    ...base,
    capabilities: [...(base.capabilities ?? []), ...objects.capabilities],
    archetypes: [...(base.archetypes ?? []), ...objects.archetypes],
    widgets: [
      ...(base.widgets ?? []),
      surfaceWidget({ id: 'caster', title: 'Character Caster', slot: 'caster', component: makeCasterWidget(opts.images) }),
      ...objects.widgets,
    ],
    renderers: [
      surfaceRenderer({
        id: 'film-stage',
        title: 'Blocking stage',
        component: Stage,
        minimap: filmMinimap,
        // Static fallback; the stage binds a camera-bound contract while mounted.
        contract: makeStageContract(() => null, scenePlayer.time, filmState),
      }),
    ],
    resources: [
      // The id (perf-1, cmd-3:performer) and the colour code are internal; the name and type are what a person reads (RA1 L-4).
      surfaceInspector({ hideId: true, hideProps: ['color', 'asset', 'editedBy'] }),
      surfaceHelp({
        line: 'Click a performer, or drag a box around several, then right-click anywhere on the floor (or press Move to… and click) to send them there. Marks A, B and C are presets: click right on one to snap to it, anywhere else is a free point. Waypoint dots on the stage can be dragged. Hold Alt (Option) and drag to turn the camera, or use the sphere in the corner; the director camera on the stage can be dragged too. Open Timeline (top bar) to scrub and drag cues. Build adds a performer. Double-click empty floor to add a 3D object there: a shape, a file (GLB, OBJ, STL, PLY, splat), one from your library, or one made from words or a picture; or drop a 3D file on the floor.',
        idle: 'Click a performer, or drag a box around several to select. Shift-click adds. Right-click the floor to send the selection there.',
        selected: 'Right-click anywhere on the floor to send them there, drag a selected performer to a spot, or press Move to… below and click a spot. Marks A, B and C are presets.',
      }),
      surfacePanel({ id: 'film-transport', title: 'Scene player', slot: 'toolbar', component: Transport }),
      surfacePanel({ id: 'film-shot', title: 'Shot', slot: 'side', component: ShotPanel }),
      surfacePanel({ id: 'film-waypoints', title: 'Waypoints', slot: 'side', component: WaypointsPanel }),
      surfacePanel({ id: 'film-camera', title: 'Camera', slot: 'side', component: CameraPanel }),
      // Removing asks first (RA1 L-10): the form's Run button is the confirmation. Undo brings the performers back.
      surfaceArgs({
        capabilityId: 'remove-performer',
        render: ({ view, selection }) => (
          <p role="note" data-testid="film-remove-confirm" style={{ margin: '4px 0', fontWeight: 700 }}>
            {selection.length ? `Remove ${selection.map((id) => view.entity(id)?.label ?? id).join(', ')} from the stage? Undo brings them back, with their paths.` : 'Select a performer first.'}
          </p>
        ),
      }),
      ...(['retime-cue', 'delete-cue', 'move-waypoint'] as const).map((capabilityId) => surfaceArgs({ capabilityId, render: CuePicker })),
      surfaceQueueLabel({
        capabilityId: 'move',
        describe: ({ entityIds, target, view }) => {
          const who = entityIds.map((id) => view.entity(id)?.label ?? id).join(', ');
          const t = target as { mark?: string; x?: number; y?: number } | undefined;
          return `Move ${who} to ${t?.mark ? `mark ${t.mark}` : `(${t?.x}, ${t?.y})`}`;
        },
      }),
      surfaceQueueLabel({
        capabilityId: 'set-look',
        describe: ({ entityIds, args, view }) => {
          const who = entityIds.map((id) => view.entity(id)?.label ?? id).join(', ');
          const a = args as LookPatch;
          const keys = Object.keys(a).filter((k) => a[k as keyof LookPatch] !== undefined);
          if (keys.length === 1 && a.pose) return `Pose ${who}: ${POSE_LABEL[a.pose]}`;
          if (keys.length === 1 && a.hairStyle) return `Hair style for ${who}: ${HAIR_STYLE_LABEL[a.hairStyle]}`;
          if (keys.length === 1 && a.headwear) return `Hat for ${who}: ${HEADWEAR_LABEL[a.headwear]}`;
          const first = entityIds[0];
          return first ? `Set the look of ${who} (${describeLook({ ...filmLook(view, first), ...a }).slice(0, 80)}…)` : undefined;
        },
      }),
      surfaceQueueLabel({ capabilityId: 'set-shot-length', describe: ({ args }) => `Set the shot length to ${(args as { seconds?: number }).seconds} s` }),
      moveShortcut,
      ...objects.resources,
      ...probes,
    ],
  };
}
