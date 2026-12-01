import { describe, expect, it } from 'vitest';
import { ID } from './ids';
import { IRREVERSIBLE_NOTE, deleteConfirmText, previewBucket, previewRds } from './index';
import { mkAws, reinforce, scaleIn, settle, terminate } from './testkit';

/** X4: no internal codes and no raw schema text in anything a user can read. */
const BANNED = /no-op|no-target|ineligible|not_undoable|invalid_args|undefined|null\b|NaN|Invalid input|expected \w+, received|\[object/i;

const readable = (r: { ok: boolean; rejection?: { reason?: string; issues?: readonly string[] } }): string => (r.ok ? '' : `${r.rejection?.reason ?? ''} | ${(r.rejection?.issues ?? []).join(' | ')}`);

describe('plain-words reasons (X4)', () => {
  it('every rejection reason and issue, and every static label, is free of internal codes and raw schema text', () => {
    const { core } = mkAws();
    const arch = (id: string) => core.registry.archetypes.get(id)!;
    const bucket = (id: string, name: unknown, pt: { x: number; y: number }) => core.dispatch({ commandId: id, ...arch('aws/s3-bucket').placement!.toCommand(pt, { name }) });
    const rds = (id: string, name: unknown, pt: { x: number; y: number }) => core.dispatch({ commandId: id, ...arch('aws/rds-instance').placement!.toCommand(pt, { name }) });
    bucket('ok-b', 'taken-name', { x: 18, y: 5 });
    rds('ok-d', 'taken-db', { x: 11, y: 8.2 });
    const dispatch = (commandId: string, capability: string, entityIds: string[], args: unknown) => core.dispatch({ commandId, domain: 'aws', capability, entityIds, args, origin: 'command-card' });

    const rejections: Parameters<typeof readable>[0][] = [
      reinforce(core, 'r1', { size: 5 }),
      reinforce(core, 'r2', { size: 0 }),
      reinforce(core, 'r3', { size: 'three' }),
      reinforce(core, 'r4', { size: 1 }),
      reinforce(core, 'r5', { size: 2 }),
      scaleIn(core, 's1', { size: 0 }),
      scaleIn(core, 's2', { size: 2 }),
      scaleIn(core, 's3', { size: 'one' }),
      dispatch('t1', 'terminate', [ID.rds], {}),
      bucket('b1', 'Bad_Name', { x: 18, y: 5 }),
      bucket('b2', 'taken-name', { x: 20, y: 8 }),
      bucket('b3', undefined, { x: 18, y: 5 }),
      bucket('b4', 'fresh-name', { x: 9, y: 3.5 }),
      bucket('b5', 'fresh-name', { x: 14.5, y: 5 }),
      rds('d1', 'Bad_Name', { x: 11, y: 8.2 }),
      rds('d2', 'taken-db', { x: 8, y: 9 }),
      rds('d3', undefined, { x: 8, y: 9 }),
      rds('d4', 'fresh-db', { x: 3, y: 3 }),
      rds('d5', 'fresh-db', { x: 18, y: 5 }),
      dispatch('e1', 'edit-bucket', ['ok-b:bucket'], { versioning: 'Disabled' }),
      dispatch('e2', 'edit-bucket', ['ok-b:bucket'], {}),
      dispatch('e3', 'edit-bucket', ['ok-b:bucket'], { versioning: 'Suspended' }),
      dispatch('e4', 'edit-rds', ['ok-d:rds'], { backupRetentionDays: 99 }),
      dispatch('e5', 'edit-rds', ['ok-d:rds'], { backupRetentionDays: 'many' }),
      dispatch('e6', 'edit-rds', ['ok-d:rds'], { multiAz: 'yes' }),
      dispatch('e7', 'edit-rds', [ID.rds], { multiAz: true }),
      dispatch('x1', 'delete-resource', [ID.rds], {}),
      dispatch('x2', 'delete-resource', [ID.unit1], {}),
      dispatch('a1', 'advance-simulator', [], {}),
    ];
    // busy fleet and the minimum-one rule
    reinforce(core, 'open', { size: 3 });
    rejections.push(reinforce(core, 'busy1', { size: 4 }), scaleIn(core, 'busy2', { size: 1 }), terminate(core, 'busy3', ID.unit1));
    settle(core);
    terminate(core, 'down', ID.unit1);
    settle(core, 'a');
    terminate(core, 'down2', ID.unit2);
    settle(core, 'b');
    const f = core.view().entities({ archetype: 'ec2-unit' });
    rejections.push(terminate(core, 'last', f[0]!.id));

    const rejected = rejections.filter((r) => !r.ok);
    expect(rejected.length).toBeGreaterThanOrEqual(25);
    for (const r of rejections) {
      const text = readable(r);
      expect([text, BANNED.test(text)]).toEqual([text, false]);
    }
    // the "missing name" case reads as an instruction, not as schema output
    expect(readable(rejections[11]!)).toMatch(/Enter a bucket name/);
    expect(readable(rejections[16]!)).toMatch(/Enter a database name/);

    const statics = [
      ...Object.values(IRREVERSIBLE_NOTE),
      deleteConfirmText({ id: 'x', archetype: 'rds-instance', label: 'orders-db' }),
      ...['reinforce', 'scale-in', 'terminate', 'create-bucket', 'create-rds', 'edit-bucket', 'edit-rds', 'delete-resource', 'advance-simulator'].map((c) => core.registry.capability('aws', c)?.label ?? ''),
    ];
    for (const t of statics) expect([t, BANNED.test(t) || t === '']).toEqual([t, false]);

    const v = core.view();
    for (const pt of [{ x: 3, y: 3 }, { x: 9, y: 3.5 }, { x: 14.5, y: 5 }, { x: 40, y: 40 }, { x: 18, y: 5 }]) {
      for (const p of [previewBucket(pt, v, { name: 'ok-name' }), previewRds(pt, v, { name: 'ok-db' })]) if (!p.valid) expect(p.reason).not.toMatch(BANNED);
    }
  });

  it('one test actor lacking aws:capacity:write is told so in words', () => {
    const { core } = mkAws({ session: { actor: 'guest', grants: ['aws:read'] } });
    const r = scaleIn(core, 'a', { size: 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.rejection.reason).not.toMatch(BANNED);
  });
});

