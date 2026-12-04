/// <reference path="../css.d.ts" />
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ImageServicePanel, type SurfaceApi, type SurfaceWidgetComponent, type SurfaceWidgetProps } from '@directorcraft/surface';
import { IMAGE_QUALITY_LABEL, memoryImageStore, scopeImageStore, type ImageQuality, type ImageService } from '@directorcraft/shared';
import {
  CLOTH_COLORS,
  HAIR_STYLES,
  HAIR_STYLE_LABEL,
  HEADWEAR,
  HEADWEAR_LABEL,
  LOOK_PARTS,
  MARKUP_COLOURS,
  MARKUP_INK,
  MAX_NOTES,
  PART_LABEL,
  POSES,
  POSE_LABEL,
  colourWords,
  lookFingerprint,
  type Look,
  type LookPart,
  type LookPatch,
} from '../cast';
import { filmLook, filmState, performerName } from '../film';
import { directorCapture, directorView, scenePlayer } from '../player';
import { HAIR_COLORS, SKIN_TONES, cuedIds } from '../shot';
import { createPictureBook, dataUrlToBytes, isPicture, type PictureBook } from './designs';
import { FittingRoom, fittingCapture } from './FittingRoom';
import { FRAME_H, FRAME_W, MAX_SCENE, MAX_STYLE, STYLE_PRESETS, characterPrompt, firstFramePrompt, frameFigures, styleWords, type FrameFigure, type StyleId } from './layout';
import './caster.css';

const DESIGN_W = 1024;
const DESIGN_H = 1536;
/** Output size of a first frame: 16:9 on a 16-pixel grid (fal's price table lists 1920x1072). */
const OUT_W = 1920;
const OUT_H = 1072;
const MAX_UPLOAD = 12 * 1024 * 1024;
const UPLOADED = 'Uploaded by you';
const MARK_COLOURS = MARKUP_COLOURS;

// ------------------------------------------------------------------ settings (view state, this browser)

