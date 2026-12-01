import { useId, useState } from 'react';
import type { SurfacePanelProps } from '@directorcraft/surface';
import { MAX_WORKER_NAME } from './capabilities';
import { crewOf, selectCrew } from './model';
import { workerRefOf } from './workers';
import { Boxed, ErrorLine, useRun } from './ui';

/** Add and remove workers by name, with a confirm before removing. The Build palette and the Commands box do the same through the same commands. */
export function WorkersPanel({ api }: SurfacePanelProps) {
  const state = api.view.state;
  const crew = selectCrew(state);
  const { error, run, setError } = useRun(api);
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const uid = useId();
  const workers = api.view.entities({ archetype: 'worker', domain: 'crew' });
  const ref = (id: string) => workerRefOf({ state }, id);

  const add = () => {
    const n = crewOf(state).workerSeq + 1; // the number this command will issue
    const r = run({ capability: 'add-worker', entityIds: [], args: name.trim() ? { name } : {} });
    if (!r.ok) return;
    setNote(`Added W${n} ${name.trim() || `Worker ${n}`}. Select it on the map to assign a document.`);
    setName('');
  };
  const remove = (id: string) => {
    const label = `${ref(id)} ${state.entities[id]?.label ?? ''}`.trim();
    const r = run({ capability: 'remove-worker', entityIds: [id] });
    setConfirm(null);
    setNote(r.ok ? `Removed ${label}. Undo brings it back.` : '');
  };

  return (
    <Boxed id="workers" title="Workers" aside={<span className="crew-aside">{workers.length}</span>}>
      <form
        className="crew-actions"
        aria-label="Add worker"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <label htmlFor={`${uid}-n`}>Worker name (optional)</label>
        <input id={`${uid}-n`} type="text" value={name} maxLength={MAX_WORKER_NAME * 2} onChange={(e) => (setName(e.target.value), setError(''))} />
        <button type="submit" className="dc-btn crew-btn">
          Add worker
        </button>
      </form>
      {note && (
        <small role="status" className="crew-ok">
          {note}
        </small>
      )}
      <ul className="crew-list crew-scroll" style={{ maxHeight: 130 }} aria-label="Workers">
        {workers.map((w) => {
          const mine = crew.effective.filter((a) => a.workerId === w.id).length;
          return (
            <li key={w.id} className="crew-row" data-testid={`crew-worker-${ref(w.id)}`}>
              <div className="crew-row-main">
                <button className="dc-btn crew-btn" aria-pressed={api.selection.includes(w.id)} aria-label={`Select ${ref(w.id)} ${w.label ?? ''}`} onClick={() => api.select([w.id])}>
                  {ref(w.id)}
                </button>
                <span>{w.label}</span>
                <small>{mine ? `${mine} in this round` : 'free'}</small>
                {confirm !== w.id && (
                  <button className="dc-btn crew-btn" aria-label={`Remove ${ref(w.id)} ${w.label ?? ''}`} onClick={() => (setConfirm(w.id), setNote(''))}>
                    Remove
                  </button>
                )}
              </div>
              {confirm === w.id && (
                <div className="crew-confirm" role="group" aria-label={`Confirm removing ${ref(w.id)}`}>
                  <span>
                    Remove {ref(w.id)} {w.label}? Undo brings it back.
                  </span>
                  <button className="dc-btn crew-btn" onClick={() => remove(w.id)}>
                    Yes, remove {ref(w.id)}
                  </button>
                  <button className="dc-btn crew-btn" onClick={() => setConfirm(null)}>
                    Keep it
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <ErrorLine text={error} />
    </Boxed>
  );
}
