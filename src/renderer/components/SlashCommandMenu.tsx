import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { Skill } from '../types';

interface SlashCommandMenuProps {
  open: boolean;
  /** Textarea (or caret anchor) — menu opens below when space allows. */
  anchorRef: RefObject<HTMLElement | null>;
  skills: Skill[];
  selectedIndex: number;
  onSelect: (skill: Skill) => void;
  onHoverIndex: (index: number) => void;
  onClose: () => void;
}

type MenuBox =
  | { placement: 'down'; left: number; width: number; top: number; maxHeight: number }
  | { placement: 'up'; left: number; width: number; bottom: number; maxHeight: number };

const GAP = 8;
const PREFERRED_HEIGHT = 256;
const MIN_HEIGHT = 120;

function clipViewportY(anchor: HTMLElement): { top: number; bottom: number } {
  let top = 0;
  let bottom = window.innerHeight;
  for (let el = anchor.parentElement; el; el = el.parentElement) {
    const oy = getComputedStyle(el).overflowY;
    if (oy !== 'visible' && oy !== 'clip') {
      const rect = el.getBoundingClientRect();
      top = Math.max(top, rect.top);
      bottom = Math.min(bottom, rect.bottom);
    }
  }
  return { top, bottom };
}

/**
 * Slash skill picker. Portaled to document.body with a solid surface fill so chat
 * text never bleeds through (semi-transparent parent layers otherwise composite
 * the menu as translucent over message content).
 */
export function SlashCommandMenu({
  open,
  anchorRef,
  skills,
  selectedIndex,
  onSelect,
  onHoverIndex,
  onClose,
}: SlashCommandMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<HTMLButtonElement>(null);
  const [box, setBox] = useState<MenuBox | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setBox(null);
      return;
    }

    const update = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const { top: clipTop, bottom: clipBottom } = clipViewportY(anchor);
      const spaceBelow = clipBottom - rect.bottom - GAP;
      const spaceAbove = rect.top - clipTop - GAP;
      const openDown = spaceBelow >= MIN_HEIGHT || spaceBelow > spaceAbove;

      const width = rect.width;
      const left = rect.left;

      if (openDown) {
        setBox({
          placement: 'down',
          left,
          width,
          top: rect.bottom + GAP,
          maxHeight: Math.max(MIN_HEIGHT, Math.min(PREFERRED_HEIGHT, Math.max(0, spaceBelow))),
        });
      } else {
        setBox({
          placement: 'up',
          left,
          width,
          bottom: window.innerHeight - rect.top + GAP,
          maxHeight: Math.max(MIN_HEIGHT, Math.min(PREFERRED_HEIGHT, Math.max(0, spaceAbove))),
        });
      }
    };

    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, anchorRef, skills.length]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || anchorRef.current?.contains(target)) {
        return;
      }
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose, anchorRef]);

  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  const menu =
    open && box
      ? createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-label="Skills"
            className="fixed z-[80] flex flex-col overflow-hidden rounded-[1.25rem] border border-border shadow-elevated isolate"
            style={{
              left: box.left,
              width: box.width,
              ...(box.placement === 'down'
                ? { top: box.top, maxHeight: box.maxHeight }
                : { bottom: box.bottom, maxHeight: box.maxHeight }),
              backgroundColor: 'var(--color-surface)',
              opacity: 1,
              backdropFilter: 'none',
              WebkitBackdropFilter: 'none',
            }}
          >
            <div
              className="shrink-0 border-b border-border-subtle px-3 py-2 text-[11px] font-medium tracking-[0.04em] text-text-muted"
              style={{ backgroundColor: 'var(--color-surface)' }}
            >
              Skills · / or @
            </div>
            <div
              className="min-h-0 flex-1 overflow-y-auto py-1.5"
              style={{ backgroundColor: 'var(--color-surface)' }}
            >
              {skills.length === 0 ? (
                <div className="px-3 py-2 text-[13px] text-text-muted">No matching skills</div>
              ) : (
                <div className="space-y-0.5 px-1.5">
                  {skills.map((skill, index) => {
                    const isSelected = index === selectedIndex;
                    return (
                      <button
                        key={skill.id}
                        ref={isSelected ? selectedRef : undefined}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onMouseEnter={() => onHoverIndex(index)}
                        onClick={() => onSelect(skill)}
                        className={`flex w-full flex-col gap-0.5 rounded-xl px-2.5 py-2 text-left transition-colors ${
                          isSelected
                            ? 'bg-accent-muted text-text-primary'
                            : 'text-text-primary hover:bg-surface-hover'
                        }`}
                      >
                        <span className="text-[13px] font-medium">
                          <span className={isSelected ? 'text-accent' : undefined}>
                            /{skill.name}
                          </span>
                          {skill.argumentHint ? (
                            <span className="ml-1.5 font-normal text-text-muted">
                              {skill.argumentHint}
                            </span>
                          ) : null}
                        </span>
                        {skill.description ? (
                          <span className="line-clamp-2 text-[12px] leading-snug text-text-secondary">
                            {skill.description}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>,
          document.body
        )
      : null;

  return menu;
}
