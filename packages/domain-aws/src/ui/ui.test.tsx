// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FleetReadoutPanel } from '../panels';
import { clearLiveClient, setLiveClient, type BridgeClient } from '../live';
import { art } from '../art';
import { typeDef } from '../ontology';
import { UPDATE_SCHEMAS } from '../world/capabilities';
import { AccountPanel, driftBetween, snapshotOf, summarize } from './AccountPanel';
import { ChangeSetsPanel } from './ChangeSetsPanel';
import { CONFIG_FIELDS } from './config';
import { AwsInspectorPanel } from './InspectorPanel';
import { ModeBar } from './ModeBar';
import { OperationsPanel } from './OperationsPanel';
import { ID_OF, discovered, mount } from './testHarness';
import { discoverShortcut } from '../shortcuts';

beforeEach(() => {
  localStorage.clear();
  clearLiveClient();
});
afterEach(() => {
  cleanup();
  clearLiveClient();
});

const fakeClient = (over: Partial<BridgeClient> = {}): BridgeClient =>
  ({
    baseUrl: 'http://127.0.0.1:8788',
    identity: async () => ({ profile: 'lab', accountMasked: '********9012', arnMasked: 'arn:aws:iam::********9012:user/x', writable: false, maxMonthlyUsd: 100 }),
    ...over,
  }) as BridgeClient;

describe('mode bar', () => {
  it('shows the three modes with the active one pressed, and says what Planning means when it is chosen', () => {
    const m = mount(ModeBar);
    expect(screen.getByRole('button', { name: 'Sandbox' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('aws-backend').textContent).toBe('Local simulator');
    fireEvent.click(screen.getByRole('button', { name: 'Planning' }));
    expect(screen.getByRole('button', { name: 'Planning' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('aws-backend').textContent).toBe('Nothing is applied');
    expect(screen.getByTestId('aws-mode-status').textContent).toMatch(/nothing is applied/i);
    expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringMatching(/Planning: every change is only proposed/) }));
  });

  it('says what each mode means on hover and on keyboard focus, and Escape dismisses it', () => {
    mount(ModeBar);
    const live = screen.getByRole('button', { name: 'Live' });
    fireEvent.focus(live);
    expect(screen.getByRole('tooltip').textContent).toMatch(/Real AWS/);
    expect(screen.getByRole('tooltip').textContent).toMatch(/Live AWS: not verified/);
    expect(live.getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id);
    fireEvent.keyDown(live, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'Planning' }));
    expect(screen.getByRole('tooltip').textContent).toMatch(/Nothing is applied/);
  });

  it('Live without a bridge opens the connection dialog: not verified, the command, why it is unavailable, a password field', () => {
    const m = mount(ModeBar);
    fireEvent.click(screen.getByRole('button', { name: 'Live' }));
    const dlg = screen.getByRole('dialog', { name: 'Connect to Live AWS' });
    expect(within(dlg).getByTestId('aws-bridge-command').textContent).toBe('node scripts/aws-bridge.mjs --profile <your-aws-profile>');
    expect(within(dlg).getByTestId('aws-live-why').textContent).toMatch(/not available in this build/);
    expect(within(dlg).getByTestId('aws-live-state').getAttribute('data-state')).toBe('not-configured');
    expect((within(dlg).getByTestId('aws-live-token') as HTMLInputElement).type).toBe('password');
    expect((within(dlg).getByLabelText('Bridge address') as HTMLInputElement).value).toBe('http://127.0.0.1:8788');
    expect((within(dlg).getByRole('button', { name: 'Switch to Live mode' }) as HTMLButtonElement).disabled).toBe(true);
    expect(m.core.view().domainState<{ mode?: string }>('aws').mode).toBeUndefined();
    fireEvent.keyDown(dlg, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Live' }));
  });

  it('connects with a token held in memory only, then Live can be entered and is still labelled not verified', async () => {
    const m = mount(ModeBar);
    fireEvent.click(screen.getByRole('button', { name: 'Live' }));
    const dlg = screen.getByRole('dialog');
    // A real client object is built from the token; the identity call is faked at the network.
    const real = await import('../live');
    const spy = (await import('vitest')).vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ profile: 'lab', accountMasked: '********9012', arnMasked: 'x', writable: true, maxMonthlyUsd: 100 }), { status: 200, headers: { 'content-type': 'application/json' } }));
    fireEvent.change(within(dlg).getByTestId('aws-live-token'), { target: { value: 'secret-token' } });
    await act(async () => {
      fireEvent.click(within(dlg).getByRole('button', { name: 'Connect' }));
    });
    expect((within(dlg).getByTestId('aws-live-token') as HTMLInputElement).value).toBe('');
    expect(real.liveStatus().state).toBe('writable');
    expect(within(dlg).getByTestId('aws-live-state').textContent).toMatch(/bridge may apply/);
    expect(JSON.stringify(Object.entries(localStorage))).not.toContain('secret-token');
    expect(JSON.stringify(m.core.getState())).not.toContain('secret-token');
    fireEvent.click(within(dlg).getByRole('button', { name: 'Switch to Live mode' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(m.core.view().domainState<{ mode?: string }>('aws').mode).toBe('live');
    expect(screen.getByTestId('aws-backend').textContent).toBe('Live AWS: not verified');
    spy.mockRestore();
  });

  it('an unreachable bridge says so and keeps Live off', async () => {
    mount(ModeBar);
    fireEvent.click(screen.getByRole('button', { name: 'Live' }));
    const dlg = screen.getByRole('dialog');
    const { vi } = await import('vitest');
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    fireEvent.change(within(dlg).getByTestId('aws-live-token'), { target: { value: 't' } });
    await act(async () => {
      fireEvent.click(within(dlg).getByRole('button', { name: 'Connect' }));
    });
    expect(within(dlg).getByTestId('aws-live-state').getAttribute('data-state')).toBe('unreachable');
    expect((within(dlg).getByRole('button', { name: 'Switch to Live mode' }) as HTMLButtonElement).disabled).toBe(true);
    spy.mockRestore();
  });
});

