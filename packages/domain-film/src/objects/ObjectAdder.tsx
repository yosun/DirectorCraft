/**
 * "Add a 3D object": the form behind double-clicking the floor (and the 3D Objects widget). Four ways in:
 *   Shapes   a built-in box, sphere, cylinder... in a colour (works offline, no file)
 *   Import   a file from this computer (GLB, glTF, OBJ, STL, PLY, .splat), dropped or chosen; or a file at an https address
 *   Library  every file this browser imported or generated before
 *   Generate text to 3D (mesh or splat) or picture to 3D, through the host's object service (the fal.ai add-on, your own key)
 * Every placement is one `place-object` command through the dispatcher; the file itself goes to the library, never into the journal.
 */
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { StateView } from '@directorcraft/core';
import type { SurfaceDispatch } from '@directorcraft/surface';
import { OBJECT_ACCEPT, OBJECT_FORMATS_WORDS, OBJECT_FORMAT_LABEL, OBJECT_KIND_LABEL, formatBytes } from '@directorcraft/shared';
import { quantisePoint } from '../shot';
import { cameraView } from '../player';
import { SHAPES, SHAPE_COLORS, SHAPE_LABEL, SOURCE_LABEL, onFloor, objectReasons, type Shape } from './model';
import { objectLibrary, placeAsset, refusal, type ImportResult, type LibraryAsset } from './library';
import { GenerateTab } from './GeneratePanel';
import './objects.css';

export type AdderTab = 'shapes' | 'import' | 'library' | 'generate';
const TABS: readonly [AdderTab, string][] = [
  ['shapes', 'Shapes'],
  ['import', 'Import'],
  ['library', 'Library'],
  ['generate', 'Generate'],
];

const fmt = (n: number) => String(Math.round(n * 100) / 100);
const usd = (n: number) => `$${n < 0.1 ? n.toFixed(2) : n.toFixed(n < 1 ? 3 : 2).replace(/0$/, '')}`;
const minutes = (s: number) => (s < 90 ? `about ${Math.max(1, Math.round(s / 10) * 10)} seconds` : `about ${Math.round(s / 60)} minutes`);

export interface AdderProps {
  readonly view: StateView;
  readonly dispatch: SurfaceDispatch;
  /** The floor point to place at (double-click). Null: the form asks for one (keyboard path), starting at the camera's aim point. */
  readonly at: { x: number; y: number } | null;
  readonly initialTab?: AdderTab;
  /** Called after an object was placed (the popover closes itself then). */
  readonly onPlaced?: (words: string) => void;
}

function useLibrary() {
  const s = useSyncExternalStore(objectLibrary.subscribe, objectLibrary.state);
  useEffect(() => {
    void objectLibrary.load();
  }, []);
  return s;
}

export function ObjectAdder({ view, dispatch, at, initialTab = 'shapes', onPlaced }: AdderProps) {
  const [tab, setTab] = useState<AdderTab>(initialTab);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const cam = cameraView.get();
  const [spot, setSpot] = useState(() => at ?? quantisePoint({ x: cam.targetX, y: cam.targetZ }));
  useEffect(() => {
    if (at) setSpot(at);
  }, [at?.x, at?.y]);
  const idBase = useId();
  const where = at ?? spot;
  const whereOk = onFloor(where);

  const placed = (words: string) => {
    setNote({ ok: true, text: words });
    onPlaced?.(words);
  };
  const refused = (words: string) => setNote({ ok: false, text: words });
  const placeShape = (shape: Shape, color: string) => {
    if (!whereOk) return refused(objectReasons.offStage);
    const r = dispatch({ capability: 'place-object', entityIds: [], args: { x: where.x, y: where.y, name: SHAPE_LABEL[shape], asset: { kind: 'primitive', shape, color } } }, 'viewport');
    if (r.ok) placed(`${SHAPE_LABEL[shape]} placed at (${fmt(where.x)}, ${fmt(where.y)}).`);
    else refused(refusal(r));
  };
  const placeFile = (a: LibraryAsset) => {
    if (!whereOk) return refused(objectReasons.offStage);
    const r = placeAsset(dispatch, a, where);
    if (r.ok) placed(`${a.name} placed at (${fmt(where.x)}, ${fmt(where.y)}).`);
    else refused(refusal(r));
  };
  const afterImport = (r: ImportResult) => {
    if (!r.ok) return refused(r.problem);
    placeFile(r.asset);
  };

  return (
    <div className="obj-adder" data-testid="object-adder">
      <p className="obj-where" data-testid="object-adder-where">
        {at ? (
          <>Place at ({fmt(at.x)}, {fmt(at.y)}) on the floor.</>
        ) : (
          <span className="obj-where-fields">
            Place at
            <label>
              x <input type="number" step={0.5} value={spot.x} onChange={(e) => setSpot({ ...spot, x: Number(e.target.value) })} aria-label="Place at x (metres)" />
            </label>
            <label>
              y <input type="number" step={0.5} value={spot.y} onChange={(e) => setSpot({ ...spot, y: Number(e.target.value) })} aria-label="Place at y (metres)" />
            </label>
            <span className="obj-dim">(or double-click the floor)</span>
          </span>
        )}
      </p>
      <div className="obj-tabs" role="tablist" aria-label="Ways to add a 3D object">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`${idBase}-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`${idBase}-panel`}
            className="dc-btn obj-tab"
            onClick={() => {
              setTab(id);
              setNote(null);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${idBase}-panel`} aria-labelledby={`${idBase}-tab-${tab}`} className="obj-panel">
        {tab === 'shapes' && <ShapesTab onPlace={placeShape} />}
        {tab === 'import' && <ImportTab onImported={afterImport} busy={(t) => setNote(t ? { ok: true, text: t } : null)} />}
        {tab === 'library' && <LibraryTab onPlace={placeFile} />}
        {tab === 'generate' && <GenerateTab where={whereOk ? where : null} dispatch={dispatch} />}
      </div>
      {note && (
        <p className={note.ok ? 'obj-note' : 'obj-note film-error'} role={note.ok ? 'status' : 'alert'} data-testid="object-adder-note">
          {note.text}
        </p>
      )}
      <span hidden data-testid="object-count">{view.entities({ archetype: '3d-object' }).length}</span>
    </div>
  );
}

