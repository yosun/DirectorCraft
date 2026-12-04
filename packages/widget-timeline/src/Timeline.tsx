import { useRef, useState, useSyncExternalStore } from 'react';
import type { TimelineTrack } from '@directorcraft/core';
import type { SurfaceWidgetProps } from '@directorcraft/surface';

/** Seconds. Drops snap to this grid so "drag 2 s to 3 s" lands on exactly 3. */
export const SNAP = 0.05;
const KEY_STEP = 0.1;
const LABEL_W = 132;

const snap = (t: number) => Math.round(t / SNAP) * SNAP;
const round2 = (t: number) => Math.round(t * 100) / 100;
const css = {
  panel: { background: 'var(--dc-panel)', color: 'var(--dc-text)', border: '1px solid var(--dc-panel-edge)', font: '12px system-ui, sans-serif' },
  btn: { font: '600 12px system-ui, sans-serif', color: 'var(--dc-text)', background: 'var(--dc-bg)', border: '1px solid var(--dc-panel-edge)', padding: '1px 10px', cursor: 'pointer' },
} as const;

/**
 * Optional extension of the provider a domain may feed the widget (the core `TimedContentProvider` stays unchanged):
 * the command that removes one keyframe. Without it the Delete key does nothing.
 */
export interface DeletableTimedContent {
  deleteKeyframe?(args: { trackId: string; keyframeId: string }): Parameters<SurfaceWidgetProps['api']['dispatch']>[0];
}

/**
 * Optional extension: a long-running export the domain offers from the timeline (for Film, "Export movie"). The widget knows
 * nothing about what is exported; it shows a button, its progress and a note, and calls start or cancel.
 */
export interface TimedContentExport {
  readonly label: string;
  subscribe(listener: () => void): () => void;
  /** An immutable snapshot: a new object whenever anything in it changes. */
  state(): { readonly running: boolean; readonly done: number; readonly total: number; readonly note: string; readonly disabledReason?: string };
  start(): void;
  cancel(): void;
}
/**
 * Optional extensions for adding keyframes. `addKeyframe` returns the command that puts a keyframe on the given tracks at a time
 * (double-click a track, or the "Add keyframe" button). `autoKey` is a domain's "auto keyframe" switch: the widget shows a
 * checkbox for it (the domain decides what it does).
 */
export interface KeyframeAddableTimedContent {
  addKeyframe?(view: SurfaceWidgetProps['api']['view'], args: { trackIds: readonly string[]; time: number }): Parameters<SurfaceWidgetProps['api']['dispatch']>[0];
  readonly autoKey?: {
    readonly label: string;
    readonly hint: string;
    subscribe(listener: () => void): () => void;
    state(): { readonly enabled: boolean };
    set(enabled: boolean): void;
  };
}
export interface ExportableTimedContent {
  readonly export?: TimedContentExport;
}
const NO_AUTO_KEY = { enabled: false } as const;
const NO_EXPORT_STATE = { running: false, done: 0, total: 1, note: '' } as const;
const noSubscribe = () => () => {};
const noState = () => NO_EXPORT_STATE;
const noAutoKey = () => NO_AUTO_KEY;

interface Drag {
  readonly trackId: string;
  readonly cueId: string;
  readonly from: number;
  time: number;
}

/**
 * Standard timeline widget: a track per performer, clips (movement segments), keyframes (cues), scrubbable playhead.
 * It reads the provider's tracks (the same shot the viewport reads) and writes only through api.dispatch(retime).
 * Scrubbing is view state. A drag issues exactly ONE retime command, on drop.
 */
