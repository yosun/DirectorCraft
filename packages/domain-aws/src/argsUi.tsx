import { surfaceArgs, type SurfaceArgsProps } from '@directorcraft/surface';
import type { ResourceRegistration } from '@directorcraft/core';
import { deleteConfirmText } from './capabilities';
import { EditFields } from './editors';
import { asgOfInstance, desiredOf } from './world/plan';
import { removalProblem } from './world/route';

/**
 * Argument UIs for the commands that must not run on a bare click: each one says what will happen first, so the
 * form's Run button is the confirmation (X5, R-s). The surface validates the values and builds the payload.
 * Set desired capacity has none on purpose: its card runs at once with the default and Options sets another size; the
 * form shows its "Cannot be undone" sentence, which says that lowering the desired capacity terminates instances.
 */
const Warn = ({ children }: { children: string }) => (
  <p role="note" style={{ margin: '4px 0', fontWeight: 700, color: 'var(--dc-warn)' }}>
    {children}
  </p>
);

function TerminateInstanceUi({ view, selection }: SurfaceArgsProps) {
  const instance = view.entity(selection[0] ?? '');
  const asgId = instance ? asgOfInstance(view, instance.id) : undefined;
  const problem = asgId ? removalProblem(view, asgId) : null;
  if (problem) {
    return (
      <div data-testid="aws-terminate-form">
        <Warn>{`${instance?.label ?? 'This instance'} cannot be terminated: ${problem}.`}</Warn>
      </div>
    );
  }
  const now = asgId ? desiredOf(view, asgId) : 0;
  return (
    <div data-testid="aws-terminate-form">
      <Warn>{`Terminate ${instance?.label ?? 'this instance'}? It leaves its Auto Scaling group ${asgId ? (view.entity(asgId)?.label ?? asgId) : ''} and the instance is gone, so the desired capacity goes from ${now} to ${Math.max(0, now - 1)}. This cannot be undone, so it becomes a change set that you preview and approve.`}</Warn>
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
      <Warn>{e ? `${deleteConfirmText(e)} It becomes a change set that you preview and approve.` : 'Select a resource first.'}</Warn>
    </div>
  );
}

export const argsResources: readonly ResourceRegistration[] = [
  surfaceArgs({ capabilityId: 'terminate-instance', render: (p) => <TerminateInstanceUi {...p} /> }),
  surfaceArgs({ capabilityId: 'edit-bucket', render: (p) => <EditUi {...p} /> }),
  surfaceArgs({ capabilityId: 'edit-rds', render: (p) => <EditUi {...p} /> }),
  surfaceArgs({ capabilityId: 'delete-resource', render: (p) => <DeleteUi {...p} /> }),
];

