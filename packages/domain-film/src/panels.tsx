/// <reference path="./css.d.ts" />
import { useId, useState, type ReactNode } from 'react';
import type { SurfaceApi, SurfaceArgsProps, SurfacePanelProps } from '@directorcraft/surface';
import { filmState, performerName } from './film';
import { cameraView, directorView, scenePlayer } from './player';
import { useSyncExternalStore } from 'react';
import { cuedIds, MAX_SHOT_LENGTH, MIN_SHOT_LENGTH, SHOT_ID, type Cue } from './shot';
import './film.css';

type Dispatched = ReturnType<SurfaceApi['dispatch']>;
/** The plain-words text of a rejection: argument problems when present, else the reason. */
export function explain(r: Dispatched): string {
  if (r.ok) return '';
  const issues = r.rejection.issues?.map((i) => i.replace(/^\w+: /, '')) ?? [];
  return issues.length ? issues.join(' ') : r.rejection.reason;
}
function useRun(api: SurfaceApi) {
  const [error, setError] = useState('');
  const run = (cmd: Parameters<SurfaceApi['dispatch']>[0]): Dispatched => {
    const r = api.dispatch(cmd);
    setError(explain(r));
    return r;
  };
  return { error, run, setError };
}
function Boxed({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="dc-panel film-box" aria-label={title} data-testid={`film-panel-${id}`}>
      <h3 className="dc-title film-box-title">{title}</h3>
      {children}
    </section>
  );
}
const fmt = (n: number) => String(Math.round(n * 100) / 100);

// ------------------------------------------------------------------ Shot: length

/** Shot length (R-q): authored shot state, 1 to 60 s, set through the one dispatcher (undoable). */
export function ShotPanel({ api }: SurfacePanelProps) {
  const duration = filmState(api.view).duration;
  const [draft, setDraft] = useState<string | null>(null);
  const { error, run, setError } = useRun(api);
  const uid = useId();
  const shown = draft ?? String(duration);
  const apply = () => {
    const r = run({ capability: 'set-shot-length', entityIds: [], args: { seconds: Number(shown) } });
    if (r.ok) setDraft(null);
  };
  return (
    <Boxed id="shot" title="Shot">
      <form
        className="film-row"
        noValidate
        aria-label="Shot length"
        onSubmit={(e) => {
          e.preventDefault();
          apply();
        }}
      >
        <label htmlFor={`${uid}-len`}>Shot length (s)</label>
        <input id={`${uid}-len`} data-testid="shot-length-input" className="film-num" type="number" min={MIN_SHOT_LENGTH} max={MAX_SHOT_LENGTH} step={0.5} value={shown} onChange={(e) => (setDraft(e.target.value), setError(''))} />
        <button type="submit" className="dc-btn film-btn" data-testid="shot-length-set">
          Set length
        </button>
      </form>
      <small data-testid="shot-length-now">
        The shot is {fmt(duration)} s long. Set {MIN_SHOT_LENGTH}–{MAX_SHOT_LENGTH} s.
      </small>
      {error && (
        <small role="alert" className="film-error">
          {error}
        </small>
      )}
    </Boxed>
  );
}

// ------------------------------------------------------------------ Camera

const Arrow = ({ label, onClick, text }: { label: string; onClick: () => void; text: string }) => (
  <button type="button" className="dc-btn film-btn" aria-label={label} title={label} onClick={onClick}>
    {text}
  </button>
);

