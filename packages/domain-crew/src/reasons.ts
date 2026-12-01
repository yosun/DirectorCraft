/**
 * Every user-visible rejection or disabled-control reason of the crew domain, in plain words (X3, X4).
 * Each says what is wrong and what to do next. Nothing here may contain internal words such as no-op, no-target or ineligible.
 */
export const reasons = {
  selectWorkers: 'Select at least one worker first.',
  objectiveSelected: 'The Report hall is selected too. Select only workers, then right-click the Report hall.',
  notAWorker: (label: string) => `${label} is not a worker. Select only workers.`,
  noDocuments: 'There are no documents yet. Add a document, or press "Supply fixture documents", then assign again.',
  fixturesAlready: 'The fixture documents are already supplied.',
  documentMissing: (ref: string) => `Document ${ref} is not available. It may have been removed.`,
  documentCount: (docs: number, workers: number) => `${docs} documents were chosen for ${workers} workers. Choose one document per worker.`,
  workerBusy: (worker: string, doc: string) => `${worker} is busy: ${doc} is still being processed. Wait for it to finish, then assign again.`,
  alreadyQueued: (worker: string, doc: string) => `${worker} already has queued work (${doc}). Choose a different document, or cancel the queued one first.`,
  alreadyInReport: (worker: string, doc: string) => `${worker} already has ${doc} in this round's report. Press "Start new round" to run it again.`,
  notAnObjective: 'Assign work by right-clicking the Report hall. That target is not the Report hall.',
  nothingQueued: 'Nothing is queued. Assign a document to a worker first, then press Run queue.',
  unknownAssignment: 'That assignment no longer exists.',
  onlyQueuedCancel: (label: string, state: string) => `${label} is ${state}, so it cannot be cancelled. Only queued work can be cancelled.`,
  onlyQueuedReassign: (label: string, state: string) => `${label} is ${state}, so it cannot be replaced. Only queued work can be replaced.`,
  sameDocument: (worker: string, doc: string) => `${worker} already has ${doc}. Choose a different document.`,
  replacementGone: 'The replacement was already run, cancelled or withdrawn, so this cannot be undone.',
  cancelUndoGone: 'This assignment is no longer cancelled, so there is nothing to undo.',
  cancelUndoArchived: 'This round was already closed with "Start new round", so the cancelled work cannot come back.',
  titleMissing: 'Give the document a title.',
  titleTooLong: (max: number) => `Keep the title under ${max} characters.`,
  textMissing: 'Paste or type the document text.',
  fileTooLong: (kb: number) => `That file is larger than ${kb} KB, which is the most a document can hold. Keep the part you need and import it again.`,
  textTooLong: (kb: number) => `The document is too long. Keep it under ${kb} KB.`,
  nameTooLong: (max: number) => `Keep the worker name under ${max} characters.`,
  workerGone: 'That worker no longer exists.',
  mapFull: (max: number) => `The map has room for ${max} workers. Remove one before adding another.`,
  workerHasQueued: (worker: string) => `${worker} has queued work. Cancel it first, then remove the worker.`,
  workerHasReport: (worker: string) => `${worker} has work in the current report. Press "Start new round" first, then remove the worker.`,
  docInQueue: (doc: string, worker: string) => `${doc} is queued for ${worker}. Cancel that assignment first, then remove the document.`,
  docInReport: (doc: string, worker: string) => `${doc} is in the current report for ${worker}. Press "Start new round" first, then remove the document.`,
  workerUndoBusy: (worker: string) => `${worker} already has assignments, so adding it cannot be undone. Remove the worker instead.`,
  docUndoBusy: (doc: string) => `${doc} is already used by an assignment, so adding it cannot be undone. Remove the document instead.`,
  noFinishedWork: 'Nothing has finished yet, so there is no round to close. Press Run queue first.',
  liveUnavailable: 'Live Kiro is not verified in this build, so nothing was sent. Use the Local simulator.',
  liveUnavailableHelp: 'Live Kiro is not connected in this build. The attempt is recorded in the queue as unresolved and nothing is sent.',
} as const;

/** Internal words that must never reach a person. Used by the reason-string test. */
export const FORBIDDEN_WORDS = /no-op|no-target|ineligible|prerequisite_failed|invalid_args/i;
