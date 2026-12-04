/**
 * The adapter core calls on a LIVE dispatch only (never on replay or reload): it carries every Live command to the bridge and hands the
 * poller's snapshot observation back to core. It is also the observation source id (`kiro-crew-bridge`).
 */
import { z } from 'zod';
import type { AdapterRegistration, Job } from '@directorcraft/core';
import { BridgeError, type BridgeClient } from './client';
import { SOURCE } from './sync';
import { getClient, liveStatus, noteFailure, poke, statusLabel, takeObservation } from './store';

const Ref = z.object({ id: z.string().min(1), title: z.string() });
export const JobInputs = {
  sync: z.object({ seq: z.number().int().nonnegative() }),
  'create-session': z.object({ title: z.string().optional(), folderId: z.string().optional(), agent: z.string().optional(), prompt: z.string().optional() }),
  'create-folder': z.object({ name: z.string().min(1) }),
  'send-message': z.object({ sessions: z.array(Ref).min(1), text: z.string().min(1) }),
  'move-session': z.object({ sessions: z.array(Ref).min(1), folderId: z.string().nullable() }),
  'rename-session': z.object({ session: Ref, title: z.string() }),
  'stop-session': z.object({ sessions: z.array(Ref).min(1) }),
  'answer-approval': z.object({ session: Ref, approvalId: z.string().min(1), decision: z.enum(['approve', 'deny']) }),
  'archive-session': z.object({ session: Ref }),
} as const;
export type JobOperation = keyof typeof JobInputs;

type Result = { state: 'confirmed' } | { state: 'failed'; reason: string };
const failed = (reason: string): Result => ({ state: 'failed', reason });

const text = (e: unknown): string => (e instanceof BridgeError ? e.message : e instanceof Error ? e.message : 'The bridge call failed.');

/** Run one call per session. A partial success is reported in plain words, naming the sessions that failed. */
async function each(sessions: readonly { id: string; title: string }[], what: string, run: (id: string) => Promise<unknown>): Promise<Result> {
  const bad: string[] = [];
  let reason = '';
  for (const s of sessions) {
    try {
      await run(s.id);
    } catch (e) {
      noteFailure(e);
      bad.push(s.title || s.id);
      reason ||= text(e);
    }
  }
  if (!bad.length) return { state: 'confirmed' };
  return failed(sessions.length === 1 ? reason : `${what} ${sessions.length - bad.length} of ${sessions.length}. It failed for ${bad.join(', ')}: ${reason}`);
}

async function perform(client: BridgeClient, op: Exclude<JobOperation, 'sync'>, raw: unknown): Promise<Result> {
  const input = JobInputs[op].safeParse(raw);
  if (!input.success) return failed('This command was recorded in an older form that this version cannot send. Issue it again.');
  const i = input.data as never as Record<string, never>;
  try {
    switch (op) {
      case 'create-session': {
        const b = i as unknown as z.infer<(typeof JobInputs)['create-session']>;
        await client.createSession({ ...(b.title ? { title: b.title } : {}), ...(b.folderId ? { folderId: b.folderId } : {}), ...(b.agent ? { agent: b.agent } : {}), ...(b.prompt ? { prompt: b.prompt } : {}) });
        return { state: 'confirmed' };
      }
      case 'create-folder':
        await client.createFolder((i as unknown as { name: string }).name);
        return { state: 'confirmed' };
      case 'send-message': {
        const b = i as unknown as z.infer<(typeof JobInputs)['send-message']>;
        return await each(b.sessions, 'Sent to', (id) => client.sendMessage(id, b.text));
      }
      case 'move-session': {
        const b = i as unknown as z.infer<(typeof JobInputs)['move-session']>;
        return await each(b.sessions, 'Moved', (id) => client.setFolder(id, b.folderId));
      }
      case 'rename-session': {
        const b = i as unknown as z.infer<(typeof JobInputs)['rename-session']>;
        await client.setTitle(b.session.id, b.title);
        return { state: 'confirmed' };
      }
      case 'stop-session': {
        const b = i as unknown as z.infer<(typeof JobInputs)['stop-session']>;
        return await each(b.sessions, 'Stopped', async (id) => {
          const r = await client.stop(id);
          if (!r.stopped) throw new Error('It had no turn running any more, so nothing was stopped.');
        });
      }
      case 'answer-approval': {
        const b = i as unknown as z.infer<(typeof JobInputs)['answer-approval']>;
        await client.answerApproval(b.session.id, b.approvalId, b.decision);
        return { state: 'confirmed' };
      }
      case 'archive-session':
        await client.archive((i as unknown as z.infer<(typeof JobInputs)['archive-session']>).session.id);
        return { state: 'confirmed' };
    }
  } catch (e) {
    noteFailure(e);
    return failed(text(e));
  }
}

function submit(job: Readonly<Job>) {
  if (job.operation === 'sync') {
    const input = JobInputs.sync.safeParse(job.input);
    const obs = input.success ? takeObservation(input.data.seq) : undefined;
    return obs ? { state: 'confirmed' as const, observations: [obs] } : { state: 'failed' as const, reason: 'The update from Kiro Crew was no longer available. The next one will follow.' };
  }
  if (!(job.operation in JobInputs)) return failed(`Unknown Live command "${job.operation}".`);
  const client = getClient();
  if (!client) return failed('Not connected to your Kiro Crew. Open the Connect panel, paste the bridge token and press Connect.');
  return perform(client, job.operation as Exclude<JobOperation, 'sync'>, job.input).then((r) => {
    if (r.state === 'confirmed') poke();
    return r;
  });
}

export const liveAdapter: AdapterRegistration = {
  id: SOURCE,
  get label() {
    return statusLabel(liveStatus());
  },
  submit,
};
