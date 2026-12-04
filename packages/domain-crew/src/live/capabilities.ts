/**
 * Live-mode commands. Every one goes through the single dispatcher (INV-002). The ones that act on the owner's Kiro Crew are external:
 * they only submit a job to the `kiro-crew-bridge` adapter (so replay and reload make zero bridge calls), they carry no `undo`, and
 * each says on screen that it cannot be undone (R-n). The sync command is the engine record the poller journals quietly.
 */
import { z } from 'zod';
import { EngineSyncArgsSchema, defineCapability, type CapabilityRegistration, type CheckContext, type Entity, type StateView } from '@directorcraft/core';
import { DOMAIN, isLiveMode, liveOf } from '../model';
import { reasons } from '../reasons';
import { approvalOf, connectionReason } from './store';
import { ARCH, LIVE_ARCHETYPES, SOURCE, UNFILED } from './sync';
import { MAX_FOLDER_NAME, MAX_MESSAGE, MAX_TITLE } from './protocol';

/** Same grant as Run queue: the session actor may start external work (R-k). Defined here so this file does not import capabilities.ts. */
export const LIVE_GRANT = 'crew:run';

const isPreCheck = (command: CheckContext['command']): boolean => command.target === undefined;
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
export const remoteOf = (e: Entity): string => text(e.props.remoteId);
const nameOf = (e: Entity): string => text(e.props.title) || e.label || e.id;
const ref = (e: Entity) => ({ id: remoteOf(e), title: nameOf(e) });

const liveMode = { id: 'live-mode', check: ({ view }: CheckContext): true | string => (isLiveMode(view.state) ? true : reasons.liveNotLive) };
const connected = { id: 'connected', check: (): true | string => connectionReason() };

const sessionOnly = (e: Entity): true | string => (e.archetype === ARCH.session ? true : reasons.notASession(e.label ?? e.id));
const sessionIds = (ctx: { command: Readonly<{ entityIds: readonly string[] }>; view: StateView }) => ctx.command.entityIds.map((id) => ctx.view.entity(id)).filter((e): e is Entity => !!e && e.archetype === ARCH.session);

const effect = (type: string, payload: unknown) => ({ kind: 'domain' as const, domain: DOMAIN, type, payload });
const job = (operation: string, input: unknown) => ({ adapter: SOURCE, operation, input });

const trimmed = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const folderEntities = (view: StateView) => view.entities({ archetype: ARCH.folder, domain: DOMAIN });

const CreateSessionArgs = z.object({
  title: z.string().max(MAX_TITLE, reasons.sessionTitleTooLong(MAX_TITLE)).optional(),
  /** Remote folder id, chosen from the list. */
  folderId: z.string().optional(),
  /** A folder typed by name (the Build palette form). Turned into folderId when the issue is captured. */
  folder: z.string().optional(),
  agent: z.string().optional(),
  prompt: z.string().max(MAX_MESSAGE, reasons.messageTooLong(MAX_MESSAGE)).optional(),
});
type CreateSessionArgs = z.infer<typeof CreateSessionArgs>;

const TextArgs = z.object({ text: z.string({ error: reasons.messageMissing }).refine((t) => t.trim().length > 0, { error: reasons.messageMissing }).refine((t) => t.length <= MAX_MESSAGE, { error: reasons.messageTooLong(MAX_MESSAGE) }) });
const TitleArgs = z.object({ title: z.string({ error: reasons.titleRequired }).transform((t) => t.replace(/\s+/g, ' ').trim()).pipe(z.string().min(1, { error: reasons.titleRequired }).max(MAX_TITLE, { error: reasons.sessionTitleTooLong(MAX_TITLE) })) });
const FolderNameArgs = z.object({ name: z.string({ error: reasons.folderNameMissing }).transform((t) => t.replace(/\s+/g, ' ').trim()).pipe(z.string().min(1, { error: reasons.folderNameMissing }).max(MAX_FOLDER_NAME, { error: reasons.folderNameTooLong(MAX_FOLDER_NAME) })) });
const ApprovalArgs = z.object({ approvalId: z.string({ error: reasons.approvalMissing }).min(1, { error: reasons.approvalMissing }) });

export const IRREVERSIBLE_LIVE: Readonly<Record<string, string>> = {
  'create-session': 'Cannot be undone. This starts a real session in your Kiro Crew. Archive it there to remove it.',
  'create-folder': 'Cannot be undone. This creates a real folder in your Kiro Crew.',
  'send-message': 'Cannot be undone. The message goes to the real session in your Kiro Crew, which starts working on it.',
  'move-session': 'Cannot be undone here. The session moves to the folder in your Kiro Crew; move it again to put it back.',
  'rename-session': 'Cannot be undone here. The session is renamed in your Kiro Crew; rename it again to change it back.',
  'stop-session': 'Cannot be undone. The running turn stops in your Kiro Crew.',
  'approve-tool': 'Cannot be undone. The session runs the tool it asked about.',
  'deny-tool': 'Cannot be undone. The session is told it may not run that tool.',
  'archive-session': 'Cannot be undone here. The session closes in your Kiro Crew; you can restore it from there.',
};

