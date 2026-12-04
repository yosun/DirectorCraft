/// <reference path="./css.d.ts" />
import { useState, useSyncExternalStore } from 'react';
import type { SurfacePanelProps } from '@directorcraft/surface';
import { filmState } from './film';
import { explain } from './panels';
import { MAX_SHOT_LENGTH, MIN_SHOT_LENGTH } from './shot';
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
  // The shot length can be typed right here (1 to 60 s); the Shot panel has the same control. Enter or leaving the field applies it.
  const [lengthDraft, setLengthDraft] = useState<string | null>(null);
  const [lengthError, setLengthError] = useState('');
  const applyLength = () => {
    if (lengthDraft === null) return;
    const seconds = Number(lengthDraft);
    if (lengthDraft.trim() === '' || seconds === duration) return void (setLengthDraft(null), setLengthError(''));
    const r = api.dispatch({ capability: 'set-shot-length', entityIds: [], args: { seconds } });
    setLengthError(explain(r));
    if (r.ok) setLengthDraft(null);
  };
  const step = (dir: 1 | -1) => seek(scenePlayer.step(dir, duration, api.playhead));
  return (
    <div role="group" aria-label="Scene player" data-testid="film-transport" data-playing={playing} data-looping={looping} data-time={api.playhead} className="film-transport">
      <button type="button" className="dc-btn" data-testid="transport-play" onClick={play} aria-pressed={playing}>
        <span className="film-transport-icon" data-symbol={playing ? 'pause' : 'play'} aria-hidden="true" />{playing ? 'Pause' : 'Play shot'}
      </button>
      <button type="button" className="dc-btn" data-testid="transport-stop" aria-label="Stop" title="Stop" onClick={stop}>
        <span className="film-transport-icon" data-symbol="stop" aria-hidden="true" />
      </button>
      <button type="button" className="dc-btn" data-testid="transport-step-back" aria-label={`Step back ${STEP_SECONDS} seconds`} title={`Back ${STEP_SECONDS} s`} onClick={() => step(-1)}>
        <span className="film-transport-icon" data-symbol="back" aria-hidden="true" />
      </button>
      <button type="button" className="dc-btn" data-testid="transport-step-forward" aria-label={`Step forward ${STEP_SECONDS} seconds`} title={`Forward ${STEP_SECONDS} s`} onClick={() => step(1)}>
        <span className="film-transport-icon" data-symbol="next" aria-hidden="true" />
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
      <span data-testid="transport-time" className="film-clock">
        {api.playhead.toFixed(2)}s / {duration.toFixed(1)}s
      </span>
      <label className="film-length" title={`Shot length in seconds, ${MIN_SHOT_LENGTH} to ${MAX_SHOT_LENGTH}. Press Enter to apply.`}>
        <span>Length</span>
        <input
          type="number"
          className="film-num film-length-input"
          data-testid="transport-length"
          aria-label="Shot length in seconds"
          min={MIN_SHOT_LENGTH}
          max={MAX_SHOT_LENGTH}
          step={1}
          value={lengthDraft ?? String(duration)}
          onChange={(e) => (setLengthDraft(e.target.value), setLengthError(''))}
          onBlur={applyLength}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              applyLength();
            }
          }}
        />
        <span>s</span>
      </label>
      {lengthError && (
        <span role="alert" className="film-error film-length-error">
          {lengthError}
        </span>
      )}
    </div>
  );
}
