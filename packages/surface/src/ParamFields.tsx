import { useId } from 'react';
import type { ParamField } from './params';

export type RawValues = Record<string, unknown>;

/**
 * Inputs for fields derived from a Zod object schema (text, number with min/max, boolean, enum).
 * Used by the command-card argument form and the palette configuration form.
 * `errors` holds plain-words messages (humanIssues); a field shows its message only when it is present.
 */
export function ParamFields(props: {
  fields: readonly ParamField[];
  values: RawValues;
  onChange: (next: RawValues) => void;
  errors?: Record<string, string>;
  /** data-testid prefix: `${testPrefix}-${field name}`. */
  testPrefix: string;
  /** Override the data-testid of every error line (default `${testPrefix}-error-${name}`). */
  errorTestId?: string;
  onTouch?: (name: string) => void;
}) {
  const uid = useId();
  const { fields, values, errors = {}, testPrefix } = props;
  const set = (name: string, v: unknown) => {
    props.onChange({ ...values, [name]: v });
    props.onTouch?.(name);
  };
  return (
    <>
      {fields.map((f) => {
        const id = `${uid}-${f.name}`;
        const err = errors[f.name];
        const common = { id, 'data-testid': `${testPrefix}-${f.name}`, 'aria-invalid': err ? true : undefined, 'aria-describedby': err ? `${id}-err` : undefined } as const;
        const raw = values[f.name];
        return (
          <div className="dc-field" key={f.name} data-field={f.name}>
            <label htmlFor={id}>
              {f.label.charAt(0).toUpperCase() + f.label.slice(1)}
              {f.optional && f.kind !== 'boolean' ? <small className="dc-opt"> (optional)</small> : null}
              {f.kind === 'number' && (f.min !== undefined || f.max !== undefined) ? (
                <small className="dc-opt"> ({f.min !== undefined && f.max !== undefined ? `${f.min} to ${f.max}` : f.min !== undefined ? `at least ${f.min}` : `at most ${f.max}`})</small>
              ) : null}
            </label>
            {f.kind === 'enum' ? (
              <select {...common} value={raw === undefined ? '' : String(raw)} onChange={(e) => set(f.name, e.target.value)}>
                <option value="">{f.optional ? 'None' : 'Choose…'}</option>
                {f.options.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            ) : f.kind === 'boolean' ? (
              <input {...common} type="checkbox" checked={!!raw} onChange={(e) => set(f.name, e.target.checked)} />
            ) : f.kind === 'number' ? (
              <input
                {...common}
                type="number"
                inputMode={f.integer ? 'numeric' : 'decimal'}
                min={f.min}
                max={f.max}
                step={f.integer ? 1 : 'any'}
                value={raw === undefined || raw === '' ? '' : String(raw)}
                onChange={(e) => set(f.name, e.target.value === '' ? '' : Number(e.target.value))}
              />
            ) : (
              <input {...common} type="text" value={raw === undefined ? '' : String(raw)} onChange={(e) => set(f.name, e.target.value)} />
            )}
            {err && (
              <div className="dc-err" id={`${id}-err`} role="alert" data-testid={props.errorTestId ?? `${testPrefix}-error-${f.name}`}>
                {err}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
