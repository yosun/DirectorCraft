#!/usr/bin/env node
// CrewCraft Live bridge: a small local process between the CrewCraft browser app and the owner's running Kiro Crew gateway.
// The browser never holds the Kiro Crew dashboard credential; this process signs in to the gateway and forwards a small, fixed set of operations.
//
//   node crew-bridge.mjs [install|uninstall [--purge]|status|forget|run] [--port 1337] [--gateway-url http://127.0.0.1:5476]
//                        [--origin <origin>]... [--read-only] [--no-open] [--serve <dir>] [--token-stdin] [--kirocrew-bin kirocrew]
//
// Contracts: .crew/crew-live-contract.md, amended by .crew/crew-live-contract-v2.md (port 1337, pairing, background install).
// Design and gateway mapping: docs/crew-live-mode.md.
// Plain Node, no dependencies, imports nothing from the TypeScript sources.
//
// NOTHING in this file has run against a real Kiro Crew gateway. It was written from the installed gateway source and every
// test uses an in-process fake gateway shaped from that source. "Verified" is a runtime flag: see GET /v1/status.
//
// Gateway source reference (K = /Applications/KiroCrew.app/Contents/Resources/backend-dist/kirocrew-backend-arm64/lib/python3.12/site-packages/kiro_crew):
//   every `K/...:line` below is a line of that installed source, read while writing this file.
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { accessSync, chmodSync, constants as fsConstants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, extname, join, posix, resolve, sep, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const VERSION = '1'; // the /v1/status `bridge.version` of the v1 contract, unchanged
export const HELPER_NAME = 'directorcraft-crew-bridge';
export const HELPER_VERSION = '2.0.0'; // what GET /v1/hello reports
export const DEFAULT_PORT = 1337;
export const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:5476';
export const SITE_URL = 'https://directorcraft.tech';
export const SITE_WWW_URL = 'https://www.directorcraft.tech'; // the site answers on www too (same app), so the helper must accept it
export const DEFAULT_ORIGINS = [SITE_URL, SITE_WWW_URL, 'http://localhost:5173', 'http://127.0.0.1:5173'];
export const SERVICE_LABEL = 'tech.directorcraft.crew-bridge'; // launchd label
export const SYSTEMD_UNIT = 'directorcraft-crew-bridge.service';
export const TASK_NAME = 'DirectorCraft Crew Bridge'; // Windows Task Scheduler entry
export const PAIR_TTL_SECS = 120;
export const MAX_PENDING_PAIRS = 3;
const MAX_GRANTS = 50;
const MAX_GRANTS_PER_ORIGIN = 10;
const PAIR_STARTS_PER_MINUTE = 10;
export const MAX_BODY_BYTES = 128 * 1024; // a 20,000-character message is at most ~80 KB of UTF-8
export const MAX_TEXT = 20_000;
export const MAX_TITLE = 200;
export const MAX_FOLDER_NAME = 120;
export const MAX_LINE_TEXT = 4000;
export const MAX_PREVIEW = 280;
const SESSION_TTL = '12h'; // `kirocrew token --ttl 12h` (K/dashboard/token_auth_tokens.py:448 caps a session at 20 h)
const SNAPSHOT_TTL_MS = 1000;
const STATUS_TTL_MS = 2000;
const AGENTS_TTL_MS = 60_000;
const GATEWAY_TIMEOUT_MS = 15_000;
const CLI_TIMEOUT_MS = 30_000;
const MAX_GATEWAY_BYTES = 32 * 1024 * 1024;
const TAIL_LINES = 200;
const TAIL_WINDOW = 500; // K/dashboard/chat_api/slot_detail.py: SLOT_DETAIL_MAX_LIMIT is 500
const MAX_ACTIVITY_READS = 8;
const MAX_SUBAGENTS = 100;
const REMINT_COOLDOWN_MS = 10_000;

// ------------------------------------------------------------------ small helpers
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const tokenEquals = (a, b) => timingSafeEqual(createHash('sha256').update(String(a)).digest(), createHash('sha256').update(String(b)).digest());
const parseJson = (s) => { try { return JSON.parse(s); } catch { return undefined; } };
const enc = encodeURIComponent;

/** Cut text to `max` characters, ending with an ellipsis when it was cut. */
export function clip(s, max) {
  const t = typeof s === 'string' ? s : s == null ? '' : String(s);
  return t.length <= max ? t : `${t.slice(0, Math.max(0, max - 1))}\u2026`;
}
const clipTail = (s, max) => (s.length <= max ? s : `\u2026${s.slice(s.length - (max - 1))}`);

/** An id the browser may send or receive: 1 to 200 printable characters, no control characters. */
export const isId = (v) => typeof v === 'string' && v.length >= 1 && v.length <= 200 && !CONTROL_RE.test(v);
const oneLine = (v, max) => clip(String(v ?? '').replace(/\s+/g, ' ').trim(), max);

/** An ISO 8601 string from an epoch (seconds or milliseconds) or a date string; null when it cannot be read. */
export function toIso(v) {
  if (typeof v === 'number' && Number.isFinite(v)) { const d = new Date(v < 1e12 ? v * 1000 : v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); }
  if (typeof v === 'string' && v) { const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); }
  return null;
}

