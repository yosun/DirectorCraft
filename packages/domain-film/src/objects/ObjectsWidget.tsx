/**
 * Two ways to reach the "Add a 3D object" form:
 * - `ObjectPopover`: the stage opens it where the floor was double-clicked.
 * - `ObjectsWidget`: the "3D Objects" widget in the top bar, for the keyboard (X8): the same form with x/y fields, plus the list of
 *   objects on the stage (select, remove) with what each one is and whether its file is here.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { StateView } from '@directorcraft/core';
import type { SurfaceDispatch, SurfaceWidgetProps } from '@directorcraft/surface';
import { OBJECT_KIND_LABEL } from '@directorcraft/shared';
import { ObjectAdder } from './ObjectAdder';
import { objectsOf, SHAPE_LABEL } from './model';
import { objectRenderStatus } from './Objects3D';
import './objects.css';

const fmt = (n: number) => String(Math.round(n * 100) / 100);

export function ObjectPopover({ at, screen, box, view, dispatch, onClose }: { at: { x: number; y: number }; screen: { x: number; y: number }; box: { w: number; h: number }; view: StateView; dispatch: SurfaceDispatch; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // After a placement the popover closes a moment later, unless the person double-clicked somewhere else meanwhile.
  const closing = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (closing.current !== null) window.clearTimeout(closing.current);
      closing.current = null;
    },
    [at.x, at.y],
  );
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[role="tab"]')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.obj-approval')) return; // the approval dialog closes first
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  const w = Math.min(380, box.w - 16);
  const left = Math.max(8, Math.min(screen.x + 12, box.w - w - 8));
  const top = Math.max(8, Math.min(screen.y - 40, box.h - 120));
  return (
    <div
      ref={ref}
      className="obj-popover"
      role="dialog"
      aria-label="Add a 3D object"
      data-testid="object-popover"
      style={{ left, top, width: w, maxHeight: Math.max(160, box.h - top - 8) }}
      // Clicks inside must not select, box-select or move the camera.
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="obj-popover-head">
        <strong>Add a 3D object</strong>
        <button type="button" className="dc-btn" aria-label="Close" title="Close (Esc)" onClick={onClose}>
          ✕
        </button>
      </div>
      <ObjectAdder view={view} dispatch={dispatch} at={at} onPlaced={() => {
          if (closing.current !== null) window.clearTimeout(closing.current);
          closing.current = window.setTimeout(onClose, 700);
        }} />
    </div>
  );
}

export function ObjectsWidget({ api }: SurfaceWidgetProps) {
  const objects = objectsOf(api.view);
  const status = useSyncExternalStore(objectRenderStatus.subscribe, objectRenderStatus.get);
  return (
    <div className="obj-widget" data-testid="objects-widget">
      <section aria-label="On the stage">
        <h4 className="obj-h">On the stage</h4>
        {!objects.length ? (
          <p className="obj-dim">No 3D objects yet. Double-click the floor, or use the form below.</p>
        ) : (
          <ul className="obj-list" aria-label="3D objects on the stage">
            {objects.map((o) => {
              const st = status[o.id];
              const what = o.asset.kind === 'primitive' ? `Shape: ${SHAPE_LABEL[o.asset.shape]}` : OBJECT_KIND_LABEL[o.asset.kind];
              return (
                <li key={o.id} className="obj-item" data-testid="object-row" data-selected={api.selection.includes(o.id)}>
                  <span className="obj-item-main">
                    <strong>{o.name}</strong>
                    <small className="obj-dim">
                      {what} at ({fmt(o.x)}, {fmt(o.y)}), {fmt(o.size)} m{o.rotation ? `, turned ${fmt(o.rotation)}°` : ''}
                      {o.lift ? `, ${fmt(o.lift)} m up` : ''}
                      {o.flip ? ', upside down' : ''}
                    </small>
                    {st && (st.state === 'missing' || st.state === 'failed') && <small className="film-error">{st.reason}</small>}
                    {st?.state === 'ready' && st.renderer && <small className="obj-dim">Drawn with: {st.renderer}{st.note ? `. ${st.note}` : ''}</small>}
                  </span>
                  <span className="obj-actions">
                    <button type="button" className="dc-btn" aria-label={`Select ${o.name}`} onClick={() => api.select([o.id])}>
                      Select
                    </button>
                    <button type="button" className="dc-btn" aria-label={`Remove ${o.name}`} onClick={() => api.dispatch({ capability: 'remove-object', entityIds: [o.id], args: {} }, 'widget')}>
                      Remove
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        <p className="obj-dim">Select an object to move it (right-click the floor), size or turn it, or remove it from the Commands box. Undo works for all of these.</p>
      </section>
      <section aria-label="Add a 3D object">
        <h4 className="obj-h">Add a 3D object</h4>
        <ObjectAdder view={api.view} dispatch={api.dispatch as SurfaceDispatch} at={null} />
      </section>
    </div>
  );
}
