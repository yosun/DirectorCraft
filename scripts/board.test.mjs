import { describe, expect, it } from 'vitest';
import { areaOf, formatBoard, summariseDirty } from './board.mjs';

const NOW = Date.parse('2026-12-04T05:00:00Z');
const min = (m) => NOW - m * 60000;

describe('areaOf', () => {
  it('groups packages and apps by name, .kiro by folder, the rest by top-level entry', () => {
    expect(areaOf('packages/domain-film/src/a.ts')).toBe('packages/domain-film');
    expect(areaOf('apps/host/src/x.ts')).toBe('apps/host');
    expect(areaOf('.kiro/steering/a.md')).toBe('.kiro/steering');
    expect(areaOf('.crew/screenshots/a.png')).toBe('.crew');
    expect(areaOf('e2e/a.spec.ts')).toBe('e2e');
    expect(areaOf('package.json')).toBe('package.json');
  });
});

describe('summariseDirty', () => {
  it('counts files per area and sorts the most recently touched first', () => {
    const out = summariseDirty(
      [{ file: 'e2e/a.ts', mtimeMs: min(300) }, { file: 'packages/core/a.ts', mtimeMs: min(2) }, { file: 'packages/core/b.ts', mtimeMs: min(40) }],
      NOW,
    );
    expect(out).toEqual([{ area: 'packages/core', files: 2, minutesAgo: 2 }, { area: 'e2e', files: 1, minutesAgo: 300 }]);
  });
});

describe('formatBoard', () => {
  const base = { me: 'aws', now: NOW, claims: {}, areas: [], commits: [], worktrees: [], lock: null, live: null, head: 'abcdef1234' };

  it('is silent in brief mode when nothing concerns the reader', () => {
    expect(formatBoard({ ...base, areas: [{ area: 'e2e', files: 1, minutesAgo: 300 }] }, { brief: true })).toEqual([]);
  });

  it('shows other streams\' announcements, flags stale ones, and hides the reader\'s own', () => {
    const claims = {
      aws: { since: new Date(min(10)).toISOString(), note: 'mine', paths: [] },
      film: { since: new Date(min(30)).toISOString(), updated: new Date(min(5)).toISOString(), note: 'splat renderer', paths: ['packages/domain-film'] },
      crew: { since: new Date(min(600)).toISOString(), note: 'old', paths: [] },
    };
    const text = formatBoard({ ...base, claims }, { brief: true }).join('\n');
    expect(text).toContain('film: splat renderer  [holds packages/domain-film]  (updated 5 min ago)');
    expect(text).toContain('crew (stale, no update for 10 h): old');
    expect(text).not.toContain('mine');
  });

  it('calls out areas edited in the last 20 minutes and an open deploy', () => {
    const lines = formatBoard({ ...base, areas: [{ area: 'packages/surface', files: 3, minutesAgo: 4 }], lock: 'pid 9 since now' }, { brief: true });
    expect(lines.join('\n')).toMatch(/Edited in the last 20 min[\s\S]*packages\/surface {2}\(3 changed, last touch 4 min ago\)/);
    expect(lines.join('\n')).toContain('A deploy is running: pid 9 since now');
  });

  it('the full board tells an unannounced stream how to announce, and shows live commit and HEAD', () => {
    const text = formatBoard({ ...base, live: '0123456789abc', commits: ['abc1234 10:00 feat: x'] }).join('\n');
    expect(text).toContain('No other stream has announced itself');
    expect(text).toContain('Recent commits:');
    expect(text).toContain('Live commit: 012345678   HEAD: abcdef123');
  });
});