// ------------------------------------------------------------------ redaction
// Defence in depth. The gateway already redacts what it serves (K/dashboard/chat_utils_display.py:1334 `_prepare_messages_scoped`,
// K/dashboard/messaging_api/run_views.py `_redact`); the bridge scrubs again before anything reaches the browser or a log.
const SECRET_PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]'],
  [/\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[A-Z0-9]{12,}\b/g, '[redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[redacted]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[redacted]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[redacted]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[redacted]'],
  [/\bsk-[A-Za-z0-9_-]{20,}/g, '[redacted]'],
  [/\bmc_(?:token|refresh)_\d+=[^;\s]+/g, 'mc_token=[redacted]'],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{16,}/gi, '$1 [redacted]'],
  [/([?&](?:token|access_token|id_token|api[_-]?key|signature|x-amz-signature|x-amz-security-token)=)[^&\s"']+/gi, '$1[redacted]'],
  // key = value pairs: only values that look like a secret (12+ characters, at least one digit) so ordinary code is left alone
  [/\b(aws_secret_access_key|secretaccesskey|sessiontoken|aws_session_token|password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|private[_-]?key)(\s*["':=]+\s*)(?=[A-Za-z0-9/+=_.~-]{12,})(?=[A-Za-z0-9/+=_.~-]*\d)[A-Za-z0-9/+=_.~-]+/gi, '$1$2[redacted]'],
];

/** Remove anything that looks like a credential from text that may reach a response or a log. `extra` are exact secrets to blank. */
export function redact(s, extra = []) {
  let out = typeof s === 'string' ? s : s == null ? '' : String(s);
  for (const secret of extra) if (typeof secret === 'string' && secret.length >= 8) out = out.split(secret).join('[redacted]');
  for (const [re, to] of SECRET_PATTERNS) out = out.replace(re, to);
  return out;
}

// ------------------------------------------------------------------ errors
class HttpError extends Error {
  constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; this.extra = extra; }
}
const bad = (message) => new HttpError(400, 'bad-request', message);

// ------------------------------------------------------------------ request validation (plain-words messages)
const ok = (value) => ({ ok: true, value });
const no = (error) => ({ ok: false, error });
const TEXT_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/; // newline, carriage return and tab are fine in a message
const plainText = (v, max) => typeof v === 'string' && v.trim().length >= 1 && v.length <= max && !TEXT_CONTROL_RE.test(v);
const plainLine = (v, max) => typeof v === 'string' && v.trim().length >= 1 && v.length <= max && !CONTROL_RE.test(v);

export const validate = {
  createSession(x) {
    if (!isObj(x)) return no('The body must be a JSON object.');
    const out = {};
    if (x.title !== undefined && x.title !== '') { if (!plainLine(x.title, MAX_TITLE)) return no(`title must be 1 to ${MAX_TITLE} characters on one line.`); out.title = x.title.trim(); }
    if (x.folderId !== undefined && x.folderId !== null && x.folderId !== '') { if (!isId(x.folderId)) return no('folderId must be a folder id (1 to 200 printable characters).'); out.folderId = x.folderId; }
    if (x.agent !== undefined && x.agent !== null && x.agent !== '') { if (!plainLine(x.agent, 200)) return no('agent must be an agent name (1 to 200 characters on one line).'); out.agent = x.agent.trim(); }
    if (x.prompt !== undefined && x.prompt !== null && x.prompt !== '') { if (!plainText(x.prompt, MAX_TEXT)) return no(`prompt must be 1 to ${MAX_TEXT} characters.`); out.prompt = x.prompt; }
    return ok(out);
  },
  message(x) {
    if (!isObj(x)) return no('The body must be a JSON object.');
    if (!plainText(x.text, MAX_TEXT)) return no(`text is required and must be at most ${MAX_TEXT} characters.`);
    return ok({ text: x.text });
  },
  stop(x) { return isObj(x) ? ok({}) : no('The body must be a JSON object.'); },
  folder(x) {
    if (!isObj(x) || !('folderId' in x)) return no('folderId is required: a folder id, or null to take the session out of its folder.');
    if (x.folderId === null || x.folderId === '') return ok({ folderId: null });
    if (!isId(x.folderId)) return no('folderId must be a folder id (1 to 200 printable characters) or null.');
    return ok({ folderId: x.folderId });
  },
  title(x) {
    if (!isObj(x) || !plainLine(x.title, MAX_TITLE)) return no(`title is required: 1 to ${MAX_TITLE} characters on one line.`);
    return ok({ title: x.title.trim() });
  },
  approval(x) {
    if (!isObj(x)) return no('The body must be a JSON object.');
    if (!isId(x.approvalId)) return no('approvalId is required (the id of the pending approval, as the transcript gave it).');
    if (x.decision !== 'approve' && x.decision !== 'deny') return no('decision must be "approve" or "deny".');
    return ok({ approvalId: x.approvalId, decision: x.decision });
  },
  archive(x) {
    if (!isObj(x) || x.confirm !== true) return no('Archiving needs { "confirm": true }.');
    return ok({});
  },
  folderCreate(x) {
    if (!isObj(x) || !plainLine(x.name, MAX_FOLDER_NAME)) return no(`name is required: 1 to ${MAX_FOLDER_NAME} characters on one line.`);
    return ok({ name: x.name.trim() });
  },
};

// ------------------------------------------------------------------ gateway to contract mapping (pure functions, exported for tests)

/** Session.status. K/dashboard/slot_projection.py: `pending_approval` 644, `running` 599, `unread_failed` 654, `interrupted` 659. */
export function sessionStatus(row) {
  if (row.pending_approval === true) return 'waiting-approval'; // 644: a tool approval is open (a slot future or a coordinator record)
  if (row.running === true) return 'running'; // 599: a turn is in flight (own task, a reserved send, or a turn on the linked session)
  if (row.unread_failed === true) return 'error'; // 654: the newest unread row is a failure
  if (row.interrupted === true) return 'stopped'; // 659: a turn was cut off (a restart or a stop) and nothing replied
  return 'idle';
}

/** The Approval the contract shows for a row: the id encodes everything the decide call needs, so a stale card cannot decide a newer request. */
export function pendingApprovalOf(row) {
  const info = row.pending_approval_info; // slot_projection.py:645; built at 481-492 (native) and 505-520 (coordinator)
  if (!isObj(info) || typeof info.request_id !== 'string' || !info.request_id) return null;
  let id;
  if (info.origin === 'native' && typeof info.request_mid === 'string' && info.request_mid) id = ['native', info.request_id, info.request_mid]; // 487
  else if (info.origin === 'coordinator' && typeof info.request_instance === 'string' && info.request_instance) id = ['coordinator', info.request_id, info.request_instance]; // 516
  else return null;
  const approvalId = Buffer.from(JSON.stringify(id)).toString('base64url');
  if (approvalId.length > 200) return null;
  const tool = oneLine(redact(info.tool), 200) || 'tool';
  const detail = typeof info.tool_input === 'string' && info.tool_input ? info.tool_input : typeof info.tool_purpose === 'string' ? info.tool_purpose : '';
  return { id: approvalId, tool, summary: clip(redact(detail).replace(/\s+/g, ' ').trim(), 280) };
}

export function decodeApprovalId(v) {
  let a;
  try { a = JSON.parse(Buffer.from(String(v), 'base64url').toString('utf8')); } catch { return null; }
  if (!Array.isArray(a) || a.length !== 3 || !a.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 200 && !CONTROL_RE.test(x))) return null;
  if (a[0] !== 'native' && a[0] !== 'coordinator') return null;
  return { origin: a[0], requestId: a[1], token: a[2] };
}

const TOOL_LEADS = [['Tool:', 'call'], ['\u{1F527}', 'call'], ['Approved:', 'approved'], ['\u2705', 'approved'], ['Refused:', 'refused'], ['\u{1F6AB}', 'refused']]; // K/tool_row_prefix.py:24-35
/** The kind of a gateway `tool` row and its text without the lead word. */
export function toolRowParts(content) {
  const text = typeof content === 'string' ? content : '';
  for (const [lead, kind] of TOOL_LEADS) if (text.startsWith(lead)) return { kind, body: text.slice(lead.length).trim() };
  return { kind: 'call', body: text.trim() };
}

/** Session.activity: a short phrase for what the session is doing now, else null. `tail` are the newest transcript rows when the caller read them. */
export function sessionActivity(row, tail) {
  if (row.pending_approval === true) {
    const p = pendingApprovalOf(row);
    return `Waiting for approval${p ? `: ${oneLine(p.tool, 80)}` : ''}`;
  }
  if (row.running === true) {
    if (row.stopping === true) return 'Stopping'; // 643
    if (row.compacting === true) return 'Compacting its context'; // 623
    if (row.admission_queued === true) return 'Waiting in line to start'; // 600
    if (Array.isArray(tail)) {
      for (let i = tail.length - 1; i >= 0; i--) {
        const m = tail[i];
        if (!isObj(m) || m.role !== 'tool') continue;
        const { kind, body } = toolRowParts(m.content);
        if (kind === 'call' && !(isObj(m.meta) && 'output' in m.meta)) return `Running ${oneLine(redact(body), 70)}`; // meta.output is set when the call returns (K/dashboard/chat_turn/tool_results.py:897)
        if (kind === 'call') break; // the newest call already returned: the model is thinking again
      }
    }
    return 'Working';
  }
  if (row.needs_input === true) return 'Waiting for your answer in Kiro Crew'; // 656: an ask_question card
  if (row.compacting === true) return 'Compacting its context';
  return null;
}

export function mapSession(row, tail) {
  const title = oneLine(redact(row.title), MAX_TITLE) || 'Untitled session';
  const preview = typeof row.last_message === 'string' && row.last_message.trim() ? clip(redact(row.last_message).replace(/\s+/g, ' ').trim(), MAX_PREVIEW) : null; // 670
  const model = typeof row.model === 'string' && row.model ? row.model : typeof row.served_model === 'string' && row.served_model ? row.served_model : null; // 545, 565
  return {
    id: row.key, // 537
    title,
    folderId: typeof row.folder_id === 'string' && row.folder_id ? row.folder_id : null, // 695
    agent: typeof row.agent === 'string' && row.agent ? clip(row.agent, 200) : null, // 539
    model: model ? clip(model, 200) : null,
    status: sessionStatus(row),
    activity: sessionActivity(row, tail),
    lastActivityAt: toIso(row.last_activity_ts) ?? toIso(row.last_ts) ?? null, // 646
    preview,
  };
}

export function mapFolders(rawFolders, sessions) {
  const counts = new Map();
  for (const s of sessions) if (s.folderId) counts.set(s.folderId, (counts.get(s.folderId) ?? 0) + 1);
  const out = [];
  for (const f of rawFolders) {
    if (!isObj(f) || !isId(f.id) || typeof f.name !== 'string') continue; // K/dashboard/chat_folders_records.py:684 id, 685 name
    out.push({ id: f.id, name: oneLine(redact(f.name), MAX_FOLDER_NAME) || 'Folder', parentId: isId(f.parent_id) ? f.parent_id : null, sessionCount: counts.get(f.id) ?? 0 }); // 689 parent_id
  }
  return out;
}

export function mapAgents(raw) {
  const list = isObj(raw) && Array.isArray(raw.agents) ? raw.agents : []; // K/dashboard/handlers/agents.py:1693 {"agents": [...], "default_agent"}
  const out = [];
  const seen = new Set();
  for (const a of list) {
    if (!isObj(a) || typeof a.name !== 'string' || !a.name || seen.has(a.name)) continue; // K/dashboard/agent_admin/roster.py `_agent_roster_row`: name, description
    seen.add(a.name);
    out.push({ name: clip(a.name, 200), description: typeof a.description === 'string' && a.description.trim() ? clip(redact(a.description).replace(/\s+/g, ' ').trim(), 280) : null });
  }
  return out;
}

/** A sub-agent's contract status from a GET /api/spawn entry (K/dashboard/messaging_api/run_views.py:461-486, run_control.py:139). */
export function subagentStatus(e) {
  if (e.queued === true || e.status === 'queued') return 'queued';
  if (e.done !== true) return 'running';
  if (e.stopped === true || e.outcome === 'stopped') return 'cancelled';
  if (e.outcome === 'completed') return 'completed';
  return 'failed';
}

/** Sub-agents of the live runs, with `parentSessionId` matched to a session by the gateway's session-key rules (K/dashboard/chat_utils_slots.py:362 `effective_session_key`). */
export function mapSubagents(raw, rows) {
  const entries = [];
  if (isObj(raw)) {
    if (Array.isArray(raw.agents)) entries.push(...raw.agents);
    if (Array.isArray(raw.queued)) entries.push(...raw.queued); // run_views.py:653
  }
  const byKey = new Map();
  for (const r of rows) {
    for (const k of [r.key, `dashboard:${r.key}`, r.linked_session_key, r.history_key]) if (typeof k === 'string' && k && !byKey.has(k)) byKey.set(k, r.key);
  }
  const out = [];
  const seen = new Set();
  for (const e of entries) {
    if (!isObj(e) || !isId(e.id) || seen.has(e.id)) continue;
    seen.add(e.id);
    const startedMs = typeof e.started === 'number' ? e.started : NaN;
    out.push({
      id: e.id, // 461
      parentSessionId: typeof e.parent === 'string' ? byKey.get(e.parent) ?? null : null, // 464
      label: oneLine(redact(e.task), 120) || 'Sub-agent', // 462
      agent: typeof e.agent === 'string' && e.agent ? clip(e.agent, 200) : null, // 465
      status: subagentStatus(e),
      startedAt: Number.isFinite(startedMs) ? toIso(startedMs) : null, // 466: epoch seconds
      _sort: Number.isFinite(startedMs) ? startedMs : 0,
    });
  }
  out.sort((a, b) => (a.status === 'running' || a.status === 'queued' ? 0 : 1) - (b.status === 'running' || b.status === 'queued' ? 0 : 1) || b._sort - a._sort);
  return out.slice(0, MAX_SUBAGENTS).map(({ _sort, ...s }) => s);
}

/**
 * Transcript lines from a gateway slot-detail page. K/dashboard/chat_api/slot_detail.py:1515-1548 returns
 * `{ key, title, running, ..., messages: [{role, content, cls, ts, meta}], total, has_more, next_before }`.
 * Each result carries the absolute row index so a cursor can name a position. Roles with no line (`chunk`, `done`, `queued`,
 * and the in-progress `streaming` row) are skipped: see the limits in docs/crew-live-mode.md.
 */
export function mapRows(messages, total, running) {
  const rows = Array.isArray(messages) ? messages : [];
  const base = Number.isInteger(total) && total >= rows.length ? total - rows.length : 0;
  const out = [];
  rows.forEach((m, i) => {
    if (!isObj(m)) return;
    const role = typeof m.role === 'string' ? m.role : '';
    const content = typeof m.content === 'string' ? m.content : '';
    const meta = isObj(m.meta) ? m.meta : {};
    const at = toIso(m.ts);
    const id = typeof meta.mid === 'string' && meta.mid && isId(meta.mid) ? meta.mid : `${m.ts ?? ''}|${role}|${sha256(content).slice(0, 8)}`;
    const text = (t) => clip(redact(t), MAX_LINE_TEXT);
    const push = (line) => out.push({ idx: base + i, line });
    switch (role) {
      case 'user': push({ id, at, kind: 'user', text: text(content) }); break;
      case 'assistant': if (content) push({ id, at, kind: 'assistant', text: text(content) }); break;
      case 'tool': {
        const { kind, body } = toolRowParts(content);
        const name = oneLine(redact(body), 80);
        if (kind === 'approved') { push({ id, at, kind: 'approval', text: text(`Approved: ${body}`), tool: name }); break; }
        if (kind === 'refused') { push({ id, at, kind: 'tool', text: text(`Refused: ${body}`), tool: name, state: 'failed' }); break; }
        const purpose = typeof meta.purpose === 'string' && meta.purpose ? ` \u2014 ${meta.purpose}` : '';
        const hasOutput = 'output' in meta;
        const line = { id, at, kind: 'tool', text: text(`${body}${purpose}`), tool: name };
        if (hasOutput) line.state = 'ok'; else if (running) line.state = 'running';
        push(line);
        if (hasOutput && typeof meta.output === 'string' && meta.output) push({ id: `${id}:result`, at, kind: 'tool-result', text: text(meta.output), tool: name, state: 'ok' });
        break;
      }
      case 'permission': { // an approval card; its decision is written into the row's meta (K/dashboard/chat_api/slot_detail.py `_is_answered_permission`)
        const decided = meta.resolved ? String(meta.resolved) : '';
        push({ id, at, kind: 'approval', text: text(decided ? `Approval ${decided}: ${content}` : `Waiting for approval: ${content}`), tool: oneLine(redact(content), 80) });
        break;
      }
      case 'subagent': push({ id, at, kind: 'subagent', text: text(content) }); break;
      case 'error': push({ id, at, kind: 'error', text: text(content) }); break;
      case 'chunk': case 'streaming': case 'done': case 'queued': break;
      default: if (content) push({ id, at, kind: 'status', text: text(content) }); // system, inject, nudge, elicitation, notices
    }
  });
  return out;
}

const encodeCursor = (total, lastId) => Buffer.from(JSON.stringify([total, lastId])).toString('base64url');
function decodeCursor(v) {
  let a;
  try { a = JSON.parse(Buffer.from(String(v), 'base64url').toString('utf8')); } catch { return null; }
  return Array.isArray(a) && a.length === 2 && Number.isInteger(a[0]) && typeof a[1] === 'string' ? { total: a[0], lastId: a[1] } : null;
}

/** Lines after `after` (or the last 200 without it) and the cursor to send next time. A tool call still running at the edge is sent again so its result reaches the browser. */
export function windowLines(all, total, after) {
  let start = Math.max(0, all.length - TAIL_LINES);
  if (after !== undefined) {
    const c = decodeCursor(after);
    if (!c) throw bad('cursor is not one this bridge gave out. Read the transcript again without after.');
    let at = all.findIndex((l) => l.line.id === c.lastId);
    at = at >= 0 ? at + 1 : all.findIndex((l) => l.idx >= c.total);
    start = at >= 0 ? at : all.length;
    const resultsAhead = new Set(all.slice(start).map((l) => l.line.id));
    for (let i = Math.max(0, start - 40); i < start; i++) {
      const l = all[i].line;
      if (l.kind === 'tool' && (l.state === 'running' || resultsAhead.has(`${l.id}:result`))) { start = i; break; }
    }
    start = Math.max(start, all.length - TAIL_LINES);
  }
  const lines = all.slice(start).map((l) => l.line);
  return { lines, cursor: encodeCursor(total, all.length ? all[all.length - 1].line.id : '') };
}

/** A sub-agent's transcript from GET /api/spawn/{id} (K/dashboard/messaging_api/run_views.py:137-330). Ids are stable, so a client that merges by id shows no duplicates. */
export function subagentLines(id, d) {
  const lines = [];
  const text = (t) => clip(redact(t), MAX_LINE_TEXT);
  const startedAt = typeof d.started === 'number' ? toIso(d.started) : null;
  if (typeof d.task === 'string' && d.task) lines.push({ id: `${id}:task`, at: startedAt, kind: 'status', text: text(`Task: ${d.task}`) }); // 251
  const done = d.done === true;
  if (!done && typeof d.last_tool === 'string' && d.last_tool) lines.push({ id: `${id}:tool`, at: null, kind: 'tool', text: text(d.last_tool), tool: oneLine(redact(d.last_tool), 80), state: 'running' }); // 306
  if (!done && typeof d.thinking === 'string' && d.thinking) lines.push({ id: `${id}:thinking`, at: null, kind: 'status', text: clipTail(text(`Thinking: ${d.thinking}`), 600) }); // 317
  if (typeof d.result === 'string' && d.result) lines.push({ id: `${id}:result`, at: null, kind: 'assistant', text: done ? text(d.result) : clipTail(redact(d.result), MAX_LINE_TEXT), ...(done ? {} : { state: 'running' }) }); // 306-310: partial streamed text while running, the full result when done
  if (done) {
    const st = subagentStatus(d);
    lines.push({ id: `${id}:status`, at: null, kind: st === 'failed' ? 'error' : 'status', text: text(st === 'failed' ? `Failed${d.error ? `: ${d.error}` : ''}` : st === 'cancelled' ? 'Stopped' : 'Completed') });
  } else if (d.queued === true || d.status === 'queued') lines.push({ id: `${id}:status`, at: null, kind: 'status', text: 'Waiting in the queue to start' });
  else if (d.awaiting_approval === true) lines.push({ id: `${id}:status`, at: null, kind: 'approval', text: 'Waiting for the spawn approval in Kiro Crew' });
  return lines;
}

// ------------------------------------------------------------------ gateway URL and the real CLI runner
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
export function parseGatewayUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { throw new Error(`Invalid --gateway-url "${raw}": use something like ${DEFAULT_GATEWAY_URL}.`); }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) throw new Error(`Invalid --gateway-url "${raw}": use an origin only, such as ${DEFAULT_GATEWAY_URL}.`);
  if (!LOOPBACK_HOSTS.has(u.hostname)) throw new Error(`Refusing --gateway-url "${raw}": the bridge sends your Kiro Crew sign-in to this address, so it must be on this computer (127.0.0.1, localhost or [::1]).`);
  return u.origin;
}

