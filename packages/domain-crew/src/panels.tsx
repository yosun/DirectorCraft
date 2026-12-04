import type { ComponentType } from 'react';
import type { SurfacePanelProps } from '@directorcraft/surface';
import { LiveInspector } from './live/LiveInspector';
import { OBJECTIVE_ID, isLiveMode, selectCrew } from './model';
import { workerRefOf } from './workers';
import { stateWord } from './ui';

export { LIVE_STATUS } from './ui';
import { DocumentsPanel as Documents } from './documents';
import { QueuePanel as Queue } from './work';
import { ReportPanel as Report } from './report-panel';
import { WorkersPanel as Workers } from './workers-panel';

/** The Local simulator's panels step aside in Live mode: workers, documents and the report belong to the simulator. */
const localOnly = (C: ComponentType<SurfacePanelProps>): ComponentType<SurfacePanelProps> =>
  function LocalOnly(p) {
    return isLiveMode(p.api.view.state) ? null : <C {...p} />;
  };
export const DocumentsPanel = localOnly(Documents);
export const QueuePanel = localOnly(Queue);
export const ReportPanel = localOnly(Report);
export const WorkersPanel = localOnly(Workers);

/** Extra inspector content for the current selection: task facts only (no map coordinates or ids). */
export function CrewInspector({ api }: SurfacePanelProps) {
  if (isLiveMode(api.view.state)) return <LiveInspector api={api} />;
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
