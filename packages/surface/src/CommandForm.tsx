import { useMemo, useState } from 'react';
import type { CapabilityRegistration, StateView } from '@directorcraft/core';
import type { SurfaceApi, SurfaceArgsSpec } from './contract';
import { ParamFields } from './ParamFields';
import { initialValues, paramFields, parseParams, type ParamField } from './params';

const fieldCache = new WeakMap<object, ParamField[]>();
/** Fields derived from the capability's args schema (cached: the schema is static). */
export function fieldsOf(cap: CapabilityRegistration): ParamField[] {
  let f = fieldCache.get(cap);
  if (!f) fieldCache.set(cap, (f = paramFields(cap.argsSchema)));
  return f;
}

/** Raw values the form starts from: schema defaults, overlaid with what the user already typed. */
export const draftOf = (cap: CapabilityRegistration, drafts: Readonly<Record<string, Readonly<Record<string, unknown>>>>): Record<string, unknown> => ({
  ...initialValues(fieldsOf(cap)),
  ...(drafts[cap.id] ?? {}),
});

/**
 * Command-card argument form. Built from the capability's static Zod args schema (or a registered 'surface-args' UI).
 * Values go into the same command payload. Problems read in plain words and appear only after the user touched a
 * field or pressed the button, so opening the form never starts with an error.
 */
export function CommandForm(props: {
  cap: CapabilityRegistration;
  custom?: SurfaceArgsSpec | undefined;
  api: SurfaceApi;
  view: StateView;
  selection: readonly string[];
  values: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  /** Non-empty while a target click is pending: the form says what to click. */
  armedPick?: string | undefined;
  /** Target type the next click must resolve, when this capability needs one. */
  pick?: string | undefined;
  /** Why the command cannot run right now (selection requirement etc.), if known. */
  blocked?: string | undefined;
  /** Called with the validated args when the user presses the button. */
  onSubmit: (args: unknown) => void;
  onClose: () => void;
}) {
  const { cap, custom, values } = props;
  const fields = useMemo(() => fieldsOf(cap), [cap]);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const parsed = useMemo(() => parseParams(cap.argsSchema, values), [cap, values]);
  const errors: Record<string, string> = {};
  if (!parsed.ok) for (const [k, m] of Object.entries(parsed.fieldErrors)) if (submitted || touched.has(k)) errors[k] = m;
  const irreversible = !cap.undo;
  const submitLabel = props.pick ? `Choose ${props.pick.replace(/-/g, ' ')}` : `Run ${cap.label}`;
  const onChange = (next: Record<string, unknown>) => {
    props.onChange(next);
    const changed = Object.keys(next).filter((k) => next[k] !== values[k]);
    if (changed.length) setTouched(new Set([...touched, ...changed]));
  };
  return (
    <form
      className="dc-panel dc-argform"
      data-testid="arg-form"
      data-capability={cap.id}
      aria-label={`${cap.label} options`}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          props.onClose();
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        setSubmitted(true);
        if (parsed.ok) props.onSubmit(parsed.value);
      }}
    >
      <div className="dc-widget-head">
        <h3 className="dc-title">{cap.label}</h3>
        <button type="button" className="dc-btn" data-testid="arg-form-close" onClick={props.onClose}>Close</button>
      </div>
      {custom ? (
        custom.render({ api: props.api, capabilityId: cap.id, view: props.view, selection: props.selection, value: values, onChange, errors })
      ) : fields.length ? (
        <ParamFields fields={fields} values={values} onChange={onChange} errors={errors} testPrefix="arg" />
      ) : (
        <div className="dc-dim">This command needs no options.</div>
      )}
      {errors[''] && <div className="dc-err" role="alert" data-testid="arg-error-form">{errors['']}</div>}
      {submitted && !parsed.ok && (
        <div className="dc-err" role="status" data-testid="arg-error-summary">
          Not sent: {parsed.error}
        </div>
      )}
      {props.blocked && <div className="dc-err" data-testid="arg-blocked">{props.blocked}</div>}
      {props.armedPick && <div className="dc-hint-inline" data-testid="arg-armed">Now click the {props.armedPick.replace(/-/g, ' ')} on the map. Esc cancels.</div>}
      {(cap.irreversible || irreversible) && <small className="dc-dim" data-testid="arg-irreversible">{cap.irreversible ?? 'This cannot be undone once it runs.'}</small>}
      <div className="dc-argform-actions">
        <button type="submit" className="dc-btn dc-primary" data-testid="arg-submit">{submitLabel}</button>
      </div>
    </form>
  );
}
