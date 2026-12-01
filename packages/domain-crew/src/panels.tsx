import type { SurfacePanelProps } from '@directorcraft/surface';
import { OBJECTIVE_ID, selectCrew } from './model';
import { workerRefOf } from './workers';
import { stateWord } from './ui';

export { LIVE_STATUS } from './ui';
export { DocumentsPanel } from './documents';
export { QueuePanel } from './work';
export { ReportPanel } from './report-panel';
export { WorkersPanel } from './workers-panel';

/** Extra inspector content for the current selection: task facts only (no map coordinates or ids). */
export function CrewInspector({ api }: SurfacePanelProps) {
  const crew = selectCrew(api.view.state);
  const sel = api.selection;
  if (!sel.length) return <div data-testid="crew-inspector" className="crew-dim">Select a worker on the map to see its documents and results here.</div>;
  return (
    <div className="crew-list" data-testid="crew-inspector" data-selected-ids={sel.join(',')} style={{ fontSize: 12 }}>
      {sel.map((id) => {
        if (id === OBJECTIVE_ID) {
          return (
            <div key={id} data-testid={`crew-inspect-${id}`}>
              <strong>Report hall</strong>
              <div className="crew-dim">
                {crew.effective.length} assignment{crew.effective.length === 1 ? '' : 's'} in round {crew.round}, {crew.progress.confirmed} done. Right-click it with workers selected to assign documents.
              </div>
            </div>
          );
        }
        const ref = workerRefOf(api.view, id);
        const rows = crew.current.filter((a) => a.workerId === id);
        const eff = rows.filter((a) => a.effective);
        return (
          <div key={id} data-testid={`crew-inspect-${ref}`}>
            <strong>{ref}</strong>
            {eff.length === 0 && <span className="crew-dim"> has no documents in this round</span>}
            {eff.map((a) => (
              <div key={a.id} data-testid="crew-inspect-assignment" data-doc={a.docRef} data-state={a.state}>
                {a.workerRef ?? a.workerId}/{a.docRef} {a.docTitle}: {stateWord(a.state)}
                {a.result && (
                  <div>
                    <code>{a.result.detail}</code> <span className="crew-dim">({a.result.sourceLabel})</span>
                  </div>
                )}
              </div>
            ))}
            {rows.filter((a) => !a.effective).map((a) => (
              <div key={a.id} className="crew-dim">
                {a.workerRef ?? a.workerId}/{a.docRef}: {stateWord(a.state)}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
