import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';

interface ChatFindBarProps {
  query: string;
  onQueryChange: (query: string) => void;
  activeIndex: number;
  total: number;
  inputRef: RefObject<HTMLInputElement>;
  onNext: () => void;
  onPrevious: () => void;
  onClose: () => void;
}

const iconButton =
  'flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary disabled:pointer-events-none disabled:opacity-40';

/** Floating find field over the transcript. Keyboard handling lives in useChatFind. */
export function ChatFindBar({
  query,
  onQueryChange,
  activeIndex,
  total,
  inputRef,
  onNext,
  onPrevious,
  onClose,
}: ChatFindBarProps) {
  const { t } = useTranslation();
  const trimmed = query.trim();
  const status = !trimmed
    ? ''
    : total === 0
      ? t('chat.find.noResults')
      : t('chat.find.count', { current: activeIndex + 1, total });

  return (
    <div
      data-chat-find-bar
      role="search"
      className="flex max-w-full items-center gap-1 rounded-lg border border-border bg-surface py-1 pl-2 pr-1 shadow-soft"
    >
      <Search className="h-3.5 w-3.5 shrink-0 text-text-muted" aria-hidden="true" />
      <input
        ref={inputRef}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder={t('chat.find.placeholder')}
        aria-label={t('chat.find.label')}
        spellCheck={false}
        className="w-44 min-w-0 bg-transparent text-[13px] text-text-primary outline-none placeholder:text-text-muted sm:w-52"
      />
      <span
        aria-live="polite"
        className={`min-w-[4.75rem] shrink-0 text-right text-[11px] tabular-nums ${
          trimmed && total === 0 ? 'text-warning' : 'text-text-muted'
        }`}
      >
        {status}
      </span>
      <button
        type="button"
        className={iconButton}
        onClick={onPrevious}
        disabled={total === 0}
        title={t('chat.find.previous')}
        aria-label={t('chat.find.previous')}
      >
        <ChevronUp className="h-4 w-4" />
      </button>
      <button
        type="button"
        className={iconButton}
        onClick={onNext}
        disabled={total === 0}
        title={t('chat.find.next')}
        aria-label={t('chat.find.next')}
      >
        <ChevronDown className="h-4 w-4" />
      </button>
      <button
        type="button"
        className={iconButton}
        onClick={onClose}
        title={t('chat.find.close')}
        aria-label={t('chat.find.close')}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
