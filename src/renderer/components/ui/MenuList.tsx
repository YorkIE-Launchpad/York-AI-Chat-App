import type { MenuEntry } from './Menu';

type MenuListProps = {
  items: MenuEntry[];
  onClose: () => void;
};

export function MenuList({ items, onClose }: MenuListProps) {
  return (
    <>
      {items.map((entry, index) =>
        entry === 'separator' ? (
          <div key={`sep-${index}`} className="my-1 h-px bg-border-subtle" />
        ) : (
          <button
            key={entry.id}
            type="button"
            role="menuitem"
            disabled={entry.disabled}
            onClick={(e) => {
              e.stopPropagation();
              onClose();
              entry.onSelect();
            }}
            className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              entry.danger
                ? 'text-error hover:bg-error/10'
                : 'text-text-primary hover:bg-surface-hover'
            }`}
          >
            {entry.icon ? (
              <span className="flex h-4 w-4 shrink-0 items-center justify-center text-text-muted">
                {entry.icon}
              </span>
            ) : null}
            <span className="min-w-0 flex-1 truncate">{entry.label}</span>
            {entry.hint ? <span className="kbd">{entry.hint}</span> : null}
          </button>
        )
      )}
    </>
  );
}