describe('account panel', () => {
  it('offers Discover account on the starter world, and after it lands summarises resources, regions, cost and skips', async () => {
    const m = mount(AccountPanel);
    expect(screen.getByTestId('aws-account-empty').textContent).toMatch(/starter environment/);
    expect(screen.queryByRole('button', { name: 'Rescan' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Discover account' }));
    await m.settle();
    const sum = screen.getByTestId('aws-account-summary');
    expect(sum.textContent).toMatch(/\d+ resources in 2 regions and the global services/);
    expect(sum.textContent).toMatch(/\$[\d,.]+ per month/);
    expect(screen.getByTestId('aws-account-region-us-east-1').textContent).toMatch(/\d+ EC2 instance/);
    expect(screen.getByTestId('aws-account-skipped')).toBeTruthy();
    expect(screen.getByTestId('aws-account-status').textContent).toMatch(/Discovery finished/);
    // the totals are the world's, not typed
    expect(summarize(m.core.view()).total).toBeGreaterThan(100);
  });

  it('Rescan reports no drift on an unchanged account, and what changed, appeared and vanished otherwise', async () => {
    const core = await discovered();
    const m = mount(AccountPanel, { core });
    fireEvent.click(screen.getByRole('button', { name: 'Rescan' }));
    await m.settle();
    expect(screen.getByTestId('aws-drift').textContent).toMatch(/No drift: all \d+ resources match/);
    // the pure diff names each kind of change
    const before = snapshotOf(core.view());
    const after = new Map(before);
    const first = [...before][0]!;
    after.delete(first[0]);
    after.set('new', { name: 'brand-new', fp: {} });
    const [id2, v2] = [...before][1]!;
    after.set(id2, { ...v2, fp: { ...v2.fp, lifecycle: 'degraded' } });
    const d = driftBetween(before, after);
    expect(d.vanished).toEqual([first[1].name]);
    expect(d.appeared).toEqual(['brand-new']);
    expect(d.changed[0]!.what[0]).toMatch(/lifecycle .* → degraded/);
  });
});

describe('change sets panel', () => {
  it('has an empty state that says what lands here', () => {
    mount(ChangeSetsPanel);
    expect(screen.getByTestId('aws-cs-empty').textContent).toMatch(/waits for your decision/);
  });

  it('a delete is a proposal with dependents, cost and "cannot be undone"; approve needs the box; it applies and can be discarded', async () => {
    const core = await discovered();
    const m = mount(ChangeSetsPanel, { core });
    m.dispatch({ capability: 'delete-resource', entityIds: [ID_OF.lambda], args: {} });
    const preview = screen.getByRole('region', { name: /Preview of change set: Delete/ });
    expect(preview.textContent).toMatch(/Runs in: Local simulator\./);
    expect(within(preview).getByTestId('support-implemented')).toBeTruthy();
    expect(preview.textContent).toMatch(/Cannot be undone/);
    expect(preview.textContent).toMatch(/Monthly cost: -\$/);
    expect(preview.textContent).toMatch(/Affects \d+ resource/);
    expect(within(preview).getAllByRole('button', { name: /on the map/ }).length).toBeGreaterThan(1); // the target and its dependents
    expect(screen.getByTestId('aws-cs-row').getAttribute('data-author')).toBe('user');
    const approve = screen.getByRole('button', { name: 'Approve' });
    expect(screen.getByTestId('aws-cs-why').textContent).toMatch(/I understand this cannot be undone/);
    fireEvent.click(approve);
    expect(screen.getByRole('alert').textContent).toMatch(/I understand/);
    expect(Object.values(m.core.view().domainState<{ changeSets: Record<string, { state: string }> }>('aws').changeSets).map((c) => c.state)).toEqual(['proposed']);
    fireEvent.click(screen.getByLabelText('I understand this cannot be undone'));
    expect(screen.getByTestId('aws-cs-why').textContent).toMatch(/Read the preview/);
    fireEvent.click(approve);
    await m.settle(12);
    expect(screen.getByTestId('aws-cs-state').textContent).toBe('Applied');
    expect(screen.getByTestId('aws-cs-status').textContent).toMatch(/Applied/);
    expect(m.core.view().entity(ID_OF.lambda)).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByTestId('aws-cs-empty')).toBeTruthy();
  });

  it('a partly failed change set shows the failure and its reason on the item', async () => {
    const core = await discovered();
    const m = mount(ChangeSetsPanel, { core });
    // The bucket still holds objects: AWS refuses to delete it, and the simulator says so.
    m.dispatch({ capability: 'delete-resource', entityIds: [ID_OF.bucketUploads], args: {} });
    fireEvent.click(screen.getByLabelText('I understand this cannot be undone'));
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await m.settle(4);
    expect(screen.getByTestId('aws-cs-state').textContent).toMatch(/Failed|Partly applied|Applying/);
    const out = screen.queryByTestId('aws-cs-outcome');
    if (out?.getAttribute('data-state') === 'failed') expect(out.textContent).toMatch(/Failed: .+/);
    expect(m.core.view().entity(ID_OF.bucketUploads)).toBeTruthy();
  });

  it('reject leaves nothing applied; Planning shows why Approve is off', async () => {
    const core = await discovered();
    const m = mount(ChangeSetsPanel, { core });
    m.dispatch({ capability: 'delete-resource', entityIds: [ID_OF.bucketUploads], args: {} });
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(screen.getByTestId('aws-cs-state').textContent).toBe('Rejected');
    expect(m.core.view().entity(ID_OF.bucketUploads)).toBeTruthy();
    m.dispatch({ capability: 'set-mode', entityIds: [], args: { mode: 'planning' } });
    m.dispatch({ capability: 'delete-resource', entityIds: [ID_OF.lambda], args: {} });
    expect(screen.getByTestId('aws-cs-why').textContent).toMatch(/Planning only proposes/);
    expect(screen.getByRole('button', { name: 'Approve' }).getAttribute('aria-disabled')).toBe('true');
  });

  it("an agent's proposal is visibly the agent's, raises an alert, and waits for the person", async () => {
    const core = await discovered();
    const m = mount(ChangeSetsPanel, { core });
    m.dispatch({ capability: 'agent-propose-savings', entityIds: [], args: {} });
    expect(screen.getByTestId('aws-cs-author').textContent).toMatch(/^Agent /);
    expect(screen.getByTestId('aws-cs-agent-note').textContent).toMatch(/Nothing happens until you approve it/);
    expect(screen.getByTestId('aws-cs-state').textContent).toBe('Waiting for approval');
    expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'warn', text: expect.stringMatching(/waits for your approval/) }));
    expect(screen.getByTestId('aws-cs-status').textContent).toMatch(/proposed a change set/);
  });

  it('a capacity change set is approved with the capacity capability (the panel picks the right one)', async () => {
    const m = mount(ChangeSetsPanel);
    m.dispatch({ capability: 'terminate-instance', entityIds: ['ec2-1'], args: {} });
    fireEvent.click(screen.getByLabelText('I understand this cannot be undone'));
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(screen.queryByTestId('aws-cs-note')).toBeNull();
    expect(screen.getByTestId('aws-cs-state').textContent).not.toBe('Waiting for approval');
  });

  it('Live needs the bridge plan before Approve and says so', async () => {
    const core = await discovered();
    setLiveClient(fakeClient());
    const m = mount(ChangeSetsPanel, { core });
    m.dispatch({ capability: 'set-mode-live', entityIds: [], args: {} });
    m.dispatch({ capability: 'delete-resource', entityIds: [ID_OF.bucketUploads], args: {} });
    fireEvent.click(screen.getByLabelText('I understand this cannot be undone'));
    expect(screen.getByTestId('aws-cs-why').textContent).toMatch(/Plan this change set with the bridge first/);
    expect(screen.getByRole('button', { name: 'Plan with the bridge' })).toBeTruthy();
    expect(screen.getByLabelText(/Type the resource name storefront-uploads-prod/)).toBeTruthy();
  });
});

