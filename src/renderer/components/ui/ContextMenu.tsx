import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MenuEntry } from './Menu';
import { MenuList } from './MenuList';

const VIEWPORT_MARGIN = 8;
const FALLBACK_MENU_WIDTH = 208;
const FALLBACK_MENU_HEIGHT = 240;

type ContextMenuProps = {
  open: boolean;
  x: number;
  y: number;
  items: MenuEntry[];
  onClose: () => void;
};

function clampPosition(x: number, y: number, menuWidth: number, menuHeight: number) {
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  let left = x;
  let top = y;
  if (left + menuWidth > viewportWidth - VIEWPORT_MARGIN) {
    left = viewportWidth - VIEWPORT_MARGIN - menuWidth;
  }
  if (top + menuHeight > viewportHeight - VIEWPORT_MARGIN) {
    top = viewportHeight - VIEWPORT_MARGIN - menuHeight;
  }
  return {
    left: Math.max(VIEWPORT_MARGIN, left),
    top: Math.max(VIEWPORT_MARGIN, top),
  };
}

export function ContextMenu({ open, x, y, items, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    const menu = menuRef.current;
    const menuWidth = menu?.offsetWidth || FALLBACK_MENU_WIDTH;
    const menuHeight = menu?.offsetHeight || FALLBACK_MENU_HEIGHT;
    setCoords(clampPosition(x, y, menuWidth, menuHeight));
  }, [open, x, y, items]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const onScroll = () => onClose();
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      style={{
        top: coords?.top ?? y,
        left: coords?.left ?? x,
        visibility: coords ? 'visible' : 'hidden',
      }}
      className="fixed z-[90] min-w-[13rem] rounded-xl border border-border-subtle bg-surface-raised p-1 shadow-elevated animate-fade-in"
      onContextMenu={(e) => e.preventDefault()}
    >
      <MenuList items={items} onClose={onClose} />
    </div>,
    document.body
  );
}
