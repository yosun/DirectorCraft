import { restoreFocus, rememberFocus } from './focusBack';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { chordOfEvent, formatChord, wouldConflict, type Keymap, type KeyBindingSpec } from './keymap';
import type { SurfaceSettings } from './settings';

const MODIFIER_KEYS = new Set(['control', 'shift', 'alt', 'meta', 'altgraph', 'os']);

/**
 * Key settings (G-RTS-73): every key in play, its current chord, and a Change button that listens for the next key. A key that is
 * already taken is refused with the name of what holds it. Remaps are saved at once through the settings store.
 * Focus goes in when it opens and back to the opener when it closes. Esc closes it (or cancels the key being chosen).
 */
export function KeymapSettings(props: {
  readonly domain: string;
  readonly specs: readonly KeyBindingSpec[];
  readonly keymap: Keymap;
  readonly settings: SurfaceSettings;
  readonly onClose: () => void;
  readonly returnFocus?: () => void;
}) {
  const { domain, specs, keymap, settings } = props;
  const root = useRef<HTMLElement>(null);
  const back = useRef(props.returnFocus);
  back.current = props.returnFocus;
  const [capturing, setCapturing] = useState<string | null>(null);
  const [message, setMessage] = useState<string>('');
  useEffect(() => {
    const memory = rememberFocus(root.current);
    root.current?.querySelector<HTMLElement>('button')?.focus();
    return () => {
      restoreFocus(memory, back.current);
    };
  }, []);
  const overrides = settings.keymap(domain);
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (capturing) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setCapturing(null);
        setMessage('Key change cancelled.');
        return;
      }
      if (MODIFIER_KEYS.has(e.key.toLowerCase())) return; // wait for the real key
      const text = formatChord(chordOfEvent(e.nativeEvent));
      const why = wouldConflict(specs, overrides, capturing, text);
      const label = specs.find((s) => s.id === capturing)?.label ?? capturing;
      if (why) setMessage(`${why} ${label} keeps its key.`);
      else {
        settings.setKey(domain, capturing, text);
        setMessage(`${label} is now ${text}.`);
        setCapturing(null);
      }
      return;
    }
    if (e.key === 'Escape') {
      e.stopPropagation();
      props.onClose();
    }
    if (e.key === 'Tab') {
      const stops = [...(root.current?.querySelectorAll<HTMLElement>('button, [tabindex]:not([tabindex="-1"])') ?? [])].filter((el) => !(el as HTMLButtonElement).disabled);
      const [first, last] = [stops[0], stops.at(-1)];
      if (first && last && e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (first && last && !e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  const groups = [...new Set(specs.map((s) => s.group))];
  const problem = settings.problem();
  return (
    <section ref={root} className="dc-panel dc-keys" role="dialog" aria-modal="true" aria-label="Key settings" data-testid="keys-panel" onKeyDown={onKey}>
      <div className="dc-widget-head">
        <h3 className="dc-title">Keys</h3>
        <button className="dc-btn" data-testid="keys-close" aria-label="Close key settings" onClick={props.onClose}>×</button>
      </div>
      {problem && <p className="dc-err" role="status" data-testid="keys-problem">{problem}</p>}
      <p className="dc-dim">Press Change, then the key you want. Fixed keys cannot be changed.</p>
      {keymap.conflicts.length > 0 && (
        <p className="dc-err" role="alert" data-testid="keys-conflicts">
          Some keys clash and do nothing until you change one: {keymap.conflicts.join(' ')}
        </p>
      )}
      <div className="dc-keys-list dc-scroll">
        {groups.map((g) => (
          <section key={g} aria-label={g}>
            <h4 className="dc-title">{g}</h4>
            <ul className="dc-keys-rows">
              {keymap.bindings
                .filter((b) => b.group === g)
                .map((b) => (
                  <li key={b.id} data-testid={`key-row-${b.id}`} data-conflict={b.conflict ? 'true' : undefined}>
                    <span className="dc-keys-label">{b.label}</span>
                    <kbd data-testid={`key-chord-${b.id}`}>{capturing === b.id ? 'Press a key…' : b.current}</kbd>
                    {b.fixed ? (
                      <small className="dc-dim">fixed</small>
                    ) : (
                      <span>
                        <button className="dc-btn" data-testid={`key-change-${b.id}`} aria-label={`Change key for ${b.label}`} aria-pressed={capturing === b.id} onClick={() => (setMessage(''), setCapturing(capturing === b.id ? null : b.id))}>
                          Change
                        </button>
                        {b.remapped && (
                          <button className="dc-btn" data-testid={`key-reset-${b.id}`} aria-label={`Reset key for ${b.label}`} onClick={() => (settings.clearKey(domain, b.id), setMessage(`${b.label} is back to ${b.chord}.`))}>
                            Reset
                          </button>
                        )}
                      </span>
                    )}
                    {b.conflictWith && <small className="dc-err">{b.conflictWith}</small>}
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </div>
      <div className="dc-help-actions">
        <button className="dc-btn" data-testid="keys-reset-all" disabled={Object.keys(overrides).length === 0} onClick={() => (settings.resetKeys(domain), setMessage('All keys are back to the standard ones.'))}>
          Reset all keys
        </button>
        <button className="dc-btn" data-testid="keys-done" onClick={props.onClose}>Done</button>
        <small role="status" aria-live="polite" data-testid="keys-message">{message}</small>
      </div>
    </section>
  );
}
