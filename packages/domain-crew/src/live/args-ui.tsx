import { useEffect, useId } from 'react';
import { surfaceArgs, type SurfaceArgsProps } from '@directorcraft/surface';
import { MAX_MESSAGE } from './protocol';
import { liveOf } from '../model';
import { approvalOf } from './store';
import { ARCH, UNFILED } from './sync';
import { ErrorLine } from '../ui';
import { useLiveStore } from './store';

/** Command-card forms of the Live commands whose arguments are choices (folder, agent, the approval being answered). */

const folders = (p: SurfaceArgsProps) =>
  p.view
    .entities({ archetype: ARCH.folder, domain: 'crew' })
    .map((f) => ({ value: String(f.props.remoteId), text: String(f.props.name) }))
    .sort((a, b) => a.text.localeCompare(b.text));

function Select(p: { label: string; value: string; options: { value: string; text: string }[]; onChange: (v: string) => void; blank: string; error?: string | undefined }) {
  const id = useId();
  return (
    <div className="dc-field">
      <label htmlFor={id}>{p.label}</label>
      <select id={id} value={p.value} aria-invalid={!!p.error} onChange={(e) => p.onChange(e.target.value)}>
        <option value="">{p.blank}</option>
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

function NewSessionArgs(p: SurfaceArgsProps) {
  const agents = liveOf(p.view.state)?.agents ?? [];
  const set = (k: string, v: string) => p.onChange({ ...p.value, [k]: v });
  const titleId = useId();
  const promptId = useId();
  return (
    <>
      <div className="dc-field">
        <label htmlFor={titleId}>Title (optional)</label>
        <input id={titleId} type="text" value={String(p.value.title ?? '')} aria-invalid={!!p.errors.title} onChange={(e) => set('title', e.target.value)} />
        <ErrorLine text={p.errors.title ?? ''} />
      </div>
      <Select label="Folder" value={String(p.value.folderId ?? '')} options={folders(p)} blank="No folder" onChange={(v) => set('folderId', v)} error={p.errors.folderId} />
      <Select label="Agent" value={String(p.value.agent ?? '')} options={agents.map((a) => ({ value: a.name, text: a.description ? `${a.name}: ${a.description}` : a.name }))} blank="Default agent" onChange={(v) => set('agent', v)} error={p.errors.agent} />
      <div className="dc-field">
        <label htmlFor={promptId}>First message (optional)</label>
        <textarea id={promptId} rows={3} maxLength={MAX_MESSAGE} value={String(p.value.prompt ?? '')} aria-invalid={!!p.errors.prompt} onChange={(e) => set('prompt', e.target.value)} />
        <ErrorLine text={p.errors.prompt ?? ''} />
      </div>
    </>
  );
}

function MoveArgs(p: SurfaceArgsProps) {
  const folderId = String(p.value.folderId ?? '');
  return (
    <>
      <Select label="Move to folder" value={folderId} options={[{ value: UNFILED, text: 'No folder' }, ...folders(p)]} blank="Choose…" onChange={(v) => p.onChange({ ...p.value, folderId: v })} error={p.errors.folderId ?? p.errors['']} />
      {!folderId && <small className="crew-dim">Choose a folder, or right-click a folder zone on the map to move the selected sessions there.</small>}
    </>
  );
}

/** Shows what the session is asking before it is answered, and fixes the approval id into the command. */
function ApprovalArgs(p: SurfaceArgsProps) {
  useLiveStore();
  const e = p.selection.length === 1 ? p.view.entity(p.selection[0]!) : undefined;
  const ap = e ? approvalOf(String(e.props.remoteId)) : undefined;
  useEffect(() => {
    if (ap && p.value.approvalId !== ap.id) p.onChange({ ...p.value, approvalId: ap.id });
  });
  if (!e || e.archetype !== ARCH.session) return <small>Select one session that is waiting for an approval.</small>;
  if (!ap) return <small>This session has no approval waiting. Open its terminal to see what it is doing.</small>;
  return (
    <div data-testid="approval-args">
      <strong>{ap.tool}</strong>
      <div className="crew-approval-summary">{ap.summary}</div>
      <ErrorLine text={p.errors.approvalId ?? ''} />
    </div>
  );
}

export const liveArgsUi = [
  surfaceArgs({ capabilityId: 'create-session', render: (p) => <NewSessionArgs {...p} /> }),
  surfaceArgs({ capabilityId: 'move-session', render: (p) => <MoveArgs {...p} /> }),
  surfaceArgs({ capabilityId: 'approve-tool', render: (p) => <ApprovalArgs {...p} /> }),
  surfaceArgs({ capabilityId: 'deny-tool', render: (p) => <ApprovalArgs {...p} /> }),
];
