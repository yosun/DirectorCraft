import { reasons } from './reasons';

/** Four short fixture documents (T-121). Each holds exactly one `Key fact:` line with a unique token (R-f). */
export const DOCUMENT_IDS = ['D1', 'D2', 'D3', 'D4'] as const;
/** Fixture documents use D1..D4; documents the user adds use an id derived from the command (R-r). */
export type DocumentId = string;

/** A user document holds up to 20 KB of text (R-r). Counted in UTF-8 bytes. */
export const MAX_DOCUMENT_BYTES = 20 * 1024;
export const MAX_TITLE_CHARS = 80;
export const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/**
 * Reads an imported file only after its size is known to fit, so a huge file never gets read into memory (F-12).
 * The size is checked before `text()` is called; the text itself is still checked in bytes by the command schema.
 */
export async function readImportFile(f: { readonly size: number; text(): Promise<string> }): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  if (f.size > MAX_DOCUMENT_BYTES) return { ok: false, reason: reasons.fileTooLong(MAX_DOCUMENT_BYTES / 1024) };
  return { ok: true, text: await f.text() };
}

export interface CrewDocument {
  readonly id: DocumentId;
  /** Short name shown to people: D1..D4 for fixtures, U1, U2.. for user documents. Absent on old journals: id is used. */
  readonly ref?: string;
  readonly title: string;
  readonly text: string;
  /** Soft-removed documents keep their text so undo can bring them back. */
  readonly removed?: boolean;
}

export const FIXTURE_DOCUMENTS: readonly CrewDocument[] = [
  {
    id: 'D1',
    title: 'Harbor inspection memo',
    text: ['# Harbor inspection memo', 'The east pier was walked at dawn by the safety team.', 'Key fact: The Pier 7 crane passed inspection under ticket LANTERN-ORCHID-4471.', 'No follow-up visit is planned this quarter.'].join('\n'),
  },
  {
    id: 'D2',
    title: 'Greenhouse climate log',
    text: ['# Greenhouse climate log', 'Humidity held steady through the week.', 'Key fact: Greenhouse bay 3 recorded a frost alarm coded COPPER-HERON-9082.', 'Vents were reopened after the alarm cleared.'].join('\n'),
  },
  {
    id: 'D3',
    title: 'Archive migration note',
    text: ['# Archive migration note', 'Boxes were moved to the lower stacks in two trips.', 'Key fact: The 1987 ledger boxes were relabelled with shelf tag GLACIER-FERN-3315.', 'A scan of each label is attached to the catalogue.'].join('\n'),
  },
  {
    id: 'D4',
    title: 'Observatory night report',
    text: ['# Observatory night report', 'Seeing was good until the cloud bank arrived near midnight.', 'Key fact: The 40 cm telescope logged a comet pass filed as MARBLE-SPARROW-7764.', 'The dome was closed at 01:10.'].join('\n'),
  },
];

const KEY_FACT_RE = /^Key fact:.*$/m;

/** The single `Key fact:` line, verbatim. The line must start with "Key fact:" (no leading spaces). */
export function extractKeyFact(text: string): string | undefined {
  return KEY_FACT_RE.exec(text)?.[0];
}

/** The simulator's extraction (R-f, R-r): the `Key fact:` line if present, else the first non-empty line, verbatim. No LLM. */
export function extractDetail(text: string): string | undefined {
  return extractKeyFact(text) ?? text.split(/\r?\n/).find((l) => l.trim().length > 0);
}
