import { ALLOWED_MODEL_IDS, ArtStudioPanel, LABEL_AI, type DrawSource } from '@directorcraft/addon-art';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { downloadText } from '../persist';
import { Drawer } from './Drawer';
import type { RtsSession } from './registry';
import { applyArt, artPackKey, hostDbOf } from './session';
import { createStudio, type HostedAccess, type Studio, type StudioEnv } from './artStudio';

/**
 * The Art Studio inside the host (G-RTS-93): the add-on's panel in a drawer, with the services composed once per domain.
 * Opening the drawer calls nothing outside this page: the studio reads the saved art pack from this browser and waits. The first call to fal
 * is behind the panel's own Generate buttons. Closing the drawer does not stop a run.
 */

const studios = new Map<string, Studio>();

export function browserStudioEnv(win: Window = window): StudioEnv {
  let ls: Storage | undefined;
  try {
    ls = win.localStorage;
  } catch {
    ls = undefined;
  }
  return { fetch: (u, i) => win.fetch(u, i), indexedDB: win.indexedDB, localStorage: ls, document: win.document, pageUrl: win.location.href, now: () => Date.now(), download: downloadText };
}

/** The studio for one RTS domain, made on first use and kept. `env` is for tests. */
export function studioFor(session: RtsSession, env: StudioEnv = browserStudioEnv(), hosted?: HostedAccess): Studio {
  let s = studios.get(session.id);
  if (!s) {
    s = createStudio({
      domain: session.id,
      ruleset: session.handle.runtime.ruleset,
      env,
      db: hostDbOf(),
      apply: (art) => applyArt(session, art),
      packKey: artPackKey(session.id),
      ...(hosted ? { hosted } : {}),
    });
    studios.set(session.id, s);
  }
  return s;
}
export const forgetStudiosForTest = (): void => studios.clear();

export function ArtDrawer({ session, onClose, studio: given, hosted }: { session: RtsSession; onClose: () => void; studio?: Studio; hosted?: HostedAccess }) {
  const studio = useMemo(() => given ?? studioFor(session, undefined, hosted), [given, session, hosted]);
  const st = useSyncExternalStore(studio.subscribe, studio.getState);
  useEffect(() => {
    void studio.start();
  }, [studio]);
  return (
    <Drawer title="Art Studio" onClose={onClose} testId="art-drawer">
      <p className="host-note" data-testid="art-note">
        {st.hosted?.source === 'hosted'
          ? "Draws the game's pictures with fal.ai through the DirectorCraft service, paid with your credit."
          : "Draws the game's pictures with fal.ai, using your own key."}{' '}
        Nothing is sent until you press a Generate button. Art made here is shown as "{LABEL_AI}"; until then the game draws its own placeholder shapes.
      </p>
      <p className="host-note">
        {st.packSlots > 0 ? `${st.packSlots} generated picture${st.packSlots === 1 ? ' is' : 's are'} in use in the game.` : 'No generated art is in use yet.'}{' '}
        {st.packSlots > 0 && (
          <button type="button" data-testid="art-remove" onClick={() => void studio.removePack()}>
            Go back to placeholder art
          </button>
        )}
      </p>
      <ArtStudioPanel
        slots={st.slots}
        style={st.style}
        hasKey={st.hasKey}
        keyRemembered={st.keyRemembered}
        proxyUrl={st.proxyUrl}
        onSaveKey={studio.saveKey}
        onForgetKey={studio.forgetKey}
        onProxyChange={studio.setProxy}
        allowedModels={ALLOWED_MODEL_IDS}
        {...(st.hosted ? { hosted: { ...st.hosted, onSourceChange: (src: DrawSource) => void studio.setSource(src), onOpenAccount: studio.openAccount } } : {})}
        modelChoices={st.modelChoices}
        onModelChange={studio.setModel}
        spendCapUsd={st.spendCapUsd}
        onSpendCapChange={studio.setSpendCap}
        plan={st.plan}
        anchorPlan={st.anchorPlan}
        onEstimate={(r) => void studio.estimate(r)}
        onEstimateAnchors={studio.estimateAnchors}
        onGenerate={(r, o) => void studio.generate(r, o)}
        onGenerateAnchors={(o) => void studio.generateAnchors(o)}
        onCancel={studio.cancel}
        anchors={st.anchors}
        chosenAnchorId={st.chosenAnchorId}
        onChooseAnchor={studio.chooseAnchor}
        status={st.status}
        artLookup={st.artLookup}
        onExportPack={studio.exportPack}
        onImportPack={(f) => void studio.importPack(f)}
        error={st.error}
      />
    </Drawer>
  );
}

export default ArtDrawer;
