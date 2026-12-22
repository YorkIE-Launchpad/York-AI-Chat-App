import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MenuList } from './MenuList';

export interface MenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export type MenuEntry = MenuItem | 'separator';

interface MenuProps {
  trigger: (props: { open: boolean; toggle: () => void }) => ReactNode;
  items: MenuEntry[];
  align?: 'left' | 'right';
  side?: 'bottom' | 'top';
  className?: string;
  menuClassName?: string;
  onOpenChange?: (open: boolean) => void;
}

const VIEWPORT_MARGIN = 8;
const MENU_GAP = 6;
const FALLBACK_MENU_WIDTH = 208;

interface MenuCoords {
  top: number;
  left: number;
}

function placeMenu(
  anchor: HTMLElement,
  menu: HTMLElement,
  align: 'left' | 'right',
  side: 'bottom' | 'top'
): MenuCoords {
  const rect = anchor.getBoundingClientRect();
  const menuWidth = menu.offsetWidth || FALLBACK_MENU_WIDTH;
  const menuHeight = menu.offsetHeight;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;

  let left = align === 'right' ? rect.right - menuWidth : rect.left;
  let top = side === 'bottom' ? rect.bottom + MENU_GAP : rect.top - MENU_GAP - menuHeight;

  if (left + menuWidth > viewportWidth - VIEWPORT_MARGIN) {
    left = rect.right - menuWidth;
  }
  if (left < VIEWPORT_MARGIN) left = rect.left;
  left = Math.min(Math.max(VIEWPORT_MARGIN, left), viewportWidth - VIEWPORT_MARGIN - menuWidth);

  const overflowsBottom = top + menuHeight > viewportHeight - VIEWPORT_MARGIN;
  const overflowsTop = top < VIEWPORT_MARGIN;
  if (side === 'bottom' && overflowsBottom) top = rect.top - MENU_GAP - menuHeight;
  if (side === 'top' && overflowsTop) top = rect.bottom + MENU_GAP;
  if (top < VIEWPORT_MARGIN) top = VIEWPORT_MARGIN;
  if (top + menuHeight > viewportHeight - VIEWPORT_MARGIN) {
    top = Math.max(VIEWPORT_MARGIN, viewportHeight - VIEWPORT_MARGIN - menuHeight);
  }

  return { top, left };
}

export function Menu({
  trigger,
  items,
  align = 'right',
  side = 'bottom',
  className = '',
  menuClassName = '',
  onOpenChange,
}: MenuProps) {
  const [open, setOpen] = useState(false);
  const setOpenWithNotify = (next: boolean | ((prev: boolean) => boolean)) => {
    setOpen((prev) => {
      const value = typeof next === 'function' ? next(prev) : next;
      if (value !== prev) onOpenChange?.(value);
      return value;
    });
  };
  const [coords, setCoords] = useState<MenuCoords | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    const update = () => {
      const anchor = rootRef.current;
      const menu = menuRef.current;
      if (!anchor || !menu) return;
      const next = placeMenu(anchor, menu, align, side);
      setCoords((prev) =>
        prev && Math.abs(prev.top - next.top) < 0.5 && Math.abs(prev.left - next.left) < 0.5
          ? prev
          : next
      );
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, align, side, items]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpenWithNotify(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpenWithNotify(false);
      }
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const menu =
    open && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={{
              top: coords?.top ?? 0,
              left: coords?.left ?? 0,
              visibility: coords ? 'visible' : 'hidden',
            }}
            className={`fixed z-[80] min-w-[13rem] rounded-xl border border-border-subtle bg-surface-raised p-1 shadow-elevated animate-fade-in ${menuClassName}`}
          >
            <MenuList
              items={items}
              onClose={() => {
                setOpenWithNotify(false);
              }}
            />
          </div>,
          document.body
        )
      : null;

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      {trigger({
        open,
        toggle: () => setOpenWithNotify((v) => !v),
      })}
      {menu}
    </div>
  );
}