/** Camera orbit, pan and zoom, reset view, show all, and the director inset (view state only; nothing here authors a command). */
export function CameraPanel({ api }: SurfacePanelProps) {
  const director = useSyncExternalStore(directorView.subscribe, directorView.get);
  const s = filmState(api.view);
  const O = 0.2;
  const P = 1;
  const pan = (dx: number, dz: number) => {
    const { azimuth } = cameraView.get();
    cameraView.panBy(dx * Math.cos(azimuth) + dz * Math.sin(azimuth), -dx * Math.sin(azimuth) + dz * Math.cos(azimuth));
  };
  return (
    <Boxed id="camera" title="Camera">
      <div className="film-grid" role="group" aria-label="Camera controls">
        <span>Orbit</span>
        <Arrow label="Orbit left" text="←" onClick={() => cameraView.orbitBy(-O, 0)} />
        <Arrow label="Orbit right" text="→" onClick={() => cameraView.orbitBy(O, 0)} />
        <Arrow label="Tilt up" text="↑" onClick={() => cameraView.orbitBy(0, -O)} />
        <Arrow label="Tilt down" text="↓" onClick={() => cameraView.orbitBy(0, O)} />
        <span>Pan</span>
        <Arrow label="Pan left" text="←" onClick={() => pan(-P, 0)} />
        <Arrow label="Pan right" text="→" onClick={() => pan(P, 0)} />
        <Arrow label="Pan away" text="↑" onClick={() => pan(0, -P)} />
        <Arrow label="Pan toward" text="↓" onClick={() => pan(0, P)} />
        <span>Zoom</span>
        <Arrow label="Zoom in" text="+" onClick={() => cameraView.zoomBy(0.85)} />
        <Arrow label="Zoom out" text="−" onClick={() => cameraView.zoomBy(1 / 0.85)} />
      </div>
      <div className="film-row">
        <button type="button" className="dc-btn film-btn" data-testid="camera-reset" onClick={() => cameraView.reset()}>
          Reset view
        </button>
        <button
          type="button"
          className="dc-btn film-btn"
          data-testid="camera-show-all"
          title="Frame every performer"
          onClick={() => cameraView.frame(s.performerIds.map((id) => ({ x: (s.cues[id] ?? [])[0]?.x ?? 0, y: (s.cues[id] ?? [])[0]?.y ?? 0 })))}
        >
          Show all performers
        </button>
      </div>
      <div className="film-row">
        <button type="button" className="dc-btn film-btn" data-testid="director-toggle" aria-pressed={!director.visible} onClick={() => directorView.setVisible(!director.visible)}>
          {director.visible ? 'Hide director camera' : 'Show director camera'}
        </button>
        <button type="button" className="dc-btn film-btn" data-testid="director-move" disabled={!director.visible} title={director.visible ? 'Move the director camera to the next corner' : 'Show the director camera first'} onClick={() => directorView.moveNext()}>
          Move director camera
        </button>
      </div>
      <div className="film-row">
        <label className="film-field">
          Director camera height
          <input
            type="range"
            data-testid="director-height"
            min={0.6}
            max={8}
            step={0.1}
            value={director.rig.height}
            disabled={!director.visible}
            aria-valuetext={`${director.rig.height.toFixed(1)} units`}
            onChange={(e) => directorView.setRig({ height: Number(e.target.value) })}
          />
        </label>
        <button type="button" className="dc-btn film-btn" data-testid="director-rig-reset" disabled={!director.visible} onClick={() => directorView.resetRig()}>
          Reset director camera
        </button>
      </div>
      <small>
        Turn the view: hold Alt (Option) and drag, or middle-drag, or drag the sphere in the corner. Add Shift to pan. The wheel or a pinch zooms,
        and double-clicking a performer centres on them. The director camera is on the stage: drag its Cam foot to move it and its Aim marker to point it.
      </small>
    </Boxed>
  );
}

// ------------------------------------------------------------------ Waypoints

function WayRow({ api, performerId, cue, index, last, run }: { api: SurfaceApi; performerId: string; cue: Cue; index: number; last: boolean; run: ReturnType<typeof useRun>['run'] }) {
  const [t, setT] = useState(String(cue.time));
  const [x, setX] = useState(String(cue.x));
  const [y, setY] = useState(String(cue.y));
  const name = performerName(api.view, performerId);
  const kind = index === 0 ? 'Start' : last ? 'End' : `Waypoint ${index}`;
  const protectedCue = index === 0 || last;
  const apply = () => {
    const args: Record<string, unknown> = { shotId: SHOT_ID, performerId, cueId: cue.id };
    if (Number(x) !== cue.x || Number(y) !== cue.y) Object.assign(args, { x: Number(x), y: Number(y) });
    if (index > 0 && Number(t) !== cue.time) args['newTime'] = Number(t);
    run({ capability: 'move-waypoint', entityIds: [performerId], args });
  };
  const remove = () => run({ capability: 'delete-cue', entityIds: [performerId], args: { shotId: SHOT_ID, performerId, cueId: cue.id } });
  const num = (label: string, v: string, set: (s: string) => void, dis = false) => (
    <input className="film-num" type="number" step={0.05} aria-label={`${name} ${kind} ${label}`} value={v} disabled={dis} onChange={(e) => set(e.target.value)} style={{ width: 54 }} />
  );
  return (
    <div className="film-way" role="group" aria-label={`${name} ${kind}`} data-testid={`way-row-${index}`}>
      <span title={`Cue ${cue.id}`}>{kind}</span>
      {num('time (s)', t, setT, index === 0)}
      {num('x', x, setX)}
      {num('y', y, setY)}
      <span className="film-row">
        <button type="button" className="dc-btn film-btn" data-testid={`way-apply-${index}`} onClick={apply}>
          Apply
        </button>
        <button type="button" className="dc-btn film-btn" data-testid={`way-delete-${index}`} disabled={protectedCue} title={protectedCue ? 'The start and end of a path stay. Delete a waypoint in the middle.' : 'Delete this waypoint'} onClick={remove}>
          Delete
        </button>
      </span>
    </div>
  );
}

