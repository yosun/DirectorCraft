import { describe, expect, it } from 'vitest';
import { announce, claim, conflicts, covers, release } from './claims.mjs';

const T = new Date('2026-12-03T10:00:00Z');

describe('covers', () => {
  it('matches a path and anything under a claimed directory, not a sibling prefix', () => {
    expect(covers('packages/domain-aws', 'packages/domain-aws/src/a.ts')).toBe(true);
    expect(covers('packages/domain-aws/', 'packages/domain-aws')).toBe(true);
    expect(covers('packages/domain-aws', 'packages/domain-aws-extra/a.ts')).toBe(false);
  });
});

describe('claim and check', () => {
  it('lets a stream hold paths, extend them, and release them', () => {
    let c = claim({}, 'aws', ['packages/domain-aws'], { now: T, note: 'stage 2' });
    c = claim(c, 'aws', ['docs/awscraft.md'], { now: new Date('2026-12-03T11:00:00Z') });
    expect(c.aws).toEqual({ since: T.toISOString(), updated: '2026-12-03T11:00:00.000Z', note: 'stage 2', paths: ['packages/domain-aws', 'docs/awscraft.md'] });
    expect(release(c, 'aws')).toEqual({});
  });

  it('refuses a path another stream holds, in either direction, and names the holder', () => {
    const c = claim({}, 'aws', ['packages/domain-aws'], { now: T });
    expect(() => claim(c, 'film', ['packages/domain-aws/src/a.ts'])).toThrow(/aws already holds/);
    expect(() => claim(c, 'film', ['packages'])).toThrow(/aws already holds/);
    expect(() => claim(c, 'film', ['packages/domain-film'])).not.toThrow();
  });

  it('reports only other streams\' claims that cover the files', () => {
    const c = claim(claim({}, 'aws', ['packages/domain-aws'], { now: T }), 'film', ['packages/domain-film'], { now: T });
    expect(conflicts(c, 'film', ['packages/domain-film/a.ts', 'packages/domain-aws/b.ts']).map((x) => [x.stream, x.files])).toEqual([['aws', ['packages/domain-aws/b.ts']]]);
    expect(conflicts(c, 'film', ['packages/domain-film/a.ts'])).toEqual([]);
  });
});

describe('announce', () => {
  it('records what a stream is doing, keeps its start time, refreshes the heartbeat, and respects other streams\' paths', () => {
    let c = announce({}, 'film', 'splat renderer', ['packages/domain-film'], { now: T });
    c = announce(c, 'film', 'now the timeline', [], { now: new Date('2026-12-03T12:00:00Z') });
    expect(c.film).toEqual({ since: T.toISOString(), updated: '2026-12-03T12:00:00.000Z', note: 'now the timeline', paths: ['packages/domain-film'] });
    expect(() => announce(c, 'aws', 'oops', ['packages/domain-film/src'])).toThrow(/film already holds/);
  });
});