/** The real runner: execFile with an argument array, never a shell. */
export function execRunner({ timeoutMs = CLI_TIMEOUT_MS } = {}) {
  return (bin, args) => new Promise((done) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true, shell: false }, (err, stdout, stderr) => {
      if (!err) return done({ stdout: String(stdout), stderr: String(stderr), code: 0 });
      const missing = err.code === 'ENOENT';
      done({ stdout: String(stdout ?? ''), stderr: missing ? 'not-found' : String(stderr || err.message), code: typeof err.code === 'number' ? err.code : missing ? 127 : 1 });
    });
  });
}

/** The part of a command's stderr that says why it failed: the gateway CLI prints unrelated warnings first (data-home permissions, config notices), so keep the last lines that are not those. */
export function failureText(stderr) {
  const lines = String(stderr ?? '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^\d\d:\d\d:\d\d\s+(WARNING|INFO|DEBUG)\b/.test(l) && !/^Cannot restrict /.test(l));
  return lines.slice(-2).join(' ');
}

/** The link token in what `kirocrew token` printed (K/cli_server_requests.py:285 prints `http://<host>:<port>?token=<jwt>`), or in a raw token. */
export function extractLinkToken(text) {
  const s = String(text ?? '');
  const m = /[?&]token=([A-Za-z0-9._~-]{16,})/.exec(s);
  if (m) return m[1];
  const raw = s.trim();
  return /^[A-Za-z0-9._~-]{16,}$/.test(raw) ? raw : null;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.mp4': 'video/mp4', '.webm': 'video/webm', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
};
const MAX_STATIC_BYTES = 100 * 1024 * 1024;

// ------------------------------------------------------------------ the helper's own files: ~/.directorcraft
/** Where the helper keeps its files. DIRECTORCRAFT_HOME overrides (tests, and anyone who wants it elsewhere). */
export const bridgeHome = (env = process.env, home = homedir()) => (typeof env.DIRECTORCRAFT_HOME === 'string' && env.DIRECTORCRAFT_HOME ? resolve(env.DIRECTORCRAFT_HOME) : join(home, '.directorcraft'));
export const grantsPath = (dir) => join(dir, 'bridge.json');
const GRANT_FILE_VERSION = 1;

/** Approved sites: `[{ origin, tokenHash (SHA-256 hex of the token), createdAt }]`. The raw token is never stored. A missing or unreadable file is no grants. */
export function readGrants(dir) {
  let j;
  try { j = JSON.parse(readFileSync(grantsPath(dir), 'utf8')); } catch { return []; }
  const list = isObj(j) && Array.isArray(j.grants) ? j.grants : [];
  return list.filter((g) => isObj(g) && typeof g.origin === 'string' && typeof g.tokenHash === 'string' && /^[0-9a-f]{64}$/.test(g.tokenHash)).map((g) => ({ origin: g.origin, tokenHash: g.tokenHash, createdAt: typeof g.createdAt === 'string' ? g.createdAt : null }));
}

/** Write the grants file: directory 0700, file 0600, replaced atomically. (On Windows the modes are ignored and the profile folder's own ACL applies.) */
export function writeGrants(dir, grants) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch { /* Windows: the profile folder's own ACL applies */ } // always: the install command may have created the folder first, with the umask's mode
  const file = grantsPath(dir);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ version: GRANT_FILE_VERSION, grants }, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

// ------------------------------------------------------------------ finding the Kiro Crew command-line tool
const isExecutableFile = (p) => { try { if (!statSync(p).isFile()) return false; if (process.platform !== 'win32') accessSync(p, fsConstants.X_OK); return true; } catch { return false; } };
const listDir = (p) => { try { return readdirSync(p); } catch { return []; } };

/**
 * Where the `kirocrew` command is, in the contract's order: on PATH; `~/.kiro/crew/kirocrew-bin/kirocrew`; inside the macOS app
 * (`/Applications/KiroCrew.app/Contents/Resources/backend-dist/<arch>/bin/kirocrew`); `~/.local/bin/kirocrew`. A background service has
 * a short PATH, which is why the fixed places matter. Returns `{ bin, source }` or null. `exists` and `list` are injectable.
 */
export function discoverKirocrew({ env = process.env, platform = process.platform, home = homedir(), exists = isExecutableFile, list = listDir } = {}) {
  const win = platform === 'win32';
  const names = win ? ['kirocrew.exe', 'kirocrew.cmd', 'kirocrew.bat'] : ['kirocrew'];
  const sepr = win ? ';' : delimiter;
  for (const dir of String(env.PATH ?? env.Path ?? '').split(sepr)) {
    if (!dir) continue;
    for (const n of names) { const p = join(dir, n); if (exists(p)) return { bin: p, source: 'path' }; }
  }
  const fixed = [[join(home, '.kiro', 'crew', 'kirocrew-bin', win ? 'kirocrew.exe' : 'kirocrew'), 'kiro-home']];
  if (platform === 'darwin') {
    const root = '/Applications/KiroCrew.app/Contents/Resources/backend-dist';
    for (const d of [...list(root)].sort().reverse()) fixed.push([join(root, d, 'bin', 'kirocrew'), 'app']);
  }
  fixed.push([join(home, '.local', 'bin', win ? 'kirocrew.exe' : 'kirocrew'), 'local-bin']);
  for (const [p, source] of fixed) if (exists(p)) return { bin: p, source };
  return null;
}
export const KIROCREW_NOT_FOUND = 'Could not find Kiro Crew on this computer. Install and open the Kiro Crew app once, then restart the helper. (Looked for the kirocrew command on your PATH, in ~/.kiro/crew/kirocrew-bin, in the Kiro Crew app, and in ~/.local/bin.)';

