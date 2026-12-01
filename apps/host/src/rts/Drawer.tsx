import { useEffect, useRef, type ReactNode } from 'react';

/**
 * A side drawer for the host's own tools. It overlays the page (appearing never shifts the surface), holds focus while open, closes on Esc and
 * gives focus back to what opened it. On a narrow window it is the full width.
 */
export function Drawer({ title, onClose, children, testId }: { title: string; onClose: () => void; children: ReactNode; testId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => opener?.focus?.();
  }, []);
  return (
    <div
      ref={ref}
      className="host-drawer"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid={testId}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
          return;
        }
        if (e.key !== 'Tab') return;
        // keep Tab inside the drawer
        const f = [...(ref.current?.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])') ?? [])].filter((x) => !x.hasAttribute('disabled') && x.offsetParent !== null);
        if (!f.length) return;
        const first = f[0]!;
        const last = f[f.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }}
    >
      <header>
        <h2>{title}</h2>
        <button ref={closeRef} type="button" data-testid={`${testId}-close`} onClick={onClose}>
          Close
        </button>
      </header>
      <div className="host-drawer-body">{children}</div>
    </div>
  );
}
