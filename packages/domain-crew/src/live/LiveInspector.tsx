import { useState } from 'react';
import type { SurfaceApi } from '@directorcraft/surface';
import { ErrorLine, explain } from '../ui';
import { ApprovalStrip } from './TerminalPanel';
import { getSnapshot, useLiveStore } from './store';
import { ARCH, STATUS_WORD, entityId } from './sync';

/** What the Crew details panel shows in Live mode: the selected sessions, folders and subagents, in plain words. */
export function LiveInspector({ api }: { api: SurfaceApi }) {
  useLiveStore();
  const sel = api.selection;
  if (!sel.length) return <div data-testid="crew-inspector" className="crew-dim">Select a session on the map to see its details here. Click it again or press Enter to read its terminal.</div>;
  return (
    <div className="crew-list" data-testid="crew-inspector" data-selected-ids={sel.join(',')} style={{ fontSize: 12 }}>
      {sel.map((id) => {
        const e = api.view.entity(id);
        if (!e) return null;
        if (e.archetype === ARCH.session) return <SessionDetails key={id} api={api} id={id} />;
        if (e.archetype === ARCH.folder) {
          const n = api.view.entities({ archetype: ARCH.session, domain: 'crew' }).filter((s) => s.props.folderId === e.props.remoteId).length;
          return (
            <div key={id} data-testid={`crew-inspect-${id}`}>
              <strong>Folder {String(e.props.name)}</strong>
              <div className="crew-dim">{n} session{n === 1 ? '' : 's'}. Select sessions, then right-click this folder on the map to move them here.</div>
            </div>
          );
        }
        return (
          <div key={id} data-testid={`crew-inspect-${id}`}>
            <strong>Subagent {String(e.props.label)}</strong>
            <div className="crew-dim">
              {String(e.props.status)}
              {e.props.agent ? `, agent ${String(e.props.agent)}` : ''}. Its terminal is read-only.
            </div>
          </div>
        );
      })}
    </div>
  );
}

function SessionDetails({ api, id }: { api: SurfaceApi; id: string }) {
  const e = api.view.entity(id)!;
  const [error, setError] = useState('');
  const remote = String(e.props.remoteId);
  const status = String(e.props.status);
  const folder = typeof e.props.folderId === 'string' ? api.view.entity(entityId.folder(e.props.folderId)) : undefined;
  const preview = getSnapshot()?.sessions.find((s) => s.id === remote)?.preview ?? null;
  const subs = api.view.entities({ archetype: ARCH.subagent, domain: 'crew' }).filter((a) => a.props.parentSessionId === remote);
  const stop = () => {
    const r = api.dispatch({ capability: 'stop-session', entityIds: [id], args: {} });
    setError(r.ok ? '' : explain(r));
  };
  return (
    <div data-testid={`crew-inspect-${id}`} data-status={status}>
      <strong>{String(e.props.title || 'Untitled session')}</strong>
      <dl className="crew-facts">
        <dt>Folder</dt>
        <dd data-testid="inspect-folder">{folder ? String(folder.props.name) : 'No folder'}</dd>
        <dt>Agent</dt>
        <dd>{e.props.agent ? String(e.props.agent) : 'default'}</dd>
        <dt>Model</dt>
        <dd>{e.props.model ? String(e.props.model) : 'not reported'}</dd>
        <dt>Status</dt>
        <dd data-testid="inspect-status">{STATUS_WORD[status] ?? status}</dd>
        <dt>Doing</dt>
        <dd>{e.props.activity ? String(e.props.activity) : 'Nothing right now'}</dd>
        <dt>Last said</dt>
        <dd className="crew-preview">{preview ?? 'Nothing yet'}</dd>
      </dl>
      <ApprovalStrip api={api} entity={id} remote={remote} />
      <div className="crew-row">
        <button type="button" className="dc-btn" onClick={stop} disabled={status !== 'running' && status !== 'waiting-approval'} title={status === 'running' || status === 'waiting-approval' ? 'Cannot be undone. Stops the running turn.' : `This session is ${STATUS_WORD[status] ?? status}, so there is no turn to stop.`}>
          Stop turn
        </button>
      </div>
      <ErrorLine text={error} />
      <div>
        Subagents ({subs.length})
        {subs.length === 0 && <span className="crew-dim"> none right now</span>}
        <ul className="crew-sublist">
          {subs.map((a) => (
            <li key={a.id}>
              <button type="button" className="dc-btn" onClick={() => api.select([a.id])} title="Select it and read its terminal">
                {String(a.props.label)} ({String(a.props.status)})
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
