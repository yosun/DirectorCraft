import { useId, useState } from 'react';
import type { SurfacePanelProps } from '@directorcraft/surface';
import { MAX_DOCUMENT_BYTES, MAX_TITLE_CHARS, byteLength, readImportFile } from './fixtures';
import { reasons } from './reasons';
import { crewOf, readDocument, selectCrew } from './model';
import { Boxed, ErrorLine, bytesText, useRun } from './ui';

/** Title and text inputs with a live byte counter. Controlled, so the panel form and the command-card form share it. */
export function DocumentFields(p: { title: string; text: string; onTitle: (v: string) => void; onText: (v: string) => void; titleError?: string; textError?: string }) {
  const uid = useId();
  const bytes = byteLength(p.text);
  const over = bytes > MAX_DOCUMENT_BYTES;
  return (
    <>
      <div className="crew-field">
        <label htmlFor={`${uid}-t`}>Title</label>
        <input id={`${uid}-t`} type="text" value={p.title} maxLength={MAX_TITLE_CHARS * 2} aria-invalid={!!p.titleError} onChange={(e) => p.onTitle(e.target.value)} />
        <ErrorLine text={p.titleError ?? ''} />
      </div>
      <div className="crew-field">
        <label htmlFor={`${uid}-x`}>Document text</label>
        <textarea id={`${uid}-x`} rows={5} value={p.text} aria-invalid={!!p.textError || over} aria-describedby={`${uid}-n`} onChange={(e) => p.onText(e.target.value)} />
        <small id={`${uid}-n`} data-testid="crew-doc-bytes" className={over ? 'crew-error' : undefined} aria-live="polite">
          {bytesText(bytes)} of {MAX_DOCUMENT_BYTES.toLocaleString('en-US')}
          {over ? '. Too long: shorten the text.' : ''}
        </small>
        <ErrorLine text={p.textError ?? ''} />
      </div>
    </>
  );
}

export function DocumentsPanel({ api }: SurfacePanelProps) {
  const crew = selectCrew(api.view.state);
  const { error, run, setError } = useRun(api);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [note, setNote] = useState('');
  const doc = open ? readDocument(api.view.state, open) : undefined;
  const importId = useId();

  const save = () => {
    const next = `U${crewOf(api.view.state).docSeq + 1}`; // the short name this command will issue
    const r = run({ capability: 'add-document', entityIds: [], args: { title, text } });
    if (!r.ok) return;
    setTitle('');
    setText('');
    setAdding(false);
    setNote(`Added ${next}. It is ready to assign.`);
  };
  const importFile = async (f: File | undefined) => {
    if (!f) return;
    const got = await readImportFile(f);
    if (!got.ok) {
      setError(got.reason);
      return;
    }
    setText(got.text);
    if (!title.trim()) setTitle(f.name.replace(/\.[^.]+$/, '').slice(0, MAX_TITLE_CHARS));
    setError('');
  };
  const remove = () => {
    if (!doc) return;
    const r = run({ capability: 'remove-document', entityIds: [], args: { documentId: doc.id } });
    setConfirm(false);
    if (r.ok) {
      setNote(`Removed ${doc.ref}. Undo brings it back.`);
      setOpen(null);
    }
  };

  return (
    <Boxed id="documents" title="Documents" aside={<span className="crew-aside">{crew.documents.length}</span>}>
      <div className="crew-actions">
        {!crew.fixturesSupplied && (
          <button className="dc-btn crew-btn" data-testid="crew-supply" onClick={() => run({ capability: 'supply-documents', entityIds: [] })}>
            Supply fixture documents
          </button>
        )}
        <button className="dc-btn crew-btn" aria-expanded={adding} onClick={() => (setAdding(!adding), setNote(''))}>
          Add document
        </button>
      </div>
      {note && (
        <small role="status" className="crew-ok">
          {note}
        </small>
      )}
      {adding && (
        <form
          className="crew-form"
          aria-label="Add document"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <DocumentFields title={title} text={text} onTitle={setTitle} onText={setText} />
          <div className="crew-field">
            <label htmlFor={importId}>Or import a text file</label>
            <input id={importId} type="file" accept=".txt,.md,text/plain,text/markdown" onChange={(e) => void importFile(e.target.files?.[0])} />
          </div>
          <div className="crew-actions">
            <button type="submit" className="dc-btn dc-primary crew-btn">
              Save document
            </button>
            <button type="button" className="dc-btn crew-btn" onClick={() => (setAdding(false), setError(''))}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {crew.documents.length === 0 && !adding && <span className="crew-dim">No documents yet. Add your own with "Add document", or press "Supply fixture documents" to load four samples. Workers need a document before you can assign work.</span>}
      <ul className="crew-list crew-scroll" style={{ maxHeight: 150 }} data-testid="crew-documents" data-supplied={crew.documentsSupplied}>
        {crew.documents.map((d) => (
          <li key={d.id}>
            <button className="dc-btn crew-btn crew-doc-chip" aria-expanded={open === d.id} title={`Read ${d.title}`} data-testid={`crew-doc-${d.ref}`} onClick={() => (setOpen(open === d.id ? null : d.id), setConfirm(false), setNote(''))}>
              <strong>{d.ref}</strong>
              <span>{d.title}</span>
            </button>
          </li>
        ))}
      </ul>
      {doc && (
        <section className="crew-form" aria-label={`Document ${doc.ref}`} data-testid="crew-doc-viewer">
          <div className="crew-row-main">
            <strong>
              {doc.ref} {doc.title}
            </strong>
            <small>
              {bytesText(doc.bytes)}
              {doc.usedBy.length ? `, used by ${doc.usedBy.join(', ')}` : ', not assigned'}
            </small>
          </div>
          <pre className="crew-doctext" tabIndex={0} aria-label={`Text of ${doc.ref}`}>
            {doc.text}
          </pre>
          {confirm ? (
            <div className="crew-confirm" role="group" aria-label={`Confirm removing ${doc.ref}`}>
              <span>Remove {doc.ref}? Undo brings it back.</span>
              <button className="dc-btn crew-btn" onClick={remove}>
                Yes, remove {doc.ref}
              </button>
              <button className="dc-btn crew-btn" onClick={() => setConfirm(false)}>
                Keep it
              </button>
            </div>
          ) : (
            <div className="crew-actions">
              <button className="dc-btn crew-btn" onClick={() => setConfirm(true)}>
                Remove document
              </button>
              <button className="dc-btn crew-btn" onClick={() => setOpen(null)}>
                Close
              </button>
            </div>
          )}
        </section>
      )}
      <ErrorLine text={error} />
    </Boxed>
  );
}