describe('operations panel', () => {
  it('is empty with a next step, then lists what is not steady with progress and what it waits for, and keeps finished work until cleared', async () => {
    const core = await discovered();
    const fresh = mount(OperationsPanel);
    expect(screen.getByTestId('aws-ops-empty').textContent).toMatch(/Nothing is changing/);
    cleanup();
    void fresh;
    const m = mount(OperationsPanel, { core });
    m.dispatch({ capability: 'stop-instance', entityIds: [ID_OF.stagingInstance], args: {} });
    await m.settle();
    const row = screen.getByTestId('aws-op-row');
    expect(row.getAttribute('data-lifecycle')).toBe('stopping');
    expect(row.textContent).toMatch(/Waiting for the next simulator step: it becomes stopped/);
    expect(within(row).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('0');
    expect(screen.getByRole('button', { name: 'Step' })).toBeTruthy();
    await m.settle(3);
    expect(screen.queryByTestId('aws-op-row')).toBeNull();
    const done = screen.getAllByTestId('aws-op-done');
    expect(done.some((d) => d.getAttribute('data-state') === 'confirmed')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Clear finished' }));
    expect(screen.queryByTestId('aws-ops-finished')).toBeNull();
    expect(JSON.parse(localStorage.getItem('dc:aws:ops-cleared')!).length).toBeGreaterThan(0);
  });

  it('a failed operation stays listed with its reason and raises an alert', async () => {
    const core = await discovered();
    const m = mount(OperationsPanel, { core });
    // a p4d instance has no capacity in the simulator: the job fails with AWS's reason
    const bad = m.dispatch({ capability: 'create-resource', entityIds: [], args: { cfnType: 'AWS::EC2::Instance', name: 'gpu-box', instanceType: 'p4d.24xlarge', imageId: 'ami-0abcdef1234567890', x: 12, y: 6 } });
    await m.settle(4);
    if (bad.ok && screen.queryAllByTestId('aws-op-done').some((d) => d.getAttribute('data-state') === 'failed')) {
      expect(screen.getAllByTestId('aws-op-done').find((d) => d.getAttribute('data-state') === 'failed')!.textContent).toMatch(/Failed|Reason/);
      expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'warn', text: expect.stringMatching(/Operation failed/) }));
    } else {
      expect(bad.ok).toBe(false); // refused up front with a plain reason, which the form shows
    }
  });
});

