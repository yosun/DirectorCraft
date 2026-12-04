import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createMemoryStore, type Core } from '@directorcraft/core';
import { ARCH, ID, KIND, SRC } from './ids';
import { IRREVERSIBLE_NOTE, deleteConfirmText, inspectorFields, previewRds, rdsNameProblem } from './index';
import { mkAws } from './testkit';

const PRIVATE_PT = { x: 11, y: 8.2 }; // inside private subnet b, clear of the seeded Storehouse and units
const PUBLIC_PT = { x: 3, y: 3 };
const SHORE_PT = { x: 18, y: 5 };

const createRds = (core: Core, commandId: string, name: string, pt = PRIVATE_PT, extra: Record<string, unknown> = {}) => {
  const arch = core.registry.archetypes.get('aws/rds-instance')!;
  return core.dispatch({ commandId, ...arch.placement!.toCommand(pt, { name, ...extra }) });
};
const createBucket = (core: Core, commandId: string, name: string, pt = SHORE_PT) => {
  const arch = core.registry.archetypes.get('aws/s3-bucket')!;
  return core.dispatch({ commandId, ...arch.placement!.toCommand(pt, { name }) });
};
const edit = (core: Core, commandId: string, capability: 'edit-bucket' | 'edit-rds', entityId: string, args: unknown) =>
  core.dispatch({ commandId, domain: 'aws', capability, entityIds: [entityId], args, origin: 'command-card' });
/** Delete is a proposal: the change set waits until it is approved (the newest waiting one when no id is given). */
const del = (core: Core, commandId: string, entityId: string) => core.dispatch({ commandId, domain: 'aws', capability: 'delete-resource', entityIds: [entityId], args: {}, origin: 'command-card' });
const approve = (core: Core, commandId: string) => core.dispatch({ commandId, domain: 'aws', capability: 'approve-change-set', entityIds: [], args: {}, origin: 'command-card' });
const rdsList = (core: Core) => core.view().entities({ archetype: ARCH.rds });
const bucketList = (core: Core) => core.view().entities({ archetype: ARCH.bucket });

describe('RDS name rules', () => {
  it.each([
    ['', /1 to 63/],
    ['a'.repeat(64), /1 to 63/],
    ['My-Db', /lowercase/],
    ['1db', /start with a letter/],
    ['db-', /cannot end with a hyphen/],
    ['db--one', /two hyphens/],
    ['db_one', /lowercase letters, digits and hyphens/],
  ])('rejects %j', (name, why) => expect(rdsNameProblem(name)).toMatch(why));
  it.each(['db', 'orders-db', 'a1-b2'])('accepts %s', (n) => expect(rdsNameProblem(n)).toBeNull());
});

