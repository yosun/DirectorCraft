#!/usr/bin/env node
// The crew board: what everyone else in this clone is doing right now. Read it before you start and before you commit.
//
//   node scripts/board.mjs [--as <stream>]    full board (about 20 lines)
//   node scripts/board.mjs --brief [--as <s>] only what concerns you: others' announcements, areas edited in the last 20 minutes,
//                                             an open deploy. Prints nothing when it is quiet. Made for a UserPromptSubmit hook.
//
// It needs no cooperation to be useful: commits, uncommitted areas with their last-touched time, worktrees, the deploy lock and the
// live commit come from git and the file system. Streams that run `claims.mjs announce <stream> "doing what" [paths]` add their
// own words, a heartbeat and the paths they hold. Stream = DC_STREAM or --as.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { commonDir, loadClaims } from './claims.mjs';

const LIVE_MIN = 20; // an area touched this recently counts as being edited now
const STALE_H = 3; // an announcement older than this is probably dead

/** Groups a path into the unit people think in: packages/<name>, apps/<name>, otherwise the top-level folder or file. */
export function areaOf(file) {
  const parts = file.replace(/\/$/, '').split('/');
  if ((parts[0] === 'packages' || parts[0] === 'apps') && parts[1]) return `${parts[0]}/${parts[1]}`;
  if (parts[0] === '.kiro' && parts[1]) return `.kiro/${parts[1]}`;
  return parts[0];
}

/** [{area, files, minutesAgo}] newest first, from [{file, mtimeMs}]. */
export function summariseDirty(entries, nowMs) {
  const byArea = new Map();
  for (const { file, mtimeMs } of entries) {
    const area = areaOf(file);
    const cur = byArea.get(area) ?? { area, files: 0, newest: 0 };
    cur.files += 1;
    cur.newest = Math.max(cur.newest, mtimeMs);
    byArea.set(area, cur);
  }
  return [...byArea.values()].map((a) => ({ area: a.area, files: a.files, minutesAgo: Math.max(0, Math.round((nowMs - a.newest) / 60000)) })).sort((a, b) => a.minutesAgo - b.minutesAgo);
}

const ago = (minutes) => (minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} h`);

/** Pure formatter. `data` = { me, now, claims, areas, commits, worktrees, lock, live, head }. Returns lines. */
export function formatBoard(data, { brief = false } = {}) {
  const { me, claims = {}, areas = [], commits = [], worktrees = [], lock = null, live = null, head = null } = data;
  const nowMs = data.now;
  const lines = [];
  const others = Object.entries(claims).filter(([s]) => s !== me);
  const fresh = (c) => (nowMs - new Date(c.updated ?? c.since).getTime()) / 3600000 < STALE_H;
  const hot = areas.filter((a) => a.minutesAgo <= LIVE_MIN);

  if (others.length) {
    lines.push('Announced by other streams:');
    for (const [s, c] of others) {
      const minutes = Math.round((nowMs - new Date(c.updated ?? c.since).getTime()) / 60000);
      lines.push(`  ${s}${fresh(c) ? '' : ' (stale, no update for ' + ago(minutes) + ')'}: ${c.note || 'no note'}${c.paths.length ? `  [holds ${c.paths.slice(0, 3).join(', ')}${c.paths.length > 3 ? ` +${c.paths.length - 3} more` : ''}]` : ''}  (updated ${ago(minutes)} ago)`);
    }
  }
  if (hot.length) {
    lines.push(`Edited in the last ${LIVE_MIN} min (someone is working here now, so stay out or ask):`);
    for (const a of hot) lines.push(`  ${a.area}  (${a.files} changed, last touch ${ago(a.minutesAgo)} ago)`);
  }
  if (lock) lines.push(`A deploy is running: ${lock}. Do not deploy; do not change build inputs until it finishes.`);
  if (brief) return lines;

  if (!others.length) lines.push('No other stream has announced itself. Announce yours: node scripts/claims.mjs announce <stream> "doing what" [paths]');
  const cold = areas.filter((a) => a.minutesAgo > LIVE_MIN).slice(0, 6);
  if (cold.length) {
    lines.push('Uncommitted work, older (may be abandoned or waiting for its owner):');
    for (const a of cold) lines.push(`  ${a.area}  (${a.files} changed, last touch ${ago(a.minutesAgo)} ago)`);
  }
  if (commits.length) {
    lines.push('Recent commits:');
    for (const c of commits.slice(0, 5)) lines.push(`  ${c}`);
  }
  if (worktrees.length) lines.push(`Other worktrees: ${worktrees.join(', ')}`);
  lines.push(`Live commit: ${live ? live.slice(0, 9) : 'not recorded'}   HEAD: ${head ? head.slice(0, 9) : '?'}`);
  return lines;
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trim();

function gather(me) {
  const root = git('rev-parse', '--show-toplevel');
  const nowMs = Date.now();
  const dirty = git('status', '--porcelain', '-unormal')
    .split('\n')
    .filter(Boolean)
    .map((line) => line.slice(3).replace(/^"|"$/g, '').split(' -> ').pop())
    .map((file) => {
      try {
        return { file, mtimeMs: statSync(path.join(root, file)).mtimeMs };
      } catch {
        return { file, mtimeMs: nowMs }; // deleted: counts as touched now
      }
    });
  const common = commonDir();
  const lockFile = path.join(common, 'dc-deploy.lock', 'owner.json');
  let lock = null;
  if (existsSync(lockFile)) {
    try {
      const o = JSON.parse(readFileSync(lockFile, 'utf8'));
      lock = `pid ${o.pid} since ${o.since}${o.who ? `, ${o.who}` : ''}`;
    } catch {
      lock = 'owner unreadable';
    }
  }
  const liveFile = path.join(common, 'dc-live-commit');
  const worktrees = git('worktree', 'list', '--porcelain')
    .split('\n')
    .filter((l) => l.startsWith('worktree '))
    .map((l) => l.slice(9))
    .filter((w) => path.resolve(w) !== path.resolve(root))
    .map((w) => path.relative(root, w) || w);
  return {
    me,
    now: nowMs,
    claims: loadClaims(),
    areas: summariseDirty(dirty, nowMs),
    commits: git('log', '--since=3 hours ago', '--format=%h %cd %s', '--date=format:%H:%M', '-n', '5').split('\n').filter(Boolean).map((l) => (l.length > 150 ? `${l.slice(0, 147)}...` : l)),
    worktrees,
    lock,
    live: existsSync(liveFile) ? readFileSync(liveFile, 'utf8').trim() : null,
    head: git('rev-parse', 'HEAD'),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const asAt = args.indexOf('--as');
  const me = (asAt >= 0 ? args[asAt + 1] : process.env.DC_STREAM) || '';
  const brief = args.includes('--brief');
  try {
    const lines = formatBoard(gather(me), { brief });
    if (lines.length) console.log(`${brief ? '[crew board] ' : 'CREW BOARD\n'}${lines.join('\n')}`);
  } catch (error) {
    // A board must never break a turn.
    if (!brief) console.error(`board: ${error.message}`);
  }
}
