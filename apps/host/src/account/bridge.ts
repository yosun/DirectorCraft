/**
 * The hand-off between the page and the account code, with no Clerk import: the page asks for accounts (`wantAccount`), the lazily loaded
 * `AccountRoot` mounts Clerk and answers with `provideAccount`. Nothing is requested until somebody asks.
 */
import type { HostedArtService } from '@directorcraft/addon-art';

/**
 * What the Art Studio needs from the account code. Said here, not imported, so the page builds without the account add-on: the add-on's
 * controller fits this shape (`AccountRoot` passes it in, and the typecheck there enforces the fit).
 */
export interface AccountRuntime {
  readonly controller: {
    readonly client: HostedArtService;
    getState(): { readonly auth: 'loading' | 'signedOut' | 'signedIn' | 'failed'; readonly pricingStatus: 'idle' | 'loading' | 'ready' | 'error'; readonly pricingError: string | undefined;
      readonly balanceMicroUsd: number | undefined;
      readonly pricing: { readonly markup: number } | undefined;
    };
    subscribe(fn: () => void): () => void;
    noteBalance(micro: number): void;
    open(): Promise<void>;
    refreshBalance(): Promise<void>;
  };
}

let runtime: AccountRuntime | undefined;
let wanted = false;
const waiters: ((r: AccountRuntime) => void)[] = [];
const wantListeners = new Set<() => void>();

/** Ask for the account code. The first call makes the page load it; later calls reuse it. */
export function wantAccount(): Promise<AccountRuntime> {
  if (runtime) return Promise.resolve(runtime);
  if (!wanted) {
    wanted = true;
    wantListeners.forEach((f) => f());
  }
  return new Promise((resolve) => waiters.push(resolve));
}
export const accountWanted = (): boolean => wanted;
export function onAccountWanted(fn: () => void): () => void {
  wantListeners.add(fn);
  return () => void wantListeners.delete(fn);
}
export function provideAccount(r: AccountRuntime): void {
  runtime = r;
  for (const w of waiters.splice(0)) w(r);
}
/** Test seam: forget everything. */
export function resetAccountBridgeForTest(): void {
  runtime = undefined;
  wanted = false;
  waiters.length = 0;
  wantListeners.clear();
}
