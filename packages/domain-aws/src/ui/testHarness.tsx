/**
 * Test helper (not shipped): mounts one AWSCraft panel on a real core with a SurfaceApi that dispatches into it and re-renders on every
 * journal change. Selection is view state held here. `notify` is a spy.
 */
import { act, render } from '@testing-library/react';
import { useState, useSyncExternalStore, type ComponentType } from 'react';
import type { Core } from '@directorcraft/core';
import type { SurfaceApi, SurfaceCommand, SurfacePanelProps } from '@directorcraft/surface';
import { vi } from 'vitest';
import '../index';
import { mkAws, tick } from '../testkit';

export interface Mounted {
  readonly core: Core;
  readonly notify: ReturnType<typeof vi.fn>;
  readonly select: (ids: string[]) => void;
  readonly dispatch: (cmd: SurfaceCommand) => ReturnType<Core['dispatch']>;
  /** Wait for adapter answers, then step the simulator `steps` times. */
  readonly settle: (steps?: number) => Promise<void>;
}

let n = 0;
export function mount(Panel: ComponentType<SurfacePanelProps>, opts: { core?: Core } = {}): Mounted {
  const core = opts.core ?? mkAws().core;
  const notify = vi.fn((a: { text: string }) => ({ id: ++n, ...a }));
  let setSel: (ids: string[]) => void = () => undefined;
  const dispatch = (cmd: SurfaceCommand) => core.dispatch({ commandId: core.newCommandId('ui'), domain: 'aws', origin: 'command-card', ...cmd });
  function Host() {
    const version = useSyncExternalStore(core.subscribe, () => core.getState());
    const [selection, setSelection] = useState<string[]>([]);
    setSel = setSelection;
    const api = {
      domain: 'aws',
      get view() {
        void version;
        return core.view();
      },
      selection,
      select: (ids: readonly string[]) => setSelection([...ids]),
      dispatch: (cmd: SurfaceCommand) => dispatch(cmd),
      notify,
    } as unknown as SurfaceApi;
    return <Panel api={api} />;
  }
  render(<Host />);
  return {
    core,
    notify,
    select: (ids) => act(() => setSel(ids)),
    dispatch: (cmd) => {
      let r!: ReturnType<Core['dispatch']>;
      act(() => {
        r = dispatch(cmd);
      });
      return r;
    },
    settle: async (steps = 0) => {
      await act(async () => {
        await core.settled();
        for (let i = 0; i < steps; i++) {
          tick(core);
          await core.settled();
        }
      });
    },
  };
}

export const ID_OF = {
  lambda: 'AWS::Lambda::Function|123456789012|us-east-1|storefront-image-resizer',
  lambdaCart: 'AWS::Lambda::Function|123456789012|us-east-1|storefront-cart-sync',
  bucketUploads: 'AWS::S3::Bucket|123456789012|us-east-1|storefront-uploads-prod',
  stagingInstance: 'AWS::EC2::Instance|123456789012|us-east-1|i-069a2ab5aaa3e28e3',
  stagingAsg: 'AWS::AutoScaling::AutoScalingGroup|123456789012|us-east-1|storefront-staging-asg',
} as const;

/** A core that has discovered the sandbox account. */
export async function discovered(): Promise<Core> {
  const { core } = mkAws();
  core.dispatch({ commandId: 'discover-1', domain: 'aws', capability: 'discover-account', entityIds: [], args: {}, origin: 'command-card' });
  await core.settled();
  return core;
}
