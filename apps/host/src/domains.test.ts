import { describe, expect, it } from 'vitest';
import { DOMAINS } from './domains';

describe('domain list', () => {
  it('keeps the three demo domains first, then the two RTS rulesets, then the worked example', () => {
    expect(DOMAINS.map((d) => d.id)).toEqual(['film', 'crew', 'aws', 'rts-fantasy', 'rts-scifi', 'board']);
    expect(DOMAINS.map((d) => d.label)).toEqual(['FilmCraft', 'CrewCraft', 'AWSCraft', 'RealmCraft', 'OutpostCraft', 'IncidentCraft']);
  });

  it('marks exactly the RTS rulesets as RTS (they get the game loop, IndexedDB, saved games and the Art Studio)', () => {
    expect(DOMAINS.filter((d) => d.rts).map((d) => d.id)).toEqual(['rts-fantasy', 'rts-scifi']);
  });

  it.each(['rts-fantasy', 'rts-scifi'])('%s loads lazily to the real registration: same domain id, its capabilities, an engine, the art label', async (id) => {
    const make = await DOMAINS.find((d) => d.id === id)!.load();
    const reg = make({ artLabel: 'AI generated (fal.ai)' });
    expect(reg.domain).toBe(id);
    expect(reg.capabilities!.length).toBeGreaterThan(30);
    expect(reg.engine).toBeDefined();
    expect(make().domain).toBe(id); // the no-argument call is valid too
  });

  it('the board loads lazily to its real registration', async () => {
    const make = await DOMAINS.find((d) => d.id === 'board')!.load();
    expect(make().domain).toBe('board');
    expect(make()).not.toBe(make());
  });

  it('every call gives a fresh registration (one per core, R-i)', async () => {
    const make = await DOMAINS.find((d) => d.id === 'rts-fantasy')!.load();
    expect(make()).not.toBe(make());
  });
});
