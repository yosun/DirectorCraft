import type { DomainRegistration, StateView } from '@directorcraft/core';
import { filmMinimap } from './stage/minimap';
import { surfaceArgs, surfaceHelp, surfaceInspector, surfacePanel, surfaceProbe, surfaceQueueLabel, surfaceRenderer, surfaceShortcut } from '@directorcraft/surface';
import { filmBase, filmState } from './film';
import { cameraView, directorView, renderedPositions, scenePlayer, stageStatus } from './player';
import { performerPositionAt } from './shot';
import { MOVE_EXAMPLES, parseMove } from './shortcuts';
import { makeStageContract } from './stage/geometry';
import { Stage } from './stage/Stage';
import { Transport } from './Transport';
import { CameraPanel, CuePicker, ShotPanel, WaypointsPanel } from './panels';

const moveShortcut = surfaceShortcut({ id: 'film-move', examples: MOVE_EXAMPLES, parse: parseMove });

// Read-only probes: positions come from the shot model, never from canvas pixels.
const probes = [
  surfaceProbe({ name: 'shotPositionAt', fn: (view: StateView, performerId: string, t: number) => performerPositionAt(filmState(view), performerId, t) }),
  surfaceProbe({ name: 'shotCues', fn: (view: StateView, performerId: string) => filmState(view).cues[performerId] ?? [] }),
  surfaceProbe({ name: 'stageRendered', fn: (_view: StateView, performerId: string) => renderedPositions[performerId] ?? null }),
  surfaceProbe({ name: 'stageReady', fn: () => stageStatus.ready }),
  surfaceProbe({ name: 'filmCamera', fn: () => ({ ...cameraView.get(), director: directorView.get() }) }),
  surfaceProbe({ name: 'filmPlayer', fn: () => ({ playing: scenePlayer.isPlaying(), time: scenePlayer.time(), looping: scenePlayer.isLooping() }) }),
];

/** Complete FilmCraft registration: shot model + capabilities (film.ts) plus the R3F stage, transport, shortcut and probes. */
export function buildFilmRegistration(): DomainRegistration {
  const base = filmBase();
  return {
    ...base,
    renderers: [
      surfaceRenderer({
        id: 'film-stage',
        component: Stage,
        minimap: filmMinimap,
        // Static fallback; the stage binds a camera-bound contract while mounted.
        contract: makeStageContract(() => null, scenePlayer.time, filmState),
      }),
    ],
    resources: [
      // The id (perf-1, cmd-3:performer) and the colour code are internal; the name and type are what a person reads (RA1 L-4).
      surfaceInspector({ hideId: true, hideProps: ['color'] }),
      surfaceHelp({
        line: 'Click a performer, or drag a box around several, then right-click anywhere on the floor (or press Move to… and click) to send them there. Marks A, B and C are presets: click right on one to snap to it, anywhere else is a free point. Waypoint dots on the stage can be dragged. Open Timeline (top bar) to scrub and drag cues. Build adds a performer.',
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
      surfaceQueueLabel({ capabilityId: 'set-shot-length', describe: ({ args }) => `Set the shot length to ${(args as { seconds?: number }).seconds} s` }),
      moveShortcut,
      ...probes,
    ],
  };
}
