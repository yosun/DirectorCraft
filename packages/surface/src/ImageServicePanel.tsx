import { useEffect, useId, useState, useSyncExternalStore, type ReactElement } from 'react';

/**
 * What the connection panel needs from a picture service. It is the shape of `ImageService` in `@directorcraft/shared`, written out here
 * so the surface imports no other package: any `ImageService` satisfies it as it is.
 */
export interface ImageServiceLike {
  readonly modelLabel: string;
  readonly keyLabel: string;
  access(): { readonly hasKey: boolean; readonly remembered: boolean };
  subscribe(fn: () => void): () => void;
  saveKey(key: string, remember: boolean): string | null;
  forgetKey(): void;
  blockedReason(): Promise<string | null>;
}

const NO_ACCESS = { hasKey: false, remembered: false } as const;

/**
 * The same "Picture service" box for every vertical that draws pictures: what draws them, a key field, remember and forget, and the plain
 * reason when this page's security policy blocks the service. Nothing is called until a person saves a key; this panel itself sends nothing.
 * Colours come from the theme variables (INV-015).
 */
export function ImageServicePanel({ service, onError, className }: { service: ImageServiceLike; onError?: (words: string) => void; className?: string }): ReactElement {
  const uid = useId();
  const access = useSyncExternalStore(service.subscribe, service.access, () => NO_ACCESS);
  const [draft, setDraft] = useState('');
  const [remember, setRemember] = useState(false);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let live = true;
    void service.blockedReason().then((r) => live && setBlocked(r), () => live && setBlocked(null));
    return () => {
      live = false;
    };
  }, [service]);
  const say = (words: string) => {
    setProblem(words);
    onError?.(words);
  };
  return (
    <section className={`dc-imgsvc ${className ?? ''}`.trim()} aria-label="Picture service" data-testid="image-service">
      <h4 className="dc-imgsvc-h">Picture service</h4>
      <small className="dc-imgsvc-dim">
        Pictures are drawn by {service.modelLabel} with your own key. Nothing is sent until you press a draw button, and each button shows an estimate; the provider's real price can differ.
      </small>
      {blocked && (
        <small role="alert" className="dc-imgsvc-bad" data-testid="image-service-blocked">
          {blocked}
        </small>
      )}
      {access.hasKey ? (
        <div className="dc-imgsvc-row">
          <span data-testid="image-service-key-state">{access.remembered ? `${service.keyLabel} saved in this browser.` : `${service.keyLabel} kept until this tab closes.`}</span>
          <button type="button" className="dc-btn" onClick={() => service.forgetKey()}>
            Forget key
          </button>
        </div>
      ) : (
        <form
          className="dc-imgsvc-row"
          onSubmit={(e) => {
            e.preventDefault();
            const p = service.saveKey(draft, remember);
            if (p) return say(p);
            setProblem('');
            setDraft('');
          }}
        >
          <label htmlFor={`${uid}-key`}>{service.keyLabel}</label>
          <input id={`${uid}-key`} type="password" autoComplete="off" spellCheck={false} value={draft} onChange={(e) => setDraft(e.target.value)} className="dc-imgsvc-input" />
          <label className="dc-imgsvc-inline">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember in this browser
          </label>
          <button type="submit" className="dc-btn" disabled={!draft.trim()}>
            Save key
          </button>
        </form>
      )}
      {problem && (
        <small role="alert" className="dc-imgsvc-bad">
          {problem}
        </small>
      )}
    </section>
  );
}
