/**
 * The Generate tab of "Add a 3D object": choose how the object is made, bring the keys it needs, and, for a route that first draws a
 * picture, look at that picture, have it checked and fixed, and approve it. Nothing 3D is made (or paid for) before the approval.
 */
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { SurfaceDispatch } from '@directorcraft/surface';
import { OBJECT_KIND_LABEL, type ObjectImageInput, type ObjectKeySlot, type ObjectKind, type ObjectRoute, type ObjectRouteInfo, type ObjectService } from '@directorcraft/shared';
import { generation, objectLibrary, type GenJob } from './library';
import { drafting, type DraftSession, type DraftVersion } from './drafting';

const fmt = (n: number) => String(Math.round(n * 100) / 100);
export const usd = (n: number) => (n <= 0 ? '$0' : n < 0.001 ? 'under $0.001' : `$${n < 0.1 ? n.toFixed(3).replace(/0$/, '') : n.toFixed(2)}`);
const about = (s: number) => (s < 90 ? `about ${Math.max(5, Math.round(s / 5) * 5)} seconds` : `about ${Math.round(s / 60)} minutes`);
const noop = () => () => undefined;

/** Read a picture the person chose, shrunk when it is very large, as bytes the object service accepts. */
async function pictureInput(file: File): Promise<ObjectImageInput | string> {
  const ok = file.type === 'image/png' || file.type === 'image/jpeg' || file.type === 'image/webp';
  if (!ok) return 'Use a PNG, JPEG or WebP picture.';
  const bytes = new Uint8Array(await file.arrayBuffer());
  // The site's server takes pictures up to 4 MB; anything bigger, or over 2048 px, is made smaller here first.
  let big = bytes.length > 3.5 * 1024 * 1024;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    big ||= Math.max(bitmap.width, bitmap.height) > 2048;
  } catch {
    return 'This picture could not be opened.';
  }
  if (!big) {
    bitmap.close();
    return { bytes, type: file.type as ObjectImageInput['type'] };
  }
  const k = 2048 / Math.max(bitmap.width, bitmap.height);
  const c = document.createElement('canvas');
  c.width = Math.round(bitmap.width * Math.min(1, k));
  c.height = Math.round(bitmap.height * Math.min(1, k));
  c.getContext('2d')?.drawImage(bitmap, 0, 0, c.width, c.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/jpeg', 0.92));
  if (!blob) return 'This picture could not be made smaller.';
  return { bytes: new Uint8Array(await blob.arrayBuffer()), type: 'image/jpeg' };
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="obj-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

/** Re-render when any key changes; returns a stable fingerprint of which keys are present. */
function useKeys(svc: ObjectService | undefined): string {
  return useSyncExternalStore(svc?.subscribe ?? noop, () => (svc?.keys ?? []).map((k) => `${k.id}:${k.access().hasKey ? 1 : 0}${k.access().remembered ? 'r' : ''}`).join(','));
}

function KeyRow({ slot, optional }: { slot: ObjectKeySlot; optional: boolean }) {
  const [key, setKey] = useState('');
  const [remember, setRemember] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();
  const a = slot.access();
  if (a.hasKey)
    return (
      <p className="obj-key-row" data-testid={`object-key-${slot.id}`}>
        <span>
          Using your {slot.label}
          {a.remembered ? ' (remembered in this browser)' : ''}.
        </span>{' '}
        <button type="button" className="dc-btn obj-link" onClick={() => slot.forgetKey()} aria-label={`Forget the ${slot.label}`}>
          Forget it
        </button>
      </p>
    );
  return (
    <form
      className="obj-key"
      data-testid={`object-key-${slot.id}`}
      onSubmit={(e) => {
        e.preventDefault();
        const p = slot.saveKey(key.trim(), remember);
        setProblem(p);
        if (!p) setKey('');
      }}
    >
      <label htmlFor={`${id}-k`}>
        Your {slot.label}
        {optional ? ' (optional)' : ''}
      </label>
      <small className="obj-dim">
        {slot.purpose} It goes only to that service; this site never sees it.{' '}
        <a href={slot.getUrl} target="_blank" rel="noreferrer noopener">
          Get one
        </a>
      </small>
      <input id={`${id}-k`} type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
      <span className="obj-key-actions">
        <label className="obj-remember">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember it in this browser
        </label>
        <button type="submit" className="dc-btn" disabled={!key.trim()} aria-label={`Save the ${slot.label}`}>
          Save key
        </button>
      </span>
      {problem && <small className="film-error" role="alert">{problem}</small>}
    </form>
  );
}

function KeysBox({ svc, route }: { svc: ObjectService; route: ObjectRouteInfo }) {
  useKeys(svc);
  const required = route.keys.map((k) => svc.keys.find((s) => s.id === k)).filter((s): s is ObjectKeySlot => !!s);
  const extraIds = route.draft ? [svc.checker?.key, ...(svc.fixers ?? []).map((f) => f.key)].filter((k): k is string => !!k && !route.keys.includes(k)) : [];
  const optional = [...new Set(extraIds)].map((k) => svc.keys.find((s) => s.id === k)).filter((s): s is ObjectKeySlot => !!s);
  return (
    <section className="obj-keys" aria-label="Keys">
      {required.map((s) => (
        <KeyRow key={s.id} slot={s} optional={false} />
      ))}
      {optional.length > 0 && (
        <details className="obj-optional-keys">
          <summary>Optional keys: picture check and fixes ({optional.filter((s) => s.access().hasKey).length} of {optional.length} added)</summary>
          {optional.map((s) => (
            <KeyRow key={s.id} slot={s} optional />
          ))}
        </details>
      )}
    </section>
  );
}

function CheckLine({ v, onRetry }: { v: DraftVersion; onRetry: () => void }) {
  const c = v.check;
  if (c.state === 'running') return <p className="obj-check" role="status">Checking the picture…</p>;
  if (c.state === 'off') return <p className="obj-check obj-dim" data-state="off">{c.reason}</p>;
  if (c.state === 'failed')
    return (
      <p className="obj-check film-error" data-state="failed">
        The picture was not checked: {c.reason}{' '}
        <button type="button" className="dc-btn obj-link" onClick={onRetry}>
          Check again
        </button>
      </p>
    );
  return c.check.ok ? (
    <p className="obj-check" data-state="ok" role="status">
      <strong>Looks good for 3D</strong> <small className="obj-dim">(checked by {c.check.modelLabel})</small>
    </p>
  ) : (
    <div className="obj-check" data-state="problems" role="status">
      <strong>{c.check.modelLabel} found problems for 3D:</strong>
      <ul>
        {c.check.problems.map((p, i) => (
          <li key={i}>{p}</li>
        ))}
      </ul>
    </div>
  );
}

/** The intermediary picture, its versions, its check, the fixers, and the approval. */
function PictureApproval({ s, svc, route, choice, prefer, dispatch, onClose }: { s: DraftSession; svc: ObjectService; route: ObjectRouteInfo; choice: string | undefined; prefer: ObjectKind; dispatch: SurfaceDispatch; onClose: () => void }) {
  useKeys(svc);
  const box = useRef<HTMLElement>(null);
  // A dialog: focus comes in, Escape closes it (the picture is kept for later), Tab stays inside.
  useEffect(() => {
    box.current?.focus();
    const el = box.current;
    const onKey = (e: KeyboardEvent) => {
      if (!el) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      } else if (e.key === 'Tab') {
        const f = [...el.querySelectorAll<HTMLElement>('button:not([disabled]), textarea, input, [tabindex="0"]')];
        if (!f.length) return;
        const first = f[0]!;
        const last = f[f.length - 1]!;
        if (e.shiftKey && (document.activeElement === first || document.activeElement === el)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
      e.stopPropagation(); // the surface's own shortcuts must not fire while typing here
    };
    el?.addEventListener('keydown', onKey);
    return () => el?.removeEventListener('keydown', onKey);
  }, [onClose]);
  const v = s.versions.find((x) => x.n === s.selected);
  const [instruction, setInstruction] = useState('');
  const suggested = v?.check.state === 'done' ? v.check.check.fix : undefined;
  // A checker's suggestion fills the instruction once, when the box is still empty.
  useEffect(() => {
    if (suggested) setInstruction((cur) => cur || suggested);
  }, [suggested]);
  const pick = route.choices?.find((c) => c.id === choice) ?? route.choices?.[0];
  const cost3d = pick?.estimateUsd ?? route.estimateUsd;
  const how = (x: DraftVersion) => x.how.replace(/[.\s]+$/, '');
  // Rendered at the surface root: above every panel, and still inside the element that carries the theme's colour variables.
  const [host, setHost] = useState<Element | null>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  useEffect(() => setHost(anchor.current?.closest('[data-testid="surface"]') ?? document.body), []);
  const dialog = (
    <div className="obj-approval-backdrop" onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
    <section ref={box} tabIndex={-1} className="obj-approval" role="dialog" aria-modal="true" aria-label="Approve the picture" data-testid="picture-approval">
      <header className="obj-approval-head">
        <h5 className="obj-h">Approve the picture: {s.prompt.slice(0, 80)}</h5>
        <button type="button" className="dc-btn" onClick={onClose} aria-label="Close and keep the picture for later" title="Close (Esc). The picture is kept.">
          ✕
        </button>
      </header>
      <div className="obj-approval-body">
      <div className="obj-approval-picture">
      {v ? (
        <figure className="obj-draft">
          <img src={v.url} alt={`Version ${v.n} of "${s.prompt}": ${how(v)}, by ${v.draft.modelLabel}`} data-testid="picture-draft" />
          <figcaption className="obj-dim">
            Version {v.n}: {how(v)}. {v.draft.modelLabel}, about {usd(v.draft.costUsd)}.
          </figcaption>
        </figure>
      ) : (
        <div className="obj-draft obj-draft-empty" aria-hidden="true" />
      )}
      {s.versions.length > 1 && (
        <div className="obj-versions" role="group" aria-label="Versions">
          {s.versions.map((x) => (
            <button key={x.n} type="button" className="obj-version" aria-pressed={x.n === s.selected} aria-label={`Show version ${x.n}: ${how(x)}`} onClick={() => drafting.select(x.n)}>
              <img src={x.url} alt="" />
              <span>{x.n}</span>
            </button>
          ))}
        </div>
      )}
      </div>
      <div className="obj-approval-side">
      <p className="obj-dim">
        Nothing 3D has been made yet. This picture is what the 3D model will see{pick ? ` (${pick.label})` : ''}. Approve it, fix it, or draw another.
      </p>
      {v && <CheckLine v={v} onRetry={() => void drafting.check(v.n)} />}
      {s.busy && (
        <p className="obj-busy" role="status" data-testid="picture-busy">
          {s.busy[0]!.toUpperCase() + s.busy.slice(1)}…{' '}
          <button type="button" className="dc-btn obj-link" onClick={() => drafting.cancel()}>
            Cancel
          </button>
        </p>
      )}
      {s.error && <p className="film-error" role="alert">{s.error}</p>}
      {v && (svc.fixers?.length ?? 0) > 0 && (
        <div className="obj-fix">
          <Field label="Fix it: what should change? (optional)">
            <textarea rows={2} maxLength={1000} value={instruction} placeholder="Show the whole chair, legs included" onChange={(e) => setInstruction(e.target.value)} />
          </Field>
          <div className="obj-fixers" role="group" aria-label="Fix with">
            {svc.fixers!.map((f) => {
              const k = svc.keys.find((x) => x.id === f.key);
              const missing = k && !k.access().hasKey ? `Add your ${k.label} to use ${f.label}.` : null;
              return (
                <span key={f.id} className="obj-fixer">
                  <button type="button" className="dc-btn" disabled={!!s.busy || !!missing} onClick={() => void drafting.fix(f.id, instruction)} aria-describedby={missing ? `fix-why-${f.id}` : undefined}>
                    Fix with {f.label} ({usd(f.estimateUsd)})
                  </button>
                  {missing && (
                    <small id={`fix-why-${f.id}`} className="obj-dim">
                      {missing}
                    </small>
                  )}
                </span>
              );
            })}
          </div>
        </div>
      )}
      <p className="obj-dim" data-testid="picture-spent">
        Spent on pictures so far: about {usd(s.spentUsd)}.
      </p>
      <div className="obj-approve-actions">
        <button type="button" className="dc-btn obj-go" disabled={!v || !!s.busy} onClick={() => drafting.approve({ choice: pick?.id, prefer, dispatch })}>
          Approve and make the 3D {OBJECT_KIND_LABEL[route.output[0] ?? 'splat'].toLowerCase()} (about {usd(cost3d)})
        </button>
        <button type="button" className="dc-btn" disabled={!!s.busy} onClick={() => void drafting.redraw()}>
          Draw again ({usd(route.draft?.estimateUsd ?? 0)})
        </button>
        <button type="button" className="dc-btn" onClick={() => drafting.discard()}>
          Discard
        </button>
      </div>
      </div>
      </div>
    </section>
    </div>
  );
  return (
    <>
      <span ref={anchor} hidden />
      {host && createPortal(dialog, host)}
    </>
  );
}

function Jobs({ svc, jobs }: { svc: ObjectService; jobs: readonly GenJob[] }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!generation.running()) return;
    const t = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [jobs]);
  const mine = jobs.slice(-4).reverse();
  if (!mine.length) return null;
  return (
    <ul className="obj-jobs" aria-label="3D generation runs" data-testid="object-jobs">
      {mine.map((j) => (
        <li key={j.id} className="obj-job" data-state={j.state}>
          <span>
            <strong>{svc.routes.find((r) => r.route === j.route)?.label ?? j.route}</strong>: {j.prompt.slice(0, 60)}
            <br />
            <small role="status">{j.state === 'running' ? `${j.words}… ${Math.round(((j.endedAt ?? Date.now()) - j.startedAt) / 1000)} s` : j.state === 'done' ? (j.placed ?? 'Saved to the library.') : j.error}</small>
          </span>
          {j.state === 'running' ? (
            <button type="button" className="dc-btn" onClick={() => generation.cancel(j.id)}>
              Cancel
            </button>
          ) : (
            <button type="button" className="dc-btn" onClick={() => generation.dismiss(j.id)} aria-label="Dismiss this run">
              ✕
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function GenerateTab({ where, dispatch }: { where: { x: number; y: number } | null; dispatch: SurfaceDispatch }) {
  const svc = objectLibrary.service();
  useKeys(svc);
  const jobs = useSyncExternalStore(generation.subscribe, generation.jobs);
  const draft = useSyncExternalStore(drafting.subscribe, drafting.session);
  const [route, setRoute] = useState<ObjectRoute>(() => draft?.route ?? svc?.routes[0]?.route ?? 'text-splat');
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [prompt, setPrompt] = useState(() => draft?.prompt ?? '');
  const [picture, setPicture] = useState<{ input: ObjectImageInput; url: string; name: string } | null>(null);
  const [prefer, setPrefer] = useState<ObjectKind>('splat');
  const [photo, setPhoto] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  // The approval dialog is open while a picture waits, unless the person closed it (it reopens for each new picture session).
  const [shown, setShown] = useState<number | null>(null);
  const groupName = useId();
  useEffect(() => {
    let live = true;
    void svc?.blockedReason().then((b) => live && setBlocked(b));
    return () => {
      live = false;
    };
  }, [svc]);
  useEffect(() => () => void (picture && URL.revokeObjectURL(picture.url)), [picture]);

  if (!svc) return <p className="obj-dim">Making 3D objects from words or pictures is not part of this build. Import a file or add a shape instead.</p>;
  const info = svc.routes.find((r) => r.route === route) ?? svc.routes[0]!;
  const choice = choices[info.route] ?? info.choices?.[0]?.id;
  const pick = info.choices?.find((c) => c.id === choice);
  const fromPicture = route === 'image' || route === 'image-cutout';
  const both = info.output.length > 1;
  const missingKey = info.keys.map((k) => svc.keys.find((s) => s.id === k)).find((s) => s && !s.access().hasKey);
  const ownDraft = draft && draft.route === info.route ? draft : null;

  const start = () => {
    setProblem(null);
    if (missingKey) return setProblem(`Add your ${missingKey.label} first.`);
    if (fromPicture && !picture) return setProblem('Choose a picture first.');
    if (!prompt.trim() && route !== 'image') return setProblem(route === 'image-cutout' ? 'Say which object to pick out, in a word or two (for example "chair").' : 'Describe the object first.');
    if (info.draft) return drafting.start({ route: info.route, prompt: prompt.trim(), place: where });
    // A picture without a name is called after its file in the library.
    const words = prompt.trim() || (picture?.name.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').trim() ?? '');
    generation.start({ route, prompt: words, image: fromPicture ? picture?.input : undefined, photo: route === 'image' && !info.choices ? photo : undefined, choice, place: where, prefer: info.output.includes(prefer) ? prefer : (info.output[0] ?? 'splat'), dispatch });
  };
  const price = (r: ObjectRouteInfo) => (r.draft ? `Picture about ${usd(r.draft.estimateUsd)}, then 3D about ${usd(r.estimateUsd)}` : `About ${usd(r.estimateUsd)}`);
  return (
    <div className="obj-generate">
      {blocked && <p className="film-error" role="alert">{blocked}</p>}
      {svc.notice && (
        <p className="obj-notice" data-testid="object-notice">
          {svc.notice}
        </p>
      )}
      <fieldset className="obj-routes">
        <legend>Make it from</legend>
        {svc.routes.map((r) => (
          <label key={r.route} className="obj-route">
            <input type="radio" name={`${groupName}-route`} checked={route === r.route} onChange={() => setRoute(r.route)} />
            <span>
              <strong>{r.label}</strong> <small className="obj-dim">{price(r)}. {r.note}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {info.choices && info.choices.length > 1 && (
        <fieldset className="obj-routes">
          <legend>Make the 3D {OBJECT_KIND_LABEL[info.output[0] ?? 'splat'].toLowerCase()} with</legend>
          {info.choices.map((c) => (
            <label key={c.id} className="obj-route">
              <input type="radio" name={`${groupName}-choice`} checked={choice === c.id} onChange={() => setChoices({ ...choices, [info.route]: c.id })} />
              <span>
                <strong>{c.label}</strong>{' '}
                <small className="obj-dim">
                  About {usd(c.estimateUsd)}, {about(c.typicalSeconds)}. {c.note}
                </small>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {fromPicture && (
        <Field label={route === 'image' ? 'Picture of one object' : 'Picture'}>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              const r = await pictureInput(f);
              if (typeof r === 'string') return setProblem(r);
              setProblem(null);
              setPicture({ input: r, url: URL.createObjectURL(new Blob([r.bytes as unknown as BlobPart], { type: r.type })), name: f.name });
            }}
          />
        </Field>
      )}
      {fromPicture && picture && <img src={picture.url} alt={`Chosen picture: ${picture.name}`} className="obj-thumb" />}
      {route === 'image' && !info.choices && (
        <label className="obj-remember">
          <input type="checkbox" checked={photo} onChange={(e) => setPhoto(e.target.checked)} /> This is a photograph (not a render or a generated picture)
        </label>
      )}
      {!ownDraft && (
        <Field label={route === 'image' ? 'Name (optional)' : route === 'image-cutout' ? 'Which object to pick out? (a word or two, e.g. "chair")' : 'Describe the object'}>
          {fromPicture ? (
            <input type="text" maxLength={120} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          ) : (
            <textarea rows={3} maxLength={1000} value={prompt} placeholder="A weathered wooden treasure chest with iron bands" onChange={(e) => setPrompt(e.target.value)} />
          )}
        </Field>
      )}
      {both && (
        <fieldset className="obj-prefer">
          <legend>Put on the stage</legend>
          {(['splat', 'mesh'] as const).map((k) => (
            <label key={k}>
              <input type="radio" name={`${groupName}-prefer`} checked={prefer === k} onChange={() => setPrefer(k)} /> The {OBJECT_KIND_LABEL[k].toLowerCase()}
            </label>
          ))}
          <small className="obj-dim">Both go into the library.</small>
        </fieldset>
      )}
      <KeysBox svc={svc} route={info} />
      {ownDraft ? (
        <>
          <p className="obj-waiting" role="status">
            {ownDraft.busy ? `${ownDraft.busy[0]!.toUpperCase()}${ownDraft.busy.slice(1)}…` : 'A picture is waiting for your approval.'} <q>{ownDraft.prompt}</q>{' '}
            <button type="button" className="dc-btn" onClick={() => setShown(ownDraft.id)}>
              Show the picture
            </button>
          </p>
          {shown !== -ownDraft.id && <PictureApproval s={ownDraft} svc={svc} route={info} choice={choice} prefer={prefer} dispatch={dispatch} onClose={() => setShown(-ownDraft.id)} />}
        </>
      ) : (
        <button type="button" className="dc-btn obj-go" onClick={start} disabled={!!blocked}>
          {info.draft ? `Draw the picture (about ${usd(info.draft.estimateUsd)})` : `${info.label} (about ${usd(pick?.estimateUsd ?? info.estimateUsd)})`}
        </button>
      )}
      <small className="obj-dim">
        {info.draft ? 'You see the picture before anything 3D is made. ' : ''}
        {where ? `When the object is ready it is placed at (${fmt(where.x)}, ${fmt(where.y)}) and kept in the library.` : 'When the object is ready it goes into the library.'} You can close this panel meanwhile. Results are labelled {svc.sourceLabel}.
      </small>
      {problem && <p className="film-error" role="alert">{problem}</p>}
      <Jobs svc={svc} jobs={jobs} />
    </div>
  );
}
