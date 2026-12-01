import { surfaceArgs, type SurfaceArgsProps } from '@directorcraft/surface';
import type { ResourceRegistration } from '@directorcraft/core';
import { deleteConfirmText } from './capabilities';
import { EditFields } from './editors';
import { selectFleet } from './state';

/**
 * Argument UIs for the commands that must not run on a bare click: each one says what will happen first, so the
 * form's Run button is the confirmation (X5, R-s). The surface validates the values and builds the payload.
 */
const Warn = ({ children }: { children: string }) => (
  <p role="note" style={{ margin: '4px 0', fontWeight: 700, color: 'var(--dc-warn)' }}>
    {children}
  </p>
);

function ScaleInUi({ view, value, onChange, errors }: SurfaceArgsProps) {
  const f = selectFleet(view);
  const size = typeof value['size'] === 'number' ? (value['size'] as number) : undefined;
  const to = size ?? f.observedDesired - 1;
  const removed = f.observedDesired - to;
  return (
    <div data-testid="aws-scale-in-form">
      <div className="dc-field">
        <label htmlFor="aws-scale-in-size">
          Scale in to <small className="dc-opt">(1 to {Math.max(1, f.observedDesired - 1)} units; empty removes one unit)</small>
        </label>
        <input
          id="aws-scale-in-size"
          type="number"
          min={1}
          max={Math.max(1, f.observedDesired - 1)}
          step={1}
          value={size ?? ''}
          aria-invalid={errors['size'] ? true : undefined}
          onChange={(e) => onChange({ ...value, size: e.target.value === '' ? undefined : Number(e.target.value) })}
        />
        {errors['size'] && (
          <div className="dc-err" role="alert">
            {errors['size']}
          </div>
        )}
      </div>
      <Warn>{errors['size'] ? 'Fix the size above first: it must be at least 1 and below the current fleet size.' : removed > 0 ? `This removes ${removed} unit${removed === 1 ? '' : 's'}: the fleet goes from ${f.observedDesired} to ${to}. The units are terminated and cannot be brought back.` : 'Choose a size below the current fleet size.'}</Warn>
    </div>
  );
}

function TerminateUi({ view, selection }: SurfaceArgsProps) {
  const f = selectFleet(view);
  const unit = view.entity(selection[0] ?? '');
  if (f.observedDesired <= 1 || f.inService.length <= 1) {
    return (
      <div data-testid="aws-terminate-form">
        <Warn>The fleet cannot go below 1 unit, and this is the last one, so it cannot be terminated.</Warn>
      </div>
    );
  }
  return (
    <div data-testid="aws-terminate-form">
      <Warn>{`Terminate ${unit?.label ?? 'this unit'}? It is removed from the fleet and its instance is gone, so the fleet goes from ${f.observedDesired} to ${Math.max(1, f.observedDesired - 1)} units. This cannot be undone.`}</Warn>
    </div>
  );
}

function EditUi({ view, selection, value, onChange, errors }: SurfaceArgsProps) {
  const e = view.entity(selection[0] ?? '');
  if (!e) return <p>Select a bucket or database first.</p>;
  return (
    <div data-testid="aws-edit-form">
      <EditFields entity={e} value={value} onChange={onChange} errors={errors} testPrefix="aws-edit" />
      <Warn>This change is applied for good and cannot be undone. Names never change.</Warn>
    </div>
  );
}

function DeleteUi({ view, selection }: SurfaceArgsProps) {
  const e = view.entity(selection[0] ?? '');
  return (
    <div data-testid="aws-delete-form">
      <Warn>{e ? deleteConfirmText(e) : 'Select a bucket or database first.'}</Warn>
    </div>
  );
}

export const argsResources: readonly ResourceRegistration[] = [
  surfaceArgs({ capabilityId: 'scale-in', render: (p) => <ScaleInUi {...p} /> }),
  surfaceArgs({ capabilityId: 'terminate', render: (p) => <TerminateUi {...p} /> }),
  surfaceArgs({ capabilityId: 'edit-bucket', render: (p) => <EditUi {...p} /> }),
  surfaceArgs({ capabilityId: 'edit-rds', render: (p) => <EditUi {...p} /> }),
  surfaceArgs({ capabilityId: 'delete-resource', render: (p) => <DeleteUi {...p} /> }),
];

