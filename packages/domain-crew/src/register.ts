import { z } from 'zod';
import type { DomainRegistration } from '@directorcraft/core';
import { surfaceHelp, surfaceInspector, surfacePanel, surfaceProbe, surfaceRenderer, surfaceShortcut } from '@directorcraft/surface';
import { OBJECTIVE_ART, WORKER_ART } from './art';
import { CrewMap, crewMinimap } from './CrewMap';
import { CrewInspector, DocumentsPanel, QueuePanel, ReportPanel, WorkersPanel } from './panels';
import { crewArgsUi } from './args-ui';
import { liveArgsUi } from './live/args-ui';
import { LiveBar } from './live/LiveBar';
import { ConnectPanel } from './live/ConnectPanel';
import { TerminalPanel } from './live/TerminalPanel';
import { DEFAULT_SIZE, createMapContract } from './map';
import { buildReport, reportEntries } from './report';
import { crewShortcuts } from './shortcuts';
import { selectCrew } from './model';
import { createBackendAdapter, createLiveKiroBackend, createLocalSimulator, type ExecutionBackend } from './backend';
import { crewCapabilities } from './capabilities';
import { workerRefOf } from './workers';
import { CREW_EVENTS, DOMAIN, OBJECTIVE_ID, ResultSchema, initialCrewState, reduceCrew } from './model';
import { MAX_WORKER_NAME } from './capabilities';
import { reasons } from './reasons';
import { liveAdapter } from './live/adapter';
import { ARCH, SYNC_KIND, projectSync } from './live/sync';
import { SyncPayloadSchema, MAX_FOLDER_NAME, MAX_MESSAGE, MAX_TITLE } from './live/protocol';
import { connectionReason } from './live/store';
import { isLiveMode } from './model';

export interface CrewOptions {
  /** Backend behind the Local simulator slot. Default: the deterministic simulator. */
  readonly simulator?: ExecutionBackend;
  /** Backend behind the Live Kiro slot. Default: unavailable stub that never calls out. */
  readonly live?: ExecutionBackend;
}

/** Palette entries that act on the owner's Kiro Crew say why they are unavailable instead of failing later (X3). */
const liveBuildPrerequisites = [
  { id: 'live-mode', check: ({ view }: { view: { state: Parameters<typeof isLiveMode>[0] } }): true | string => (isLiveMode(view.state) ? true : reasons.liveNotLive) },
  { id: 'connected', check: (): true | string => connectionReason() },
];

