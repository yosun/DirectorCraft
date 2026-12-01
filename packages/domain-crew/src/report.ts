import type { CoreState } from '@directorcraft/core';
import { selectCrew, type AssignmentRow } from './model';
import { workerInfo } from './workers';

export interface ReportEntry {
  readonly assignmentId: string;
  /** Short worker name for display (W1, W5). */
  readonly workerId: string;
  /** Short document name for display (D1, U2). */
  readonly documentId: string;
  readonly title?: string;
  readonly state: 'queued' | 'running' | 'confirmed' | 'failed' | 'unresolved' | 'requested';
  /** The line the simulator read from the assigned document; absent until a result exists. */
  readonly detail?: string;
  readonly sourceLabel?: string;
  readonly reason?: string;
}

export interface ReportOptions {
  /** Round to report. Default: the current round. Earlier rounds are the archive kept by "Start new round". */
  readonly round?: number;
}

const entryOf = (a: AssignmentRow): ReportEntry => ({
  assignmentId: a.id,
  workerId: a.workerRef ?? a.workerId,
  documentId: a.docRef,
  title: a.result?.title ?? a.docTitle,
  state: a.job ? a.job.state : 'queued',
  ...(a.result ? { detail: a.result.detail, sourceLabel: a.result.sourceLabel } : {}),
  ...(a.job?.reason ? { reason: a.job.reason } : {}),
});

/** Round numbers that have a report: archived rounds, then the current one. */
export function reportRounds(state: CoreState): number[] {
  const p = selectCrew(state);
  const archived = new Set(p.log.flatMap((a) => (a.archivedRound !== undefined && a.effective ? [a.archivedRound] : [])));
  return [...[...archived].sort((a, b) => a - b), p.round];
}

/** Report entries for the effective assignments of one round only: superseded and cancelled work never appears (T-128, R-r). */
export function reportEntries(state: CoreState, opts: ReportOptions = {}): ReportEntry[] {
  const p = selectCrew(state);
  const round = opts.round ?? p.round;
  const rows = round === p.round ? p.effective : p.log.filter((a) => a.effective && a.archivedRound === round);
  // By worker creation number (W2 before W10), so a replaced assignment sits where it was and not at the end (RA1 L-11). Array.sort is stable: one worker's rows keep their log order.
  return [...rows].sort((a, b) => workerInfo({ state }, a.workerId).order - workerInfo({ state }, b.workerId).order).map(entryOf);
}

/** Markdown report (T-126/T-127). Pure projection of authored state. */
export function buildReport(state: CoreState, opts: ReportOptions = {}): string {
  const round = opts.round ?? selectCrew(state).round;
  const entries = reportEntries(state, { round });
  const lines = [round > 1 ? `# Crew report (round ${round})` : '# Crew report', ''];
  if (!entries.length) return [...lines, 'No work in this report yet.', ''].join('\n');
  for (const e of entries) {
    lines.push(`## ${e.workerId} / ${e.documentId}${e.title ? ` - ${e.title}` : ''}`);
    lines.push(`- Status: ${e.state}${e.sourceLabel ? ` (${e.sourceLabel})` : ''}`);
    if (e.detail) lines.push(`- Detail: ${e.detail}`);
    else if (e.reason) lines.push(`- Note: ${e.reason}`);
    else lines.push('- Detail: pending, not run yet');
    lines.push('');
  }
  return lines.join('\n');
}

// ------------------------------------------------------------------ export (copy, save as .md, print)
export interface ReportFile {
  readonly filename: string;
  readonly mime: 'text/markdown';
  readonly text: string;
}

/** Text and file name for "Copy" and "Save as .md". The UI only wires clipboard and download to these. */
export function exportReport(state: CoreState, opts: ReportOptions = {}): ReportFile {
  const round = opts.round ?? selectCrew(state).round;
  return { filename: `crew-report-round-${round}.md`, mime: 'text/markdown', text: buildReport(state, { round }) };
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * A standalone, escaped HTML page for "Print" (written into a print window). Handles the three shapes buildReport emits:
 * `#`, `##` headings, `- ` list items and plain paragraphs. Every value is escaped, so document text cannot inject markup.
 */
export function reportPrintHtml(markdown: string): string {
  const out: string[] = [];
  let inList = false;
  const close = () => {
    if (inList) out.push('</ul>');
    inList = false;
  };
  for (const line of markdown.split('\n')) {
    if (line.startsWith('## ')) (close(), out.push(`<h2>${esc(line.slice(3))}</h2>`));
    else if (line.startsWith('# ')) (close(), out.push(`<h1>${esc(line.slice(2))}</h1>`));
    else if (line.startsWith('- ')) {
      if (!inList) out.push('<ul>');
      inList = true;
      out.push(`<li>${esc(line.slice(2))}</li>`);
    } else if (line.trim()) (close(), out.push(`<p>${esc(line)}</p>`));
  }
  close();
  const title = esc(markdown.split('\n')[0]?.replace(/^#\s*/, '') ?? 'Crew report');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{font:14px/1.5 system-ui,sans-serif;margin:2rem}h2{font-size:1.05rem;margin:1.2rem 0 .2rem}ul{margin:0;padding-left:1.2rem}</style></head><body>${out.join('')}</body></html>`;
}
