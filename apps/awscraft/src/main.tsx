import { createCore, createCounterIds, createMemoryStore, createStorageStore, type Core, type EventStore, type StorageLike } from '@directorcraft/core';
import { registerAws } from '@directorcraft/domain-aws';
import { DirectorSurface, THEME_IDS, type ThemeId } from '@directorcraft/surface';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import './app.css';

/**
 * AWSCraft as its own app, built only from the skeleton's public entries: core (dispatcher, journal, jobs, observations), surface
 * (RTS controls, build palette) and the AWS domain with its Local simulator. No other domain, no timeline and no add-on is composed
 * here, so it runs offline with no AWS account and no credentials.
 */
const JOURNAL_KEY = 'awscraft:journal';
const THEME_KEY = 'awscraft:theme';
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
  return createCore({ registrations: [registerAws()], clock: { now: () => Date.now() }, ids: seededIds(store), store });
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
        <h1>AWSCraft</h1>
        <span className="app-tag">AWS architecture as an RTS base. Built on the DirectorCraft skeleton.</span>
        <span className="app-theme" role="group" aria-label="Theme">
          {THEME_IDS.map((t) => (
            <button key={t} type="button" aria-pressed={t === theme} onClick={() => pickTheme(t)}>
              {THEME_LABEL[t]}
            </button>
          ))}
        </span>
      </header>
      <section className="app-body">
        <DirectorSurface key={session.n} core={session.core} theme={theme} onReset={reset} resetLabel="Reset" />
      </section>
      <footer className="app-footer">Local simulator: no AWS account is used. Results come from simulated observations and replay from the journal.</footer>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
