/**
 * Wire protocol between CrewCraft and the Kiro Crew bridge (`scripts/crew-bridge.mjs`), as fixed in `.crew/crew-live-contract.md`.
 * The browser codes only against this contract and never calls the gateway directly. The bridge is plain Node and mirrors these shapes by hand.
 */
import { z } from 'zod';

const Id = z.string().min(1).max(200);
const At = z.string().nullable();

export const FolderSchema = z.object({ id: Id, name: z.string(), parentId: Id.nullable(), sessionCount: z.number().int().nonnegative() });
export type Folder = z.infer<typeof FolderSchema>;

export const SESSION_STATUSES = ['idle', 'running', 'waiting-approval', 'error', 'stopped'] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];
export const SessionSchema = z.object({
  id: Id,
  title: z.string(),
  folderId: Id.nullable(),
  agent: z.string().nullable(),
  model: z.string().nullable(),
  status: z.enum(SESSION_STATUSES),
  activity: z.string().nullable(),
  lastActivityAt: At,
  preview: z.string().nullable(),
});
export type Session = z.infer<typeof SessionSchema>;

export const SUBAGENT_STATUSES = ['queued', 'running', 'completed', 'failed', 'cancelled'] as const;
export type SubagentStatus = (typeof SUBAGENT_STATUSES)[number];
export const SubagentSchema = z.object({ id: Id, parentSessionId: Id.nullable(), label: z.string(), agent: z.string().nullable(), status: z.enum(SUBAGENT_STATUSES), startedAt: At });
export type Subagent = z.infer<typeof SubagentSchema>;

export const AgentSchema = z.object({ name: z.string().min(1), description: z.string().nullable() });
export type Agent = z.infer<typeof AgentSchema>;

export const SnapshotSchema = z.object({ seq: z.number().int().nonnegative(), at: z.string(), folders: z.array(FolderSchema), sessions: z.array(SessionSchema), subagents: z.array(SubagentSchema), agents: z.array(AgentSchema) });
export type Snapshot = z.infer<typeof SnapshotSchema>;

export const StatusSchema = z.object({
  bridge: z.object({ version: z.string() }),
  gateway: z.object({ url: z.string(), reachable: z.boolean(), version: z.string().nullable() }),
  verified: z.boolean(),
  readOnly: z.boolean(),
});
export type BridgeStatus = z.infer<typeof StatusSchema>;

export const LINE_KINDS = ['user', 'assistant', 'tool', 'tool-result', 'status', 'subagent', 'approval', 'error'] as const;
export type LineKind = (typeof LINE_KINDS)[number];
export const LineSchema = z.object({ id: Id, at: At, kind: z.enum(LINE_KINDS), text: z.string(), tool: z.string().optional(), state: z.enum(['running', 'ok', 'failed']).optional() });
export type Line = z.infer<typeof LineSchema>;

export const ApprovalSchema = z.object({ id: Id, tool: z.string(), summary: z.string() });
export type Approval = z.infer<typeof ApprovalSchema>;

export const TranscriptSchema = z.object({ cursor: z.string(), lines: z.array(LineSchema), pendingApproval: ApprovalSchema.nullable() });
export type Transcript = z.infer<typeof TranscriptSchema>;

export const IdAnswerSchema = z.object({ id: Id });
export const OkSchema = z.object({ ok: z.literal(true) });
export const AcceptedSchema = z.object({ accepted: z.literal(true) });
export const StoppedSchema = z.object({ stopped: z.boolean() });

// ------------------------------------------------------------------ helper endpoints that need no key (.crew/crew-live-contract-v2.md section 3)
/** `GET /v1/hello`: lets the site tell "helper not running" from "running but not allowed yet" from "allowed". */
export const HELPER_NAME = 'directorcraft-crew-bridge';
export const HelloSchema = z.object({ name: z.literal(HELPER_NAME), version: z.string(), port: z.number().int(), gatewayReachable: z.boolean(), kirocrewFound: z.boolean(), paired: z.boolean() });
export type Hello = z.infer<typeof HelloSchema>;
/** `POST /v1/pair/start`: the code is shown here and in the approval window so the person can tell it is the request they just made. */
export const PairStartSchema = z.object({ pairId: Id, code: z.string().regex(/^\d{4}$/), expiresInSecs: z.number().positive() });
export type PairStart = z.infer<typeof PairStartSchema>;
/** `GET /v1/pair/:pairId`: `token` appears exactly once, in the answer that first says `approved`. */
export const PAIR_STATUSES = ['pending', 'approved', 'denied', 'expired'] as const;
export const PairPollSchema = z.object({ status: z.enum(PAIR_STATUSES), token: z.string().min(1).optional() });
export type PairPoll = z.infer<typeof PairPollSchema>;

export const ErrorBodySchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

// ------------------------------------------------------------------ request bodies (limits from the contract)
export const MAX_TITLE = 200;
export const MAX_MESSAGE = 20_000;
export const MAX_FOLDER_NAME = 120;
export const NewSessionBodySchema = z.object({ title: z.string().max(MAX_TITLE).optional(), folderId: Id.optional(), agent: z.string().min(1).max(200).optional(), prompt: z.string().max(MAX_MESSAGE).optional() });
export type NewSessionBody = z.infer<typeof NewSessionBodySchema>;

// ------------------------------------------------------------------ observation payload (what the app journals, not a bridge shape)
/** What changed between the state the app holds and one snapshot, reduced to the fields the journal keeps. Previews and timestamps change constantly and stay out of it (see sync.ts). */
export const SyncSessionSchema = z.object({ id: Id, title: z.string(), folderId: Id.nullable(), agent: z.string().nullable(), model: z.string().nullable(), status: z.enum(SESSION_STATUSES), activity: z.string().nullable() });
export type SyncSession = z.infer<typeof SyncSessionSchema>;
export const SyncFolderSchema = z.object({ id: Id, name: z.string(), parentId: Id.nullable() });
export type SyncFolder = z.infer<typeof SyncFolderSchema>;
export const SyncSubagentSchema = z.object({ id: Id, parentSessionId: Id.nullable(), label: z.string(), agent: z.string().nullable(), status: z.enum(SUBAGENT_STATUSES) });
export type SyncSubagent = z.infer<typeof SyncSubagentSchema>;
export const SyncPayloadSchema = z.object({
  /** Sequence number of the bridge snapshot this was computed from (information only; ordering uses the observation seq). */
  bridgeSeq: z.number().int().nonnegative(),
  agents: z.array(AgentSchema).optional(),
  folders: z.array(SyncFolderSchema),
  sessions: z.array(SyncSessionSchema),
  subagents: z.array(SyncSubagentSchema),
  removed: z.object({ folders: z.array(Id), sessions: z.array(Id), subagents: z.array(Id) }),
});
export type SyncPayload = z.infer<typeof SyncPayloadSchema>;
