import type { DomainRegistration } from '@directorcraft/core';

/** What `load()` resolves to: makes a fresh registration. RTS rulesets accept `artLabel` (the label art made by the studio carries) and `edgeScroll` (the map scrolls when the pointer rests at its border). */
export type RegisterFactory = (opts?: { artLabel?: string; edgeScroll?: boolean }) => DomainRegistration;

export interface DomainEntry {
  readonly id: string;
  readonly label: string;
  /** Resolves to the registration factory. Domain code (three/R3F for film, the timeline widget, the RTS engine) loads on demand. */
  readonly load: () => Promise<RegisterFactory>;
  /**
   * An RTS ruleset: a real-time game. Its journal lives in IndexedDB (a long game outgrows localStorage), its game loop runs only while the
   * domain is shown, Reset is "New skirmish", and the page offers saved games and the Art Studio. Everything for it is in `./rts/`, loaded
   * with the domain, so the other three domains' routes do not grow.
   */
  readonly rts?: true;
}

/**
 * The only place domains are composed. Order = switcher order. Each domain is a dynamic import, so its code is a
 * separate chunk fetched when the domain is first shown. The returned factory runs once per core instance (fresh registration each time).
 */
export const DOMAINS: readonly DomainEntry[] = [
  {
    id: 'film',
    label: 'FilmCraft',
    load: async () => {
      const [{ registerFilm, preloadFilmAssets }, { withTimelineWidget }, { imageService }, { objectService }] = await Promise.all([
        import('@directorcraft/domain-film'),
        import('@directorcraft/widget-timeline'),
        // Opt-in picture service (fal.ai add-on). A vertical that wants pictures asks for it here; it calls nothing until a draw button is pressed.
        import('./images'),
        // 3D objects: imports and shapes work offline; text or picture to 3D calls fal.ai only when Generate is pressed.
        import('./objects'),
      ]);
      preloadFilmAssets();
      return () => withTimelineWidget(registerFilm({ images: imageService(), objects: { service: objectService() } }));
    },
  },
  { id: 'crew', label: 'CrewCraft', load: async () => { const { registerCrew } = await import('@directorcraft/domain-crew'); return () => registerCrew(); } },
  { id: 'aws', label: 'AWSCraft', load: async () => { const { registerAws } = await import('@directorcraft/domain-aws'); return () => registerAws(); } },
  // RTS vertical: one engine package, two rulesets, one domain id each so journals stay separate (R-i). Both load the same engine chunk.
  { id: 'rts-fantasy', label: 'RealmCraft', rts: true, load: async () => (await import('@directorcraft/domain-rts')).registerRtsFantasy },
  { id: 'rts-scifi', label: 'OutpostCraft', rts: true, load: async () => (await import('@directorcraft/domain-rts')).registerRtsScifi },
  // The worked example from docs/build-an-app.md: an app written only against the skeleton's public entries.
  { id: 'board', label: 'IncidentCraft', load: async () => { const { registerBoard } = await import('@directorcraft/domain-board'); return () => registerBoard(); } },
];