export function Timeline({ api, provider }: SurfaceWidgetProps) {
  const area = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const exporter = (provider as ExportableTimedContent | undefined)?.export;
  const exp = useSyncExternalStore(exporter?.subscribe ?? noSubscribe, exporter?.state ?? noState);
  const keys = provider as (KeyframeAddableTimedContent & typeof provider) | undefined;
  const autoKey = keys?.autoKey;
  const autoKeyOn = useSyncExternalStore(autoKey?.subscribe ?? noSubscribe, autoKey?.state ?? noAutoKey).enabled;
  if (!provider) return <div data-testid="timeline" style={css.panel}>No timed content for this domain.</div>;

  const duration = provider.duration(api.view);
  const tracks: readonly TimelineTrack[] = provider.tracks(api.view);
  const pct = (t: number) => `${(Math.min(Math.max(t, 0), duration) / duration) * 100}%`;
  const timeAt = (clientX: number) => {
    const r = area.current?.getBoundingClientRect();
    if (!r || r.width === 0) return 0;
    return Math.min(duration, Math.max(0, snap(((clientX - r.left) / r.width) * duration)));
  };

  const remove = (trackId: string, cueId: string) => {
    const make = (provider as DeletableTimedContent).deleteKeyframe;
    if (!make) return;
    const r = api.dispatch(make.call(provider, { trackId, keyframeId: cueId }), 'widget');
    setNotice(r.ok ? null : r.rejection.reason);
  };
  const retime = (trackId: string, cueId: string, time: number) => {
    const r = api.dispatch(provider.retime({ trackId, keyframeId: cueId, time: round2(time) }), 'widget');
    setNotice(r.ok ? null : r.rejection.reason);
  };

  /** Adds a keyframe on these tracks at `time` where the performers already are, so the path does not change until it is dragged. */
  const addKeyframe = (trackIds: readonly string[], time: number) => {
    const make = keys?.addKeyframe;
    if (!make) return;
    if (!trackIds.length) return setNotice('Select a performer first (click a name here, or a performer on the stage).');
    const r = api.dispatch(make.call(provider, api.view, { trackIds, time: round2(time) }), 'widget');
    setNotice(r.ok ? null : r.rejection.reason);
  };
  const selectedTrackIds = tracks.filter((t) => t.entityId && api.selection.includes(t.entityId)).map((t) => t.id);

  const scrubDown = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    api.setPlayhead(round2(timeAt(e.clientX)));
  };
  const scrubMove = (e: React.PointerEvent) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) api.setPlayhead(round2(timeAt(e.clientX)));
  };

  const kfDown = (e: React.PointerEvent, track: TimelineTrack, cueId: string, time: number) => {
    if (track.entityId) api.select([track.entityId]);
    if (time === 0) return; // the start cue is pinned
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ trackId: track.id, cueId, from: time, time });
  };
  const kfMove = (e: React.PointerEvent) => {
    if (drag && e.currentTarget.hasPointerCapture(e.pointerId)) setDrag({ ...drag, time: timeAt(e.clientX) });
  };
  const kfUp = (e: React.PointerEvent) => {
    if (!drag) return;
    const d = { ...drag, time: timeAt(e.clientX) };
    setDrag(null);
    if (d.time !== d.from) retime(d.trackId, d.cueId, d.time); // one command per drop
  };

  const placeCmd = provider.commands?.find((c) => c.needsPlayhead);
  const ticks = Array.from({ length: Math.floor(duration) + 1 }, (_, i) => i);

  return (
    <div data-testid="timeline" data-duration={duration} data-playhead={api.playhead} style={{ ...css.panel, display: 'flex', flexDirection: 'column', gap: 3, padding: '4px 8px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {placeCmd && (
          <button
            type="button"
            data-testid="place-at-playhead"
            data-armed={api.armed?.capability === placeCmd.capability}
            style={css.btn}
            onClick={() => api.arm({ capability: placeCmd.capability, label: placeCmd.label, pick: placeCmd.arming?.pick, prompt: 'Click a mark to place the selected performer there', needsPlayhead: true, origin: 'widget' })}
          >
            {placeCmd.label}
          </button>
        )}
        <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          Playhead (s)
          <input
            data-testid="playhead-input"
            type="number"
            min={0}
            max={duration}
            step={SNAP}
            value={round2(api.playhead)}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) api.setPlayhead(Math.min(duration, Math.max(0, v)));
            }}
            style={{ width: 64, background: 'var(--dc-bg)', color: 'var(--dc-text)', border: '1px solid var(--dc-panel-edge)' }}
          />
        </label>
        {keys?.addKeyframe && (
          <button
            type="button"
            data-testid="add-keyframe"
            style={css.btn}
            title="Add a keyframe at the playhead for the selected performers, where they are now. You can also double-click a track."
            onClick={() => addKeyframe(selectedTrackIds, api.playhead)}
          >
            Add keyframe
          </button>
        )}
        {autoKey && (
          <label style={{ display: 'flex', gap: 4, alignItems: 'center' }} title={autoKey.hint}>
            <input type="checkbox" data-testid="auto-keyframe" checked={autoKeyOn} onChange={(e) => autoKey.set(e.target.checked)} />
            {autoKey.label}
          </label>
        )}
        {exporter && (
          <button
            type="button"
            data-testid="timeline-export"
            aria-label={exp.running ? 'Cancel the export' : exporter.label}
            title={exp.running ? 'Cancel the export' : exp.disabledReason ?? exporter.label}
            disabled={!exp.running && !!exp.disabledReason}
            style={{ ...css.btn, opacity: !exp.running && exp.disabledReason ? 0.5 : 1 }}
            onClick={() => (exp.running ? exporter.cancel() : exporter.start())}
          >
            {exp.running ? `Cancel (${Math.round((exp.done / Math.max(1, exp.total)) * 100)}%)` : exporter.label}
          </button>
        )}
        <span data-testid="timeline-notice" role="status" style={{ color: 'var(--dc-bad)', flex: 1 }}>
          {notice}
        </span>
        {exporter && (exp.note || exp.disabledReason) && (
          <span data-testid="timeline-export-note" role="status" style={{ color: 'var(--dc-text-dim)' }}>
            {exp.note || exp.disabledReason}
          </span>
        )}
      </div>

      <div style={{ display: 'flex' }}>
        <div style={{ width: LABEL_W, flex: 'none' }} />
        <div
          data-testid="timeline-ruler"
          onPointerDown={scrubDown}
          onPointerMove={scrubMove}
          style={{ position: 'relative', flex: 1, height: 16, cursor: 'ew-resize', borderBottom: '1px solid var(--dc-panel-edge)', touchAction: 'none' }}
        >
          {ticks.map((s) => (
            <span key={s} style={{ position: 'absolute', left: pct(s), top: 0, transform: s === duration ? 'translateX(-100%)' : undefined, paddingLeft: 3, color: 'var(--dc-text-dim)', userSelect: 'none' }}>
              {s}s
            </span>
          ))}
        </div>
      </div>

      <div style={{ display: 'flex' }}>
        <div style={{ width: LABEL_W, flex: 'none' }}>
          {tracks.map((t) => {
            const selected = !!t.entityId && api.selection.includes(t.entityId);
            return (
              <button
                key={t.id}
                type="button"
                data-testid={`track-label-${t.id}`}
                aria-pressed={selected}
                onClick={() => t.entityId && api.select([t.entityId])}
                style={{ display: 'block', width: '100%', height: 22, textAlign: 'left', padding: '0 8px', lineHeight: '21px', color: 'var(--dc-text)', background: selected ? 'var(--dc-accent)' : 'transparent', border: 0, borderBottom: '1px solid var(--dc-panel-edge)', cursor: 'pointer', font: 'inherit' }}
              >
                {t.label}
              </button>
            );
          })}
        </div>
        <div ref={area} data-testid="timeline-area" style={{ position: 'relative', flex: 1 }}>
          {tracks.map((t, row) => (
            <div
              key={t.id}
              data-testid={`track-${t.id}`}
              onPointerDown={scrubDown}
              onPointerMove={scrubMove}
              onDoubleClick={(e) => {
                if ((e.target as HTMLElement).closest('[data-testid="keyframe"]')) return;
                if (t.entityId) api.select([t.entityId]);
                addKeyframe([t.id], timeAt(e.clientX));
              }}
              title={keys?.addKeyframe ? 'Double-click to add a keyframe here' : undefined}
              style={{ position: 'relative', height: 22, borderBottom: '1px solid var(--dc-panel-edge)', touchAction: 'none' }}
            >
              {t.clips.map((c) => (
                <div
                  key={c.id}
                  data-testid="clip"
                  data-track={t.id}
                  data-start={c.start}
                  data-end={c.end}
                  style={{ position: 'absolute', left: pct(c.start), width: `calc(${pct(c.end)} - ${pct(c.start)})`, top: 4, height: 14, background: 'var(--dc-unit)', border: '1px solid var(--dc-unit-edge)', opacity: 0.7, boxSizing: 'border-box', fontSize: 9, lineHeight: '12px', paddingLeft: 4, overflow: 'hidden', color: 'var(--dc-text)' }}
                >
                  {c.label}
                </div>
              ))}
              {t.keyframes.map((k) => {
                const live = drag && drag.trackId === t.id && drag.cueId === k.id ? drag.time : k.time;
                return (
                  <button
                    key={k.id}
                    type="button"
                    data-testid="keyframe"
                    data-track={t.id}
                    data-cue={k.id}
                    data-time={k.time}
                    data-row={row}
                    data-dragging={live !== k.time}
                    aria-label={`${t.label} cue at ${k.time} seconds`}
                    title="Drag to retime. Arrow keys nudge by 0.1 s. Delete removes a waypoint."
                    onPointerDown={(e) => kfDown(e, t, k.id, k.time)}
                    onPointerMove={kfMove}
                    onPointerUp={kfUp}
                    onKeyDown={(e) => {
                      if (e.key === 'Delete' || e.key === 'Backspace') {
                        e.preventDefault();
                        e.stopPropagation();
                        remove(t.id, k.id);
                        return;
                      }
                      if (k.time === 0 || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
                      e.preventDefault();
                      retime(t.id, k.id, k.time + (e.key === 'ArrowLeft' ? -KEY_STEP : KEY_STEP));
                    }}
                    style={{ position: 'absolute', left: pct(live), top: 5, width: 12, height: 12, marginLeft: -6, padding: 0, transform: 'rotate(45deg)', background: k.time === 0 ? 'var(--dc-text-dim)' : 'var(--dc-target)', border: '1px solid var(--dc-unit-edge)', cursor: k.time === 0 ? 'default' : 'ew-resize', touchAction: 'none' }}
                  />
                );
              })}
            </div>
          ))}
          <div
            data-testid="playhead"
            data-time={api.playhead}
            style={{ position: 'absolute', left: pct(api.playhead), top: -16, bottom: 0, width: 0, borderLeft: '2px solid var(--dc-bad)', pointerEvents: 'none' }}
          />
        </div>
      </div>
    </div>
  );
}