function ShapesTab({ onPlace }: { onPlace: (s: Shape, color: string) => void }) {
  const [color, setColor] = useState<string>(SHAPE_COLORS[0]);
  return (
    <div className="obj-shapes">
      <div className="obj-swatches" role="radiogroup" aria-label="Colour">
        {SHAPE_COLORS.map((c) => (
          <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={`Colour ${c}`} title={c} className="obj-swatch" style={{ background: c }} onClick={() => setColor(c)} />
        ))}
        <input type="color" aria-label="Custom colour" value={color} onChange={(e) => setColor(e.target.value)} className="obj-colour" />
      </div>
      <div className="obj-grid">
        {SHAPES.map((s) => (
          <button key={s} type="button" className="dc-btn" onClick={() => onPlace(s, color)}>
            Add {SHAPE_LABEL[s].toLowerCase()}
          </button>
        ))}
      </div>
    </div>
  );
}

function ImportTab({ onImported, busy }: { onImported: (r: ImportResult) => void; busy: (words: string | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState('');
  const [over, setOver] = useState(false);
  const [working, setWorking] = useState(false);
  const take = async (file: File | undefined) => {
    if (!file) return;
    setWorking(true);
    busy(`Reading ${file.name} (${formatBytes(file.size)})…`);
    try {
      onImported(await objectLibrary.importBytes(new Uint8Array(await file.arrayBuffer()), file.name, 'import'));
    } catch (e) {
      onImported({ ok: false, problem: e instanceof Error ? `The file could not be read: ${e.message}` : 'The file could not be read.' });
    } finally {
      setWorking(false);
    }
  };
  return (
    <div className="obj-import">
      <div
        className="obj-drop"
        data-over={over}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void take(e.dataTransfer.files[0]);
        }}
      >
        <button type="button" className="dc-btn" disabled={working} onClick={() => input.current?.click()}>
          Choose a 3D file…
        </button>
        <span className="obj-dim">or drop it here. {OBJECT_FORMATS_WORDS}, up to 150 MB.</span>
        <input ref={input} type="file" accept={OBJECT_ACCEPT} hidden data-testid="object-file-input" onChange={(e) => void take(e.target.files?.[0]).finally(() => (e.target.value = ''))} />
      </div>
      <form
        className="obj-url"
        onSubmit={(e) => {
          e.preventDefault();
          if (!url.trim()) return;
          setWorking(true);
          busy('Downloading…');
          void objectLibrary.importUrl(url).then(onImported).finally(() => setWorking(false));
        }}
      >
        <label>
          Or load from a web address
          <input type="url" placeholder="https://…/model.glb" value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
        <button type="submit" className="dc-btn" disabled={working || !url.trim()}>
          Load
        </button>
      </form>
    </div>
  );
}

function LibraryTab({ onPlace }: { onPlace: (a: LibraryAsset) => void }) {
  const lib = useLibrary();
  const [confirm, setConfirm] = useState<string | null>(null);
  if (!lib.loaded) return <p className="obj-dim">Opening the library…</p>;
  return (
    <div className="obj-library">
      {lib.error && <p className="film-error" role="alert">{lib.error}</p>}
      {!lib.assets.length ? (
        <p className="obj-dim" data-testid="object-library-empty">
          The library is empty. Files you import or generate are kept here, in this browser, so you can place them again.
        </p>
      ) : (
        <ul className="obj-list" aria-label="Object library">
          {[...lib.assets].reverse().map((a) => (
            <li key={a.id} className="obj-item" data-testid="object-library-item">
              <span className="obj-item-main">
                <strong>{a.name}</strong>
                <span className="obj-badge" data-kind={a.kind}>{OBJECT_KIND_LABEL[a.kind]}</span>
                <small className="obj-dim">
                  {OBJECT_FORMAT_LABEL[a.format]}, {formatBytes(a.bytes)}. {SOURCE_LABEL[a.source]}
                </small>
              </span>
              {confirm === a.id ? (
                <span className="obj-actions">
                  <span>Remove from the library?</span>
                  <button type="button" className="dc-btn" onClick={() => void objectLibrary.remove(a.id).then(() => setConfirm(null))}>
                    Yes, remove
                  </button>
                  <button type="button" className="dc-btn" onClick={() => setConfirm(null)}>
                    Keep
                  </button>
                </span>
              ) : (
                <span className="obj-actions">
                  <button type="button" className="dc-btn" onClick={() => onPlace(a)} aria-label={`Place ${a.name}`}>
                    Place
                  </button>
                  <button type="button" className="dc-btn" onClick={() => setConfirm(a.id)} aria-label={`Remove ${a.name} from the library`}>
                    Remove
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
