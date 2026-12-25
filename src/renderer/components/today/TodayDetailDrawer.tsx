import { createPortal } from 'react-dom';
import { useEffect, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Matter detail panel — portaled to document.body so opening it does not repaint
 * `.today-board-scroll` (macOS Electron compositor ghosting on row title click).
 */
export function TodayDetailDrawer({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Block wheel / click on the Today scroller without toggling overflow (avoids scrollport repaint).
  useEffect(() => {
    if (!open) return undefined;
    const scroller = document.querySelector('.today-board-scroll');
    if (!(scroller instanceof HTMLElement)) return undefined;
    scroller.setAttribute('data-drawer-open', 'true');
    return () => scroller.removeAttribute('data-drawer-open');
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-[60] flex justify-end" role="dialog" aria-modal="true">
      <button
        type="button"
        className="today-detail-scrim absolute inset-0 bg-black/30 motion-reduce:animate-none animate-fade-in"
        aria-label={t('common.close')}
        onClick={onClose}
      />
      <div className="today-detail-drawer relative h-full w-full max-w-[460px] overflow-y-auto border-l border-border-subtle bg-background-secondary p-4 shadow-elevated motion-reduce:animate-none animate-slide-in-right">
        {children}
      </div>
    </div>,
    document.body
  );
}
