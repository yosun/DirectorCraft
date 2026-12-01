/// <reference path="./css.d.ts" />
import { useSyncExternalStore } from 'react';
import type { SurfacePanelProps } from '@directorcraft/surface';
import { filmState } from './film';
import { scenePlayer } from './player';
import { STEP_SECONDS } from './playback';
import './film.css';

/**
 * Scene-player transport (toolbar panel): play or pause, stop, step, loop and a scrub bar. Playback is view state
 * (INV-007), never authored, and works with the timeline widget unmounted. The playhead the surface keeps is the one
 * the timeline widget shows, so the viewport and the timeline always read the same time.
 */
export function Transport({ api }: SurfacePanelProps) {
  const playing = useSyncExternalStore(scenePlayer.subscribe, scenePlayer.isPlaying);
  const looping = useSyncExternalStore(scenePlayer.subscribe, scenePlayer.isLooping);
  const duration = filmState(api.view).duration;
  const seek = (t: number) => {
    scenePlayer.setTime(t);
    api.setPlayhead(t);
  };
  const play = () => {
    if (playing) return scenePlayer.setPlaying(false);
    // From the end, Play restarts at 0 (the render clock is the truth while playing).
    seek(scenePlayer.play(duration, api.playhead));
  };
  const stop = () => {
    scenePlayer.setPlaying(false);
    seek(0);
  };
  const step = (dir: 1 | -1) => seek(scenePlayer.step(dir, duration, api.playhead));
  return (
    <div role="group" aria-label="Scene player" data-testid="film-transport" data-playing={playing} data-looping={looping} data-time={api.playhead} style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <button type="button" className="dc-btn" data-testid="transport-play" onClick={play} aria-pressed={playing}>
        {playing ? 'Pause' : 'Play shot'}
      </button>
      <button type="button" className="dc-btn" data-testid="transport-stop" onClick={stop}>
        Stop
      </button>
      <button type="button" className="dc-btn" data-testid="transport-step-back" aria-label={`Step back ${STEP_SECONDS} seconds`} title={`Back ${STEP_SECONDS} s`} onClick={() => step(-1)}>
        ◀ Step
      </button>
      <button type="button" className="dc-btn" data-testid="transport-step-forward" aria-label={`Step forward ${STEP_SECONDS} seconds`} title={`Forward ${STEP_SECONDS} s`} onClick={() => step(1)}>
        Step ▶
      </button>
      <button type="button" className="dc-btn" data-testid="transport-loop" aria-pressed={looping} title="Repeat the shot when it reaches the end" onClick={() => scenePlayer.setLooping(!looping)}>
        Loop
      </button>
      <input
        type="range"
        className="film-scrub"
        data-testid="transport-scrub"
        aria-label="Scrub the shot"
        min={0}
        max={duration}
        step={0.05}
        value={Math.min(duration, api.playhead)}
        onChange={(e) => {
          scenePlayer.setPlaying(false);
          seek(Number(e.target.value));
        }}
      />
      <span data-testid="transport-time" style={{ font: '12px ui-monospace, monospace', color: 'var(--dc-text-dim)' }}>
        {api.playhead.toFixed(2)}s / {duration.toFixed(1)}s
      </span>
    </div>
  );
}
