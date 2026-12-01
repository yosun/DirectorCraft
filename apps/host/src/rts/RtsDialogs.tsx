import { saveText, type SaveFile } from '@directorcraft/domain-rts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { downloadText } from '../persist';
import { Drawer } from './Drawer';
import type { SlotMeta } from './hostDb';
import type { RtsSession } from './registry';
import { buildSave, deleteSlot, listSlots, loadSlot, readSaveFile, saveFileName, saveSlot } from './saves';
import { hostDbOf } from './session';

/** What a loaded game is, as the confirmation and the drawer pass it around. */
export interface PendingLoad {
  readonly save: SaveFile;
  readonly warning?: string | undefined;
  /** Where it came from, in words: a file name or a slot name. */
  readonly from: string;
}

const gameTime = (tick: number, ticksPerSecond: number): string => {
  const s = Math.floor(tick / ticksPerSecond);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const kb = (n: number): string => (n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} kB`);

/** Save a game to a file or to a named copy in this browser, and load one back (G-RTS-64). Loading asks first (see `LoadConfirm`). */
export function FilesDrawer({ session, label, onClose, onPick, now = () => Date.now() }: { session: RtsSession; label: string; onClose: () => void; onPick: (p: PendingLoad) => void; now?: () => number }) {
  const db = hostDbOf();
  const [slots, setSlots] = useState<SlotMeta[] | null>(null);
  const [name, setName] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [overwrite, setOverwrite] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const hasGame = session.handle.runtime.hasGame();
  const tps = session.handle.runtime.ruleset.ticksPerSecond;

  const refresh = useCallback(async () => {
    const r = await listSlots(db, session.id);
    if (r.ok) setSlots(r.slots);
    else {
      setSlots([]);
      setNote({ ok: false, text: r.error });
    }
  }, [db, session.id]);
  useEffect(() => void refresh(), [refresh]);

  const save = async (replace: boolean): Promise<void> => {
    const r = await saveSlot(db, session, name, { replace, now: now() });
    if (r.ok) {
      setNote({ ok: true, text: `Saved "${r.name}" in this browser.` });
      setOverwrite(false);
      setName('');
      return void refresh();
    }
    setOverwrite(!!r.exists);
    setNote({ ok: false, text: r.error });
  };

  return (
    <Drawer title={`${label}: saved games`} onClose={onClose} testId="files-drawer">
      <section aria-labelledby="files-save">
        <h3 id="files-save">Save this game</h3>
        {!hasGame && <p className="host-note">There is no game to save yet. Start a skirmish first.</p>}
        <p>
          <button type="button" data-testid="files-download" disabled={!hasGame} onClick={() => downloadText(saveFileName(session.id), saveText(buildSave(session)))}>
            Download as a file
          </button>
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save(false);
          }}
        >
          <label>
            Name{' '}
            <input data-testid="files-name" value={name} maxLength={80} onChange={(e) => (setName(e.target.value), setOverwrite(false))} placeholder="for example Before the attack" />
          </label>{' '}
          <button type="submit" data-testid="files-save" disabled={!hasGame || overwrite}>
            Save in this browser
          </button>
          {overwrite && (
            <button type="button" data-testid="files-replace" onClick={() => void save(true)}>
              Replace the saved game with this name
            </button>
          )}
        </form>
        {note && (
          <p role={note.ok ? 'status' : 'alert'} data-testid="files-note" className={note.ok ? 'host-ok' : 'host-bad'}>
            {note.text}
          </p>
        )}
      </section>
      <section aria-labelledby="files-list">
        <h3 id="files-list">Saved in this browser</h3>
        {slots === null ? (
          <p className="host-note">Looking for saved games…</p>
        ) : slots.length === 0 ? (
          <p className="host-note" data-testid="files-empty">Nothing saved here yet. Type a name above and press Save in this browser.</p>
        ) : (
          <ul className="host-slots" data-testid="files-list">
            {slots.map((m) => (
              <li key={m.k}>
                <span className="host-slot-name">{m.name}</span>
                <small>
                  {new Date(m.savedAt).toLocaleString()} · game time {gameTime(m.tick, tps)} · {kb(m.bytes)}
                </small>
                <span className="host-slot-actions">
                  <button
                    type="button"
                    aria-label={`Load ${m.name}`}
                    onClick={async () => {
                      const r = await loadSlot(db, session, m.name);
                      if (r.ok) onPick({ save: r.save, warning: r.warning, from: `"${m.name}"` });
                      else setNote({ ok: false, text: r.error });
                    }}
                  >
                    Load
                  </button>
                  <button
                    type="button"
                    aria-label={`Download ${m.name}`}
                    onClick={async () => {
                      const r = await loadSlot(db, session, m.name);
                      if (!r.ok) return setNote({ ok: false, text: r.error });
                      downloadText(saveFileName(session.id, m.name), saveText(r.save));
                    }}
                  >
                    Download
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${m.name}`}
                    onClick={async () => {
                      const r = await deleteSlot(db, session.id, m.name);
                      if (!r.ok) setNote({ ok: false, text: r.error });
                      void refresh();
                    }}
                  >
                    Delete
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="files-import">
        <h3 id="files-import">Load a game from a file</h3>
        <p className="host-note">Pick a file you downloaded from this game. It is checked before anything is replaced.</p>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          aria-label="Saved game file"
          data-testid="files-input"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            const r = await readSaveFile(f, session);
            if (r.ok) onPick({ save: r.save, warning: r.warning, from: `the file ${f.name}` });
            else setNote({ ok: false, text: r.error });
          }}
        />
      </section>
    </Drawer>
  );
}

/** Loading a game replaces the one in the journal. This says so, offers the current game as a download first, and shows a refusal in words. */
export function LoadConfirm({ session, label, pending, onCancel, onConfirm }: { session: RtsSession; label: string; pending: PendingLoad; onCancel: () => void; onConfirm: () => Promise<string | undefined> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => cancelRef.current?.focus(), []);
  const hasGame = session.handle.runtime.hasGame();
  return (
    <div
      className="host-confirm"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="load-title"
      aria-describedby="load-body"
      data-testid="load-confirm"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <h3 id="load-title">Load {pending.from}?</h3>
      <p id="load-body">
        {hasGame ? `This replaces the game you are playing in ${label}. It cannot be undone.` : `This starts ${label} from the saved game.`}
      </p>
      {pending.warning && <p role="note" data-testid="load-warning">{pending.warning}</p>}
      {error && <p role="alert" className="host-bad" data-testid="load-error">{error}</p>}
      <div className="host-confirm-actions">
        {hasGame && (
          <button type="button" data-testid="load-export" onClick={() => downloadText(saveFileName(session.id, 'before-load'), saveText(buildSave(session)))}>
            Download the current game first
          </button>
        )}
        <span className="host-spacer" />
        <button type="button" ref={cancelRef} data-testid="load-cancel" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          data-testid="load-confirm-go"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const e = await onConfirm();
            setBusy(false);
            if (e) setError(e);
          }}
        >
          {hasGame ? 'Replace the game' : 'Load'}
        </button>
      </div>
    </div>
  );
}