/** Waypoints of the selected performer: edit the time and floor position of each, delete the middle ones, add one at the playhead. */
export function WaypointsPanel({ api }: SurfacePanelProps) {
  const s = filmState(api.view);
  const ids = cuedIds(s, api.selection);
  const { error, run } = useRun(api);
  const one = ids.length === 1 ? (ids[0] as string) : null;
  const cues = one ? (s.cues[one] ?? []) : [];
  return (
    <Boxed id="waypoints" title="Waypoints">
      {one ? (
        <>
          <div role="group" aria-label={`${performerName(api.view, one)} path`}>
            {cues.map((c, i) => (
              <WayRow key={`${c.id}:${c.time}:${c.x}:${c.y}`} api={api} performerId={one} cue={c} index={i} last={i === cues.length - 1 && i > 0} run={run} />
            ))}
          </div>
          {cues.length < 2 && <small>No path yet. Send {performerName(api.view, one)} somewhere, then add waypoints.</small>}
        </>
      ) : (
        <small data-testid="way-empty">{ids.length > 1 ? 'Select one performer to edit its waypoints. Add waypoint at playhead works for a whole group.' : 'Select a performer to edit its path. Drag its dots on the stage to move waypoints.'}</small>
      )}
      <div className="film-row">
        <button
          type="button"
          className="dc-btn film-btn"
          data-testid="add-waypoint"
          disabled={ids.length === 0}
          title={ids.length ? 'Click a mark or a spot on the floor to add a waypoint at the playhead' : 'Select one or more performers first'}
          onClick={() => api.arm({ capability: 'place-at-playhead', label: 'Add waypoint at playhead', pick: 'stage-point', prompt: 'Click a mark or a spot on the floor to add a waypoint for the selection at the playhead', needsPlayhead: true, origin: 'widget' })}
        >
          Add waypoint at playhead
        </button>
      </div>
      {error && (
        <small role="alert" className="film-error" data-testid="way-error">
          {error}
        </small>
      )}
    </Boxed>
  );
}

// ------------------------------------------------------------------ cue pickers for the command-card forms

/** Command form for Retime, Delete waypoint and Move waypoint: pick the cue of the selected performer from a list instead of typing ids. */
export function CuePicker({ view, selection, value, onChange, errors, capabilityId }: SurfaceArgsProps) {
  const s = filmState(view);
  const pid = cuedIds(s, selection)[0];
  const cues = pid ? (s.cues[pid] ?? []) : [];
  const num = (key: string, label: string, step = 0.05) => (
    <label key={key} className="dc-field">
      {label}
      <input type="number" step={step} value={value[key] === undefined ? '' : String(value[key])} onChange={(e) => onChange({ ...value, shotId: SHOT_ID, performerId: pid, [key]: e.target.value === '' ? undefined : Number(e.target.value) })} />
      {errors[key] && <small className="film-error">{errors[key]}</small>}
    </label>
  );
  if (!pid) return <p className="film-dim">Select one performer first, then pick one of its cues here.</p>;
  return (
    <div className="film-box">
      <label className="dc-field">
        Cue of {performerName(view, pid)}
        <select value={String(value['cueId'] ?? '')} onChange={(e) => onChange({ ...value, shotId: SHOT_ID, performerId: pid, cueId: e.target.value || undefined })}>
          <option value="">Choose a cue…</option>
          {cues.map((c, i) => (
            <option key={c.id} value={c.id}>
              {i === 0 ? 'Start' : i === cues.length - 1 ? 'End' : `Waypoint ${i}`} at {fmt(c.time)} s ({fmt(c.x)}, {fmt(c.y)})
            </option>
          ))}
        </select>
        {errors['cueId'] && <small className="film-error">{errors['cueId']}</small>}
      </label>
      {capabilityId === 'retime-cue' && num('newTime', 'New time (s)')}
      {capabilityId === 'move-waypoint' && (
        <>
          {num('x', 'X (optional)')}
          {num('y', 'Y (optional)')}
          {num('newTime', 'New time (s, optional)')}
        </>
      )}
      {errors[''] && <small className="film-error">{errors['']}</small>}
    </div>
  );
}