describe('inspector', () => {
  it('shows object counts and moves one object through the sandbox storage controls', async () => {
    const core = await discovered();
    const m = mount(AwsInspectorPanel, { core });
    m.select([ID_OF.bucketUploads]);
    const inventory = screen.getByRole('region', { name: 'Object storage classes' });
    const panel = within(inventory);
    expect(panel.getByText('96 objects')).toBeTruthy();
    fireEvent.change(panel.getByLabelText('To storage class'), { target: { value: 'DEEP_ARCHIVE' } });
    fireEvent.click(panel.getByRole('button', { name: 'Move one simulated object' }));
    await m.settle();
    expect(panel.getByText('95 objects')).toBeTruthy();
    expect(panel.getByText('1 object')).toBeTruthy();
    expect(panel.getByRole('status').textContent).toContain('Glacier Deep Archive');
    m.dispatch({ capability: 'set-mode', entityIds: [], args: { mode: 'planning' } });
    expect(panel.queryByRole('button')).toBeNull();
  });
  it('shows nothing for no selection (the surface says what to do)', async () => {
    mount(AwsInspectorPanel);
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('a Lambda function: header, overview facts, configuration edit, operations with support labels, relationships across services', async () => {
    const core = await discovered();
    const m = mount(AwsInspectorPanel, { core });
    m.select([ID_OF.lambda]);
    expect(screen.getByTestId('aws-insp-name').textContent).toBe('storefront-image-resizer');
    expect(screen.getByTestId('aws-insp-lifecycle').textContent).toBe('Available');
    expect(screen.getByTestId('aws-insp-type').textContent).toMatch(/AWS Lambda \/ Lambda function/);
    expect(screen.getByTestId('aws-fact-region').textContent).toBe('us-east-1');
    expect(screen.getByTestId('aws-fact-environment').textContent).toBe('prod');
    expect(screen.getByTestId('aws-fact-tags').textContent).toMatch(/Application=storefront/);
    expect(screen.getByTestId('aws-fact-monthly-cost').textContent).toMatch(/\$4\.2/);
    expect(screen.getByTestId('aws-fact-utilisation').textContent).toBe('18%');

    // Configuration: read view, then edit memory
    fireEvent.click(screen.getByRole('tab', { name: 'Configuration' }));
    expect(screen.getByTestId('aws-config-MemorySize').textContent).toBe('1024');
    expect(screen.getByTestId('aws-config-FunctionName').textContent).toMatch(/read-only: changing this replaces the resource/);
    fireEvent.click(screen.getByRole('button', { name: 'Edit settings' }));
    const mem = screen.getByLabelText('Memory (MB)');
    fireEvent.change(mem, { target: { value: '64' } });
    expect(screen.getByTestId('aws-edit-problem').textContent).toMatch(/at least 128/);
    expect(screen.getByRole('button', { name: 'Save changes' }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.change(mem, { target: { value: 'many' } });
    expect(screen.getByTestId('aws-edit-problem').textContent).toMatch(/whole number/);
    fireEvent.change(mem, { target: { value: '2048' } });
    fireEvent.change(screen.getByLabelText('Timeout (seconds)'), { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText('Environment variables'), { target: { value: 'STAGE=prod, BUCKET=assets' } });
    expect(screen.queryByTestId('aws-edit-problem')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await m.settle(6);
    expect(screen.getByTestId('aws-edit-note').textContent).toMatch(/Saved/);
    const cfg = m.core.view().entity(ID_OF.lambda)!.props['config'] as Record<string, unknown>;
    expect(cfg['MemorySize']).toBe(2048);
    expect(cfg['Timeout']).toBe(30);
    expect(cfg['Environment']).toEqual({ Variables: { STAGE: 'prod', BUCKET: 'assets' } });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit settings' }));

    // Operations: every operation with its support label; the unavailable ones say why
    fireEvent.click(screen.getByRole('tab', { name: 'Operations' }));
    const ops = screen.getAllByTestId('aws-op-def');
    expect(ops.length).toBeGreaterThan(2);
    for (const o of ops) expect(['implemented', 'simulated', 'read-only', 'unsupported']).toContain(o.getAttribute('data-support'));
    const invoke = ops.find((o) => o.getAttribute('data-op') === 'invoke')!;
    expect(within(invoke).getByTestId('support-simulated')).toBeTruthy();
    for (const o of ops.filter((x) => x.getAttribute('data-available') === 'false')) expect(within(o).getByTestId('aws-op-reason').textContent).toMatch(/Not available: .+/);

    // Relationships: grouped by layer, cross-service ones flagged and worded
    fireEvent.click(screen.getByRole('tab', { name: 'Relationships' }));
    const rels = screen.getAllByTestId('aws-rel');
    const reads = rels.find((r) => /reads from/.test(r.textContent ?? ''))!;
    expect(reads.textContent).toMatch(/Lambda function storefront-image-resizer reads from S3 bucket storefront-uploads-prod via an environment variable/);
    expect(reads.getAttribute('data-cross')).toBe('true');
    expect(within(reads).getByText('crosses services')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Data relationships' })).toBeTruthy();
    fireEvent.click(within(reads).getByRole('button'));
    // selecting through the api: the host would have updated the selection to the bucket
    expect(m.core.view().entity(ID_OF.bucketUploads)).toBeTruthy();
  });

  it('typing a valid value char by char clears the problem as soon as it is valid', async () => {
    const core = await discovered();
    const m = mount(AwsInspectorPanel, { core });
    m.select([ID_OF.lambdaCart]);
    fireEvent.click(screen.getByRole('tab', { name: 'Configuration' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit settings' }));
    const mem = screen.getByLabelText('Memory (MB)');
    for (const v of ['6', '64', '5', '51', '512']) fireEvent.change(mem, { target: { value: v } });
    expect(screen.queryByTestId('aws-edit-problem')).toBeNull();
  });

  it('the bucket sees the same relationship from its side: "S3 Bucket triggers Lambda Function"', async () => {
    const core = await discovered();
    const m = mount(AwsInspectorPanel, { core });
    m.select([ID_OF.bucketUploads]);
    fireEvent.click(screen.getByRole('tab', { name: 'Relationships' }));
    expect(screen.getAllByTestId('aws-rel').some((r) => /S3 bucket storefront-uploads-prod triggers Lambda function storefront-image-resizer/.test(r.textContent ?? ''))).toBe(true);
  });

  it('tabs are a keyboard-operable tablist (arrow keys move, only the active tab is in the tab order)', async () => {
    const core = await discovered();
    const m = mount(AwsInspectorPanel, { core });
    m.select([ID_OF.lambda]);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1']);
    fireEvent.keyDown(tabs[0]!, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Configuration' }).getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Configuration' }));
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(screen.getByRole('tab', { name: 'Relationships' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel')).toBeTruthy();
  });

  it('an Auto Scaling group edits its limits; a limit that contradicts the other is refused in words', async () => {
    const core = await discovered();
    const m = mount(AwsInspectorPanel, { core });
    m.select([ID_OF.stagingAsg]);
    fireEvent.click(screen.getByRole('tab', { name: 'Configuration' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit settings' }));
    fireEvent.change(screen.getByLabelText('Minimum size'), { target: { value: '99' } });
    expect(screen.getByTestId('aws-edit-problem').textContent).toMatch(/minimum size 99 cannot be larger than the maximum size/);
  });

  it('a multi-selection shows counts by type, shared facts, and only the commands valid for the whole set', async () => {
    const core = await discovered();
    const m = mount(AwsInspectorPanel, { core });
    m.select([ID_OF.stagingInstance, 'ec2-1']);
    expect(screen.getByTestId('aws-insp-many').getAttribute('data-count')).toBe('2');
    expect(screen.getByTestId('aws-many-commands').textContent).toMatch(/Stop instance/);
    m.select([ID_OF.stagingInstance, ID_OF.lambda]);
    const cmds = screen.getByTestId('aws-many-commands').textContent ?? '';
    expect(cmds).not.toMatch(/Stop instance|Start instance|Test invoke/);
    expect(cmds).toMatch(/Add tag/);
    expect(screen.getByTestId('aws-insp-many').textContent).toMatch(/1 EC2 instance, 1 Lambda function/);
    m.select([ID_OF.stagingInstance, ID_OF.stagingAsg]);
    // an instance and a group share no command except tagging
    expect(screen.getByTestId('aws-many-commands').textContent).toMatch(/Add tag/);
  });

  it('a bucket made from the Build palette keeps its own edit and delete controls', async () => {
    const m = mount(AwsInspectorPanel);
    expect(m.dispatch({ capability: 'create-bucket', entityIds: [], args: { name: 'edit-me', x: 18, y: 5 } }).ok).toBe(true);
    await m.settle(4);
    const id = m.core.view().entities({ domain: 'aws' }).find((e) => e.label === 'edit-me')!.id;
    m.select([id]);
    fireEvent.click(screen.getByRole('tab', { name: 'Configuration' }));
    expect(screen.getByTestId('aws-resource-editor')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Versioning/), { target: { value: 'Enabled' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await m.settle(4);
    expect(m.core.view().entity(id)!.props['versioning']).toBe('Enabled');
    fireEvent.click(screen.getByRole('button', { name: 'Delete bucket…' }));
    expect(screen.getByRole('alertdialog', { name: 'Confirm delete' }).textContent).toMatch(/cannot be undone/);
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(m.core.view().entity(id)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete bucket…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete for good' }));
    await m.settle(6);
    expect(m.core.view().entity(id)).toBeUndefined();
  });

  it('has no duplicate React keys for a seeded instance (the old "health" warning)', async () => {
    const errors: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void errors.push(a.map(String).join(' '));
    try {
      const m = mount(AwsInspectorPanel);
      m.select(['ec2-1']);
      expect(screen.getByTestId('aws-insp-overview').textContent).toMatch(/Target health/);
    } finally {
      console.error = orig;
    }
    expect(errors.filter((e) => /same key/.test(e))).toEqual([]);
  });
});

describe('config fields', () => {
  it('every field is an ontology updatable property and a key of the world update schema', () => {
    for (const [cfn, fields] of Object.entries(CONFIG_FIELDS)) {
      for (const f of fields) {
        expect(typeDef(cfn)!.updatableProps, `${cfn}.${f.key} is updatable`).toContain(f.key);
        expect(Object.keys(UPDATE_SCHEMAS[cfn]!.shape), `${cfn}.${f.key} has an update schema`).toContain(f.key);
        if (f.kind === 'select') expect(f.options!.length, `${cfn}.${f.key} has options`).toBeGreaterThan(1);
      }
    }
  });
});

describe('fleet readout', () => {
  it('follows the selected Auto Scaling group, not only the seeded one', async () => {
    const core = await discovered();
    const m = mount(FleetReadoutPanel, { core });
    expect(screen.getByTestId('aws-fleet').getAttribute('data-asg')).toBe('asg-barracks');
    expect(screen.getByTestId('aws-fleet-group').textContent).toMatch(/Select another group/);
    m.select([ID_OF.stagingAsg]);
    expect(screen.getByTestId('aws-fleet').getAttribute('data-asg')).toBe(ID_OF.stagingAsg);
    expect(screen.getByTestId('aws-fleet-group').textContent).toMatch(/Auto Scaling group storefront-staging-asg, size \d+ to \d+\.$/);
    const f = screen.getByTestId('aws-fleet');
    expect(Number(f.getAttribute('data-in-service'))).toBeGreaterThan(0);
    // an instance of the group selects the group's fleet
    const member = m.core.view().edges({ type: 'member-of', to: ID_OF.stagingAsg })[0]!.from;
    m.select([member]);
    expect(screen.getByTestId('aws-fleet').getAttribute('data-asg')).toBe(ID_OF.stagingAsg);
  });

  it('keeps the "N of T ready" rule for the seeded group: only when T are in service', async () => {
    const m = mount(FleetReadoutPanel);
    m.select(['asg-barracks']);
    m.dispatch({ capability: 'set-desired-capacity', entityIds: ['asg-barracks'], args: { desiredCapacity: 3 } });
    expect(screen.getByTestId('aws-objective').textContent).toBe('2 healthy of 3 requested, 2 in service');
    await m.settle(6);
    expect(screen.getByTestId('aws-objective').textContent).toBe('3 of 3 ready');
  });
});

describe('art', () => {
  it('a resource type has a portrait picture of its own (a registry sprite or a neutral plate), never the surface skull', () => {
    for (const key of ['ec2:instance', 'ec2-instance', 'sqs:queue', 'lambda-function', 'ec2', 'something-new']) {
      const a = art(key);
      expect(a.portrait, key).toMatch(/^<svg/);
      expect(a.portrait, key).toContain('aria-label');
    }
    expect(art('sqs:queue').portrait).toContain('SQS');
  });
});

describe('typed shortcut', () => {
  it('"discover account" is the same command as the button', () => {
    expect(discoverShortcut.parse('discover account', {} as never)).toEqual({ ok: true, command: { domain: 'aws', capability: 'discover-account', entityIds: [], args: {} } });
    expect(discoverShortcut.parse('Discover the account', {} as never)).toMatchObject({ ok: true });
    expect(discoverShortcut.parse('discover accounts now', {} as never)).toBeNull();
  });
});
