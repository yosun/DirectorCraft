import type { ShortcutContext, ShortcutResult } from '@directorcraft/surface';
import { filmState, STAGE_POINT } from './film';
import { MARK_IDS, SHOT_DURATION, type MarkId } from './shot';

/**
 * "Command shortcuts" (typed phrases, not AI). They resolve to the same Move command the right-click issues, so the captured
 * payloads are equal (T-104):
 *   move group 1 to mark B        move all to mark A        move Ada to mark C
 *   move group 1 to 3.5, -2       move Bo to (4, 1)         (free points are clamped to the floor and quantised to 0.05)
 */
export const MOVE_EXAMPLES = ['move group 1 to mark B', 'move group 1 to 3.5, -2', 'move Ada to mark C', 'move all to mark A'];

const NUM = '(-?\\d+(?:\\.\\d+)?)';
const MARK_RE = /^move\s+(.+?)\s+to\s+mark\s+([a-z])$/i;
const POINT_RE = new RegExp(`^move\\s+(.+?)\\s+to\\s+\\(?\\s*${NUM}\\s*[,\\s]\\s*${NUM}\\s*\\)?$`, 'i');

type Who = { ok: true; ids: string[] } | { ok: false; error: string };

function who(text: string, ctx: ShortcutContext): Who {
  const t = text.trim().toLowerCase();
  const g = /^group\s+(\d)$/.exec(t);
  if (g) {
    const ids = ctx.group(Number(g[1]));
    return ids.length ? { ok: true, ids: [...ids] } : { ok: false, error: `Group ${g[1]} is empty. Select performers and press Ctrl+${g[1]} first.` };
  }
  const s = filmState(ctx.view);
  if (t === 'all' || t === 'everyone' || t === 'everybody') return s.performerIds.length ? { ok: true, ids: [...s.performerIds] } : { ok: false, error: 'There are no performers on the stage.' };
  const named = s.performerIds.filter((id) => {
    const label = (ctx.view.entity(id)?.label ?? id).toLowerCase();
    return id.toLowerCase() === t || label === t || label.split(/[\s(]+/)[0] === t;
  });
  if (named.length === 1) return { ok: true, ids: named };
  if (named.length > 1) return { ok: false, error: `More than one performer is called "${text.trim()}". Use a group instead.` };
  return { ok: false, error: `No performer called "${text.trim()}". Use a name from the stage, "all" or "group 1".` };
}

export function parseMove(text: string, ctx: ShortcutContext): ShortcutResult | null {
  const mark = MARK_RE.exec(text.trim());
  const point = mark ? null : POINT_RE.exec(text.trim());
  if (!mark && !point) return null;
  const w = who((mark ?? point)![1] as string, ctx);
  if (!w.ok) return w;
  let target: { type: string; [k: string]: unknown };
  if (mark) {
    const m = (mark[2] as string).toUpperCase();
    if (!(MARK_IDS as readonly string[]).includes(m)) return { ok: false, error: `Unknown mark ${m}. Marks are ${MARK_IDS.join(', ')}.` };
    target = { type: STAGE_POINT, mark: m as MarkId };
  } else {
    target = { type: STAGE_POINT, x: Number(point![2]), y: Number(point![3]) };
  }
  // A move longer than the shot is refused, so a short shot gets a move that fits it.
  const duration = Math.min(SHOT_DURATION, filmState(ctx.view).duration);
  return { ok: true, command: { capability: 'move', entityIds: w.ids, target, args: { duration } } };
}
