import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  FIND_IN_CHAT_EVENT,
  chatFindAction,
  clearChatFindHighlights,
  collectChatFindMatches,
  nextFindIndex,
  paintChatFindHighlights,
  scrollRangeIntoView,
  type ChatFindAction,
  type ChatFindMatch,
} from '../../utils/chat-find';

interface ElementRef<T extends HTMLElement> {
  readonly current: T | null;
}

interface UseChatFindOptions {
  rootRef: ElementRef<HTMLElement>;
  scrollRef: ElementRef<HTMLElement>;
  /** Bumps when transcript text is likely to have changed (new messages, streaming). */
  revision: string;
  sessionId: string | null;
  /** Called when find jumps to a match so the transcript stops auto-following the bottom. */
  onJump: () => void;
}

function isModalTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest('[aria-modal="true"]'));
}

function inFindBar(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest('[data-chat-find-bar]'));
}

function shouldCloseOnEscape(target: EventTarget | null): boolean {
  if (inFindBar(target)) return true;
  // Let an open menu, skill picker, or dialog handle Escape first.
  if (document.querySelector('[aria-modal="true"], [role="listbox"], [role="menu"]')) return false;
  return true;
}

/**
 * Cmd/Ctrl+F find bar for the open chat. Highlights use the CSS Highlight API
 * so React-owned text nodes stay intact.
 */
export function useChatFind({
  rootRef,
  scrollRef,
  revision,
  sessionId,
  onJump,
}: UseChatFindOptions) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [total, setTotal] = useState(0);
  const [domTick, setDomTick] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const matchesRef = useRef<ChatFindMatch[]>([]);
  const indexRef = useRef(0);
  const openRef = useRef(false);
  const querySeenRef = useRef('');
  const sessionSeenRef = useRef<string | null>(null);
  const wasOpenRef = useRef(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onJumpRef = useRef(onJump);
  onJumpRef.current = onJump;
  openRef.current = open;

  const focusInput = useCallback(() => {
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, []);

  const rememberFocus = useCallback(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && !inFindBar(active)) {
      previousFocusRef.current = active;
    }
  }, []);

  const openFind = useCallback(() => {
    rememberFocus();
    setOpen(true);
    focusInput();
  }, [focusInput, rememberFocus]);

  const close = useCallback(() => {
    setOpen(false);
    const previous = previousFocusRef.current;
    previousFocusRef.current = null;
    if (previous?.isConnected) previous.focus();
  }, []);

  const step = useCallback(
    (direction: 1 | -1) => {
      const matches = matchesRef.current;
      if (matches.length === 0) return;
      const index = nextFindIndex(indexRef.current, matches.length, direction);
      indexRef.current = index;
      setActiveIndex(index);
      paintChatFindHighlights(matches, index);
      const scroller = scrollRef.current;
      const range = matches[index]?.ranges[0];
      if (scroller && range) {
        scrollRangeIntoView(range, scroller);
        onJumpRef.current();
      }
    },
    [scrollRef]
  );

  useLayoutEffect(() => {
    if (!open) {
      matchesRef.current = [];
      clearChatFindHighlights();
      setTotal(0);
      wasOpenRef.current = false;
      return;
    }

    const root = rootRef.current;
    const matches = root ? collectChatFindMatches(root, query) : [];
    matchesRef.current = matches;

    const queryChanged = query !== querySeenRef.current;
    const sessionChanged = sessionId !== sessionSeenRef.current;
    const justOpened = !wasOpenRef.current;
    querySeenRef.current = query;
    sessionSeenRef.current = sessionId;
    wasOpenRef.current = true;

    let index = indexRef.current;
    if (queryChanged || sessionChanged || justOpened) index = 0;
    if (matches.length === 0) index = 0;
    else index = Math.min(index, matches.length - 1);
    indexRef.current = index;
    setActiveIndex(index);
    setTotal(matches.length);
    paintChatFindHighlights(matches, index);

    const scroller = scrollRef.current;
    const range = matches[index]?.ranges[0];
    if ((queryChanged || sessionChanged || justOpened) && scroller && range && query.trim()) {
      scrollRangeIntoView(range, scroller);
      onJumpRef.current();
    }
  }, [open, query, revision, sessionId, domTick, rootRef, scrollRef]);

  useEffect(() => {
    if (!open) return;
    const root = rootRef.current;
    if (!root) return;
    let timer = 0;
    const observer = new MutationObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setDomTick((tick) => tick + 1), 80);
    });
    observer.observe(root, { subtree: true, childList: true, characterData: true });
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [open, rootRef, sessionId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const action = chatFindAction(
        event,
        typeof window !== 'undefined' ? window.electronAPI?.platform : undefined
      );
      if (action === 'open') {
        if (isModalTarget(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        openFind();
        return;
      }
      if (!openRef.current) return;
      if (action === 'next' || action === 'previous') {
        event.preventDefault();
        event.stopPropagation();
        step(action === 'next' ? 1 : -1);
        return;
      }
      if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (!shouldCloseOnEscape(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      if (!inFindBar(event.target)) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        step(event.shiftKey ? -1 : 1);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        step(1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        step(-1);
      }
    };

    const onMenu = (event: Event) => {
      const detail = (event as CustomEvent<ChatFindAction>).detail;
      if (detail === 'next' || detail === 'previous') {
        if (!openRef.current) {
          openFind();
          return;
        }
        step(detail === 'next' ? 1 : -1);
        return;
      }
      openFind();
    };

    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener(FIND_IN_CHAT_EVENT, onMenu);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener(FIND_IN_CHAT_EVENT, onMenu);
    };
  }, [close, openFind, step]);

  useEffect(() => () => clearChatFindHighlights(), []);

  return {
    open,
    query,
    setQuery,
    activeIndex,
    total,
    inputRef,
    openFind,
    close,
    next: () => step(1),
    previous: () => step(-1),
  };
}