export function registerCrew(options: CrewOptions = {}): DomainRegistration {
  const sim = options.simulator ?? createLocalSimulator();
  const live = options.live ?? createLiveKiroBackend();
  return {
    domain: DOMAIN,
    label: 'CrewCraft',
    initialState: initialCrewState,
    domainEvents: CREW_EVENTS.map((e) => ({ type: e.type, schema: e.schema })),
    reduce: reduceCrew,
    engine: { sync: 'live-sync' },
    targetTypes: [
      { id: 'work-objective', label: 'Work objective', schema: z.object({ type: z.literal('work-objective'), id: z.string().min(1) }) },
      { id: 'crew-folder', label: 'Kiro Crew folder', schema: z.object({ type: z.literal('crew-folder'), id: z.string().min(1) }) },
    ],
    archetypes: [
      {
        id: 'worker',
        name: 'Worker',
        keywords: ['agent', 'crew', 'add worker'],
        art: { world: WORKER_ART, portrait: WORKER_ART, inspector: WORKER_ART },
        createCapability: 'add-worker',
        paramsSchema: z.object({ name: z.string().max(MAX_WORKER_NAME, reasons.nameTooLong(MAX_WORKER_NAME)).optional().describe('Name (optional)') }),
      },
      {
        id: 'document',
        name: 'Document',
        keywords: ['text', 'paste', 'add document', 'memo'],
        art: { world: OBJECTIVE_ART, portrait: OBJECTIVE_ART, inspector: OBJECTIVE_ART },
        createCapability: 'add-document',
        paramsSchema: z.object({ title: z.string().min(1, reasons.titleMissing).describe('Title'), text: z.string().min(1, reasons.textMissing).describe('Text (up to 20 KB)') }),
      },
      // Live mode (the owner's Kiro Crew). Sessions, folders and subagents appear from bridge observations; Session and Folder can also be built.
      {
        id: ARCH.session,
        name: 'Session',
        keywords: ['kiro', 'session', 'new session', 'chat', 'live'],
        art: { world: WORKER_ART, portrait: WORKER_ART, inspector: WORKER_ART },
        createCapability: 'create-session',
        prerequisites: liveBuildPrerequisites,
        paramsSchema: z.object({
          title: z.string().max(MAX_TITLE, reasons.sessionTitleTooLong(MAX_TITLE)).optional().describe('Title (optional)'),
          folder: z.string().optional().describe('Folder name (optional, must exist)'),
          agent: z.string().optional().describe('Agent name (optional)'),
          prompt: z.string().max(MAX_MESSAGE, reasons.messageTooLong(MAX_MESSAGE)).optional().describe('First message (optional)'),
        }),
      },
      {
        id: ARCH.folder,
        name: 'Folder',
        keywords: ['kiro', 'folder', 'new folder', 'live'],
        art: { world: OBJECTIVE_ART, portrait: OBJECTIVE_ART, inspector: OBJECTIVE_ART },
        createCapability: 'create-folder',
        prerequisites: liveBuildPrerequisites,
        paramsSchema: z.object({ name: z.string().min(1, reasons.folderNameMissing).max(MAX_FOLDER_NAME, reasons.folderNameTooLong(MAX_FOLDER_NAME)).describe('Folder name') }),
      },
      { id: ARCH.subagent, name: 'Subagent', keywords: ['subagent'], art: { world: WORKER_ART, portrait: WORKER_ART, inspector: WORKER_ART } },
      { id: 'objective', name: 'Report objective', keywords: ['report'], art: { world: OBJECTIVE_ART, portrait: OBJECTIVE_ART, inspector: OBJECTIVE_ART } },
    ],
    entities: [
      ...(['W1', 'W2', 'W3', 'W4'] as const).map((id) => ({ id, archetype: 'worker', label: `Worker ${id.slice(1)}`, props: {} })),
      { id: OBJECTIVE_ID, archetype: 'objective', label: 'Project report', props: {} },
    ],
    renderers: [surfaceRenderer({ id: 'crew-map', title: 'Project map', component: CrewMap, contract: createMapContract(DEFAULT_SIZE), minimap: crewMinimap })],
    resources: [
      surfaceHelp({
        line: 'Local simulator: select workers, then right-click the Report hall (or press Assign documents and click it) to queue one document each. Nothing runs until you press Run queue in the Work queue panel. Reassign a document there before running. Kiro Crew (live): click a session or subagent to open its terminal, right-click a folder to move the selected sessions there, and use Build for a new session or folder.',
        idle: 'Click a worker or session, or drag a box around several to select. Shift-click adds. Simulator work is assigned at the Report hall; live sessions open their terminal when clicked.',
        selected: 'Simulator: right-click the Report hall to queue documents, or press Assign documents below. Live: right-click a folder to move sessions, or use the commands below.',
      }),
      surfacePanel({ id: 'crew-livebar', title: 'Mode', slot: 'toolbar', component: LiveBar }),
      surfacePanel({ id: 'crew-terminal', title: 'Terminal', slot: 'side', component: TerminalPanel }),
      surfacePanel({ id: 'crew-connect', title: 'Connect', slot: 'side', component: ConnectPanel }),
      surfacePanel({ id: 'crew-queue', title: 'Work queue', slot: 'side', component: QueuePanel }),
      surfacePanel({ id: 'crew-report', title: 'Report', slot: 'side', component: ReportPanel }),
      surfacePanel({ id: 'crew-documents', title: 'Documents', slot: 'side', component: DocumentsPanel }),
      surfacePanel({ id: 'crew-workers', title: 'Workers', slot: 'side', component: WorkersPanel }),
      ...crewArgsUi,
      ...liveArgsUi,
      // Added workers have derived ids such as "cmd-5:worker": the inspector shows their short name (W5) instead.
      surfaceInspector({ displayId: (e, view) => (e.archetype === 'worker' ? workerRefOf(view, e.id) : undefined), hideProps: ['remoteId', 'folderId', 'parentId', 'parentSessionId'] }),
      surfacePanel({ id: 'crew-inspector', title: 'Crew details', slot: 'inspector', component: CrewInspector }),
      ...crewShortcuts.map(surfaceShortcut),
      // Read-only probes for e2e (window.__dc). Canvas pixels are never proof.
      surfaceProbe({ name: 'crewAssignments', fn: (view) => selectCrew(view.state).log.map((a) => ({ id: a.id, worker: a.workerRef ?? a.workerId, doc: a.docRef, status: a.status, state: a.state, effective: a.effective, round: a.archivedRound ?? null, source: a.source, jobId: a.jobId ?? null, jobState: a.job?.state ?? null })) }),
      surfaceProbe({ name: 'crewProgress', fn: (view) => ({ ...selectCrew(view.state).progress, round: selectCrew(view.state).round }) }),
      surfaceProbe({ name: 'crewJobs', fn: (view) => selectCrew(view.state).jobs.map((j) => ({ jobId: j.jobId, doc: (j.input as { documentId: string }).documentId, worker: (j.input as { workerId: string }).workerId, state: j.state, source: j.source, adapter: j.adapter })) }),
      surfaceProbe({ name: 'crewReport', fn: (view) => ({ markdown: buildReport(view.state), entries: reportEntries(view.state) }) }),
    ],
    capabilities: crewCapabilities(),
    adapters: [createBackendAdapter('local-simulator', sim), createBackendAdapter('live-kiro', live), liveAdapter],
    observations: [
      { kind: SYNC_KIND, schema: SyncPayloadSchema, project: projectSync },
      {
        kind: 'crew.result',
        schema: ResultSchema,
        project: (o, p) => [
          { kind: 'domain', domain: DOMAIN, type: 'result-recorded', payload: p },
          ...(o.linkedJobId ? [{ kind: 'job.updated' as const, jobId: o.linkedJobId, state: 'confirmed' as const }] : []),
        ],
      },
    ],
  };
}
