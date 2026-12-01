import { z } from 'zod';
import type { DomainRegistration } from '@directorcraft/core';
import { surfaceHelp, surfaceInspector, surfacePanel, surfaceProbe, surfaceRenderer, surfaceShortcut } from '@directorcraft/surface';
import { OBJECTIVE_ART, WORKER_ART } from './art';
import { CrewMap, crewMinimap } from './CrewMap';
import { CrewInspector, DocumentsPanel, QueuePanel, ReportPanel, WorkersPanel } from './panels';
import { crewArgsUi } from './args-ui';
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

export interface CrewOptions {
  /** Backend behind the Local simulator slot. Default: the deterministic simulator. */
  readonly simulator?: ExecutionBackend;
  /** Backend behind the Live Kiro slot. Default: unavailable stub that never calls out. */
  readonly live?: ExecutionBackend;
}

export function registerCrew(options: CrewOptions = {}): DomainRegistration {
  const sim = options.simulator ?? createLocalSimulator();
  const live = options.live ?? createLiveKiroBackend();
  return {
    domain: DOMAIN,
    label: 'CrewCraft',
    initialState: initialCrewState,
    domainEvents: CREW_EVENTS.map((e) => ({ type: e.type, schema: e.schema })),
    reduce: reduceCrew,
    targetTypes: [{ id: 'work-objective', label: 'Work objective', schema: z.object({ type: z.literal('work-objective'), id: z.string().min(1) }) }],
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
      { id: 'objective', name: 'Report objective', keywords: ['report'], art: { world: OBJECTIVE_ART, portrait: OBJECTIVE_ART, inspector: OBJECTIVE_ART } },
    ],
    entities: [
      ...(['W1', 'W2', 'W3', 'W4'] as const).map((id) => ({ id, archetype: 'worker', label: `Worker ${id.slice(1)}`, props: {} })),
      { id: OBJECTIVE_ID, archetype: 'objective', label: 'Project report', props: {} },
    ],
    renderers: [surfaceRenderer({ id: 'crew-map', component: CrewMap, contract: createMapContract(DEFAULT_SIZE), minimap: crewMinimap })],
    resources: [
      surfaceHelp({
        line: 'Select workers, then right-click the Report hall (or press Assign documents and click it) to queue one document each. Nothing runs until you press Run queue in the Work queue panel. Reassign a document there before running.',
        idle: 'Click a worker, or drag a box around several to select. Shift-click adds. The Report hall on the map is where work is assigned.',
        selected: 'Right-click the Report hall to queue documents for them, or press Assign documents below and click it.',
      }),
      surfacePanel({ id: 'crew-queue', title: 'Work queue', slot: 'side', component: QueuePanel }),
      surfacePanel({ id: 'crew-report', title: 'Report', slot: 'side', component: ReportPanel }),
      surfacePanel({ id: 'crew-documents', title: 'Documents', slot: 'side', component: DocumentsPanel }),
      surfacePanel({ id: 'crew-workers', title: 'Workers', slot: 'side', component: WorkersPanel }),
      ...crewArgsUi,
      // Added workers have derived ids such as "cmd-5:worker": the inspector shows their short name (W5) instead.
      surfaceInspector({ displayId: (e, view) => (e.archetype === 'worker' ? workerRefOf(view, e.id) : undefined) }),
      surfacePanel({ id: 'crew-inspector', title: 'Crew details', slot: 'inspector', component: CrewInspector }),
      ...crewShortcuts.map(surfaceShortcut),
      // Read-only probes for e2e (window.__dc). Canvas pixels are never proof.
      surfaceProbe({ name: 'crewAssignments', fn: (view) => selectCrew(view.state).log.map((a) => ({ id: a.id, worker: a.workerRef ?? a.workerId, doc: a.docRef, status: a.status, state: a.state, effective: a.effective, round: a.archivedRound ?? null, source: a.source, jobId: a.jobId ?? null, jobState: a.job?.state ?? null })) }),
      surfaceProbe({ name: 'crewProgress', fn: (view) => ({ ...selectCrew(view.state).progress, round: selectCrew(view.state).round }) }),
      surfaceProbe({ name: 'crewJobs', fn: (view) => selectCrew(view.state).jobs.map((j) => ({ jobId: j.jobId, doc: (j.input as { documentId: string }).documentId, worker: (j.input as { workerId: string }).workerId, state: j.state, source: j.source, adapter: j.adapter })) }),
      surfaceProbe({ name: 'crewReport', fn: (view) => ({ markdown: buildReport(view.state), entries: reportEntries(view.state) }) }),
    ],
    capabilities: crewCapabilities(),
    adapters: [createBackendAdapter('local-simulator', sim), createBackendAdapter('live-kiro', live)],
    observations: [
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
