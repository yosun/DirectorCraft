#!/usr/bin/env node
// Path claims for sessions and agents that work in this clone at the same time.
//
//   node scripts/claims.mjs claim <stream> <path> [<path>...] [--note "what for"]   take paths (files or directories)
//   node scripts/claims.mjs announce <stream> "what I am doing" [<path>...]        say what you are doing now (refreshes your heartbeat)
//   node scripts/claims.mjs release <stream>                                        give them back
//   node scripts/claims.mjs list                                                    who holds what, and for how long
//   node scripts/claims.mjs check <stream> [<path>...]                              exit 1 if a path is held by another stream
//                                                                                   (no paths: the staged files of this worktree)
//
// Claims live in the git common directory (`dc-claims.json`), shared by every worktree of this clone and never committed.
// A claim is a promise between agents, not a lock on the file system: `check` is what makes it bite, so run it before you commit.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const normalise = (p) => p.replace(/^\.\//, '').replace(/\/+$/, '');

/** True when `file` is the claimed path or lies under it. */
export function covers(claimed, file) {
  const c = normalise(claimed);
  const f = normalise(file);
  return f === c || f.startsWith(`${c}/`);
}

/** Claims held by streams other than `stream` that cover any of `files`. */
export function conflicts(claims, stream, files) {
  const found = [];
  for (const [other, claim] of Object.entries(claims)) {
    if (other === stream) continue;
    const hit = files.filter((f) => claim.paths.some((p) => covers(p, f)));
    if (hit.length) found.push({ stream: other, since: claim.since, note: claim.note ?? '', files: hit });
  }
  return found;
}

/** Adds paths to a stream's claim. Refuses paths another stream already holds. Returns the new claims object. */
export function claim(claims, stream, paths, { now = new Date(), note = '' } = {}) {
  const clashes = conflicts(claims, stream, paths).concat(
    // A directory claimed by someone else also blocks a claim on a path inside it, and the reverse.
    Object.entries(claims).filter(([o, c]) => o !== stream && c.paths.some((cp) => paths.some((p) => covers(p, cp)))).map(([o, c]) => ({ stream: o, since: c.since, note: c.note ?? '', files: c.paths })),
  );
  if (clashes.length) {
    const first = clashes[0];
    throw new Error(`${first.stream} already holds ${first.files.join(', ')} (since ${first.since}${first.note ? `: ${first.note}` : ''}). Ask for it through the stream's requests file, or wait for a release.`);
  }
  const existing = claims[stream];
  return {
    ...claims,
    [stream]: { since: existing?.since ?? now.toISOString(), updated: now.toISOString(), note: note || existing?.note || '', paths: [...new Set([...(existing?.paths ?? []), ...paths.map(normalise)])] },
  };
}

/** Says what a stream is doing now (and optionally takes paths). Refreshes its heartbeat so others can tell it is alive. */
export function announce(claims, stream, note, paths = [], { now = new Date() } = {}) {
  return claim(claims, stream, paths, { now, note });
}

export function release(claims, stream) {
  const { [stream]: _gone, ...rest } = claims;
  return rest;
}

export function commonDir() {
  return path.resolve(execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim());
}
const file = () => path.join(commonDir(), 'dc-claims.json');
export const loadClaims = () => (existsSync(file()) ? JSON.parse(readFileSync(file(), 'utf8')) : {});
const load = loadClaims;
const save = (claims) => writeFileSync(file(), `${JSON.stringify(claims, null, 2)}\n`);

function ageOf(since) {
  const minutes = Math.round((Date.now() - new Date(since).getTime()) / 60000);
  return minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
}

function main(argv) {
  const [cmd, stream, ...rest] = argv;
  const noteAt = rest.indexOf('--note');
  const note = noteAt >= 0 ? rest[noteAt + 1] ?? '' : '';
  const paths = rest.filter((a, i) => !a.startsWith('--') && !(noteAt >= 0 && i === noteAt + 1));
  if (cmd === 'claim' && stream && paths.length) {
    save(claim(load(), stream, paths, { note }));
    console.log(`${stream} holds ${load()[stream].paths.join(', ')}`);
  } else if (cmd === 'announce' && stream) {
    // announce <stream> "what I am doing" [<path>...]: the first non-flag word after the stream is the note.
    const [text, ...more] = rest.filter((a) => !a.startsWith('--'));
    if (!text) throw new Error('usage: announce <stream> "what you are doing" [<path>...]');
    save(announce(load(), stream, text, more));
    console.log(`${stream}: ${text}${more.length ? `  (holds ${more.join(', ')})` : ''}`);
  } else if (cmd === 'release' && stream) {
    save(release(load(), stream));
    console.log(`${stream} released its claim`);
  } else if (cmd === 'list') {
    const claims = load();
    if (!Object.keys(claims).length) console.log('no claims');
    for (const [s, c] of Object.entries(claims)) console.log(`${s}  (${ageOf(c.since)})  ${c.paths.join(', ')}${c.note ? `  - ${c.note}` : ''}`);
  } else if (cmd === 'check' && stream) {
    const files = paths.length ? paths : execFileSync('git', ['diff', '--cached', '--name-only'], { encoding: 'utf8' }).split('\n').filter(Boolean);
    const found = conflicts(load(), stream, files);
    if (found.length) {
      for (const f of found) console.error(`claims: ${f.files.join(', ')} held by ${f.stream} (since ${f.since}${f.note ? `: ${f.note}` : ''})`);
      process.exitCode = 1;
    } else console.log(`claims: ${files.length} path(s) free for ${stream}`);
  } else {
    console.error('usage: claims.mjs claim <stream> <path>... [--note text] | announce <stream> "doing what" [<path>...] | release <stream> | list | check <stream> [<path>...]');
    process.exitCode = 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`claims: ${error.message}`);
    process.exitCode = 1;
  }
}
