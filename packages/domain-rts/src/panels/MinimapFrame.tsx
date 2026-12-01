import { useEffect, useId, useRef, type ReactElement } from 'react';
import './panels.css';
import { toCss } from '../render/color';
import { attachMinimapInput, type RtsMinimap } from '../render/minimap';
import type { RtsRenderer } from '../render/renderer';
import { teamColour } from '../render/tokens';

export interface MinimapFrameProps {
  readonly renderer: RtsRenderer;
  readonly minimap: RtsMinimap;
  /** Canvas size in px. */
  readonly width?: number;
  readonly height?: number;
  /** Selected core entity ids, marked on the map. */
  readonly selection?: readonly string[];
  /** Right-click on the minimap: a world point in milli-tiles to send the selection to. */
  readonly onOrder?: (point: { x: number; y: number }) => void;
}

/**
 * A framed minimap with a legend, for hosts that mount the minimap as a panel. (The surface's own minimap slot is filled by
 * `createRtsRenderer`; use one or the other.) Click or drag moves the camera; arrow keys pan when it has focus.
 */
export function MinimapFrame({ renderer, minimap, width = 160, height = 160, selection = [], onOrder }: MinimapFrameProps): ReactElement {
  const ref = useRef<HTMLCanvasElement>(null);
  const hint = useId();
  const sel = useRef(selection);
  sel.current = selection;
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const off = attachMinimapInput(c, { renderer, ...(onOrder ? { onOrder } : {}) });
    let raf = 0;
    let alive = true;
    let dirty = true;
    const mark = (): void => {
      dirty = true;
    };
    const unsubA = renderer.engine.subscribe(mark);
    const unsubB = renderer.subscribeCamera(mark);
    const loop = (): void => {
      if (!alive) return;
      const now = performance.now();
      if (dirty || renderer.activePings(now).length > 0) {
        minimap.render(c, sel.current, now);
        dirty = false;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      unsubA();
      unsubB();
      off();
    };
  }, [renderer, minimap, onOrder]);
  const tk = renderer.tokens;
  const local = Math.max(0, renderer.engine.localPlayer());
  const entries: Array<[string, string]> = tk ? [['You', toCss(teamColour(tk, local))], ['Other players', toCss(teamColour(tk, (local + 1) % 4))], ['Resources', toCss(tk.accent)]] : [];
  return (
    <section className="rts-panel rts-minimap-frame" aria-label="Minimap" data-testid="rts-minimap-frame">
      <canvas ref={ref} width={width} height={height} aria-describedby={hint} data-testid="rts-minimap-canvas" />
      <p id={hint} className="rts-dim" style={{ margin: '2px 0 0', fontSize: 11 }}>
        Click or drag to move the view. Right-click to send your selection there.
      </p>
      {entries.length > 0 ? (
        <ul className="rts-legend" aria-label="Minimap colours">
          {entries.map(([name, colour]) => (
            <li key={name}>
              <span className="rts-swatch" style={{ background: colour }} aria-hidden="true" />
              {name}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
