/**
 * Right-edge drawer shell (Today board + workflow run inspector pattern).
 * Backdrop fade + panel slide from the right; Escape closes.
 */
import { useEffect, type ReactNode } from 'react';

export interface WorkflowRightDrawerProps {
  open: boolean;
  onClose: () => void;
  ariaLabel: string;
  /** Applied to the panel aside (e.g. max-w-lg). */
  panelClassName?: string;
  children: ReactNode;
  /** Sticky footer below the scroll region. */
  footer?: ReactNode;
}

export function WorkflowRightDrawer({
  open,
  onClose,
  ariaLabel,
  panelClassName = 'max-w-md',
  children,
  footer,
}: WorkflowRightDrawerProps) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
    >
      <button
        type="button"
        className="absolute inset-0 bg-black/35 motion-reduce:animate-none animate-fade-in"
        aria-label="Close panel"
        onClick={onClose}
      />
      <aside
        className={`relative z-10 flex h-full w-full ${panelClassName} flex-col border-l border-border-muted bg-background shadow-elevated motion-reduce:animate-none animate-slide-in-right`}
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
        {footer ? <div className="shrink-0">{footer}</div> : null}
      </aside>
    </div>
  );
}
