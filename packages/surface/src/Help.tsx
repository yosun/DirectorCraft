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
    const stops = [...(root.current?.querySelectorAll<HTMLElement>('button, summary, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])') ?? [])].filter((el) => !(el as HTMLButtonElement).disabled);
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
      <header className="dc-help-head">
        <div>
          <span className="dc-help-domain-name">{domainLabel}</span>
          <h2>How to direct</h2>
        </div>
        <button className="dc-btn dc-help-close" data-testid="help-close" aria-label="Close help" onClick={onClose}>×</button>
      </header>
      <div className="dc-help-scroll">
        <figure className="dc-help-map" aria-label="A selected group directed toward a target">
          <svg aria-hidden="true" viewBox="0 0 320 66" fill="none">
            <g stroke="currentColor">
              <path d="M22 24v-9h9m35 0h9v9m0 19v9h-9m-35 0h-9v-9" />
              <g fill="currentColor"><circle cx="36" cy="36" r="3.5"/><circle cx="49" cy="27" r="3.5"/><circle cx="60" cy="39" r="3.5"/></g>
              <path d="M85 34h48l23-12h57l20 12h28" strokeDasharray="3 4"/>
              <path d="m253 29 8 5-8 5"/>
              <circle cx="282" cy="34" r="12"/><circle cx="282" cy="34" r="3" fill="currentColor"/>
              <path d="M282 15v9m0 20v9m-19-19h9m20 0h9"/>
            </g>
          </svg>
        </figure>
        <ol className="dc-help-steps" data-testid="help-steps">
          <li data-step="select"><strong>Select.</strong><span>Click a unit, or drag a box around several. Shift-click adjusts the selection.</span></li>
          <li data-step="group"><strong>Group.</strong><span>With the map focused, <kbd>Ctrl+1</kbd> saves your group. Press <kbd>1</kbd> to recall it.</span></li>
          <li data-step="command"><strong>Command.</strong><span>Right-click a target, or choose a command and click its target. <kbd>Esc</kbd> cancels.</span></li>
          <li data-step="run"><strong>Inspect.</strong><span>Follow each command in the Queue to see its outcome and source.</span></li>
        </ol>
        <details className="dc-help-reference">
          <summary>Controls and shortcuts</summary>
          {help && <p className="dc-help-domain" data-testid="help-domain">{help.line}</p>}
          <p className="dc-help-domain" data-testid="help-keyboard">
            <strong>Keyboard.</strong> Tab to the map. Arrow keys move the crosshair and Shift takes larger steps. Enter selects or confirms a target. Shift+Enter adds to the selection. Esc cancels. In the Entities list, use Up and Down, Enter, and Space.{history ? ' Ctrl+Z undoes and Ctrl+Shift+Z redoes.' : ' Orders are final in this game. There is no Undo.'}
          </p>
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
              <strong>Command shortcuts (typed phrases, not AI)</strong>{' '}
              {examples.map((e, i) => (
                <span key={e}>
                  {i > 0 && ', '}
                  <code>{e}</code>
                </span>
              ))}
            </p>
          )}
        </details>
      </div>
      <div className="dc-help-actions">
        <button ref={dismiss} className="dc-btn dc-guide-start" data-testid="help-dismiss" onClick={onClose}>Got it</button>
        {onOpenKeys && <button className="dc-btn" data-testid="help-keys-open" onClick={onOpenKeys}>Change keys…</button>}
        <small>Open again with <kbd>?</kbd></small>
      </div>
    </section>
  );
}
