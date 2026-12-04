import type { CommandShortcut } from '@directorcraft/surface';
import type { StateView } from '@directorcraft/core';
import { ID } from './ids';
import { ASG_TYPE, cfnTypeOf, latestProposed } from './world/plan';
import { approvalCapability } from './world/capabilities';

/** The Auto Scaling group a typed name means: its label, its resource id or its entity id, in any case. "the group" means the original one. */
function findAsg(view: StateView, name: string): string | null {
  const n = name.trim().replace(/^the\s+/i, '').toLowerCase();
  if (n === 'group' || n === 'auto scaling group' || n === 'fleet') return ID.asg;
  const hit = view
    .entities({ domain: 'aws' })
    .filter((e) => cfnTypeOf(e) === ASG_TYPE)
    .find((e) => [e.label, e.id, e.props['resourceId']].some((v) => typeof v === 'string' && v.toLowerCase() === n));
  return hit?.id ?? null;
}

/** Typed phrase "set desired capacity of <group> to N" (labeled "command shortcuts", not AI). Same dispatcher as the command card. */
export const setDesiredCapacityShortcut: CommandShortcut = {
  id: 'aws-set-desired-capacity',
  examples: ['set desired capacity of storefront-asg to 3'],
  parse: (text, ctx) => {
    const m = /^\s*set\s+desired\s+capacity\s+(?:of\s+)?(.+?)\s+to\s+(\d+)\s*$/i.exec(text);
    if (!m) return null;
    const asg = findAsg(ctx.view, m[1]!);
    if (!asg) return { ok: false, error: `no Auto Scaling group is named "${m[1]!.trim()}"` };
    return { ok: true, command: { domain: 'aws', capability: 'set-desired-capacity', entityIds: [asg], args: { desiredCapacity: Number(m[2]) } } };
  },
};

/** Typed phrase "approve change set": approves the newest change set that is waiting, with the capability its contents need. */
export const approveShortcut: CommandShortcut = {
  id: 'aws-approve-change-set',
  examples: ['approve change set'],
  parse: (text, ctx) => {
    if (!/^\s*approve\s+(?:the\s+)?(?:proposed\s+)?change(?:\s+set)?\s*$/i.test(text)) return null;
    const cs = latestProposed(ctx.view);
    if (!cs) return { ok: false, error: 'there is no change set waiting to be approved' };
    return { ok: true, command: { domain: 'aws', capability: approvalCapability(cs.items), entityIds: [], args: { id: cs.id } } };
  },
};

/** Typed phrase "reject change set". */
export const rejectShortcut: CommandShortcut = {
  id: 'aws-reject-change-set',
  examples: ['reject change set'],
  parse: (text, ctx) => {
    if (!/^\s*reject\s+(?:the\s+)?(?:proposed\s+)?change(?:\s+set)?\s*$/i.test(text)) return null;
    const cs = latestProposed(ctx.view);
    if (!cs) return { ok: false, error: 'there is no change set waiting to be rejected' };
    return { ok: true, command: { domain: 'aws', capability: 'reject-change-set', entityIds: [], args: { id: cs.id } } };
  },
};

/** Typed phrase "discover account": reads the account and draws what it finds (the same command as the Account panel's button). */
export const discoverShortcut: CommandShortcut = {
  id: 'aws-discover-account',
  examples: ['discover account'],
  parse: (text) => (/^\s*discover\s+(?:the\s+)?account\s*$/i.test(text) ? { ok: true, command: { domain: 'aws', capability: 'discover-account', entityIds: [], args: {} } } : null),
};
