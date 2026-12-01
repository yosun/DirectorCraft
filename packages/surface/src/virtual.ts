import { useCallback, useState, type RefObject, type UIEvent } from 'react';

/**
 * A window onto a long list with fixed row height (G-RTS-67). `start..end` is what to render; `padTop` and `padBottom` stand in for
 * the rest, so scrolling, the scrollbar and "scroll to the bottom" behave as if every row were there.
 * shortcut: fixed row height; a row that grows (an opened details row) must not be virtualised.
 */
export interface VirtualWindow {
  readonly start: number;
  readonly end: number;
  readonly padTop: number;
  readonly padBottom: number;
  readonly onScroll: (e: UIEvent<HTMLElement>) => void;
  /** Scroll so row `index` is inside the window, and update the window now (a scroll event is not guaranteed to follow). */
  reveal(index: number): void;
}

/** Height assumed before the box has been measured (jsdom, or the first frame). */
export const FALLBACK_HEIGHT = 400;

export function useVirtualWindow(count: number, rowHeight: number, box: RefObject<HTMLElement | null>, enabled: boolean, overscan = 6): VirtualWindow {
  const [view, setView] = useState({ top: 0, h: FALLBACK_HEIGHT });
  const onScroll = useCallback((e: UIEvent<HTMLElement>) => {
    const el = e.currentTarget;
    setView((v) => (v.top === el.scrollTop && v.h === (el.clientHeight || FALLBACK_HEIGHT) ? v : { top: el.scrollTop, h: el.clientHeight || FALLBACK_HEIGHT }));
  }, []);
  const reveal = useCallback(
    (index: number) => {
      const el = box.current;
      if (!el) return;
      const h = el.clientHeight || FALLBACK_HEIGHT;
      const top = index * rowHeight < el.scrollTop ? index * rowHeight : (index + 1) * rowHeight > el.scrollTop + h ? (index + 1) * rowHeight - h : el.scrollTop;
      el.scrollTop = top;
      setView({ top, h });
    },
    [box, rowHeight],
  );
  if (!enabled) return { start: 0, end: count, padTop: 0, padBottom: 0, onScroll, reveal };
  const start = Math.max(0, Math.min(count, Math.floor(view.top / rowHeight) - overscan));
  const end = Math.max(start, Math.min(count, Math.ceil((view.top + view.h) / rowHeight) + overscan));
  return { start, end, padTop: start * rowHeight, padBottom: (count - end) * rowHeight, onScroll, reveal };
}
