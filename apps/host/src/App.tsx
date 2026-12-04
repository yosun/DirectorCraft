import { createCore, createMemoryStore, createStorageStore, JOURNAL_VERSION, type Core } from '@directorcraft/core';
import { createSurfaceFixtureDomain, createSurfaceViewState, DirectorSurface, THEME_IDS, type SurfaceViewState, type ThemeId } from '@directorcraft/surface';
import { lazy, Suspense, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { accountWanted, onAccountWanted, wantAccount } from './account/bridge';
import { NOT_CONFIGURED_WORDS, platformConfig } from './account/config';
import { DOMAINS, type DomainEntry, type RegisterFactory } from './domains';
import { seededIds } from './ids';
import { Loadable } from './Loadable';
import { clearDomainStorage, downloadText, readHostPrefs, readRawStored, readSavedView, writeHostPrefs, writeSavedView } from './persist';
import { Drawer } from './rts/Drawer';
import type { HostedAccess } from './rts/artStudio';
import { hashWarning, onRtsRequest, sessions, type RtsSession } from './rts/registry';
import { StorageBanner, useStorageHealth } from './StorageBanner';
import type { PendingLoad } from './rts/RtsDialogs';
import './host.css';
import './hostStatus.css';

/**
 * `?fixture=1` adds the surface test domain to the switcher (used by the surface e2e specs). It exists only in the dev server and in
 * builds made with VITE_DC_FIXTURE=1 (the e2e build); the deployed build has no such domain (F-10).
 */
const FIXTURE_ENABLED = import.meta.env.DEV || import.meta.env.VITE_DC_FIXTURE === '1';
const FIXTURE: DomainEntry = { id: 'fx', label: 'Fixture', load: async () => () => createSurfaceFixtureDomain() };
const entries = (): readonly DomainEntry[] => (FIXTURE_ENABLED && new URLSearchParams(location.search).has('fixture') ? [...DOMAINS, FIXTURE] : DOMAINS);

// RTS tools are separate chunks: the three other domains' routes never load them.
const FilesDrawer = lazy(() => import('./rts/RtsDialogs').then((m) => ({ default: m.FilesDrawer })));
const LoadConfirm = lazy(() => import('./rts/RtsDialogs').then((m) => ({ default: m.LoadConfirm })));
const ArtDrawer = lazy(() => import('./rts/ArtDrawer'));
// Accounts are one more chunk, loaded only when the person opens Account or chooses Hosted in the Art Studio. It holds Clerk. The default page never imports it.
// The account add-on is optional: a checkout without `account/AccountRoot.tsx` (the public repository) builds and runs with accounts off,
// exactly like a build with no publishable key.
interface AccountRootProps {
  readonly publishableKey: string;
  readonly apiBase: string;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly returnedFrom?: 'success' | 'cancelled' | undefined;
}
const loadAccountRoot = import.meta.glob<{ default: ComponentType<AccountRootProps> }>('./account/AccountRoot.tsx')['./account/AccountRoot.tsx'];
const AccountRoot = loadAccountRoot ? lazy(loadAccountRoot) : undefined;

/**
 * Where Stripe (`?checkout=success|cancelled`) and the sign-in service (`?account=open`) send a person back to. Read once, then removed from the
 * address. Either one means "show the Account panel".
 */
function readAccountReturn(): { checkout: 'success' | 'cancelled' | undefined; open: boolean } {
  const q = new URLSearchParams(location.search);
  const v = q.get('checkout');
  const checkout = v === 'success' || v === 'cancelled' ? v : undefined;
  const open = checkout !== undefined || q.get('account') === 'open';
  if (!open) return { checkout: undefined, open: false };
  q.delete('checkout');
  q.delete('account');
  const rest = q.toString();
  history.replaceState(history.state, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`);
  return { checkout, open };
}

/** Loaded with the first RTS domain; the surface of an RTS domain is only rendered after this exists. */
let rtsMods: { session: typeof import('./rts/session'); Gate: typeof import('./rts/RtsGate').RtsGate } | undefined;

function storage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** R-i: one core instance per domain registration (registered fresh), one event store per domain. The switcher swaps the instance. */
const cores = new Map<string, Core>();
const viewStates = new Map<string, SurfaceViewState>();
const loading = new Map<string, Promise<Core>>();
/**
 * Loads the domain chunk, then creates its core. `window.__dc` appears when DirectorSurface mounts for the active domain,
 * i.e. after this promise resolves and React commits (the e2e suite waits for `window.__dc`, never for a fixed delay).
 * Failures are not cached, so Retry re-imports.
 */
function loadCore(entry: DomainEntry): Promise<Core> {
  const have = cores.get(entry.id);
  if (have) return Promise.resolve(have);
  let p = loading.get(entry.id);
  if (!p) {
    p = (entry.rts ? loadRtsCore(entry) : entry.load().then((register) => openCore(entry, register))).then((c) => {
      cores.set(entry.id, c);
      return c;
    });
    loading.set(entry.id, p);
    p.then(
      () => loading.delete(entry.id),
      () => loading.delete(entry.id),
    );
  }
  return p;
}

function openCore(entry: DomainEntry, register: RegisterFactory): Core {
  const ls = storage();
  // Clock is injected; the host owns wall-clock time.
  const store = ls ? createStorageStore(ls, `dc:journal:${entry.id}`) : createMemoryStore();
  return createCore({ registrations: [register()], clock: { now: () => Date.now() }, ids: seededIds(store), store });
}

/** An RTS domain: the journal goes to IndexedDB (async preload), the game loop is started later by `RtsGate` when the surface shows. */
async function loadRtsCore(entry: DomainEntry): Promise<Core> {
  const [register, session, gate] = await Promise.all([entry.load(), import('./rts/session'), import('./rts/RtsGate')]);
  rtsMods = { session, Gate: gate.RtsGate };
  return (await session.openRtsSession(entry.id, register)).core;
}
const lastSaved = new Map<string, string>();
/** Writes the view when it changed. Called for playhead/widget changes (subscription) and by the surface's onSelectionChange. */
function persistView(id: string, vs: SurfaceViewState): void {
  if (viewStates.get(id) !== vs) return; // a reset replaced this object: never write its leftovers back
  const d = vs.get();
  const view = { selection: d.selection, playhead: d.playhead, openWidgets: d.openWidgets };
  const text = JSON.stringify(view);
  if (lastSaved.get(id) === text) return;
  lastSaved.set(id, text);
  writeSavedView(storage(), id, view);
}

/** Selection, groups, playhead, open widgets live above the theme and the core swap, and are restored after a reload. */
function viewStateFor(id: string): SurfaceViewState {
  let v = viewStates.get(id);
  if (!v) {
    const vs = createSurfaceViewState(id, storage());
    const saved = readSavedView(storage(), id);
    // Selection is restored by the surface itself (initialSelection), which drops ids that no longer exist.
    if (saved) vs.set({ playhead: saved.playhead, openWidgets: saved.openWidgets });
    vs.subscribe(() => persistView(id, vs));
    viewStates.set(id, vs);
    v = vs;
  }
  return v;
}

/** Forgets everything the page holds for a domain's session: cached core, view state, stored view, groups and camera. */
function dropDomain(id: string): void {
  lastSaved.delete(id);
  viewStates.delete(id); // first, so nothing the old surface does while unmounting is written back
  cores.delete(id);
  sessions.delete(id);
  clearDomainStorage(storage(), id);
}

/**
 * Reset = a new session (R-m): wait until the old core has no pending adapter work, forget the domain's stored journal,
 * groups and view, drop the cached core and view state. The caller remounts, which loads a fresh core and restarts the id sequence.
 * For an RTS domain this is also "New skirmish" (one game per journal, G-RTS-124): the game loop is stopped first and the IndexedDB
 * journal is emptied; if that fails the game stays as it was and the answer says why.
 */
async function resetDomain(id: string, core: Core): Promise<string | undefined> {
  await core.settled();
  const s = sessions.get(id);
  if (s && rtsMods) {
    rtsMods.session.leaveSession(s, { pause: false });
    const failed = await rtsMods.session.clearSessionStore(s);
    if (failed) return failed;
  }
  dropDomain(id);
  return undefined;
}

/** Load a saved game into an RTS domain: stop the loop, replace the journal (the old game is put back if that fails), drop the session so it opens fresh. */
async function loadSavedGame(id: string, save: PendingLoad['save']): Promise<string | undefined> {
  const s = sessions.get(id);
  if (!s || !rtsMods) return 'This game is not ready yet. Wait a moment and try again.';
  await s.core.settled();
  rtsMods.session.leaveSession(s, { pause: false });
  const failed = await rtsMods.session.replaceJournal(s, save);
  if (failed) return failed;
  dropDomain(id);
  return undefined;
}

/** Start over on the load-error screen: forget everything stored for the domain and every cached object built from it. */
function startOverDomain(id: string): void {
  lastSaved.delete(id);
  viewStates.delete(id);
  cores.delete(id);
  loading.delete(id);
  clearDomainStorage(storage(), id);
}

function exportRawStored(id: string): void {
  downloadText(`directorcraft-${id}-saved-data.json`, JSON.stringify({ format: 'directorcraft-raw-storage', domain: id, raw: readRawStored(storage(), id) }, null, 2));
}

function Banner({ core, domain, onRetry }: { core: Core; domain: string; onRetry?: () => Promise<void> }) {
  return <StorageBanner health={useStorageHealth(core)} domain={domain} {...(onRetry ? { onRetry } : {})} />;
}

/** One plain sentence about how the page opened or changed storage; the person can dismiss it. */
function HostNotice({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return (
    <div role="status" className="host-notice" data-testid="host-notice">
      {text}
      <button type="button" data-testid="host-notice-dismiss" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}

/** The stored text for Reset's export. An IndexedDB journal is exported as its readable events; one the page cannot read at all gives no export (so no Reset). */
function rawStoredFor(s: RtsSession | undefined, id: string): (() => Readonly<Record<string, string | null>>) | undefined {
  if (!s || s.storeKind !== 'indexeddb') return () => readRawStored(storage(), id);
  if (s.core.storageHealth().readOnly) return undefined;
  return () => ({ journal: JSON.stringify({ version: JOURNAL_VERSION, events: s.store.load() }), quarantine: null });
}

/** Skip links (X8): the first Tab stops of the page. They move focus to the map or to the Entities list toggle, past the switcher and toolbar. */
const skipTo = (id: string) => (e: { preventDefault(): void }) => {
  e.preventDefault();
  document.getElementById(id)?.focus();
};

const THEME_LABEL: Record<ThemeId, string> = { 'skeleton-crew': 'Skeleton Crew', neutral: 'Neutral' };

export function App() {
  const list = entries();
  const [prefs] = useState(() =>
    readHostPrefs(storage(), list.map((d) => d.id), THEME_IDS),
  );
  // `?domain=<id>` opens that domain directly (a link to AWSCraft never downloads FilmCraft's three.js); otherwise the last one used, else the first.
  const [active, setActive] = useState(() => {
    const linked = new URLSearchParams(location.search).get('domain');
    return linked && list.some((d) => d.id === linked) ? linked : (prefs.domain ?? list[0]!.id);
  });
  const [theme, setTheme] = useState<ThemeId>((prefs.theme as ThemeId | undefined) ?? 'skeleton-crew');
  const entry = list.find((d) => d.id === active) ?? list[0]!;
  const [epochs, setEpochs] = useState<Record<string, number>>({});
  const [drawer, setDrawer] = useState<'files' | 'art' | null>(null);
  const [pending, setPending] = useState<PendingLoad | null>(null);
  const [notices, setNotices] = useState<Record<string, string>>({});
  const [, setOpened] = useState(0);
  // A domain may replace the footer's provenance line while it holds a verified live result (CrewCraft Live; X12). Null keeps the default.
  const [provenance, setProvenance] = useState<Record<string, { label: string; why: string } | undefined>>({});
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ domain?: unknown; label?: unknown; why?: unknown }>).detail;
      if (!d || typeof d.domain !== 'string') return;
      const next = typeof d.label === 'string' && typeof d.why === 'string' ? { label: d.label, why: d.why } : undefined;
      setProvenance((p) => ({ ...p, [d.domain as string]: next }));
    };
    window.addEventListener('dc:provenance', on);
    return () => window.removeEventListener('dc:provenance', on);
  }, []);
  const [resetRequest, setResetRequest] = useState(0);
  const cfg = useMemo(() => {
    const c = platformConfig();
    return AccountRoot ? c : { ...c, publishableKey: undefined };
  }, []);
  const [returned] = useState(() => (cfg.publishableKey ? readAccountReturn() : { checkout: undefined, open: false }));
  const [accountOpen, setAccountOpen] = useState(returned.open);
  const [accountOn, setAccountOn] = useState(() => returned.open || accountWanted());
  useEffect(() => onAccountWanted(() => setAccountOn(true)), []);
  const hosted = useMemo<HostedAccess>(
    () => ({
      configured: cfg.publishableKey !== undefined,
      connect: () => wantAccount(),
      openAccount: () => {
        setDrawer(null);
        setAccountOn(true);
        setAccountOpen(true);
      },
    }),
    [cfg.publishableKey],
  );
  const bump = (id: string) => setEpochs((e) => ({ ...e, [id]: (e[id] ?? 0) + 1 }));
  const notify = (id: string, text: string | undefined) =>
    setNotices((n) => {
      const { [id]: _gone, ...rest } = n;
      return text ? { ...rest, [id]: text } : rest;
    });
  const rtsSession = entry.rts ? sessions.get(entry.id) : undefined;
  useEffect(() => writeHostPrefs(storage(), { domain: entry.id, theme }), [entry.id, theme]);
  useEffect(() => {
    setDrawer(null);
    setPending(null);
  }, [entry.id]);
  // The game's own menu asks the page to start over or to load a game; a freshly opened session lets the RTS buttons appear.
  useEffect(
    () =>
      onRtsRequest((r) => {
        if (r.type === 'session-opened') {
          setOpened((n) => n + 1);
          const s = sessions.get(r.domain);
          if (s?.notice) notify(r.domain, s.notice);
          return;
        }
        if (r.domain !== entry.id) return;
        if (r.type === 'new-skirmish') {
          // The page's Reset is "New skirmish": close the game menu and ask the surface to open its Reset dialog (it confirms and offers the export).
          viewStateFor(entry.id).set({ overlay: null, overlayPauses: false });
          setResetRequest((n) => n + 1);
        } else {
          const s = sessions.get(entry.id);
          if (!s) return;
          if (!s.handle.runtime.hasGame()) void applyLoad(entry.id, r.save);
          else setPending({ save: r.save, warning: hashWarning(r.save, s), from: 'the saved game' });
        }
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entry.id],
  );
  const applyLoad = async (id: string, save: PendingLoad['save']): Promise<string | undefined> => {
    const failed = await loadSavedGame(id, save);
    bump(id); // a failed load put the old game back: mount it again
    if (!failed) {
      setPending(null);
      setDrawer(null);
    }
    return failed;
  };
  const surfaceFor = (core: Core, tick?: () => number | undefined): ReactNode => (
    <DirectorSurface
      key={entry.id}
      core={core}
      theme={theme}
      viewState={viewStateFor(entry.id)}
      initialSelection={readSavedView(storage(), entry.id)?.selection}
      onSelectionChange={() => persistView(entry.id, viewStateFor(entry.id))}
      resetRequest={resetRequest}
      resetLabel={entry.rts ? 'New skirmish' : entry.id === 'film' ? 'Reset shot' : 'Reset'}
      {...(rawStoredFor(rtsSession, entry.id) ? { rawStored: rawStoredFor(rtsSession, entry.id)! } : entry.rts ? {} : { rawStored: () => readRawStored(storage(), entry.id) })}
      {...(tick ? { tick } : {})}
      onReset={() =>
        void resetDomain(entry.id, core).then((failed) => {
          notify(entry.id, failed);
          bump(entry.id);
        })
      }
    />
  );
  return (
    <main className="host" data-testid="host" data-domain={entry.id} data-theme-id={theme}>
      <a className="skip-link" href="#dc-map" data-testid="skip-map" onClick={skipTo('dc-map')}>Skip to the map</a>
      <a className="skip-link" href="#dc-entities-toggle" data-testid="skip-entities" onClick={skipTo('dc-entities-toggle')}>Skip to the entity list</a>
      <header className="host-header">
        <h1 className="host-wordmark"><img src="/directorcraft.svg" width="28" height="30" alt="" />DirectorCraft</h1>
        <nav className="host-domains" aria-label="Domain switcher">
          {list.map((d) => (
            <button key={d.id} type="button" data-testid={`switch-${d.id}`} aria-pressed={d.id === entry.id} onClick={() => setActive(d.id)}>
              {d.label}
            </button>
          ))}
        </nav>
        {(rtsSession || cfg.publishableKey) && (
          <div className="host-tools">
            {rtsSession && (
              <span className="rts-tools" role="group" aria-label={`${entry.label} tools`}>
                <button type="button" data-testid="open-files" aria-haspopup="dialog" onClick={() => setDrawer('files')}>Saved games</button>
                <button type="button" data-testid="open-art" aria-haspopup="dialog" onClick={() => setDrawer('art')}>Art Studio</button>
              </span>
            )}
            {cfg.publishableKey && (
              <button type="button" data-testid="open-account" aria-haspopup="dialog" onClick={hosted.openAccount}>Account</button>
            )}
          </div>
        )}
        <span className="host-theme" data-testid="theme-switch" role="group" aria-label="Theme">
          {THEME_IDS.map((t) => (
            <button key={t} type="button" data-testid={`theme-${t}`} title={THEME_LABEL[t]} aria-label={THEME_LABEL[t]} aria-pressed={t === theme} onClick={() => setTheme(t)}>
              <span className="host-swatch" data-appearance={t} aria-hidden="true" />
              <span className="host-theme-name">{THEME_LABEL[t]}</span>
            </button>
          ))}
        </span>
      </header>
      <section className="body" data-testid="domain-body">
        <Loadable
          key={`${entry.id}:${epochs[entry.id] ?? 0}`}
          id={entry.id}
          label={entry.label}
          load={() => loadCore(entry)}
          peek={() => cores.get(entry.id)}
          {...(entry.rts ? {} : { startOver: { exportRaw: () => exportRawStored(entry.id), clear: () => startOverDomain(entry.id) } })}
        >
          {(core) => {
            const s = entry.rts ? sessions.get(entry.id) : undefined;
            const retry = s && rtsMods ? () => rtsMods!.session.retryStorage(s) : undefined;
            return (
              <>
                <Banner core={core} domain={entry.id} {...(retry ? { onRetry: retry } : {})} />
                {s && rtsMods ? <rtsMods.Gate session={s} viewState={viewStateFor(entry.id)}>{(tick) => surfaceFor(core, tick)}</rtsMods.Gate> : surfaceFor(core)}
              </>
            );
          }}
        </Loadable>
      </section>
      <footer className="host-provenance">
        <span className="host-source" data-testid="live-kiro-status">{provenance[entry.id]?.label ?? 'Live Kiro: not verified'}</span>
        <span data-testid="live-kiro-why">{provenance[entry.id]?.why ?? 'No Kiro gateway has returned a verified result, so every result is from the Local simulator.'}</span>
      </footer>
      {notices[entry.id] && <HostNotice text={notices[entry.id]!} onDismiss={() => notify(entry.id, undefined)} />}
      <Suspense fallback={null}>
        {rtsSession && drawer === 'files' && <FilesDrawer session={rtsSession} label={entry.label} onClose={() => setDrawer(null)} onPick={(p) => setPending(p)} />}
        {rtsSession && drawer === 'art' && <ArtDrawer session={rtsSession} hosted={hosted} onClose={() => setDrawer(null)} />}
        {rtsSession && pending && <LoadConfirm session={rtsSession} label={entry.label} pending={pending} onCancel={() => setPending(null)} onConfirm={() => applyLoad(entry.id, pending.save)} />}
      </Suspense>
      {accountOpen && !cfg.publishableKey && (
        <Drawer title="Account" onClose={() => setAccountOpen(false)} testId="account-drawer">
          <p className="host-note" data-testid="account-not-configured">{NOT_CONFIGURED_WORDS}</p>
        </Drawer>
      )}
      {accountOn && cfg.publishableKey && AccountRoot && (
        <Suspense fallback={accountOpen ? <div role="status" className="host-notice">Loading the account tools.</div> : null}>
          <AccountRoot publishableKey={cfg.publishableKey} apiBase={cfg.apiBase} open={accountOpen} onClose={() => setAccountOpen(false)} returnedFrom={returned.checkout} />
        </Suspense>
      )}
    </main>
  );
}
