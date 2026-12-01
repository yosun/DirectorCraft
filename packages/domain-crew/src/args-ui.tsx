import { useId } from 'react';
import { surfaceArgs, type SurfaceArgsProps } from '@directorcraft/surface';
import { MAX_WORKER_NAME } from './capabilities';
import { DocumentFields } from './documents';
import { selectCrew } from './model';
import { DocumentPicker, selectedWorkers, useDocumentChoice } from './work';
import { ErrorLine } from './ui';

/** Command-card forms for the capabilities whose arguments are lists or ids. They fill the same payload the panels send. */

function AssignArgs(p: SurfaceArgsProps) {
  const state = p.view.state;
  const sel = selectedWorkers(state, p.selection);
  const docs = useDocumentChoice(state, sel.workers, p.value.documents as string[] | undefined, (documents) => p.onChange({ ...p.value, documents }));
  if (!sel.workers.length) return <small>Select workers on the map first, then choose a document for each.</small>;
  return <DocumentPicker state={state} workers={sel.workers} value={docs} onChange={(documents) => p.onChange({ ...p.value, documents })} error={p.errors.documents ?? p.errors['']} />;
}

function Choose(p: { label: string; value: string; options: { value: string; text: string }[]; onChange: (v: string) => void; error?: string; empty: string }) {
  const id = useId();
  if (!p.options.length) return <small>{p.empty}</small>;
  return (
    <div className="dc-field">
      <label htmlFor={id}>{p.label}</label>
      <select id={id} value={p.value} aria-invalid={!!p.error} onChange={(e) => p.onChange(e.target.value)}>
        <option value="">Choose…</option>
        {p.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.text}
          </option>
        ))}
      </select>
      <ErrorLine text={p.error ?? ''} />
    </div>
  );
}

const assignmentOptions = (p: SurfaceArgsProps) => selectCrew(p.view.state).runnable.map((a) => ({ value: a.id, text: `${a.workerRef ?? a.workerId}/${a.docRef} ${a.docTitle}` }));
const documentOptions = (p: SurfaceArgsProps) => selectCrew(p.view.state).documents.map((d) => ({ value: d.id, text: `${d.ref} ${d.title}` }));

function ReassignArgs(p: SurfaceArgsProps) {
  const current = selectCrew(p.view.state).runnable.find((a) => a.id === p.value.assignmentId);
  return (
    <>
      <Choose label="Queued assignment" value={String(p.value.assignmentId ?? '')} options={assignmentOptions(p)} error={p.errors.assignmentId} onChange={(assignmentId) => p.onChange({ ...p.value, assignmentId })} empty="Nothing is queued, so there is nothing to replace." />
      <Choose label="New document" value={String(p.value.documentId ?? '')} options={documentOptions(p).filter((o) => o.value !== current?.documentId)} error={p.errors.documentId} onChange={(documentId) => p.onChange({ ...p.value, documentId })} empty="There are no documents yet." />
    </>
  );
}

function AddDocumentArgs(p: SurfaceArgsProps) {
  return <DocumentFields title={String(p.value.title ?? '')} text={String(p.value.text ?? '')} onTitle={(title) => p.onChange({ ...p.value, title })} onText={(text) => p.onChange({ ...p.value, text })} titleError={p.errors.title} textError={p.errors.text} />;
}

function AddWorkerArgs(p: SurfaceArgsProps) {
  const id = useId();
  return (
    <div className="dc-field">
      <label htmlFor={id}>Worker name (optional)</label>
      <input id={id} type="text" maxLength={MAX_WORKER_NAME * 2} value={String(p.value.name ?? '')} aria-invalid={!!p.errors.name} onChange={(e) => p.onChange({ ...p.value, name: e.target.value })} />
      <ErrorLine text={p.errors.name ?? ''} />
    </div>
  );
}

export const crewArgsUi = [
  surfaceArgs({ capabilityId: 'assign-documents', render: (p) => <AssignArgs {...p} /> }),
  surfaceArgs({ capabilityId: 'cancel-assignment', render: (p) => <Choose label="Queued assignment" value={String(p.value.assignmentId ?? '')} options={assignmentOptions(p)} error={p.errors.assignmentId} onChange={(assignmentId) => p.onChange({ ...p.value, assignmentId })} empty="Nothing is queued, so there is nothing to cancel." /> }),
  surfaceArgs({ capabilityId: 'reassign-assignment', render: (p) => <ReassignArgs {...p} /> }),
  surfaceArgs({ capabilityId: 'remove-document', render: (p) => <Choose label="Document" value={String(p.value.documentId ?? '')} options={documentOptions(p)} error={p.errors.documentId} onChange={(documentId) => p.onChange({ ...p.value, documentId })} empty="There are no documents to remove." /> }),
  surfaceArgs({ capabilityId: 'add-document', render: (p) => <AddDocumentArgs {...p} /> }),
  surfaceArgs({ capabilityId: 'add-worker', render: (p) => <AddWorkerArgs {...p} /> }),
];
