import { createCore, createCounterIds, createMemoryStore, createStorageStore, type Core, type EventStore, type StorageLike } from '@directorcraft/core';
import { preloadFilmAssets, registerFilm } from '@directorcraft/domain-film';
import { DirectorSurface, THEME_IDS, type ThemeId } from '@directorcraft/surface';
import { withTimelineWidget } from '@directorcraft/widget-timeline';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import './app.css';

/**
 * FilmCraft as its own app, built only from the skeleton's public entries: core (dispatcher, journal), surface (RTS controls),
 * the film domain and the optional timeline widget. No other domain and no add-on (picture or 3D services) is composed here,
 * so it runs offline with no account and no key.
 */
const JOURNAL_KEY = 'filmcraft:journal';
const THEME_KEY = 'filmcraft:theme';
const THEME_LABEL: Record<ThemeId, string> = { 'skeleton-crew': 'Skeleton Crew', neutral: 'Neutral' };

function storage(): StorageLike | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** Command ids restart at 1 on each load, so seed the counter above the highest id already in the journal (INV-011). */
function seededIds(store: EventStore) {
  let max = 0;
  for (const e of store.load()) for (const m of JSON.stringify(e).matchAll(/"(?:commandId|undoId)":"[A-Za-z]+-(\d+)"/g)) max = Math.max(max, Number(m[1]));
  return createCounterIds(max + 1);
}

function openCore(): Core {
  const ls = storage();
  const store = ls ? createStorageStore(ls, JOURNAL_KEY) : createMemoryStore();
  return createCore({ registrations: [withTimelineWidget(registerFilm())], clock: { now: () => Date.now() }, ids: seededIds(store), store });
}

function App() {
  const [session, setSession] = useState<{ core: Core; n: number }>(() => ({ core: openCore(), n: 0 }));
  const [theme, setTheme] = useState<ThemeId>(() => {
    const saved = storage()?.getItem(THEME_KEY) as ThemeId | null | undefined;
    return saved && THEME_IDS.includes(saved) ? saved : 'skeleton-crew';
  });
  const pickTheme = (t: ThemeId) => {
    setTheme(t);
    storage()?.setItem(THEME_KEY, t);
  };
  // Reset (R-m): the surface confirms and offers the journal export first; then a new session starts with a new core.
  const reset = () =>
    void session.core.settled().then(() => {
      storage()?.removeItem(JOURNAL_KEY);
      setSession((s) => ({ core: openCore(), n: s.n + 1 }));
    });
  return (
    <main className="app" data-theme-id={theme}>
      <header className="app-header">
        <h1>FilmCraft</h1>
        <span className="app-tag">Block a shot with RTS controls. Built on the DirectorCraft skeleton.</span>
        <span className="app-theme" role="group" aria-label="Theme">
          {THEME_IDS.map((t) => (
            <button key={t} type="button" aria-pressed={t === theme} onClick={() => pickTheme(t)}>
              {THEME_LABEL[t]}
            </button>
          ))}
        </span>
      </header>
      <section className="app-body">
        <DirectorSurface key={session.n} core={session.core} theme={theme} onReset={reset} resetLabel="Reset shot" />
      </section>
      <footer className="app-footer">Runs in this browser. The shot is saved here and replays from its journal.</footer>
    </main>
  );
}

preloadFilmAssets();
createRoot(document.getElementById('root')!).render(<App />);
