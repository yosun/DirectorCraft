import { restoreFocus, rememberFocus } from './focusBack';
import { useEffect, useRef, type ComponentType, type KeyboardEvent } from 'react';
import type { SurfaceApi } from './contract';

export interface SurfaceOverlayProps {
  readonly api: SurfaceApi;
  readonly close: () => void;
}
export interface SurfaceOverlaySpec {
  readonly id: string;
  readonly title: string;
  readonly component: ComponentType<SurfaceOverlayProps>;
  /** The game clock is held while this overlay is open (a pause menu, a result screen). Default false. */
  readonly pauseClock?: boolean;
}

/**
 * A modal over the viewport (G-RTS-66): result screens, the game menu, setup. Focus moves in when it opens, Tab stays inside,
 * Esc closes it (the surface routes Esc: placement, menus, then this), and focus returns to where it was.
 */
export function OverlayFrame(props: { readonly spec: SurfaceOverlaySpec; readonly api: SurfaceApi; readonly close: () => void; readonly returnFocus?: () => void }) {
  const root = useRef<HTMLElement>(null);
  const back = useRef(props.returnFocus);
  back.current = props.returnFocus;
  useEffect(() => {
    const memory = rememberFocus(root.current);
    const first = root.current?.querySelector<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    (first ?? root.current)?.focus();
    return () => {
      restoreFocus(memory, back.current);
    };
  }, []);
  const trap = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Tab') return;
    const stops = [...(root.current?.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])') ?? [])].filter((el) => !(el as HTMLButtonElement).disabled);
    const [first, last] = [stops[0], stops.at(-1)];
    if (!first || !last) return e.preventDefault();
    if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
    else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
  };
  const C = props.spec.component;
  return (
    <section
      ref={root}
      className="dc-panel dc-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={props.spec.title}
      tabIndex={-1}
      data-testid={`overlay-${props.spec.id}`}
      onKeyDown={trap}
      // The overlay sits inside the viewport box: keep its pointer events away from the viewport gestures.
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <h3 className="dc-title">{props.spec.title}</h3>
      <C api={props.api} close={props.close} />
    </section>
  );
}
