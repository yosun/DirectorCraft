import { useEffect, useState, type ReactNode } from 'react';
import type { RtsSession } from './registry';
import { leaveSession, mountSession } from './session';

/**
 * Runs the game loop of an RTS domain for as long as its surface is shown, and only then. Mounting loads the game found in the journal and
 * starts the animation frames; leaving (a domain switch, a reload of the page tree) pauses the game in the journal and stops the loop, so
 * a hidden domain never plays behind the other one and comes back paused and resumable. The surface is rendered only after the game is
 * loaded, so its first frame already shows the saved game.
 */
export function RtsGate({ session, children }: { session: RtsSession; children: (tick: () => number | undefined) => ReactNode }) {
  const [ready, setReady] = useState(session.mounted !== null);
  useEffect(() => {
    mountSession(session);
    setReady(true);
    return () => leaveSession(session, { pause: true });
  }, [session]);
  return ready ? <>{children(() => session.mounted?.tick())}</> : <div className="host-loading" role="status" data-testid="rts-loading">Loading the game…</div>;
}