describe('RDS creation (R-s per-archetype placement)', () => {
  it('is in the palette (search rds / database); EC2 and subnets are not creatable', () => {
    const { core } = mkAws();
    for (const q of ['rds', 'database']) expect(core.registry.searchArchetypes(q, 'aws').map((x) => x.archetype.id)).toContain(ARCH.rds);
    // EC2 instances and Lambda functions are creatable from the palette since stage 2; subnets still are not.
    expect(core.registry.searchArchetypes('ec2', 'aws').map((x) => x.archetype.id)).toEqual(['AWS::EC2::Instance']);
    expect(core.registry.searchArchetypes('subnet', 'aws').map((x) => x.archetype.id)).toEqual([]);
  });

  it('placement preview: valid only in a private subnet, with a reason everywhere else', () => {
    const { core } = mkAws();
    const v = core.view();
    expect(previewRds(PRIVATE_PT, v, { name: 'orders-db' })).toEqual({ valid: true });
    const pub = previewRds(PUBLIC_PT, v, {});
    expect(!pub.valid && pub.reason).toMatch(/belongs in a private subnet, and Public subnet a is public/);
    const shore = previewRds(SHORE_PT, v, {});
    expect(!shore.valid && shore.reason).toMatch(/private subnet of the VPC, not outside it/);
    expect(previewRds(PRIVATE_PT, v, { name: 'Bad_Name' })).toMatchObject({ valid: false });
    const onUnit = previewRds({ x: 9, y: 3.5 }, v, {}); // standing on ec2-1
    expect(!onUnit.valid && onUnit.reason).toMatch(/Another resource stands here/);
  });

  it('creates the database from the provisioning observation, never from the command; edge is database -placed-in-> private subnet', () => {
    const { core, calls } = mkAws();
    const r = createRds(core, 'd1', 'orders-db', PRIVATE_PT, { engine: 'mysql' });
    expect(r.ok && r.outcome).toMatchObject({ state: 'confirmed', source: 'Local simulator' });
    expect(calls.map((c) => c.operation)).toEqual(['provisionRds']);
    const [, db] = rdsList(core);
    expect(db).toMatchObject({ id: 'd1:rds', createdBy: 'd1', label: 'orders-db', props: { name: 'orders-db', engine: 'mysql', instanceClass: 'db.t3.micro', subnet: ID.subnetBPrivate, multiAz: false, backupRetentionDays: 7, status: 'available', service: 'Amazon RDS' } });
    expect(core.view().edges({ from: 'd1:rds' }).map((e) => [e.type, e.to])).toEqual([['placed-in', ID.subnetBPrivate]]);
    expect(core.probe.jobs()[0]).toMatchObject({ state: 'confirmed', observationKeys: [`${SRC.provision}|d1:provisioned`] });
    // the command alone (no observation) creates nothing: the journal has no entity.created from the command event
    const journal = core.probe.journal();
    const accepted = journal.findIndex((e) => e.kind === 'command.accepted');
    const created = journal.findIndex((e) => e.kind === 'entity.created');
    const observed = journal.findIndex((e) => e.kind === 'observation.applied');
    expect(accepted).toBeLessThan(observed);
    expect(created).toBeGreaterThan(observed);
  });

  it('rejects, with a plain reason and no side effects: bad name, duplicate (live), public subnet, shore, occupied spot', () => {
    const { core, calls } = mkAws();
    createRds(core, 'ok', 'orders-db');
    const hash = core.probe.hash();
    const jobs = core.probe.jobs().length;
    const tries: [string, ReturnType<typeof createRds>, RegExp][] = [
      ['bad name', createRds(core, 'x1', 'Bad_Name'), /lowercase letters, digits and hyphens/],
      ['duplicate', createRds(core, 'x2', 'orders-db', { x: 8, y: 9 }), /already taken/],
      ['public', createRds(core, 'x3', 'other-db', PUBLIC_PT), /private subnet/],
      ['shore', createRds(core, 'x4', 'other-db', SHORE_PT), /private subnet/],
      ['occupied', createRds(core, 'x5', 'other-db', { x: 11.2, y: 8.3 }), /Another resource stands here/],
    ];
    for (const [label, r, why] of tries) {
      expect([label, r.ok]).toEqual([label, false]);
      if (!r.ok) expect([label, (r.rejection.reason ?? '') + (r.rejection.issues ?? []).join(' ')]).toEqual([label, expect.stringMatching(why)]);
    }
    expect(core.probe.hash()).toBe(hash);
    expect(core.probe.jobs().length).toBe(jobs);
    expect(calls.length).toBe(1);
  });

  it('replaying the command or the journal creates no second database and no new job', () => {
    const store = createMemoryStore();
    const k = mkAws({ store });
    createRds(k.core, 'd1', 'orders-db');
    const again = createRds(k.core, 'd1', 'orders-db');
    expect(again.ok && again.replayed).toBe(true);
    expect(rdsList(k.core).length).toBe(2);
    expect(k.calls.length).toBe(1);
    const restored = mkAws({ store });
    expect(rdsList(restored.core).length).toBe(2);
    expect(restored.core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    createRds(restored.core, 'd1', 'orders-db');
    expect(rdsList(restored.core).length).toBe(2);
    expect(restored.calls.length).toBe(0);
    expect(restored.core.probe.fullHash()).toBe(k.core.probe.fullHash());
  });

  it('a stray or repeated provisioning observation never makes a second database', () => {
    const { core } = mkAws();
    createRds(core, 'd1', 'orders-db');
    const payload = { rdsId: 'd1:rds', name: 'orders-db', x: 11, y: 8.2, subnet: ID.subnetBPrivate, engine: 'postgres', instanceClass: 'db.t3.micro', multiAz: false, backupRetentionDays: 7 };
    core.ingest({ source: SRC.provision, eventId: 'again', seq: 5, kind: KIND.rds, payload });
    expect(rdsList(core).map((r) => r.id).sort()).toEqual(['d1:rds', ID.rds].sort());
  });
});

describe('Edit resource (R-s): bucket versioning/encryption, RDS equivalents; never the name', () => {
  it('edits a bucket through a job and the observation; name and other props are untouched', () => {
    const { core, calls } = mkAws();
    createBucket(core, 'b1', 'my-bucket');
    const r = edit(core, 'e1', 'edit-bucket', 'b1:bucket', { versioning: 'Enabled', encryption: 'SSE-KMS' });
    expect(r.ok && r.outcome).toMatchObject({ state: 'confirmed', source: 'Local simulator' });
    expect(calls.map((c) => c.operation)).toEqual(['provisionBucket', 'configureResource']);
    expect(core.view().entity('b1:bucket')).toMatchObject({ label: 'my-bucket', props: { name: 'my-bucket', versioning: 'Enabled', encryption: 'SSE-KMS', status: 'available' } });
    // only changed values are sent
    expect(calls[1]!.input).toMatchObject({ entityId: 'b1:bucket', observation: { kind: KIND.configured, payload: { entityId: 'b1:bucket', props: { versioning: 'Enabled', encryption: 'SSE-KMS' } } } });
  });

  it('rejects the name as an argument, unknown values, no-ops, suspending before enabling, and the starter base', () => {
    const { core, calls } = mkAws();
    createBucket(core, 'b1', 'my-bucket');
    const hash = core.probe.hash();
    const n = calls.length;
    const reasons = [
      edit(core, 'x1', 'edit-bucket', 'b1:bucket', { name: 'renamed' }), // strict-less schema drops it, then nothing changes
      edit(core, 'x2', 'edit-bucket', 'b1:bucket', { versioning: 'Disabled' }),
      edit(core, 'x3', 'edit-bucket', 'b1:bucket', { encryption: 'SSE-S3' }),
      edit(core, 'x4', 'edit-bucket', 'b1:bucket', { versioning: 'Suspended' }),
      edit(core, 'x5', 'edit-rds', ID.rds, { multiAz: true }),
      edit(core, 'x6', 'edit-bucket', ID.rds, { versioning: 'Enabled' }),
    ];
    for (const r of reasons) expect(r.ok).toBe(false);
    const text = reasons.map((r) => (!r.ok ? (r.rejection.reason ?? '') + ' ' + (r.rejection.issues ?? []).join(' ') : ''));
    expect(text[2]).toMatch(/Nothing to change/);
    expect(text[3]).toMatch(/only be suspended after it has been enabled/);
    expect(text[4]).toMatch(/starter base/);
    expect(core.probe.hash()).toBe(hash);
    expect(calls.length).toBe(n);
    expect(core.view().entity('b1:bucket')!.props['name']).toBe('my-bucket');
  });

  it('edits a database: Multi-AZ and backup retention, with plain validation text', () => {
    const { core } = mkAws();
    createRds(core, 'd1', 'orders-db');
    expect(edit(core, 'e1', 'edit-rds', 'd1:rds', { multiAz: true, backupRetentionDays: 14 }).ok).toBe(true);
    expect(core.view().entity('d1:rds')!.props).toMatchObject({ multiAz: true, backupRetentionDays: 14, name: 'orders-db', engine: 'postgres' });
    const bad = edit(core, 'e2', 'edit-rds', 'd1:rds', { backupRetentionDays: 40 });
    expect(!bad.ok && (bad.rejection.issues ?? []).join(' ')).toMatch(/at most 35 days/);
    const frac = edit(core, 'e3', 'edit-rds', 'd1:rds', { backupRetentionDays: 2.5 });
    expect(!frac.ok && (frac.rejection.issues ?? []).join(' ')).toMatch(/whole number of days/);
  });

  it('is not undoable', () => {
    const { core } = mkAws();
    createBucket(core, 'b1', 'my-bucket');
    edit(core, 'e1', 'edit-bucket', 'b1:bucket', { versioning: 'Enabled' });
    const u = core.undo('u', 'e1');
    expect(!u.ok && u.rejection.code).toBe('not_undoable');
  });
});

describe('Delete resource (R-s)', () => {
  it('removes the bucket from the observation, frees its name, and the edge goes with it', () => {
    const { core, calls } = mkAws();
    createBucket(core, 'b1', 'my-bucket');
    expect(createBucket(core, 'dup', 'my-bucket', { x: 20, y: 8 }).ok).toBe(false);
    const r = del(core, 'del1', 'b1:bucket');
    expect(r.ok && r.outcome).toMatchObject({ state: 'confirmed' });
    // Nothing is deleted by the command itself: it only proposes a change set, which waits for a person.
    expect(calls.map((c) => c.operation)).toEqual(['provisionBucket']);
    expect(bucketList(core).map((b) => b.id)).toEqual(['b1:bucket']);
    expect(approve(core, 'ok1').ok).toBe(true);
    expect(calls.map((c) => c.operation)).toEqual(['provisionBucket', 'deleteResource']);
    expect(bucketList(core)).toEqual([]);
    expect(core.view().edges({ from: 'b1:bucket' })).toEqual([]);
    expect(createBucket(core, 'again', 'my-bucket', { x: 20, y: 8 }).ok).toBe(true); // the name is free again
    expect(bucketList(core).map((b) => b.id)).toEqual(['again:bucket']);
  });

  it('deletes a database, but not the starter base (Storehouse, units, barracks)', () => {
    const { core, calls } = mkAws();
    createRds(core, 'd1', 'orders-db');
    expect(del(core, 'x1', 'd1:rds').ok).toBe(true);
    expect(approve(core, 'ok1').ok).toBe(true);
    expect(rdsList(core).map((r) => r.id)).toEqual([ID.rds]);
    const hash = core.probe.hash();
    const n = calls.length;
    for (const [i, id] of [ID.rds, ID.unit1, ID.asg].entries()) expect(del(core, `y${i}`, id).ok).toBe(false);
    const starter = del(core, 'y9', ID.rds);
    expect(!starter.ok && starter.rejection.reason).toMatch(/starter base and cannot be changed here/);
    expect(core.probe.hash()).toBe(hash);
    expect(calls.length).toBe(n);
  });

  it('is irreversible: not undoable, labelled, with confirm text', () => {
    const { core } = mkAws();
    createBucket(core, 'b1', 'my-bucket');
    del(core, 'del1', 'b1:bucket');
    const u = core.undo('u', 'del1');
    expect(!u.ok && u.rejection.code).toBe('not_undoable');
    expect(core.registry.capability('aws', 'delete-resource')?.label).toMatch(/cannot be undone/);
    expect(deleteConfirmText({ id: 'b1:bucket', archetype: ARCH.bucket, label: 'my-bucket' })).toMatch(/Delete bucket "my-bucket"\? .*cannot be undone.*name becomes free/);
    for (const c of ['reinforce', 'scale-in', 'terminate', 'set-desired-capacity', 'terminate-instance', 'create-bucket', 'create-rds', 'edit-bucket', 'edit-rds', 'delete-resource']) expect(IRREVERSIBLE_NOTE[c]).toMatch(/^Cannot be undone/);
    for (const c of ['reinforce', 'scale-in', 'terminate', 'set-desired-capacity', 'terminate-instance', 'create-bucket', 'create-rds', 'edit-bucket', 'edit-rds', 'delete-resource']) expect(core.registry.capability('aws', c)?.undo).toBeUndefined();
  });

  it('replay and reload never delete twice, never re-create, and submit nothing; a late duplicate delete observation is harmless', () => {
    const store = createMemoryStore();
    const k = mkAws({ store });
    createBucket(k.core, 'b1', 'my-bucket');
    createRds(k.core, 'd1', 'orders-db');
    edit(k.core, 'e1', 'edit-bucket', 'b1:bucket', { versioning: 'Enabled' });
    del(k.core, 'del1', 'b1:bucket');
    del(k.core, 'del2', 'd1:rds');
    const full = k.core.probe.fullHash();
    const writes = k.calls.length;
    expect(k.core.replay()).toBe(full);
    expect(k.calls.length).toBe(writes);

    const restored = mkAws({ store });
    expect(restored.core.probe.fullHash()).toBe(full);
    expect(restored.core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(restored.calls.length).toBe(0);
    for (const e of restored.core.probe.journal()) if (e.kind === 'observation.applied') expect(restored.core.ingest(e.observation).status).toBe('duplicate');
    del(restored.core, 'del1', 'b1:bucket');
    createBucket(restored.core, 'b1', 'my-bucket');
    expect(restored.calls.length).toBe(0);
    expect(restored.core.probe.fullHash()).toBe(full);
    // a fresh delete observation for something already gone changes nothing
    restored.core.ingest({ source: SRC.provision, eventId: 'late', seq: 99, kind: KIND.deleted, payload: { entityId: 'b1:bucket' } });
    expect(bucketList(restored.core)).toEqual([]);
  });
});

describe('inspector fields (F1-28, F1-33)', () => {
  it('hides coordinates, weights and generated ids; lists every editable property with its edit capability', () => {
    const { core } = mkAws();
    createBucket(core, 'b1', 'my-bucket');
    createRds(core, 'd1', 'orders-db');
    const v = core.view();
    const b = inspectorFields(v.entity('b1:bucket')!, v);
    expect(b.map((f) => f.key)).not.toEqual(expect.arrayContaining(['x', 'y', 'createdBy']));
    expect(b.some((f) => f.key === 'name')).toBe(false); // the panel prints the name once, above the facts (RA1 L-4)
    expect(b.filter((f) => f.edit).map((f) => [f.key, f.edit])).toEqual([['versioning', 'edit-bucket'], ['encryption', 'edit-bucket']]);
    expect(b.some((f) => f.value.includes('b1:bucket'))).toBe(false);
    const d = inspectorFields(v.entity('d1:rds')!, v);
    expect(d.filter((f) => f.edit).map((f) => f.key)).toEqual(['multiAz', 'backupRetentionDays']);
    expect(d.find((f) => f.key === 'subnet')).toMatchObject({ label: 'Subnet', value: 'Private subnet b' });
    expect(d.find((f) => f.key === 'multiAz')?.value).toBe('No');
    // the starter base is read-only
    const s = inspectorFields(v.entity(ID.rds)!, v);
    expect(s.some((f) => f.edit)).toBe(false);
    const u = inspectorFields(v.entity(ID.unit1)!, v);
    expect(u.map((f) => f.key)).toEqual(expect.arrayContaining(['az', 'inService', 'health']));
    expect(u.some((f) => ['x', 'y', 'weight', 'launchedBy'].includes(f.key))).toBe(false);
  });
});

describe('journal compatibility (production-bar s5): golden journal written before this change', () => {
  const load = () => JSON.parse(readFileSync(new URL('./fixtures/journal-v1.golden.json', import.meta.url), 'utf8'));
  const goldenHash = readFileSync(new URL('./fixtures/journal-v1.golden.hash.txt', import.meta.url), 'utf8').trim();

  it('replays to the same state with zero submissions, then a repeated old command records no new job', () => {
    const store = createMemoryStore(load());
    const k = mkAws({ store });
    expect(k.core.probe.fullHash()).toBe(goldenHash);
    expect(k.core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(k.calls.length).toBe(0);
    expect(k.core.view().entities({ archetype: ARCH.unit }).length).toBe(3);
    expect(bucketList(k.core).map((b) => b.id)).toEqual(['b1:bucket']);
    // an old Reinforce payload without a size still dispatches as size 3 (default) and equals the recorded command
    const again = k.core.dispatch({ commandId: 'r1', domain: 'aws', capability: 'reinforce', entityIds: [ID.asg], origin: 'command-card' });
    expect(again.ok && again.replayed).toBe(true);
    expect(k.capacityWrites().length).toBe(0);
  });

  it('a new journal started the same way produces the same command payload bytes for Reinforce', () => {
    const j = load() as { kind: string; commandId?: string; canonical?: string }[];
    const r1 = j.find((e) => e.kind === 'command.accepted' && e.commandId === 'r1')!;
    const k = mkAws();
    k.core.dispatch({ commandId: 'r1', domain: 'aws', capability: 'reinforce', entityIds: [ID.asg], origin: 'command-card' });
    expect(k.core.getState().ledger.commands['r1']!.canonical).toBe(r1.canonical);
  });
});
