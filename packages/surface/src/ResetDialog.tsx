import { useEffect, useRef, useState } from 'react';
import type { Core } from '@directorcraft/core';

/** The journal as a downloadable JSON document (format tag + domain + events). Read-only: it never touches the store. */
export function journalExport(core: Core, domain: string, raw?: Readonly<Record<string, string | null>>): { filename: string; json: string; commands: number } {
  const events = core.probe.journal();
  // "Commands you issued": what a person ordered. Engine syncs and snapshots, and any other command core marked `origin: 'system'`, are the program's own (F-09).
  const commands = Object.values(core.getState().ledger.commands).filter((r) => r.payload && r.origin !== 'system').length;
  // `raw` is the exact stored text (journal and quarantine), for a journal this build could not fully read (F-2).
  return { filename: `directorcraft-${domain}-journal.json`, json: JSON.stringify({ format: 'directorcraft-journal', domain, events, ...(raw ? { raw } : {}) }, null, 2), commands };
}

function download(filename: string, json: string): void {
  const a = document.createElement('a');
  a.download = filename;
  const canBlob = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
  a.href = canBlob ? URL.createObjectURL(new Blob([json], { type: 'application/json' })) : `data:application/json;charset=utf-8,${encodeURIComponent(json)}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (canBlob) setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/**
 * Confirmation for Reset (R-m): says what is lost, offers the journal export first, and only then lets the user confirm.
 * Cancel has focus, so Enter does not reset by accident.
 */
export function ResetDialog(props: { core: Core; domain: string; label: string; rawStored?: () => Readonly<Record<string, string | null>>; onConfirm: () => void; onCancel: () => void }) {
  const { core, domain } = props;
  const health = core.storageHealth();
  /** F-2: what Reset removes may include text this build cannot show as events, so the export must carry it and must come first. */
  const unreadable = !!health.readOnly || health.quarantined > 0 || (health.skipped ?? 0) > 0;
  const info = journalExport(core, domain);
  const [exported, setExported] = useState(false);
  const mustExport = unreadable && !exported;
  const cannotExportRaw = unreadable && !props.rawStored;
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => cancelRef.current?.focus(), []);
  return (
    <div
      className="dc-panel dc-reset"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="dc-reset-title"
      aria-describedby="dc-reset-body"
      data-testid="reset-dialog"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          props.onCancel();
        }
      }}
    >
      <h3 className="dc-title" id="dc-reset-title">{props.label}?</h3>
      <p id="dc-reset-body">
        This starts a new session. The {info.commands} command{info.commands === 1 ? '' : 's'} you issued in this domain, its saved groups and everything built on them are removed from this browser. This is not an undo.
      </p>
      {unreadable ? (
        <p data-testid="reset-unreadable" role="note">
          Part of the saved journal cannot be shown as events by this page{health.readOnly && health.message ? ` (${health.message})` : ''}. The export includes its exact saved text. {cannotExportRaw ? 'It cannot be exported from here, so Reset is unavailable.' : 'Reset unlocks after you export.'}
        </p>
      ) : (
        <p className="dc-dim">Export the journal first if you may want it back (a JSON file with every recorded event).</p>
      )}
      <div className="dc-reset-actions">
        <button
          className="dc-btn"
          data-testid="reset-export"
          onClick={() => {
            const out = unreadable && props.rawStored ? journalExport(core, domain, props.rawStored()) : info;
            download(out.filename, out.json);
            setExported(true);
          }}
        >
          Export journal first
        </button>
        {exported && <small data-testid="reset-exported">Saved as {info.filename}.</small>}
        <span className="dc-spacer" />
        <button className="dc-btn" ref={cancelRef} data-testid="reset-cancel" onClick={props.onCancel}>Cancel</button>
        <button
          className="dc-btn dc-danger"
          data-testid="reset-confirm"
          disabled={mustExport || cannotExportRaw}
          title={cannotExportRaw ? 'The unreadable part of the journal cannot be exported from here.' : mustExport ? 'Export the journal first: part of it cannot be read and would be lost.' : undefined}
          onClick={props.onConfirm}
        >
          {props.label}
        </button>
      </div>
    </div>
  );
}