// ------------------------------------------------------------------ opening a page in the default browser
const OPENABLE_URL = /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?\/[A-Za-z0-9_\-=&?%./:#]*$/;

/** The command and argument array that opens `url` in the default browser. Never a shell string; the URL is checked against a strict pattern first. */
export function openCommand(url, platform = process.platform) {
  if (!OPENABLE_URL.test(url)) throw new Error('Refusing to open an address with unexpected characters.');
  if (platform === 'darwin') return { bin: 'open', args: [url] };
  if (platform === 'win32') return { bin: 'cmd', args: ['/d', '/s', '/c', `start "" "${url}"`], options: { windowsVerbatimArguments: true } }; // the URL is quoted, so its `&` is not a command separator
  return { bin: 'xdg-open', args: [url] };
}

/** The real opener: execFile, argument array, no shell. Resolves true when the command started without error. */
export function browserOpener({ platform = process.platform, run = execFile } = {}) {
  return (url) => new Promise((done) => {
    let c;
    try { c = openCommand(url, platform); } catch { return done(false); }
    try { run(c.bin, c.args, { windowsHide: true, shell: false, timeout: 15_000, ...(c.options ?? {}) }, (err) => done(!err)); } catch { done(false); }
  });
}

// ------------------------------------------------------------------ the approval page (plain HTML, no external assets)
const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
const page = (status, title, inner) => ({
  status, headers: PAGE_HEADERS,
  body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#f4f4f6;color:#16161d}main{max-width:34rem;margin:8vh auto;padding:1.5rem 1.75rem;background:#fff;border:1px solid #d6d6de;border-radius:10px}h1{font-size:1.3rem;margin:.2rem 0 1rem}.code{font:700 2.4rem/1 ui-monospace,monospace;letter-spacing:.3em;margin:.5rem 0 1.2rem}button{font:inherit;padding:.6rem 1.6rem;margin-right:.7rem;border-radius:8px;border:1px solid #6b6b78;background:#fff;cursor:pointer}button.allow{background:#2f5bd6;border-color:#2f5bd6;color:#fff}small{color:#555}</style></head><body><main>${inner}</main></body></html>\n`,
});
export function approvePage(pair, { readOnly = false } = {}) {
  const who = escHtml(pair.origin);
  const can = readOnly
    ? 'It will be able to list your sessions and folders and read their activity. This helper is read-only, so it cannot send messages, move, stop, approve tools or archive.'
    : 'It will be able to list your sessions and folders, read their activity, and send messages, move, stop, approve tools and archive on your behalf.';
  return page(200, 'Allow CrewCraft to connect?', `<h1>Allow ${who} to connect?</h1><p><b>${who}</b> wants to connect to your Kiro Crew on this computer. ${can}</p><p>Check that this code matches the one shown on the website. If it does not, press Deny.</p><div class="code">${escHtml(pair.code)}</div><form method="post" action="/approve"><input type="hidden" name="pair" value="${escHtml(pair.id)}"><input type="hidden" name="n" value="${escHtml(pair.nonce)}"><button class="allow" type="submit" name="decision" value="allow">Allow</button><button type="submit" name="decision" value="deny">Deny</button></form><p><small>You can take this back later: run <code>node ~/.directorcraft/crew-bridge.mjs forget</code> on this computer.</small></p>`);
}
export const approveGonePage = () => page(404, 'Request not found', '<h1>This request is no longer open</h1><p>It was answered, replaced by a newer one, or it timed out after 2 minutes. Go back to the website and press Try again.</p>');
export const approveDonePage = (allowed) => page(200, allowed ? 'Allowed' : 'Denied', allowed ? '<h1>Allowed</h1><p>You can close this window and go back to the website. It will connect on its own.</p>' : '<h1>Denied</h1><p>Nothing was shared. You can close this window.</p>');
export const approveRefusedPage = (why) => page(403, 'Refused', `<h1>Refused</h1><p>${escHtml(why)}</p>`);

// ------------------------------------------------------------------ the bridge
/**
 * createBridge builds the request handler. `handle({method, url, headers, body})` is a function of the request and the injected
 * `fetch`, `runner`, `now`, so tests drive it with a fake gateway and no real Kiro Crew.
 */
export function createBridge(options = {}) {
  const gatewayUrl = parseGatewayUrl(options.gatewayUrl ?? DEFAULT_GATEWAY_URL);
  const origins = [...new Set(options.origins?.length ? options.origins : DEFAULT_ORIGINS)];
  for (const o of origins) if (!/^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(o)) throw new Error(`Invalid --origin "${o}": use an origin such as http://localhost:5173 (no path, no wildcard).`);
  const port = options.port ?? DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port must be 1 to 65535.');
  const kirocrewBin = options.kirocrewBin ?? null; // null: find it (discoverKirocrew)
  if (kirocrewBin !== null && (typeof kirocrewBin !== 'string' || !kirocrewBin || kirocrewBin.startsWith('-') || CONTROL_RE.test(kirocrewBin))) throw new Error('--kirocrew-bin must be a command name or path.');
  const serveDir = options.serveDir ? resolve(String(options.serveDir)) : null;
  const cfg = {
    readOnly: options.readOnly === true,
    fetch: options.fetch ?? globalThis.fetch,
    runner: options.runner ?? execRunner(),
    now: options.now ?? (() => Date.now()),
    log: options.log ?? ((line) => console.log(line)),
    home: options.home ?? bridgeHome(),
    noOpen: options.noOpen === true,
    opener: options.opener ?? browserOpener(),
    announce: options.announce ?? ((line) => console.log(line)), // where an approval address goes when no browser is opened for the person
    discover: options.discover ?? (() => discoverKirocrew()),
    token: options.token ?? randomBytes(24).toString('base64url'),
    rate: { max: options.rateMax ?? 120, windowMs: options.rateWindowMs ?? 1000 },
    maxAuthFailures: options.maxAuthFailures ?? 10,
  };
  // When the bridge serves the app itself, its own origin is a same-origin caller: allow it so POSTs (which carry Origin) pass.
  const allowedOrigins = serveDir ? [...new Set([...origins, `http://127.0.0.1:${port}`, `http://localhost:${port}`])] : origins;
  const st = {
    port,
    link: typeof options.linkToken === 'string' && options.linkToken ? options.linkToken : null, // from --token-stdin: usable once
    cookie: null, // `mc_token_<port>=<session>`, memory only
    minting: null,
    lastMintAt: 0,
    gen: 0, // bumps on every new session cookie, so a call that hit a 401 can tell whether someone already signed in again
    mintFailure: null, // { at, error }: a failed sign-in is not retried for 5 s, so a broken setup does not spawn the CLI on every poll
    verified: false,
    lastKey: '',
    seq: 0,
    snap: null, // { at, key, value, rows }
    snapFlight: null,
    status: null, statusFlight: null,
    agents: null,
    tails: new Map(), // session id -> { at, data }
    hits: [],
    authFailures: [],
    loggedReasons: new Set(),
    pairs: new Map(), // pairId -> { id, origin, code, nonce, createdAt, expiresAt, status, token }
    pairStarts: [],
    health: null, // { at, up }
    found: null, // { at, value }
  };
  const secrets = () => [cfg.token, st.cookie?.split('=')[1], st.link];
  const clean = (s) => redact(s, secrets());
  const logOnce = (msg) => { const m = clean(msg).slice(0, 300); if (!st.loggedReasons.has(m)) { st.loggedReasons.add(m); cfg.log(`${new Date(cfg.now()).toISOString()} ${m}`); } };

  // -------- gateway access
  /** One HTTP call to the gateway. Never follows a redirect, never sends the cookie unless asked. Returns { status, headers, text }. */
  async function raw(method, path, { query, body, cookie = true } = {}) {
    const url = new URL(path, gatewayUrl);
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, String(v));
    const headers = { accept: 'application/json' };
    if (cookie && st.cookie) headers.cookie = st.cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res;
    try {
      res = await cfg.fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS) });
    } catch (e) {
      const timedOut = e?.name === 'TimeoutError' || e?.name === 'AbortError';
      throw new HttpError(502, 'gateway-unreachable', timedOut
        ? `The Kiro Crew gateway at ${gatewayUrl} did not answer within ${GATEWAY_TIMEOUT_MS / 1000} seconds. It may be busy; try again.`
        : `Could not reach the Kiro Crew gateway at ${gatewayUrl}. Is it running? Start it with: kirocrew gateway`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_GATEWAY_BYTES) throw new HttpError(502, 'gateway-error', 'The Kiro Crew gateway answered with more data than the bridge accepts.');
    return { status: res.status, headers: res.headers, text: buf.toString('utf8') };
  }

  function takeCookie(res) {
    const all = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') ?? ''];
    for (const c of all) {
      const m = /^(mc_token_\d+)=([^;]+)/.exec(String(c));
      if (m) { st.cookie = `${m[1]}=${m[2]}`; st.gen += 1; return true; } // K/dashboard/token_auth.py:1471 sets `mc_token_<port>` (httponly) after a `?token=` link is exchanged
    }
    return false;
  }

  /** Get a dashboard session: run `kirocrew token --ttl 12h` (or use the --token-stdin link once) and exchange the link for the session cookie. */
  async function mint() {
    if (st.minting) return st.minting;
    if (st.mintFailure && cfg.now() - st.mintFailure.at < 5000) throw st.mintFailure.error;
    st.minting = (async () => {
      try {
        let link = null;
        if (st.link) { link = st.link; st.link = null; } // a stdin link is single use: it cannot be minted again
        else if (options.linkToken && st.lastMintAt > 0) throw new HttpError(502, 'gateway-refused', 'The Kiro Crew session from --token-stdin has ended and the bridge was not allowed to run `kirocrew token`. Restart the bridge to sign in again.');
        else {
          const bin = kirocrewBin ?? findKirocrew()?.bin;
          if (!bin) throw new HttpError(502, 'gateway-refused', KIROCREW_NOT_FOUND);
          const r = await cfg.runner(bin, ['token', '--ttl', SESSION_TTL, '--port', String(new URL(gatewayUrl).port || (gatewayUrl.startsWith('https') ? 443 : 80))]); // K/cli_parser_gateway.py:426-434
          if (r.code !== 0) {
            const why = r.stderr === 'not-found' ? `The "${bin}" command was not found. Start the bridge from a terminal where \`kirocrew token\` works, or pipe a link in with --token-stdin.` : `\`kirocrew token\` failed: ${oneLine(clean(failureText(r.stderr) || r.stdout || r.stderr), 240)}. Run the bridge in your own terminal, not inside an agent sandbox (the gateway refuses sandboxed callers).`;
            throw new HttpError(502, 'gateway-refused', why);
          }
          link = extractLinkToken(r.stdout);
          if (!link) throw new HttpError(502, 'gateway-refused', '`kirocrew token` printed no sign-in link the bridge could read.');
        }
        st.lastMintAt = cfg.now();
        st.cookie = null;
        const res = await raw('GET', '/api/version', { query: { token: link }, cookie: false }); // K/dashboard/handlers/core.py:427; any authenticated path exchanges the link
        if (res.status === 401 || res.status === 403) throw new HttpError(502, 'gateway-refused', 'The Kiro Crew gateway did not accept the sign-in link (links last 5 minutes and work once per sign-in). Restart the bridge.');
        if (res.status < 200 || res.status >= 300) throw new HttpError(502, 'gateway-error', `The Kiro Crew gateway answered ${res.status} to the sign-in link.`);
        if (!takeCookie(res)) throw new HttpError(502, 'gateway-refused', 'The Kiro Crew gateway accepted the sign-in link but gave no session. Is this the right gateway?');
        st.lastMintAt = cfg.now();
        st.verified = true;
        st.mintFailure = null;
      } catch (e) {
        if (e instanceof HttpError) { logOnce(e.message); st.mintFailure = { at: cfg.now(), error: e }; }
        throw e;
      } finally { st.minting = null; }
    })();
    return st.minting;
  }

  /** An authenticated gateway call returning parsed JSON. One re-mint on 401/403, then `gateway-refused`. */
  async function gw(method, path, opts = {}) {
    if (!st.cookie) await mint();
    const gen = st.gen;
    let res = await raw(method, path, opts);
    if (res.status === 401 || res.status === 403) {
      if (st.minting) await st.minting; // another call is already signing in again: join it
      else if (st.gen === gen) { // nobody has signed in since this request started
        if (cfg.now() - st.lastMintAt < REMINT_COOLDOWN_MS) throw refused(res); // a fresh sign-in was just refused: it is a real refusal
        st.cookie = null;
        await mint();
      }
      res = await raw(method, path, opts);
      if (res.status === 401 || res.status === 403) throw refused(res);
    }
    takeCookie(res);
    const j = res.text ? parseJson(res.text) : {};
    if (res.status >= 200 && res.status < 300) { st.verified = true; return j ?? {}; }
    const detail = oneLine(clean(isObj(j) ? (typeof j.error === 'string' ? j.error : typeof j.message === 'string' ? j.message : '') + (typeof j.code === 'string' ? ` (${j.code})` : '') : res.text), 200);
    if (res.status === 404) throw new HttpError(404, 'not-found', `Kiro Crew does not have that${detail ? `: ${detail}` : ' (it may have been closed)'}.`);
    if (res.status >= 300 && res.status < 400) throw new HttpError(502, 'gateway-error', 'The Kiro Crew gateway answered with a redirect, which the bridge does not follow.');
    throw new HttpError(502, 'gateway-error', `The Kiro Crew gateway answered ${res.status}${detail ? `: ${detail}` : '.'}`);
  }
  const refused = (res) => {
    const j = parseJson(res.text);
    const detail = oneLine(clean(isObj(j) && typeof j.error === 'string' ? j.error : ''), 160);
    return new HttpError(502, 'gateway-refused', `The Kiro Crew gateway refused the bridge's sign-in (${res.status})${detail ? `: ${detail}` : ''}. Restart the bridge to sign in again.`);
  };

  const invalidate = () => { st.snap = null; st.tails.clear(); };

  /** Where the kirocrew command is, looked up at most once every 10 s (hello is polled). */
  function findKirocrew() {
    if (st.found && cfg.now() - st.found.at < 10_000) return st.found.value;
    let value = null;
    try { value = cfg.discover(); } catch { value = null; }
    st.found = { at: cfg.now(), value };
    return value;
  }
  const kirocrewFound = () => (kirocrewBin !== null ? true : findKirocrew() !== null);

  // -------- approved sites (persistent grants) and pairing
  const grantOf = (bearer, origin) => {
    if (origin === undefined) return null; // a grant belongs to one site: it is honoured only when that site's Origin comes with it
    const hash = sha256(bearer);
    return readGrants(cfg.home).find((g) => g.tokenHash === hash && g.origin === origin) ?? null;
  };
  const prunePairs = () => { const t = cfg.now(); for (const [id, p] of st.pairs) if (t - p.createdAt > 600_000) st.pairs.delete(id); };
  const pairState = (p) => (p.status === 'pending' && cfg.now() >= p.expiresAt ? 'expired' : p.status);

  function approvalUrl(p) { return `http://127.0.0.1:${st.port}/approve?pair=${p.id}&n=${p.nonce}`; }
  function showApproval(p) {
    const url = approvalUrl(p);
    if (cfg.noOpen) { cfg.announce(`Open this address to answer the request from ${p.origin} (code ${p.code}): ${url}`); return; }
    Promise.resolve().then(() => cfg.opener(url)).then((opened) => { if (opened === false) throw new Error('not opened'); }).catch(() => {
      cfg.announce(`Could not open a browser window. Open this address to answer the request from ${p.origin} (code ${p.code}): ${url}`);
    });
  }

  function startPair(origin) {
    prunePairs();
    const t = cfg.now();
    st.pairStarts = st.pairStarts.filter((x) => t - x < 60_000);
    if (st.pairStarts.length >= PAIR_STARTS_PER_MINUTE) throw new HttpError(429, 'rate-limited', 'Too many connection requests in a minute. Wait a moment and try again.');
    st.pairStarts.push(t);
    const pending = [...st.pairs.values()].filter((p) => pairState(p) === 'pending').sort((a, b) => a.createdAt - b.createdAt);
    while (pending.length >= MAX_PENDING_PAIRS) pending.shift().status = 'expired'; // a 4th start replaces the oldest
    const p = { id: randomBytes(16).toString('base64url'), origin, code: String(randomInt(0, 10_000)).padStart(4, '0'), nonce: randomBytes(16).toString('base64url'), createdAt: t, expiresAt: t + PAIR_TTL_SECS * 1000, status: 'pending', token: null };
    st.pairs.set(p.id, p);
    showApproval(p);
    return { pairId: p.id, code: p.code, expiresInSecs: PAIR_TTL_SECS };
  }

  /** The token is handed out once, and only to the Origin that started the pairing. Anyone else sees "not found". */
  function pairResult(id, origin) {
    const p = st.pairs.get(id);
    if (!p || p.origin !== origin) throw new HttpError(404, 'not-found', 'There is no such connection request (it may be from a different site).');
    const s = pairState(p);
    if (s === 'approved' && p.token) { const token = p.token; p.token = null; p.status = 'consumed'; return { status: 'approved', token }; }
    return { status: s === 'consumed' ? 'expired' : s };
  }

  function answerPair(id, nonce, decision) {
    const p = st.pairs.get(id);
    if (!p || !tokenEquals(nonce, p.nonce) || pairState(p) !== 'pending') return null;
    if (decision === 'allow') {
      const token = randomBytes(24).toString('base64url');
      let grants = readGrants(cfg.home);
      const own = grants.filter((g) => g.origin === p.origin);
      if (own.length >= MAX_GRANTS_PER_ORIGIN) grants = grants.filter((g) => !own.slice(0, own.length - MAX_GRANTS_PER_ORIGIN + 1).includes(g));
      grants.push({ origin: p.origin, tokenHash: sha256(token), createdAt: new Date(cfg.now()).toISOString() });
      writeGrants(cfg.home, grants.slice(-MAX_GRANTS)); // saved before the site is told, so a crash cannot leave a token the bridge does not know
      p.status = 'approved';
      p.token = token;
      cfg.log(`${new Date(cfg.now()).toISOString()} approved ${p.origin}`);
    } else { p.status = 'denied'; cfg.log(`${new Date(cfg.now()).toISOString()} denied ${p.origin}`); }
    return decision;
  }

  async function gatewayUp() {
    if (st.health && cfg.now() - st.health.at < 2000) return st.health.up;
    let up = false;
    try { const r = await raw('GET', '/api/health', { cookie: false }); up = r.status >= 200 && r.status < 300; } catch { up = false; } // no sign-in, so hello never starts the kirocrew command
    st.health = { at: cfg.now(), up };
    return up;
  }

  async function hello(bearer, origin) {
    return { name: HELPER_NAME, version: HELPER_VERSION, port: st.port, gatewayReachable: await gatewayUp(), kirocrewFound: kirocrewFound(), paired: Boolean(bearer && origin !== undefined && grantOf(bearer, origin)) };
  }

  function revoke(bearer, origin) {
    const g = grantOf(bearer, origin);
    if (!g) return { revoked: false };
    writeGrants(cfg.home, readGrants(cfg.home).filter((x) => x.tokenHash !== g.tokenHash));
    cfg.log(`${new Date(cfg.now()).toISOString()} revoked ${g.origin}`);
    return { revoked: true };
  }

  // -------- gateway reads, cached ~1 s so many browser polls make one gateway read
  /** The newest rows of a session, one gateway read per second per session. K/dashboard/routes/chat.py:142 GET /api/chat/slots/{slot}?limit=N. */
  async function slotDetail(id, limit) {
    const key = `${id}|${limit}`;
    const hit = st.tails.get(key);
    if (hit && cfg.now() - hit.at < SNAPSHOT_TTL_MS) return hit.flight ?? hit.data;
    const flight = gw('GET', `/api/chat/slots/${enc(id)}`, { query: { limit } });
    st.tails.set(key, { at: cfg.now(), flight });
    try {
      const data = await flight;
      st.tails.set(key, { at: cfg.now(), data });
      for (const k of [...st.tails.keys()].slice(0, Math.max(0, st.tails.size - 40))) st.tails.delete(k);
      return data;
    } catch (e) { st.tails.delete(key); throw e; }
  }

  async function buildSnapshot() {
    const [slots, folders] = await Promise.all([
      gw('GET', '/api/chat/slots', { query: { crew: 'all' } }), // K/dashboard/routes/chat.py:118; `crew=all` keeps Crew Mode workers (K/crew_mode.py:610 list_view)
      gw('GET', '/api/chat/folders'), // K/dashboard/routes/sessions.py:101
    ]);
    if (!Array.isArray(slots) || !Array.isArray(folders)) throw new HttpError(502, 'gateway-error', 'The Kiro Crew gateway answered the session list in a shape the bridge does not know.');
    const rows = slots.filter((r) => isObj(r) && isId(r.key));
    const [spawn, agents] = await Promise.all([
      gw('GET', '/api/spawn', { query: { queued: 1 } }).catch((e) => { logOnce(`Sub-agents are not shown: ${e.message}`); return null; }), // K/dashboard/server_runtime/mcp_routes.py:160
      st.agents && cfg.now() - st.agents.at < AGENTS_TTL_MS ? st.agents.data : gw('GET', '/api/agents').then((d) => { st.agents = { at: cfg.now(), data: d }; return d; }).catch((e) => { logOnce(`Agents are not shown: ${e.message}`); return st.agents?.data ?? null; }), // K/dashboard/routes/agents.py:57
    ]);
    // What each running session is doing: the newest tool call without a result. Bounded, and a failed read only costs the phrase.
    const tails = new Map();
    await Promise.all(rows.filter((r) => r.running === true && r.pending_approval !== true).slice(0, MAX_ACTIVITY_READS).map(async (r) => {
      try { tails.set(r.key, (await slotDetail(r.key, 30))?.messages); } catch { /* the phrase falls back to "Working" */ }
    }));
    const sessions = rows.map((r) => mapSession(r, tails.get(r.key)));
    return {
      value: { folders: mapFolders(folders, sessions), sessions, subagents: mapSubagents(spawn, rows), agents: mapAgents(agents) },
      rows: new Map(rows.map((r) => [r.key, r])),
    };
  }

  /** The cached snapshot; `seq` rises by 1 only when the content changed. */
  async function getSnapshot() {
    if (st.snap && cfg.now() - st.snap.at < SNAPSHOT_TTL_MS) return st.snap;
    if (st.snapFlight) return st.snapFlight;
    st.snapFlight = (async () => {
      try {
        const built = await buildSnapshot();
        const key = JSON.stringify(built.value);
        if (st.lastKey !== key) { st.seq += 1; st.lastKey = key; }
        st.snap = { at: cfg.now(), key, value: built.value, rows: built.rows, seq: st.seq, atIso: new Date(cfg.now()).toISOString() };
        return st.snap;
      } finally { st.snapFlight = null; }
    })();
    return st.snapFlight;
  }

  async function status() {
    if (st.status && cfg.now() - st.status.at < STATUS_TTL_MS) return st.status.value;
    if (st.statusFlight) return st.statusFlight;
    st.statusFlight = (async () => {
      try {
        let reachable = false;
        let version = null;
        try { await raw('GET', '/api/health', { cookie: false }); reachable = true; } catch { reachable = false; } // K/dashboard/routes/realtime.py:74, a probe path that needs no sign-in
        if (reachable) {
          try { const v = await gw('GET', '/api/version'); version = typeof v?.version === 'string' ? clip(v.version, 40) : null; } catch (e) { logOnce(`Gateway sign-in problem: ${e.message}`); }
        }
        const value = { bridge: { version: VERSION }, gateway: { url: gatewayUrl, reachable, version }, verified: st.verified, readOnly: cfg.readOnly };
        st.status = { at: cfg.now(), value };
        return value;
      } finally { st.statusFlight = null; }
    })();
    return st.statusFlight;
  }

  // -------- transcripts
  async function sessionTranscript(id, after) {
    const detail = await slotDetail(id, after === undefined ? TAIL_LINES : TAIL_WINDOW);
    if (!isObj(detail) || !Array.isArray(detail.messages)) throw new HttpError(502, 'gateway-error', 'The Kiro Crew gateway answered the transcript in a shape the bridge does not know.');
    const total = Number.isInteger(detail.total) ? detail.total : detail.messages.length;
    const all = mapRows(detail.messages, total, detail.running === true);
    const w = windowLines(all, total, after);
    let pendingApproval = null;
    try { pendingApproval = pendingApprovalOf((await getSnapshot()).rows.get(id) ?? {}); } catch { pendingApproval = null; } // K/dashboard/slot_projection.py:645; the row comes from the list
    return { cursor: w.cursor, lines: w.lines, pendingApproval };
  }

  async function subagentTranscript(id, after) {
    const d = await gw('GET', `/api/spawn/${enc(id)}`); // K/dashboard/server_runtime/mcp_routes.py:172
    const lines = subagentLines(id, isObj(d) ? d : {});
    const cursor = sha256(JSON.stringify(lines)).slice(0, 24);
    if (after !== undefined && after === cursor) return { cursor, lines: [], pendingApproval: null };
    return { cursor, lines, pendingApproval: null };
  }

  // -------- commands
  async function sendMessage(id, text) {
    // POST /api/chat creates a session when the slot name is new (K/dashboard/chat_api/chat_send.py:375 `slot`), so only a known session may be written to.
    const snap = await getSnapshot();
    if (!snap.rows.has(id)) throw new HttpError(404, 'not-found', 'Kiro Crew does not have that session (it may have been closed).');
    // `?ws=1` answers JSON at once instead of an SSE stream (chat_send.py:1453, receipt 1931); `meta.sendId` lets open dashboards draw the row (chat_send.py:1717).
    await gw('POST', '/api/chat', { query: { ws: 1 }, body: { slot: id, message: text, meta: { sendId: `crewcraft-${randomBytes(8).toString('hex')}` } } });
    invalidate();
  }

  async function createSession(v) {
    const body = { no_session_folder: true }; // no new project directory on disk (K/dashboard/chat_api/slot_create.py:1075)
    if (v.title) body.title = v.title; // 278
    if (v.folderId) body.folder_id = v.folderId; // 359
    if (v.agent) body.agent = v.agent; // 316
    const created = await gw('POST', '/api/chat/slots', { body }); // K/dashboard/routes/chat.py:119; the answer is the new session's row (slot_create.py:1495)
    if (!isObj(created) || !isId(created.key)) throw new HttpError(502, 'gateway-error', 'The Kiro Crew gateway created a session but gave no id.');
    invalidate();
    if (v.prompt) {
      try { await sendMessage(created.key, v.prompt); } catch (e) {
        throw new HttpError(502, e.code ?? 'gateway-error', `The session was created, but its first message was not accepted: ${e.message}`, { id: created.key });
      }
    }
    return { id: created.key };
  }

  async function stopSession(id) {
    const r = await gw('POST', `/api/chat/slots/${enc(id)}/stop`); // K/dashboard/routes/chat.py:176; answers {"ok":true} or {"ok":true,"info":...} (turn_stop.py:825-989)
    invalidate();
    return { stopped: isObj(r) && r.ok === true && r.compacting !== true && r.info !== 'no active turn' && r.info !== 'not running' };
  }

  async function decide(id, v) {
    const a = decodeApprovalId(v.approvalId);
    if (!a) throw bad('approvalId is not one this bridge gave out. Read the transcript again for the current approval.');
    const responseId = randomBytes(12).toString('hex'); // slot_approval.py:1188 read_response_id: a retry of one click replays its outcome
    if (a.origin === 'native') {
      // The dashboard's own body (first-load-shared-BWXe07ix.js `decideApproval`): action approved | rejected_once, origin native, request_id, request_mid.
      await gw('POST', `/api/chat/slots/${enc(id)}/approve`, { body: { action: v.decision === 'approve' ? 'approved' : 'rejected_once', origin: 'native', request_id: a.requestId, request_mid: a.token, response_id: responseId } }); // K/dashboard/routes/sessions.py:71; slot_approval.py:1135,1180,1219
    } else {
      // Coordinator approvals (a sub-agent spawn gate or a tool prompt raised inside a sub-agent): K/dashboard/handlers/sessions_parts/live_turn.py:143,175.
      await gw('POST', `/api/approvals/${enc(a.requestId)}/${v.decision === 'approve' ? 'approve' : 'reject_once'}`, { query: { origin: 'coordinator', slot: id, instance: a.token }, body: { response_id: responseId } }); // K/dashboard/routes/system.py:302
    }
    invalidate();
    return { ok: true };
  }

  async function archiveSession(id) {
    // The gateway's DELETE closes a conductor's managed sessions with it (K/dashboard/chat_api/slot_lifecycle.py:1348). The bridge refuses when that would happen.
    const pre = await gw('GET', `/api/chat/slots/${enc(id)}/close-preview`); // K/dashboard/routes/chat.py:203; answers {"workers": N} (conductor_close.py:195)
    const workers = isObj(pre) && Number.isInteger(pre.workers) ? pre.workers : 0;
    if (workers > 0) throw bad(`Closing this session would also close ${workers} other session${workers === 1 ? '' : 's'} it manages. Close it in Kiro Crew itself, where you can see them.`);
    await gw('DELETE', `/api/chat/slots/${enc(id)}`); // routes/chat.py:204; the dashboard restores a closed session from its history
    invalidate();
    return { ok: true };
  }

  // -------- http-shaped handler
  const json = (status, body, headers = {}) => ({ status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }, body: JSON.stringify(body) });
  const fail = (e) => (e instanceof HttpError
    ? json(e.status, { error: { code: e.code, message: e.message, ...e.extra } })
    : json(500, { error: { code: 'internal', message: 'The bridge hit an unexpected error.' } }));

  const idFrom = (seg) => {
    let id;
    try { id = decodeURIComponent(seg); } catch { throw bad('The id in the address is not valid.'); }
    if (!isId(id)) throw bad('The id in the address is not valid (1 to 200 printable characters).');
    return id;
  };
  const parseBody = (body, check) => {
    const j = body === '' ? {} : parseJson(body);
    if (j === undefined) throw bad('The request body is not valid JSON.');
    const r = check(j);
    if (!r.ok) throw bad(r.error);
    return r.value;
  };

  async function route(method, path, query, body) {
    let m;
    if (method === 'GET' && path === '/v1/status') return json(200, await status());
    if (method === 'GET' && path === '/v1/snapshot') {
      const s = await getSnapshot();
      return json(200, { seq: s.seq, at: s.atIso, ...s.value });
    }
    if (method === 'GET' && (m = /^\/v1\/sessions\/([^/]+)\/transcript$/.exec(path))) return json(200, await sessionTranscript(idFrom(m[1]), query.get('after') || undefined));
    if (method === 'GET' && (m = /^\/v1\/subagents\/([^/]+)\/transcript$/.exec(path))) return json(200, await subagentTranscript(idFrom(m[1]), query.get('after') || undefined));
    if (method === 'POST' && path.startsWith('/v1/') && cfg.readOnly) throw new HttpError(403, 'read-only', 'This bridge was started with --read-only, so it cannot change anything in Kiro Crew.');
    if (method === 'POST' && path === '/v1/sessions') return json(201, await createSession(parseBody(body, validate.createSession)));
    if (method === 'POST' && path === '/v1/folders') {
      const v = parseBody(body, validate.folderCreate);
      const f = await gw('POST', '/api/chat/folders', { body: { name: v.name } }); // K/dashboard/routes/sessions.py:102; answers the folder row (chat_folders_routes.py:339)
      if (!isObj(f) || !isId(f.id)) throw new HttpError(502, 'gateway-error', 'The Kiro Crew gateway created a folder but gave no id.');
      invalidate();
      return json(201, { id: f.id });
    }
    if (method === 'POST' && (m = /^\/v1\/sessions\/([^/]+)\/(messages|stop|folder|title|approval|archive)$/.exec(path))) {
      const id = idFrom(m[1]);
      switch (m[2]) {
        case 'messages': await sendMessage(id, parseBody(body, validate.message).text); return json(202, { accepted: true });
        case 'stop': parseBody(body, validate.stop); return json(200, await stopSession(id));
        case 'folder': {
          const v = parseBody(body, validate.folder);
          await gw('PATCH', `/api/chat/slots/${enc(id)}/folder`, { body: { folder_id: v.folderId ?? '' } }); // K/dashboard/routes/sessions.py:124; chat_folders.py:214 (`""` takes it out of its folder)
          invalidate();
          return json(200, { ok: true });
        }
        case 'title': {
          const v = parseBody(body, validate.title);
          await gw('PATCH', `/api/chat/slots/${enc(id)}/title`, { body: { title: v.title } }); // K/dashboard/routes/sessions.py:95; chat_title_explicit.py:257
          invalidate();
          return json(200, { ok: true });
        }
        case 'approval': return json(200, await decide(id, parseBody(body, validate.approval)));
        default: parseBody(body, validate.archive); return json(200, await archiveSession(id));
      }
    }
    throw new HttpError(404, 'not-found', 'Unknown route.');
  }

  // -------- static files (--serve)
  async function serveStatic(method, rawPath, accept) {
    if (method !== 'GET' && method !== 'HEAD') return json(405, { error: { code: 'bad-request', message: 'Only GET and HEAD are served here.' } }, { allow: 'GET, HEAD' });
    let p;
    try { p = decodeURIComponent(rawPath); } catch { return json(400, { error: { code: 'bad-request', message: 'Bad path.' } }); }
    if (p.includes('\0') || p.includes('\\')) return json(404, { error: { code: 'not-found', message: 'Not found.' } });
    const segs = p.split('/').filter((s) => s !== '');
    if (segs.some((s) => s === '..' || s === '.' || s.startsWith('.'))) return json(404, { error: { code: 'not-found', message: 'Not found.' } }); // no traversal, no dotfiles
    const root = serveDir;
    const send = async (file) => {
      let real;
      try {
        real = await realpath(file);
        const realRoot = await realpath(root);
        if (real !== realRoot && !real.startsWith(realRoot + sep)) return null; // a symlink out of the served folder
        const s = await stat(real);
        if (!s.isFile() || s.size > MAX_STATIC_BYTES) return null;
        const data = method === 'HEAD' ? Buffer.alloc(0) : await readFile(real);
        const ext = extname(real).toLowerCase();
        return { status: 200, headers: { 'content-type': MIME[ext] ?? 'application/octet-stream', 'content-length': String(s.size), 'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=300', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' }, body: data };
      } catch { return null; }
    };
    let target = join(root, ...segs);
    if (!(target === root || target.startsWith(root + sep))) return json(404, { error: { code: 'not-found', message: 'Not found.' } });
    let res = null;
    try { if ((await stat(target)).isDirectory()) target = join(target, 'index.html'); } catch { /* handled below */ }
    res = await send(target);
    if (res) return res;
    // Single-page app fallback: only for what looks like a page address, never for a missing asset.
    if (!extname(segs[segs.length - 1] ?? '') && String(accept ?? '').includes('text/html')) { res = await send(join(root, 'index.html')); if (res) return res; }
    return json(404, { error: { code: 'not-found', message: 'Not found.' } });
  }

  const cors = (origin, privateNetwork) => ({ 'access-control-allow-origin': origin, vary: 'Origin', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-max-age': '600', ...(privateNetwork ? { 'access-control-allow-private-network': 'true' } : {}) });

  async function handle({ method = 'GET', url = '/', headers = {}, body = '' }) {
    const started = cfg.now();
    let parsed;
    try { parsed = new URL(String(url), 'http://bridge.invalid'); } catch { parsed = new URL('/', 'http://bridge.invalid'); }
    const path = parsed.pathname;
    const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v[0] : v]));
    const isApi = path.startsWith('/v1/');
    const respond = (res, label) => {
      const shown = label ?? (isApi ? path.replace(/^(\/v1\/(?:sessions|subagents)\/)[^/]+/, '$1:id') : '/(file)');
      cfg.log(`${new Date(started).toISOString()} ${String(method).slice(0, 8)} ${shown.replace(/[^\x20-\x7e]/g, '?').slice(0, 80)} ${res.status} ${cfg.now() - started}ms`);
      return res;
    };
    // DNS-rebinding guard: only the loopback host names this process listens on.
    if (!new RegExp(`^(127\\.0\\.0\\.1|localhost):${st.port}$`).test(String(h.host ?? ''))) return respond(json(403, { error: { code: 'forbidden-origin', message: 'Unexpected Host header: the bridge answers only on 127.0.0.1 or localhost at its own port.' } }));
    if (path === '/approve') return respond(await approve(method, parsed.searchParams, h, String(body)), '/approve');
    if (!isApi) {
      if (!serveDir) return respond(json(404, { error: { code: 'not-found', message: 'Unknown route. This bridge was not started with --serve.' } }));
      return respond(await serveStatic(method, path, h.accept));
    }
    const origin = h.origin;
    const allowed = origin !== undefined && allowedOrigins.includes(origin);
    if (origin !== undefined && !allowed) return respond(json(403, { error: { code: 'forbidden-origin', message: 'This origin is not allowed. Start the bridge with --origin <origin>.' } }));
    const cheaders = allowed ? cors(origin, h['access-control-request-private-network'] === 'true') : {};
    if (method === 'OPTIONS') return respond({ status: 204, headers: cheaders, body: '' });
    const send = (res) => respond({ ...res, headers: { ...res.headers, ...cheaders } });
    const t = cfg.now();
    st.hits = st.hits.filter((x) => t - x < cfg.rate.windowMs);
    if (st.hits.length >= cfg.rate.max) return send(json(429, { error: { code: 'rate-limited', message: 'Too many requests. Slow down.' } }, { 'retry-after': '1' }));
    st.hits.push(t);
    const bearer = /^Bearer (.+)$/.exec(String(h.authorization ?? ''))?.[1];
    // Open to any allowed Origin, no token: say whether the helper is up, and start or follow a pairing.
    let pm;
    try {
      if (method === 'GET' && path === '/v1/hello') return send(json(200, await hello(bearer, origin)));
      if (method === 'POST' && path === '/v1/pair/start') {
        if (!allowed) throw new HttpError(403, 'forbidden-origin', 'Pairing needs a request from an allowed website (no Origin header was sent).');
        const b = body === '' ? {} : parseJson(String(body));
        if (!isObj(b)) throw bad('The body must be a JSON object ({}).');
        return send(json(200, startPair(origin)));
      }
      if (method === 'GET' && (pm = /^\/v1\/pair\/([A-Za-z0-9_-]{8,64})$/.exec(path))) {
        if (!allowed) throw new HttpError(403, 'forbidden-origin', 'This needs a request from an allowed website (no Origin header was sent).');
        return send(json(200, pairResult(pm[1], origin)));
      }
    } catch (e) { return send(fail(e)); }
    st.authFailures = st.authFailures.filter((x) => t - x < 60_000);
    if (st.authFailures.length >= cfg.maxAuthFailures) return send(json(429, { error: { code: 'rate-limited', message: 'Too many wrong pairing tokens. Wait a minute.' } }, { 'retry-after': '60' }));
    const viaGrant = Boolean(bearer) && !tokenEquals(bearer, cfg.token) && grantOf(bearer, origin) !== null;
    if (!bearer || !(tokenEquals(bearer, cfg.token) || viaGrant)) {
      st.authFailures.push(t);
      return send(json(401, { error: { code: 'unauthorized', message: 'Missing or wrong pairing token. Open the link the bridge printed when it started.' } }));
    }
    if (Buffer.byteLength(String(body)) > MAX_BODY_BYTES) return send(json(413, { error: { code: 'bad-request', message: `The request body is larger than ${MAX_BODY_BYTES} bytes.` } }));
    try {
      if (method === 'POST' && path === '/v1/revoke') return send(json(200, revoke(bearer, origin))); // allowed even with --read-only: it only removes the caller's own access
      return send(await route(method, path, parsed.searchParams, String(body)));
    } catch (e) { return send(fail(e)); }
  }

  /** The approval page: GET shows it, POST answers it. Same-origin and the one-time nonce are both required for the POST. */
  async function approve(method, query, h, body) {
    const refuse = (why) => approveRefusedPage(why);
    if (method === 'GET' || method === 'HEAD') {
      const id = query.get('pair') ?? '';
      const nonce = query.get('n') ?? '';
      const p = /^[A-Za-z0-9_-]{8,64}$/.test(id) && /^[A-Za-z0-9_-]{8,64}$/.test(nonce) ? st.pairs.get(id) : undefined;
      if (!p || !tokenEquals(nonce, p.nonce) || pairState(p) !== 'pending') return approveGonePage();
      const res = approvePage(p, { readOnly: cfg.readOnly });
      return method === 'HEAD' ? { ...res, body: '' } : res;
    }
    if (method !== 'POST') return json(405, { error: { code: 'bad-request', message: 'Only GET and POST are served here.' } }, { allow: 'GET, HEAD, POST' });
    // CSRF: the browser must say the form came from this very page (Origin is our own), the content must be a plain form post, and the nonce must match.
    const own = [`http://127.0.0.1:${st.port}`, `http://localhost:${st.port}`];
    if (!own.includes(h.origin ?? '')) return refuse('This answer did not come from the approval page on this computer, so it was ignored.');
    if (h['sec-fetch-site'] !== undefined && h['sec-fetch-site'] !== 'same-origin') return refuse('This answer did not come from the approval page on this computer, so it was ignored.');
    if (!/^application\/x-www-form-urlencoded\b/i.test(String(h['content-type'] ?? ''))) return refuse('This answer was not sent by the approval page, so it was ignored.');
    if (Buffer.byteLength(body) > 4096) return json(413, { error: { code: 'bad-request', message: 'The request body is too large.' } });
    const f = new URLSearchParams(body);
    const decision = f.get('decision');
    if (decision !== 'allow' && decision !== 'deny') return refuse('The answer was not Allow or Deny.');
    const id = f.get('pair') ?? '';
    const nonce = f.get('n') ?? '';
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id) || !/^[A-Za-z0-9_-]{8,64}$/.test(nonce)) return refuse('The answer did not carry a valid request.');
    let done;
    try { done = answerPair(id, nonce, decision); } catch { return page(500, 'Could not save', '<h1>Could not save the approval</h1><p>The helper could not write its settings file in ~/.directorcraft. Nothing was allowed. Check the folder permissions and press Try again on the website.</p>'); }
    return done === null ? approveGonePage() : approveDonePage(done === 'allow');
  }

  // -------- real server
  let server = null;
  function listen(p = st.port) {
    return new Promise((done, reject) => {
      server = createServer((req, res) => {
        let size = 0;
        const chunks = [];
        let aborted = false;
        req.on('data', (c) => {
          size += c.length;
          if (size > MAX_BODY_BYTES) { aborted = true; res.writeHead(413, { 'content-type': 'application/json', connection: 'close' }); res.end(JSON.stringify({ error: { code: 'bad-request', message: 'The request body is too large.' } })); req.destroy(); return; }
          chunks.push(c);
        });
        req.on('end', async () => {
          if (aborted) return;
          const out = await handle({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
          res.writeHead(out.status, out.headers);
          res.end(out.body);
        });
      });
      server.once('error', reject);
      // Explicit loopback address, never 0.0.0.0 or ::. A taken port fails; there is no fallback to another one.
      server.listen({ port: p, host: '127.0.0.1', exclusive: true }, () => { st.port = server.address().port; done(server.address()); });
    });
  }
  const close = () => new Promise((done) => { if (!server) return done(); server.close(() => done()); server.closeAllConnections?.(); });
  /** The links to open. With --serve the app is on the bridge's own origin. */
  const readyLinks = () => (serveDir ? [`http://127.0.0.1:${st.port}/?domain=crew#kc-bridge=${cfg.token}`] : origins.map((o) => `${o}/?domain=crew#kc-bridge=${cfg.token}`));

  return { handle, listen, close, readyLinks, token: cfg.token, origins: allowedOrigins, gatewayUrl, get port() { return st.port; }, state: st };
}

// ------------------------------------------------------------------ command line
const COMMANDS = new Set(['run', 'install', 'uninstall', 'status', 'forget']);
const USAGE = 'Usage: node crew-bridge.mjs [install | uninstall [--purge] | status | forget | run] [--port 1337] [--gateway-url http://127.0.0.1:5476] [--origin <origin>]... [--read-only] [--no-open] [--serve <dir>] [--token-stdin] [--kirocrew-bin kirocrew]';
export function parseArgs(argv) {
  const o = { command: 'run', port: DEFAULT_PORT, gatewayUrl: DEFAULT_GATEWAY_URL, origins: [], readOnly: false, serveDir: null, tokenStdin: false, kirocrewBin: null, noOpen: false, purge: false, service: false };
  let sawCommand = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined) throw new Error(`${a} needs a value.`); return v; };
    if (a === '--port') { o.port = Number(val()); if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) throw new Error('--port must be 1 to 65535.'); }
    else if (a === '--gateway-url') o.gatewayUrl = val();
    else if (a === '--origin') o.origins.push(val());
    else if (a === '--read-only') o.readOnly = true;
    else if (a === '--no-open') o.noOpen = true;
    else if (a === '--purge') o.purge = true;
    else if (a === '--service') o.service = true;
    else if (a === '--serve') o.serveDir = val();
    else if (a === '--token-stdin') o.tokenStdin = true;
    else if (a === '--kirocrew-bin') o.kirocrewBin = val();
    else if (!a.startsWith('-') && !sawCommand && COMMANDS.has(a)) { o.command = a; sawCommand = true; }
    else throw new Error(`Unknown option ${a}. ${USAGE}`);
  }
  if (o.purge && o.command !== 'uninstall') throw new Error(`--purge only goes with uninstall. ${USAGE}`);
  return o;
}

