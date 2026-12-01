import { restoreFocus, rememberFocus } from './focusBack';
import { useEffect, useRef, type KeyboardEvent } from 'react';
import type { CommandShortcut, DomainHelp } from './contract';
import type { HelpSection } from './keys';

export interface HelpPanelProps {
  readonly domainLabel: string;
  readonly help: DomainHelp | undefined;
  readonly shortcuts: readonly CommandShortcut[];
  readonly onClose: () => void;
  /** Where focus goes on close when it was on nothing (first run, before any click): the map. */
  readonly returnFocus?: () => void;
  /** Key tables generated from the keymap (RTS domains). Absent for a domain without opt-in keys. */
  readonly keys?: readonly HelpSection[];
  /** Plain sentences for the pointer gestures this domain has switched on. */
  readonly gestures?: readonly string[];
  /** False when the domain has no Undo: the Ctrl+Z sentence is left out. Default true. */
  readonly history?: boolean;
  /** Opens the key settings. Shown only when given. */
  readonly onOpenKeys?: () => void;
}

/** Help / first-run panel. View state only: it never dispatches a command. Words per domain come from its registration. */
export function HelpPanel({ domainLabel, help, shortcuts, onClose, returnFocus, keys, gestures, onOpenKeys, history = true }: HelpPanelProps) {
  const examples = shortcuts.flatMap((s) => s.examples);
  const root = useRef<HTMLElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const back = useRef(returnFocus);
  back.current = returnFocus;
  // A dialog takes focus when it opens (so "Got it" is where the first key press lands) and gives it back when it closes (M-4).
  useEffect(() => {
    const memory = rememberFocus(root.current);
    dismiss.current?.focus();
    return () => {
      restoreFocus(memory, back.current);
    };
  }, []);
  /** Tab and Shift+Tab stay inside the dialog while it is open. */
  const trap = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Tab') return;
    const stops = [...(root.current?.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])') ?? [])].filter((el) => !(el as HTMLButtonElement).disabled);
    const first = stops[0];
    const last = stops.at(-1);
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  return (
    <section ref={root} className="dc-panel dc-help" role="dialog" aria-modal="true" aria-label="How to direct" data-testid="help-panel" onKeyDown={trap}>
      <div className="dc-widget-head">
        <h3 className="dc-title">How to direct: {domainLabel}</h3>
        <button className="dc-btn" data-testid="help-close" aria-label="Close help" onClick={onClose}>×</button>
      </div>
      <ol className="dc-help-steps" data-testid="help-steps">
        <li data-step="select"><strong>Select.</strong> Click a unit, or drag a box around several. Shift-click adds or removes one.</li>
        <li data-step="group"><strong>Group.</strong> Ctrl+1 saves the selection as group 1. Press 1 to select it again (click the map first so the keys reach it).</li>
        <li data-step="command"><strong>Command.</strong> With a selection, right-click the target, or pick a command in the Commands box (bottom right) and then click the target. Esc cancels.</li>
        <li data-step="run"><strong>Run / play.</strong> Results land in the Queue. Start playback or work with the domain's own buttons.</li>
      </ol>
      <p className="dc-help-domain" data-testid="help-keyboard">
        <strong>Keyboard only.</strong> Tab to the map: arrow keys move a crosshair (Shift = bigger steps), Enter selects what is under it, or sends the selection there, or finishes an armed command or a placement; Shift+Enter adds to the selection; Esc cancels. The Entities list (right column) selects without the map: Up and Down, Enter, Space.{history ? ' Ctrl+Z undoes, Ctrl+Shift+Z redoes.' : ' Orders are final in this game: there is no Undo.'}
      </p>
      {help && <p className="dc-help-domain" data-testid="help-domain">{help.line}</p>}
      {gestures && gestures.length > 0 && (
        <div className="dc-help-domain" data-testid="help-gestures">
          <strong>Mouse and keyboard together.</strong>
          <ul>
            {gestures.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </div>
      )}
      {keys && keys.length > 0 && (
        <div className="dc-help-keys dc-scroll" data-testid="help-keys" role="region" aria-label="Keys and shortcuts" tabIndex={0}>
          {keys.map((sec) => (
            <section key={sec.title} aria-label={sec.title}>
              <h4 className="dc-title">{sec.title}</h4>
              <dl className="dc-kv">
                {sec.rows.map((r) => (
                  <div key={`${r.keys}-${r.label}`} className="dc-help-keyrow">
                    <dt><kbd>{r.keys}</kbd></dt>
                    <dd>{r.label}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      )}
      {examples.length > 0 && (
        <p className="dc-help-domain" data-testid="help-shortcuts">
          Command shortcuts (typed phrases, not AI):{' '}
          {examples.map((e, i) => (
            <span key={e}>
              {i > 0 && ', '}
              <code>{e}</code>
            </span>
          ))}
        </p>
      )}
      <div className="dc-help-actions">
        <button ref={dismiss} className="dc-btn" data-testid="help-dismiss" onClick={onClose}>Got it</button>
        {onOpenKeys && <button className="dc-btn" data-testid="help-keys-open" onClick={onOpenKeys}>Change keys…</button>}
        <small>Reopen any time with the ? button.</small>
      </div>
    </section>
  );
}
