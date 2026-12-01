import type { Core, StorageHealth } from '@directorcraft/core';
import { useEffect, useState } from 'react';

/** Re-reads core's read-only `storageHealth()` on every core notification and once a second (a failed save changes no state, so nothing else would tell us). */
export function useStorageHealth(core: Core): StorageHealth {
  const [health, setHealth] = useState(() => core.storageHealth());
  useEffect(() => {
    const read = () => setHealth((prev) => {
      const next = core.storageHealth();
      return prev.status === next.status && prev.quarantined === next.quarantined && prev.skipped === next.skipped && prev.readOnly === next.readOnly && prev.unsavedRejections === next.unsavedRejections && prev.message === next.message ? prev : next;
    });
    read();
    const off = core.subscribe(read);
    const t = setInterval(read, 1000);
    return () => {
      off();
      clearInterval(t);
    };
  }, [core]);
  return health;
}

/** Plain-language banner for a failing or damaged journal (X7). Hidden when storage is healthy. */
const seenKey = (domain: string) => `dc:banner-seen:${domain}`;
const readSeen = (domain: string): string | null => {
  try {
    return window.localStorage.getItem(seenKey(domain));
  } catch {
    return null;
  }
};

export function StorageBanner({ health, domain, onRetry }: { health: StorageHealth | undefined; domain?: string; onRetry?: () => void | Promise<void> }) {
  const [dismissed, setDismissed] = useState<string | null>(() => (domain ? readSeen(domain) : null));
  if (!health || health.status === 'ok') return null;
  // A store that stopped writing because a write failed can try again; one that refuses on purpose (a newer version, another tab) cannot.
  const canRetry = !!onRetry && health.status === 'failed' && !/newer version|another browser tab/.test(health.message ?? '');
  const n = health.quarantined;
  const k = health.skipped ?? 0;
  // A journal the store refuses to write on purpose (newer version, changed in another tab) is not a full disk: say what the store said (F-8).
  const text = health.readOnly
    ? `Changes are not being saved: ${health.message ?? 'the saved journal is read-only'}. What is saved was left untouched.${canRetry ? ' Free browser storage, then press Try again. A game in progress is paused until saving works.' : ''}`
    : health.status === 'failed'
      ? `Changes are not being saved${health.message ? `: ${health.message}` : ''}. Free browser storage, then ${onRetry ? 'press Try again (or reload)' : 'reload'}; the last saved state is kept.${onRetry ? ' A game in progress is paused until saving works.' : ''}`
      : [
          n > 0 ? `${n} saved record${n === 1 ? ' was' : 's were'} unreadable and set aside; the rest of your work was restored.` : '',
          k > 0 ? `${k} saved record${k === 1 ? ' could' : 's could'} not be applied and ${k === 1 ? 'was' : 'were'} skipped; the rest of your work was restored. Reset offers an export of the saved text first.` : '',
        ]
          .filter(Boolean)
          .join(' ');
  // Records already set aside are a report, not a fault: the person can dismiss it. It comes back only if the text changes (new damage).
  // A failing or read-only store cannot be dismissed: changes are not being saved.
  const dismissable = !!domain && !health.readOnly && health.status !== 'failed';
  if (dismissable && dismissed === text) return null;
  return (
    <div role="alert" className="host-storage-banner" data-testid="storage-banner" data-status={health.status}>
      {text}
      {canRetry && (
        <button type="button" data-testid="storage-banner-retry" style={{ marginLeft: 8 }} onClick={() => void onRetry()}>
          Try again
        </button>
      )}
      {dismissable && (
        <button
          type="button"
          data-testid="storage-banner-dismiss"
          style={{ marginLeft: 8 }}
          onClick={() => {
            try {
              window.localStorage.setItem(seenKey(domain), text);
            } catch {
              /* storage unavailable: hide for this page load only */
            }
            setDismissed(text);
          }}
        >
          Dismiss
        </button>
      )}
    </div>
  );
}