// ------------------------------------------------------------------ background service files (pure, so they are unit-tested without touching the machine)
const xmlEsc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const systemdQuote = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%').replace(/\$/g, '$$$$')}"`;

/** The arguments the background service runs the script with: the `run` command plus the flags the person gave to `install`. */
export function serviceArgs(opts) {
  return ['run', '--service', '--port', String(opts.port), ...(opts.gatewayUrl !== DEFAULT_GATEWAY_URL ? ['--gateway-url', opts.gatewayUrl] : []), ...opts.origins.flatMap((o) => ['--origin', o]), ...(opts.readOnly ? ['--read-only'] : []), ...(opts.kirocrewBin ? ['--kirocrew-bin', opts.kirocrewBin] : [])];
}

/** macOS: a per-user launch agent. KeepAlive restarts it; ThrottleInterval stops a tight loop when the port is taken. */
export function launchdPlist({ label = SERVICE_LABEL, execPath, script, args, logOut, logErr, env = {} }) {
  const strings = [execPath, script, ...args].map((a) => `    <string>${xmlEsc(a)}</string>`).join('\n');
  const envs = Object.entries(env).filter(([, v]) => typeof v === 'string' && v).map(([k, v]) => `    <key>${xmlEsc(k)}</key>\n    <string>${xmlEsc(v)}</string>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEsc(label)}</string>
  <key>ProgramArguments</key>
  <array>
${strings}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>${xmlEsc(logOut)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEsc(logErr)}</string>
${envs ? `  <key>EnvironmentVariables</key>\n  <dict>\n${envs}\n  </dict>\n` : ''}</dict>
</plist>
`;
}

/** Linux: a `systemd --user` unit. */
export function systemdUnit({ execPath, script, args, logOut, logErr, env = {} }) {
  const envLines = Object.entries(env).filter(([, v]) => typeof v === 'string' && v).map(([k, v]) => `Environment=${systemdQuote(`${k}=${v}`)}`);
  return `[Unit]
Description=CrewCraft helper (DirectorCraft bridge to your Kiro Crew)
After=network.target

[Service]
ExecStart=${[execPath, script, ...args].map(systemdQuote).join(' ')}
Restart=always
RestartSec=5
${envLines.join('\n')}${envLines.length ? '\n' : ''}StandardOutput=append:${logOut}
StandardError=append:${logErr}

[Install]
WantedBy=default.target
`;
}

const winQuote = (a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
/** Windows: the schtasks arguments for a per-user logon task (no admin: no /RL HIGHEST, no /RU SYSTEM). */
export function schtasksCreateArgs({ execPath, script, args }) {
  return ['/Create', '/TN', TASK_NAME, '/TR', [execPath, script, ...args].map(winQuote).join(' '), '/SC', 'ONLOGON', '/F'];
}

// ------------------------------------------------------------------ install / uninstall / status / forget
/** Real side effects for the subcommands. Tests replace this whole object with fakes. */
export function realDeps() {
  const run = execRunner();
  return {
    platform: process.platform, env: process.env, home: homedir(), uid: typeof process.getuid === 'function' ? process.getuid() : null,
    nodeVersion: process.versions.node, execPath: process.execPath, scriptPath: fileURLToPath(import.meta.url),
    exec: run,
    spawnDetached: (bin, args) => { const c = spawn(bin, args, { detached: true, stdio: 'ignore', windowsHide: true, shell: false }); c.on('error', () => {}); c.unref(); },
    fs: {
      mkdirp: (dir) => { const made = mkdirSync(dir, { recursive: true, mode: 0o700 }); if (made) chmodSync(dir, 0o700); },
      write: (file, text, mode = 0o644) => { writeFileSync(file, text, { mode }); chmodSync(file, mode); },
      copy: (from, to, mode = 0o755) => { const tmp = `${to}.${process.pid}.tmp`; copyFileSync(from, tmp); chmodSync(tmp, mode); renameSync(tmp, to); },
      remove: (p) => rmSync(p, { force: true }),
      exists: (p) => existsSync(p),
      /** Make a folder or log file private to this user (0700 / 0600), creating an empty log first so the service's own log is never world-readable. */
      secure: (p, mode, create = false) => { try { if (create && !existsSync(p)) writeFileSync(p, '', { mode }); chmodSync(p, mode); } catch { /* best effort: Windows ignores modes */ } },
    },
    fetch: (u, o) => globalThis.fetch(u, o),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    opener: browserOpener(),
    discover: () => discoverKirocrew(),
    out: (l) => console.log(l),
    err: (l) => console.error(l),
  };
}

const pathsFor = (d) => {
  const J = d.platform === 'win32' ? win32.join : posix.join;
  const dir = d.env.DIRECTORCRAFT_HOME ? resolve(d.env.DIRECTORCRAFT_HOME) : J(d.home, '.directorcraft');
  return {
    J, dir, script: J(dir, 'crew-bridge.mjs'), logOut: J(dir, 'bridge.log'), logErr: J(dir, 'bridge.err.log'),
    plist: J(d.home, 'Library', 'LaunchAgents', `${SERVICE_LABEL}.plist`),
    unit: J(d.env.XDG_CONFIG_HOME || J(d.home, '.config'), 'systemd', 'user', SYSTEMD_UNIT),
    startup: J(d.env.APPDATA || J(d.home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'DirectorCraft Crew Bridge.cmd'),
  };
};

async function helloAt(d, port) {
  try {
    const r = await d.fetch(`http://127.0.0.1:${port}/v1/hello`, { signal: AbortSignal.timeout(2000) });
    const j = await r.json();
    return r.ok && isObj(j) ? j : null;
  } catch { return null; }
}

async function waitForHello(d, port, tries = 40) {
  let other = false;
  for (let i = 0; i < tries; i++) {
    const j = await helloAt(d, port);
    if (j?.name === HELPER_NAME) return { hello: j, other: false };
    if (j) other = true;
    await d.sleep(500);
  }
  return { hello: null, other };
}

/** True when the person is root (or sudo): a background helper must belong to the person, not to root. */
const isRoot = (d) => d.platform !== 'win32' && d.uid === 0;

function preflight(d, verb) {
  const major = Number(String(d.nodeVersion).split('.')[0]);
  if (!(major >= 18)) { d.err(`The CrewCraft helper needs Node.js 18 or newer, and this computer has ${d.nodeVersion}. Install the current version from https://nodejs.org and run the command again.`); return 1; }
  if (isRoot(d)) { d.err(`Do not run ${verb} as root or with sudo. The helper belongs to your own user account (it reads your own Kiro Crew login). Open a normal terminal and run the command again.`); return 1; }
  if (!['darwin', 'linux', 'win32'].includes(d.platform)) { d.err(`The helper cannot be installed as a background service on ${d.platform}. You can still run it in a terminal: node crew-bridge.mjs run`); return 1; }
  return 0;
}

export async function installCommand(opts, d) {
  const bad = preflight(d, 'install');
  if (bad) return bad;
  if (opts.serveDir || opts.tokenStdin) { d.err('install does not take --serve or --token-stdin; those are for running the helper by hand (node crew-bridge.mjs run).'); return 2; }
  try { createBridge({ gatewayUrl: opts.gatewayUrl, origins: opts.origins, port: opts.port, kirocrewBin: opts.kirocrewBin, home: pathsFor(d).dir }); } catch (e) { d.err(e.message); return 2; }
  const p = pathsFor(d);
  const args = serviceArgs(opts);
  const svcEnv = { PATH: d.env.PATH ?? d.env.Path, ...(d.env.DIRECTORCRAFT_HOME ? { DIRECTORCRAFT_HOME: p.dir } : {}) }; // a service gets a short PATH: pass the installer's, so `kirocrew` is still found
  const label = d.platform === 'darwin' ? p.plist : d.platform === 'linux' ? p.unit : null;
  const existed = label ? d.fs.exists(label) : false;
  try {
    d.fs.mkdirp(p.dir);
    d.fs.secure?.(p.dir, 0o700); // the install one-liner may have made it first with the default mode
    d.fs.secure?.(p.logOut, 0o600, true);
    d.fs.secure?.(p.logErr, 0o600, true);
    if (resolve(d.scriptPath) !== resolve(p.script)) d.fs.copy(d.scriptPath, p.script, 0o755);
  } catch (e) { d.err(`Could not copy the helper into ${p.dir}: ${e.message}`); return 1; }
  const logs = `${p.logOut} and ${p.logErr}`;

  if (d.platform === 'darwin') {
    const dom = `gui/${d.uid}`;
    try { d.fs.mkdirp(dirname(p.plist)); d.fs.write(p.plist, launchdPlist({ execPath: d.execPath, script: p.script, args, logOut: p.logOut, logErr: p.logErr, env: svcEnv })); } catch (e) { d.err(`Could not write ${p.plist}: ${e.message}`); return 1; }
    await d.exec('launchctl', ['bootout', `${dom}/${SERVICE_LABEL}`]); // not loaded yet is fine
    let r = await d.exec('launchctl', ['bootstrap', dom, p.plist]);
    if (r.code !== 0) { await d.exec('launchctl', ['unload', p.plist]); r = await d.exec('launchctl', ['load', '-w', p.plist]); } // older macOS
    if (r.code !== 0) { d.err(`macOS would not start the helper (${oneLine(r.stderr, 160)}). Details are in ${logs}. You can still run it in a terminal: node ${p.script} run`); return 1; }
    await d.exec('launchctl', ['kickstart', '-k', `${dom}/${SERVICE_LABEL}`]); // restart so an updated script is the one running
  } else if (d.platform === 'linux') {
    try { d.fs.mkdirp(dirname(p.unit)); d.fs.write(p.unit, systemdUnit({ execPath: d.execPath, script: p.script, args, logOut: p.logOut, logErr: p.logErr, env: svcEnv })); } catch (e) { d.err(`Could not write ${p.unit}: ${e.message}`); return 1; }
    const steps = [['daemon-reload'], ['enable', SYSTEMD_UNIT], ['restart', SYSTEMD_UNIT]];
    for (const s of steps) {
      const r = await d.exec('systemctl', ['--user', ...s]);
      if (r.code !== 0) { d.err(`systemd would not start the helper (systemctl --user ${s.join(' ')}: ${oneLine(r.stderr, 160)}). You can still run it in a terminal: node ${p.script} run`); return 1; }
    }
  } else {
    const create = await d.exec('schtasks', schtasksCreateArgs({ execPath: d.execPath, script: p.script, args }));
    if (create.code === 0) await d.exec('schtasks', ['/Run', '/TN', TASK_NAME]);
    else { // Task Scheduler refused without admin: a Startup-folder entry needs no rights at all
      try { d.fs.mkdirp(dirname(p.startup)); d.fs.write(p.startup, `@echo off\r\nstart "" /min ${[d.execPath, p.script, ...args].map(winQuote).join(' ')}\r\n`); } catch (e) { d.err(`Windows would not let the helper start by itself (${oneLine(create.stderr, 160)}) and ${p.startup} could not be written: ${e.message}`); return 1; }
      d.spawnDetached(d.execPath, [p.script, ...args]);
      d.out('Note: Task Scheduler did not allow a background task without administrator rights, so the helper was added to your Startup folder instead. It starts when you sign in.');
    }
  }

  const { hello, other } = await waitForHello(d, opts.port);
  if (!hello) {
    d.err(other ? `Something else is already answering on 127.0.0.1:${opts.port}, so the helper could not take that port. Close that program, or run install again with --port <another number>.` : `The helper was installed but did not answer within 20 seconds. Look at ${logs} for the reason.`);
    return 1;
  }
  d.out(existed ? 'The CrewCraft helper was updated and restarted.' : 'The CrewCraft helper is installed and running in the background. It starts again when you sign in.');
  if (!hello.kirocrewFound) d.out(`Note: ${KIROCREW_NOT_FOUND} It will find Kiro Crew by itself once it is installed.`);
  d.out(`Ready. Open ${SITE_URL} and pick Kiro Crew (live).`);
  if (!opts.noOpen) { const opened = await d.opener(`${SITE_URL}/?domain=crew`); if (opened === false) d.out(`(Could not open a browser for you. Open ${SITE_URL}/?domain=crew yourself.)`); }
  return 0;
}

export async function uninstallCommand(opts, d) {
  const bad = preflight(d, 'uninstall');
  if (bad) return bad;
  const p = pathsFor(d);
  if (d.platform === 'darwin') { await d.exec('launchctl', ['bootout', `gui/${d.uid}/${SERVICE_LABEL}`]); d.fs.remove(p.plist); }
  else if (d.platform === 'linux') { await d.exec('systemctl', ['--user', 'disable', '--now', SYSTEMD_UNIT]); d.fs.remove(p.unit); await d.exec('systemctl', ['--user', 'daemon-reload']); }
  else { await d.exec('schtasks', ['/Delete', '/TN', TASK_NAME, '/F']); d.fs.remove(p.startup); }
  d.fs.remove(p.script);
  if (opts.purge) { d.fs.remove(grantsPath(p.dir)); d.out('The CrewCraft helper was stopped and removed, and the list of approved sites was deleted.'); }
  else d.out(`The CrewCraft helper was stopped and removed. Your approved sites are kept in ${grantsPath(p.dir)}; add --purge to delete them too.`);
  return 0;
}

export async function statusCommand(opts, d) {
  const p = pathsFor(d);
  let service = 'unknown';
  if (d.platform === 'darwin') service = (await d.exec('launchctl', ['print', `gui/${d.uid}/${SERVICE_LABEL}`])).code === 0 ? 'installed' : 'not installed';
  else if (d.platform === 'linux') { const r = await d.exec('systemctl', ['--user', 'is-active', SYSTEMD_UNIT]); service = r.code === 0 ? 'installed and running' : d.fs.exists(p.unit) ? 'installed, not running' : 'not installed'; }
  else if (d.platform === 'win32') service = (await d.exec('schtasks', ['/Query', '/TN', TASK_NAME])).code === 0 ? 'installed' : 'not installed';
  const hello = await helloAt(d, opts.port);
  const grants = readGrants(p.dir);
  d.out(`Background service: ${service}`);
  d.out(hello?.name === HELPER_NAME
    ? `Helper: running on http://127.0.0.1:${hello.port} (version ${hello.version}). Kiro Crew gateway reachable: ${hello.gatewayReachable ? 'yes' : 'no'}. Kiro Crew command found: ${hello.kirocrewFound ? 'yes' : 'no'}.`
    : `Helper: not answering on http://127.0.0.1:${opts.port}.`);
  d.out(`Approved sites: ${grants.length}${grants.length ? ` (${[...new Set(grants.map((g) => g.origin))].join(', ')})` : ''}`);
  return 0;
}

export async function forgetCommand(opts, d) {
  const p = pathsFor(d);
  const n = readGrants(p.dir).length;
  if (n > 0 || existsSync(grantsPath(p.dir))) writeGrants(p.dir, []);
  d.out(n === 0 ? 'No sites were approved, so there was nothing to forget.' : `Forgot ${n} approved site${n === 1 ? '' : 's'}. Each site has to ask again before it can connect. A running helper stops accepting the old approvals immediately.`);
  return 0;
}

/** Everything except `run`: the one-shot commands, with every side effect behind `deps`. Returns the exit code. */
export async function runCli(argv, d = realDeps()) {
  let opts;
  try { opts = parseArgs(argv); } catch (e) { d.err(e.message); return 2; }
  switch (opts.command) {
    case 'install': return installCommand(opts, d);
    case 'uninstall': return uninstallCommand(opts, d);
    case 'status': return statusCommand(opts, d);
    case 'forget': return forgetCommand(opts, d);
    default: d.err('runCli does not run the helper in the foreground.'); return 2;
  }
}

async function readStdin(max = 16 * 1024) {
  let s = '';
  for await (const c of process.stdin) { s += c; if (s.length > max) throw new Error('Too much input on stdin.'); }
  return s;
}

async function main() {
  const major = Number(process.versions.node.split('.')[0]);
  if (!(major >= 18)) { console.error(`The CrewCraft helper needs Node.js 18 or newer, and this computer has ${process.versions.node}. Install the current version from https://nodejs.org and run the command again.`); process.exit(1); }
  const argv = process.argv.slice(2);
  let opts;
  try { opts = parseArgs(argv); } catch (e) { console.error(e.message); process.exit(2); }
  if (opts.command !== 'run') process.exit(await runCli(argv));
  let bridge;
  try {
    if (opts.serveDir) { const s = await stat(resolve(opts.serveDir)).catch(() => null); if (!s?.isDirectory()) throw new Error(`--serve ${opts.serveDir} is not a folder. Build the app first (pnpm build) and pass apps/host/dist.`); }
    let linkToken;
    if (opts.tokenStdin) { linkToken = extractLinkToken(await readStdin()); if (!linkToken) throw new Error('--token-stdin: no sign-in link or token found on stdin. Pipe in the output of `kirocrew token`.'); }
    bridge = createBridge({ ...opts, linkToken });
  } catch (e) { console.error(e.message); process.exit(2); }
  try { await bridge.listen(opts.port); } catch (e) {
    console.error(e.code === 'EADDRINUSE' ? `Port ${opts.port} on 127.0.0.1 is already in use. Stop the other process (is the helper already running in the background? try: node crew-bridge.mjs status); the helper never picks another port.` : `Could not start: ${e.message}`);
    process.exit(1);
  }
  console.log(`CrewCraft helper listening on http://127.0.0.1:${bridge.port}  gateway=${bridge.gatewayUrl}  mode=${opts.readOnly ? 'read-only' : 'can change Kiro Crew'}`);
  console.log(`Allowed origins: ${bridge.origins.join(', ')}${opts.serveDir ? `  (serving ${resolve(opts.serveDir)})` : ''}`);
  console.log(`Open ${SITE_URL}/?domain=crew; the site asks this helper to connect and a window opens here for you to press Allow.`);
  if (!opts.service) { // a background service logs to a file: the master link stays out of it
    console.log('For development without the approval window, open one of these (the pairing token is in the part after #, which is never sent to any server):');
    for (const l of bridge.readyLinks()) console.log(`  ${l}`);
  }
  const stop = async () => { await bridge.close(); process.exit(0); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