/** Live commands that only the owner of a connected bridge can use. Default `source` is the adapter label, which says "not verified" until the bridge verified. */
export function liveCapabilities(): CapabilityRegistration<never>[] {
  const external = <A>(cap: CapabilityRegistration<A>) =>
    defineCapability<A>({ ...cap, requires: [LIVE_GRANT], prerequisites: [liveMode, connected, ...(cap.prerequisites ?? [])], irreversible: IRREVERSIBLE_LIVE[cap.id]! });

  const caps: CapabilityRegistration<never>[] = [
    // The mode switch. Local: it only moves view-level entities around, so nothing here is external.
    defineCapability({
      id: 'set-crew-mode',
      label: 'Switch mode',
      source: 'Operator edit',
      card: false,
      argsSchema: z.object({ mode: z.enum(['local', 'live']) }),
      prerequisites: [{ id: 'mode-changes', check: ({ args, view }) => ((args as { mode?: string }).mode && (args as { mode: string }).mode === (liveOf(view.state)?.mode ?? 'local') ? reasons.alreadyInMode((args as { mode: string }).mode === 'live' ? 'Kiro Crew (live)' : 'Local simulator') : true) }],
      execute: (ctx) => {
        const here = view(ctx);
        if (ctx.args.mode === 'live') {
          // The Local simulator's workers and Report hall are put aside (kept in the domain state) and come back when the mode returns.
          const local = here.entities({ domain: DOMAIN }).filter((e) => !LIVE_ARCHETYPES.includes(e.archetype));
          const stash = local.map((e) => ({ id: e.id, archetype: e.archetype, ...(e.label !== undefined ? { label: e.label } : {}), props: e.props }));
          return { effects: [...local.map((e) => ({ kind: 'entity.removed' as const, entityId: e.id })), effect('live-mode-set', { mode: 'live', stash })] };
        }
        const stash = liveOf(here.state)?.stash ?? [];
        const liveEntities = here.entities({ domain: DOMAIN }).filter((e) => LIVE_ARCHETYPES.includes(e.archetype));
        return {
          effects: [
            ...liveEntities.map((e) => ({ kind: 'entity.removed' as const, entityId: e.id })),
            ...stash.map((e) => ({ kind: 'entity.created' as const, entity: { id: e.id, archetype: e.archetype, domain: DOMAIN, ...(e.label !== undefined ? { label: e.label } : {}), props: { ...e.props } } })),
            effect('live-mode-set', { mode: 'local' }),
          ],
        };
      },
    }),

    // The quiet record of what the bridge reported. Journaled through `core.engine`, so it never touches the result line, Queue or redo.
    defineCapability({
      id: 'live-sync',
      label: 'Update from Kiro Crew',
      card: false,
      argsSchema: EngineSyncArgsSchema,
      prerequisites: [liveMode],
      execute: (ctx) => ({ effects: [], jobs: [job('sync', { seq: ctx.args.tick })] }),
    }),

    external({
      id: 'create-session',
      label: 'New session',
      argsSchema: CreateSessionArgs,
      // Captured at issue time: a folder typed by name becomes its id, empty text is dropped.
      resolveArgs: ({ args, view }) => {
        const a = (args ?? {}) as Record<string, unknown>;
        const out: CreateSessionArgs = {};
        const title = trimmed(a.title);
        const agent = trimmed(a.agent);
        const prompt = typeof a.prompt === 'string' && a.prompt.trim() ? a.prompt : undefined;
        let folderId = trimmed(a.folderId);
        const folder = trimmed(a.folder);
        if (!folderId && folder) {
          const hit = folderEntities(view).find((f) => text(f.props.name).toLowerCase() === folder.toLowerCase());
          if (hit) folderId = remoteOf(hit);
        }
        if (title) out.title = title;
        if (folderId) out.folderId = folderId;
        else if (folder) out.folder = folder;
        if (agent) out.agent = agent;
        if (prompt) out.prompt = prompt;
        return out;
      },
      prerequisites: [
        { id: 'folder-exists', check: ({ args }) => { const a = args as CreateSessionArgs; return a.folder && !a.folderId ? reasons.folderMissing(a.folder) : true; } },
        {
          id: 'agent-exists',
          check: ({ args, view }) => {
            const agent = (args as CreateSessionArgs).agent;
            const known = liveOf(view.state)?.agents ?? [];
            return !agent || !known.length || known.some((x) => x.name === agent) ? true : reasons.agentMissing(agent, known.map((x) => x.name).join(', '));
          },
        },
      ],
      execute: (ctx) => {
        const a = ctx.args;
        return { effects: [], jobs: [job('create-session', { ...(a.title ? { title: a.title } : {}), ...(a.folderId ? { folderId: a.folderId } : {}), ...(a.agent ? { agent: a.agent } : {}), ...(a.prompt ? { prompt: a.prompt } : {}) })] };
      },
      describe: (a) => `New session${a.title ? ` "${a.title}"` : ''}`,
    }),

    external({
      id: 'create-folder',
      label: 'New folder',
      argsSchema: FolderNameArgs,
      prerequisites: [
        {
          id: 'folder-name-free',
          check: ({ args, view }) => {
            const name = (args as { name?: string }).name?.trim().toLowerCase();
            return name && folderEntities(view).some((f) => text(f.props.name).toLowerCase() === name) ? `A folder called "${(args as { name: string }).name.trim()}" already exists. Choose another name.` : true;
          },
        },
      ],
      execute: (ctx) => ({ effects: [], jobs: [job('create-folder', { name: ctx.args.name })] }),
      describe: (a) => `New folder "${a.name}"`,
    }),

    external({
      id: 'send-message',
      label: 'Send message',
      selection: { min: 1, each: sessionOnly },
      argsSchema: TextArgs,
      execute: (ctx) => ({ effects: [], jobs: [job('send-message', { sessions: sessionIds(ctx).map(ref), text: ctx.args.text })] }),
      describe: () => 'Send message',
    }),

    external({
      id: 'move-session',
      label: 'Move to folder',
      acceptedTargets: ['crew-folder'],
      targetOptional: true,
      arming: { pick: 'crew-folder', prompt: 'Right-click a folder zone to move the selected sessions there.', cardLabel: 'Move to folder…' },
      selection: { min: 1, each: sessionOnly },
      argsSchema: z.object({ folderId: z.string().optional() }).default({}),
      prerequisites: [
        {
          id: 'destination',
          check: ({ command, args, view }) => {
            if (isPreCheck(command)) return true;
            const t = (command.target as { id?: string } | undefined)?.id;
            if (t) return t === UNFILED || view.entity(t)?.archetype === ARCH.folder ? true : reasons.moveFolderGone;
            const f = (args as { folderId?: string }).folderId;
            if (!f) return reasons.folderPick;
            return f === UNFILED || view.entity(`crew-f:${f}`) ? true : reasons.moveFolderGone;
          },
        },
      ],
      execute: (ctx) => {
        const t = (ctx.command.target as { id?: string } | undefined)?.id;
        // The surface checks a card before a target exists, so "no destination" cannot be refused earlier: it ends here, without a job.
        if (!t && !ctx.args.folderId) return { effects: [], outcome: { state: 'failed' as const, reason: reasons.folderPick } };
        const remote = t ? (t === UNFILED ? null : remoteOf(ctx.view.entity(t)!)) : ctx.args.folderId === UNFILED ? null : (ctx.args.folderId as string);
        return { effects: [], jobs: [job('move-session', { sessions: sessionIds(ctx).map(ref), folderId: remote })] };
      },
      describe: () => 'Move to folder',
    }),

    external({
      id: 'rename-session',
      label: 'Rename session',
      selection: { min: 1, max: 1, each: sessionOnly },
      argsSchema: TitleArgs,
      execute: (ctx) => ({ effects: [], jobs: [job('rename-session', { session: ref(sessionIds(ctx)[0]!), title: ctx.args.title })] }),
      describe: (a) => `Rename to "${a.title}"`,
    }),

    external({
      id: 'stop-session',
      label: 'Stop turn',
      selection: { min: 1, each: (e) => (sessionOnly(e) !== true ? sessionOnly(e) : e.props.status === 'running' || e.props.status === 'waiting-approval' ? true : reasons.notRunning(nameOf(e), String(e.props.status))) },
      argsSchema: z.object({}).default({}),
      execute: (ctx) => ({ effects: [], jobs: [job('stop-session', { sessions: sessionIds(ctx).map(ref) })] }),
      describe: () => 'Stop turn',
    }),

    ...(['approve', 'deny'] as const).map((decision) =>
      external({
        id: `${decision}-tool`,
        label: decision === 'approve' ? 'Approve tool' : 'Deny tool',
        selection: { min: 1, max: 1, each: (e) => (sessionOnly(e) !== true ? sessionOnly(e) : e.props.status === 'waiting-approval' ? true : reasons.notWaiting(nameOf(e))) },
        argsSchema: ApprovalArgs,
        prerequisites: [
          {
            id: 'approval-pending',
            check: ({ command, args, view }) => {
              const e = command.entityIds[0] ? view.entity(command.entityIds[0]) : undefined;
              const id = (args as { approvalId?: string }).approvalId;
              if (!e || !id) return true;
              return approvalOf(remoteOf(e))?.id === id ? true : reasons.approvalGone;
            },
          },
        ],
        execute: (ctx) => ({ effects: [], jobs: [job('answer-approval', { session: ref(sessionIds(ctx)[0]!), approvalId: ctx.args.approvalId, decision })] }),
        describe: () => (decision === 'approve' ? 'Approve tool' : 'Deny tool'),
      }),
    ),

    external({
      id: 'archive-session',
      label: 'Archive session',
      selection: { min: 1, max: 1, each: sessionOnly },
      argsSchema: z.object({ confirm: z.boolean().describe('Yes, archive this session').refine((v) => v === true, { error: reasons.confirmArchive }) }),
      execute: (ctx) => ({ effects: [], jobs: [job('archive-session', { session: ref(sessionIds(ctx)[0]!) })] }),
      describe: () => 'Archive session',
    }),
  ];
  return caps;
}

const view = (ctx: { view: StateView }): StateView => ctx.view;