interface Settings {
  readonly style: StyleId;
  readonly customStyle: string;
  readonly scene: string;
  readonly quality: ImageQuality;
}
const SETTINGS_KEY = 'dc:caster:settings';
const DEFAULT_SETTINGS: Settings = { style: 'animated', customStyle: '', scene: '', quality: 'medium' };
function readSettings(): Settings {
  try {
    const raw = globalThis.localStorage?.getItem(SETTINGS_KEY);
    const v = raw ? (JSON.parse(raw) as Partial<Settings>) : {};
    return {
      style: STYLE_PRESETS.some((s) => s.id === v.style) ? (v.style as StyleId) : DEFAULT_SETTINGS.style,
      customStyle: typeof v.customStyle === 'string' ? v.customStyle.slice(0, MAX_STYLE) : '',
      scene: typeof v.scene === 'string' ? v.scene.slice(0, MAX_SCENE) : '',
      quality: v.quality === 'low' || v.quality === 'high' ? v.quality : 'medium',
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}
function writeSettings(s: Settings) {
  try {
    globalThis.localStorage?.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    /* settings are a convenience; a full or blocked store keeps them for this tab */
  }
}

const usd = (n: number) => `$${n < 0.1 ? n.toFixed(3) : n.toFixed(2)}`;
type Dispatched = ReturnType<SurfaceApi['dispatch']>;
const explain = (r: Dispatched) => (r.ok ? '' : (r.rejection.issues?.map((i) => i.replace(/^\w+: /, '')).join(' ') || r.rejection.reason));

/** A colour input that authors one command when the picker closes (the native change event), not on every drag step. */
function ColourPicker({ label, value, onPick }: { label: string; value: string; onPick: (hex: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const on = () => pick.current(el.value);
    el.addEventListener('change', on);
    return () => el.removeEventListener('change', on);
  }, []);
  return <input ref={ref} type="color" className="caster-colour" aria-label={`${label}: custom colour`} title="Custom colour" defaultValue={value} key={value} />;
}

function Section({ title, children, testId }: { title: string; children: ReactNode; testId: string }) {
  return (
    <section className="caster-section" aria-label={title} data-testid={testId}>
      <h4 className="caster-h">{title}</h4>
      {children}
    </section>
  );
}

function drawMarkup(figures: readonly FrameFigure[]): Promise<Uint8Array> {
  const c = document.createElement('canvas');
  c.width = FRAME_W;
  c.height = FRAME_H;
  const g = c.getContext('2d');
  if (!g) return Promise.reject(new Error('This browser could not draw the markup.'));
  g.lineWidth = 6;
  g.font = 'bold 34px sans-serif';
  g.textBaseline = 'top';
  for (const f of figures) {
    const col = MARK_COLOURS[(f.n - 1) % MARK_COLOURS.length] as string;
    g.strokeStyle = col;
    g.strokeRect(f.box.x, f.box.y, f.box.w, f.box.h);
    const tag = `${f.n} ${f.name}`;
    const tw = g.measureText(tag).width + 16;
    const ty = Math.max(0, f.box.y - 44);
    g.fillStyle = col;
    g.fillRect(f.box.x, ty, tw, 42);
    g.fillStyle = MARKUP_INK;
    g.fillText(tag, f.box.x + 8, ty + 4);
  }
  return new Promise((res, rej) => c.toBlob((b) => (b ? b.arrayBuffer().then((a) => res(new Uint8Array(a)), rej) : rej(new Error('The markup could not be saved.'))), 'image/png'));
}

function download(url: string, name: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

const books = new WeakMap<object, PictureBook>();
function bookFor(key: object, make: () => PictureBook): PictureBook {
  let b = books.get(key);
  if (!b) {
    b = make();
    books.set(key, b);
  }
  return b;
}

/**
 * The Character Caster widget: a FilmCraft-only widget (the timeline is the other one). Looks and poses are authored through `set-look`;
 * designs and first frames are pictures drawn by the host's image service, matched to performers by id and look fingerprint.
 */
export function makeCasterWidget(service?: ImageService): SurfaceWidgetComponent {
  const fallback = memoryImageStore();
  // The film caster keeps its pictures under its own prefix, so another vertical sharing the service's database never meets them.
  const book = () => bookFor(service ?? fallback, () => createPictureBook(scopeImageStore(service?.store ?? fallback, 'film-caster:')));
  const noAccess = () => ({ hasKey: false, remembered: false });
  const subscribeAccess = (fn: () => void) => service?.subscribe(fn) ?? (() => undefined);

  return function CasterWidget({ api }: SurfaceWidgetProps) {
    const uid = useId();
    const pictures = book();
    const pics = useSyncExternalStore(pictures.subscribe, pictures.get);
    const access = useSyncExternalStore(subscribeAccess, service ? service.access : noAccess);
    const director = useSyncExternalStore(directorView.subscribe, directorView.get);
    const playing = useSyncExternalStore(scenePlayer.subscribe, scenePlayer.isPlaying);
    const [settings, setSettingsState] = useState<Settings>(readSettings);
    const setSettings = (p: Partial<Settings>) =>
      setSettingsState((s) => {
        const next = { ...s, ...p };
        writeSettings(next);
        return next;
      });
    const [error, setError] = useState('');
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState<null | { what: string; abort: AbortController }>(null);
    const [turn, setTurn] = useState(0);
    const [notesDraft, setNotesDraft] = useState<{ id: string; text: string } | null>(null);
    const [blocked, setBlocked] = useState<string | null>(null);
    const [markupUrl, setMarkupUrl] = useState<string | null>(null);
    const [layoutUrl, setLayoutUrl] = useState<string | null>(null);

    useEffect(() => {
      void pictures.load();
    }, [pictures]);
    // The sheet covers the right of the stage: keep the director camera's inset in view on the left while it is open.
    useEffect(() => {
      const c = directorView.get().corner;
      if (c === 'bottom-right') directorView.setCorner('bottom-left');
      else if (c === 'top-right') directorView.setCorner('top-left');
    }, []);
    useEffect(() => {
      if (service) void service.blockedReason().then(setBlocked, () => setBlocked(null));
    }, []);
    useEffect(() => () => void (markupUrl && URL.revokeObjectURL(markupUrl)), [markupUrl]);

    const s = filmState(api.view);
    const selected = cuedIds(s, api.selection);
    const focus = selected[0] ?? null;
    const look = focus ? filmLook(api.view, focus) : null;
    const name = (id: string) => performerName(api.view, id);
    const style = styleWords(settings.style, settings.customStyle);
    const lookOf = (id: string) => filmLook(api.view, id);

    const figures = useMemo(
      () => frameFigures({ state: s, rig: director.rig, t: api.playhead, nameOf: name, lookOf }),
      // eslint-disable-next-line react-hooks/exhaustive-deps -- recomputed when the shot, the rig or the playhead change
      [api.view, director.rig, api.playhead],
    );
    const designed = useMemo(() => new Set(Object.keys(pics.designs).filter((id) => s.performerIds.includes(id))), [pics.designs, s.performerIds]);
    const matches = (id: string) => {
      const d = pics.designs[id];
      return d ? d.fingerprint === lookFingerprint(lookOf(id)) : false;
    };

    const setLook = (patch: LookPatch, who: readonly string[] = selected) => {
      setNote('');
      const r = api.dispatch({ capability: 'set-look', entityIds: [...who], args: patch });
      setError(explain(r));
    };

    // ---- why a Generate button cannot run, in plain words (X3)
    const genReason = (): string | null => {
      if (!service) return 'Picture generation is not set up in this app. You can still upload a design for each performer.';
      if (blocked) return blocked;
      if (!access.hasKey) return `Add your ${service.keyLabel} below first.`;
      if (busy) return `Wait for ${busy.what} to finish, or cancel it.`;
      return null;
    };

    async function run<T>(what: string, f: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
      const abort = new AbortController();
      setBusy({ what, abort });
      setError('');
      setNote(`${what}…`);
      try {
        return await f(abort.signal);
      } catch (e) {
        setNote('');
        setError(abort.signal.aborted ? 'Cancelled.' : e instanceof Error ? e.message : 'Something went wrong.');
        return undefined;
      } finally {
        setBusy(null);
      }
    }

    const designCost = service ? service.estimateUsd({ width: DESIGN_W, height: DESIGN_H, quality: settings.quality, refs: 1 }) : 0;
    const frameRefs = 1 + figures.filter((f) => designed.has(f.id)).length + 1;
    const frameCost = service ? service.estimateUsd({ width: OUT_W, height: OUT_H, quality: settings.quality, refs: Math.min(16, frameRefs) }) : 0;

    async function designCharacter(id: string) {
      const why = genReason();
      if (why || !service) return setError(why ?? '');
      const policy = await service.blockedReason();
      if (policy) {
        setBlocked(policy);
        return setError(policy);
      }
      const shot = fittingCapture.fn?.();
      if (!shot) return setError('The fitting room is still loading. Wait for the performer to appear, then try again.');
      const l = lookOf(id);
      const who = name(id);
      const res = await run(`Designing ${who}`, (signal) =>
        service.generate({ purpose: 'character design', prompt: characterPrompt({ name: who, look: l, style }), images: [dataUrlToBytes(shot)], width: DESIGN_W, height: DESIGN_H, quality: settings.quality, signal, onStatus: (w) => setNote(`Designing ${who}: ${w}`) }),
      );
      if (!res) return;
      pictures.propose(id, { bytes: res.bytes, fingerprint: lookFingerprint(l), name: who, source: 'generated', label: `${service.sourceLabel}, ${service.modelLabel}`, costUsd: res.costUsd, createdAt: Date.now() });
      setNote(`A design for ${who} is ready. Use it, try again, or discard it.`);
    }

    async function upload(id: string, file: File | undefined) {
      setError('');
      if (!file) return;
      if (file.size > MAX_UPLOAD) return setError(`That file is ${(file.size / 1048576).toFixed(1)} MB. Upload a picture up to 12 MB.`);
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!isPicture(bytes)) return setError('That file is not a PNG, JPEG or WebP picture.');
      try {
        await pictures.approve(id, { bytes, fingerprint: lookFingerprint(lookOf(id)), name: name(id), source: 'uploaded', label: UPLOADED, costUsd: 0, createdAt: Date.now() });
        setNote(`The picture is now ${name(id)}'s design.`);
      } catch {
        setError('This browser would not keep the picture. It may be out of space; free some and try again.');
      }
    }

    async function approve(id: string) {
      try {
        await pictures.approve(id);
        setNote(`${name(id)}'s design is saved. It will be matched to ${name(id)} in the first frame.`);
      } catch {
        setError('This browser would not keep the picture. It may be out of space; free some and try again.');
      }
    }

    async function firstFrame() {
      const why = genReason();
      if (why || !service) return setError(why ?? '');
      if (playing) return setError('Pause the scene first, so the frame is taken at one moment.');
      if (!director.visible) return setError('Show the director camera first (Camera panel), so its picture can be taken.');
      if (!figures.length) return setError('No performer is in the director camera\'s picture. Move the camera or the performers.');
      const policy = await service.blockedReason();
      if (policy) {
        setBlocked(policy);
        return setError(policy);
      }
      const shot = directorCapture.fn?.();
      if (!shot) return setError('The director camera is still loading. Try again in a moment.');
      const { prompt, designOrder } = firstFramePrompt({ figures, designed, style, scene: settings.scene, markup: true });
      const designs = designOrder.slice(0, Math.max(0, service.maxImages - 1)).map((id) => pics.designs[id]?.bytes).filter((b): b is Uint8Array => !!b);
      const t = api.playhead;
      const res = await run('Drawing the first frame', async (signal) => {
        const markup = await drawMarkup(figures);
        setLayoutUrl(shot);
        setMarkupUrl(URL.createObjectURL(new Blob([markup as BlobPart], { type: 'image/png' })));
        return service.generate({ purpose: 'first frame', prompt, images: [dataUrlToBytes(shot), ...designs], markup, width: OUT_W, height: OUT_H, quality: settings.quality, signal, onStatus: (w) => setNote(`Drawing the first frame: ${w}`) });
      });
      if (!res) return;
      try {
        await pictures.setFrame({ bytes: res.bytes, label: `${service.sourceLabel}, ${service.modelLabel}`, costUsd: res.costUsd, time: t, cast: figures.map((f) => `${f.n} ${f.name}`).join(', '), createdAt: Date.now() });
        setNote(`The first frame at ${t.toFixed(2)} s is ready.`);
      } catch {
        setError('The frame was drawn but this browser would not keep it. Download it now from the preview.');
      }
    }

    // ------------------------------------------------------------------ render

    const castStrip = (
      <div className="caster-cast" role="group" aria-label="Cast" data-testid="caster-cast">
        {s.performerIds.map((id) => {
          const d = pics.designs[id];
          const on = selected.includes(id);
          const status = d ? (matches(id) ? 'Design matches the look' : 'Look changed since the design') : 'No design yet';
          return (
            <button
              key={id}
              type="button"
              className="dc-btn caster-card"
              aria-pressed={on}
              data-testid={`caster-card-${id}`}
              title={`${name(id)}: ${status}. Click to select.`}
              onClick={(e) => api.select(e.shiftKey ? (on ? selected.filter((x) => x !== id) : [...selected, id]) : [id])}
            >
              {d ? <img src={d.url} alt="" className="caster-thumb" /> : <span className="caster-thumb caster-thumb-empty" style={{ background: lookOf(id).shirt }} aria-hidden="true" />}
              <span className="caster-card-name">{name(id)}</span>
              <small data-testid={`caster-status-${id}`} className={d && !matches(id) ? 'film-error' : undefined}>
                {status}
              </small>
            </button>
          );
        })}
      </div>
    );

    const swatchRow = (part: LookPart, l: Look) => {
      const list: readonly string[] = part === 'skin' ? SKIN_TONES : part === 'hair' ? HAIR_COLORS : CLOTH_COLORS;
      return (
        <div key={part} className="caster-row" role="group" aria-label={PART_LABEL[part]}>
          <span className="caster-label">{PART_LABEL[part]}</span>
          <span className="caster-swatches">
            {list.map((c) => (
              <button
                key={c}
                type="button"
                className="caster-swatch"
                style={{ background: c }}
                aria-label={`${PART_LABEL[part]}: ${colourWords(c)}`}
                aria-pressed={l[part] === c}
                title={colourWords(c)}
                onClick={() => setLook({ [part]: c })}
              />
            ))}
            <ColourPicker label={PART_LABEL[part]} value={l[part]} onPick={(hex) => setLook({ [part]: hex })} />
          </span>
        </div>
      );
    };

    const chips = <T extends string>(label: string, values: readonly T[], words: Readonly<Record<T, string>>, current: T, key: keyof LookPatch, testId: string) => (
      <div className="caster-row" role="group" aria-label={label} data-testid={testId}>
        <span className="caster-label">{label}</span>
        <span className="caster-chips">
          {values.map((v) => (
            <button key={v} type="button" className="dc-btn film-btn" aria-pressed={current === v} onClick={() => setLook({ [key]: v } as LookPatch)}>
              {words[v]}
            </button>
          ))}
        </span>
      </div>
    );

    const lookEditor =
      focus && look ? (
        <div className="caster-look">
          <p className="caster-who" data-testid="caster-who">
            {selected.length > 1 ? `Editing ${selected.length} performers: ${selected.map(name).join(', ')}. Each change applies to all of them.` : `Editing ${name(focus)}.`}
          </p>
          {LOOK_PARTS.map((p) => swatchRow(p, look))}
          {chips('Hair style', HAIR_STYLES, HAIR_STYLE_LABEL, look.hairStyle, 'hairStyle', 'caster-hair')}
          {chips('Hat', HEADWEAR, HEADWEAR_LABEL, look.headwear, 'headwear', 'caster-hat')}
          <div className="caster-row">
            <span className="caster-label">Glasses</span>
            <button type="button" className="dc-btn film-btn" aria-pressed={look.glasses} data-testid="caster-glasses" onClick={() => setLook({ glasses: !look.glasses })}>
              {look.glasses ? 'Glasses on' : 'No glasses'}
            </button>
          </div>
          <form
            className="caster-row caster-notes"
            onSubmit={(e) => {
              e.preventDefault();
              if (notesDraft) setLook({ notes: notesDraft.text });
            }}
          >
            <label htmlFor={`${uid}-notes`} className="caster-label">
              Wardrobe notes
            </label>
            <textarea
              id={`${uid}-notes`}
              data-testid="caster-notes"
              maxLength={MAX_NOTES}
              rows={2}
              placeholder="e.g. long trench coat, nervous, carries a briefcase"
              value={notesDraft?.id === focus ? notesDraft.text : look.notes}
              onChange={(e) => setNotesDraft({ id: focus, text: e.target.value })}
            />
            <button type="submit" className="dc-btn film-btn" disabled={!notesDraft || notesDraft.id !== focus || notesDraft.text.trim() === look.notes}>
              Save notes
            </button>
            <small>The 3D body shows colours, hair, hats and glasses. Notes go into the design prompt.</small>
          </form>
          <div className="caster-row" role="group" aria-label="Test poses" data-testid="caster-poses">
            <span className="caster-label">Test pose</span>
            <span className="caster-chips">
              {POSES.map((p) => (
                <button key={p} type="button" className="dc-btn film-btn" aria-pressed={look.pose === p} data-testid={`caster-pose-${p}`} onClick={() => setLook({ pose: p })}>
                  {POSE_LABEL[p]}
                </button>
              ))}
            </span>
          </div>
          <small>A pose is held whenever the performer stands still, on the stage and in the director camera. Walking uses the walk cycle. Undo takes a change back.</small>
        </div>
      ) : (
        <p className="film-dim" data-testid="caster-empty">
          Select a performer on the stage or click a card above to dress them, pose them and design their character.
        </p>
      );

    const reason = genReason();
    const cand = focus ? pics.candidates[focus] : undefined;
    const design = focus ? pics.designs[focus] : undefined;

    const designPanel = focus && look && (
      <Section title={`Character design: ${name(focus)}`} testId="caster-design">
        <div className="caster-pics">
          {design && (
            <figure className="caster-fig">
              <img src={design.url} alt={`${name(focus)}'s design`} />
              <figcaption>
                In use. {design.label}
                {!matches(focus) && <span className="film-error"> The look changed since; design again to match.</span>}
              </figcaption>
            </figure>
          )}
          {cand && (
            <figure className="caster-fig caster-cand" data-testid="caster-candidate">
              <img src={cand.url} alt={`New design for ${name(focus)}`} />
              <figcaption>
                New. {cand.label}, about {usd(cand.costUsd)}.
              </figcaption>
            </figure>
          )}
        </div>
        <div className="caster-row">
          <button type="button" className="dc-btn" data-testid="caster-design-go" aria-disabled={!!reason} title={reason ?? undefined} onClick={() => void designCharacter(focus)}>
            {cand || design ? 'Design again' : `Design ${name(focus)}`}
            {service ? ` (about ${usd(designCost)})` : ''}
          </button>
          {cand && (
            <>
              <button type="button" className="dc-btn" data-testid="caster-use" onClick={() => void approve(focus)}>
                Use this design for {name(focus)}
              </button>
              <button type="button" className="dc-btn film-btn" onClick={() => pictures.discard(focus)}>
                Discard
              </button>
            </>
          )}
          <label className="dc-btn film-btn caster-upload">
            Upload a design…
            <input type="file" accept="image/png,image/jpeg,image/webp" data-testid="caster-upload" onChange={(e) => void upload(focus, e.target.files?.[0]).finally(() => (e.target.value = ''))} />
          </label>
          {design && (
            <button type="button" className="dc-btn film-btn" onClick={() => void pictures.forget(focus).catch(() => setError('The design could not be removed from this browser.'))}>
              Forget design
            </button>
          )}
        </div>
        {reason && service && <small data-testid="caster-why">{reason}</small>}
        {!service && <small data-testid="caster-why">{reason}</small>}
      </Section>
    );

    const keyPanel = service && <ImageServicePanel service={service} onError={setError} />;

    const styleRow = (
      <div className="caster-row" role="group" aria-label="Art style">
        <label className="caster-inline">
          Style
          <select value={settings.style} onChange={(e) => setSettings({ style: e.target.value as StyleId })} data-testid="caster-style">
            {STYLE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label className="caster-inline caster-grow">
          More style words
          <input type="text" maxLength={MAX_STYLE} value={settings.customStyle} placeholder="e.g. warm dusk light, 1970s" onChange={(e) => setSettings({ customStyle: e.target.value })} />
        </label>
        <label className="caster-inline">
          Quality
          <select value={settings.quality} onChange={(e) => setSettings({ quality: e.target.value as ImageQuality })}>
            {(['low', 'medium', 'high'] as const).map((q) => (
              <option key={q} value={q}>
                {IMAGE_QUALITY_LABEL[q]}
              </option>
            ))}
          </select>
        </label>
      </div>
    );

    const framePanel = (
      <Section title="First frame" testId="caster-frame">
        <small>
          Takes the director camera's picture at the playhead ({api.playhead.toFixed(2)} s), numbers each performer in it from left to right, and sends the picture,
          a numbered markup and every matching design to the image model, so each character lands on its own performer.
        </small>
        <table className="caster-map" data-testid="caster-map">
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Performer</th>
              <th scope="col">In the frame</th>
              <th scope="col">Drawn from</th>
            </tr>
          </thead>
          <tbody>
            {figures.map((f) => (
              <tr key={f.id} data-testid={`caster-map-${f.id}`}>
                <td>
                  <span className="caster-num" style={{ background: MARK_COLOURS[(f.n - 1) % MARK_COLOURS.length] }}>
                    {f.n}
                  </span>
                </td>
                <td>{f.name}</td>
                <td>
                  {f.where}, {f.facing}, {f.action}
                </td>
                <td>{designed.has(f.id) ? (matches(f.id) ? 'Its design' : 'Its design (look changed since)') : 'Its look in words (no design)'}</td>
              </tr>
            ))}
            {!figures.length && (
              <tr>
                <td colSpan={4}>No performer is in the director camera's picture. Move the camera or the performers.</td>
              </tr>
            )}
          </tbody>
        </table>
        <label className="caster-inline caster-grow">
          The set
          <input type="text" maxLength={MAX_SCENE} value={settings.scene} placeholder="e.g. a rainy neon alley at night" onChange={(e) => setSettings({ scene: e.target.value })} data-testid="caster-scene" />
        </label>
        <div className="caster-row">
          <button type="button" className="dc-btn" data-testid="caster-frame-go" aria-disabled={!!reason || playing || !figures.length} title={reason ?? undefined} onClick={() => void firstFrame()}>
            Draw the first frame{service ? ` (about ${usd(frameCost)})` : ''}
          </button>
          {busy && (
            <button type="button" className="dc-btn film-btn" onClick={() => busy.abort.abort()}>
              Cancel
            </button>
          )}
        </div>
        <div className="caster-pics">
          {markupUrl && (
            <figure className="caster-fig caster-wide">
              <img src={markupUrl} alt="Numbered boxes sent with the director camera picture" className="caster-markup" style={layoutUrl ? { backgroundImage: `url(${layoutUrl})` } : undefined} />
              <figcaption>What was sent: the director camera picture with the numbered markup over it.</figcaption>
            </figure>
          )}
          {pics.frame && (
            <figure className="caster-fig caster-wide" data-testid="caster-frame-result">
              <img src={pics.frame.url} alt={`First frame at ${pics.frame.time.toFixed(2)} s`} />
              <figcaption>
                First frame at {pics.frame.time.toFixed(2)} s ({pics.frame.cast}). {pics.frame.label}
                {pics.frame.costUsd ? `, about ${usd(pics.frame.costUsd)}` : ''}.{' '}
                <button type="button" className="dc-btn film-btn" onClick={() => download(pics.frame!.url, `first-frame-${pics.frame!.time.toFixed(2)}s.png`)}>
                  Download
                </button>
              </figcaption>
            </figure>
          )}
        </div>
      </Section>
    );

    return (
      <div className="caster" data-testid="caster">
        {castStrip}
        <div className="caster-main">
          {focus && look && (
            <div className="caster-fitwrap">
              <FittingRoom id={focus} look={look} turn={turn} />
              <div className="caster-row" role="group" aria-label="Turn the fitting room view">
                <button type="button" className="dc-btn film-btn" aria-label="Turn left" onClick={() => setTurn((t) => t - Math.PI / 4)}>
                  ⟲
                </button>
                <button type="button" className="dc-btn film-btn" onClick={() => setTurn(0)}>
                  Front
                </button>
                <button type="button" className="dc-btn film-btn" aria-label="Turn right" onClick={() => setTurn((t) => t + Math.PI / 4)}>
                  ⟳
                </button>
              </div>
            </div>
          )}
          <Section title="Look and pose" testId="caster-look">
            {lookEditor}
          </Section>
          <div className="caster-col">
            {styleRow}
            {designPanel}
            {keyPanel}
          </div>
        </div>
        {framePanel}
        <div className="caster-status" aria-live="polite">
          {note && <small data-testid="caster-note">{note}</small>}
          {error && (
            <small role="alert" className="film-error" data-testid="caster-error">
              {error}
            </small>
          )}
        </div>
      </div>
    );
  };
}
