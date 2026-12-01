import type { CapabilityRegistration } from '@directorcraft/core';

/**
 * Shift-queue convention (G-RTS-57): an order that can be queued declares an optional `queue` boolean in its args schema.
 * Holding Shift when the order is given (a click on the card, its key, or the target click) sets `queue: true`.
 * A capability without such a field ignores Shift, so existing domains are unchanged.
 */
export function acceptsQueue(cap: CapabilityRegistration): boolean {
  const r = cap.argsSchema.safeParse({ queue: true });
  return r.success && (r.data as { queue?: unknown } | null)?.queue === true;
}

/** `args` with `queue: true` added when Shift is held and the capability takes it. */
export function withQueue(cap: CapabilityRegistration, args: unknown, shift: boolean): unknown {
  if (!shift || !acceptsQueue(cap)) return args;
  return { ...((args && typeof args === 'object' ? args : {}) as Record<string, unknown>), queue: true };
}

/** Two presses of one control-group key this close together centre the camera on the group. */
export const DOUBLE_TAP_MS = 400;
