import { isValidElement, type ReactNode, useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './dropdown-menu';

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

  const triggerNode = trigger({
    open,
    toggle: () => setOpenWithNotify((v) => !v),
  });

  const triggerElement = isValidElement(triggerNode) ? triggerNode : null;
  const triggerIsNativeButton = triggerElement?.type === 'button';

  return (
    <DropdownMenu open={open} onOpenChange={setOpenWithNotify}>
      <div className={`relative inline-flex ${className}`}>
        {triggerIsNativeButton ? (
          <DropdownMenuTrigger render={triggerElement} />
        ) : triggerElement ? (
          <DropdownMenuTrigger
            nativeButton={false}
            render={<span className="inline-flex shrink-0">{triggerElement}</span>}
          />
        ) : (
          <DropdownMenuTrigger render={<span />} />
        )}
      </div>
      <DropdownMenuContent
        align={align === 'right' ? 'end' : 'start'}
        side={side}
        sideOffset={6}
        className={`min-w-[13rem] rounded-xl border-border-subtle bg-surface-raised p-1 shadow-elevated ${menuClassName}`}
      >
        <DropdownMenuGroup>
          {items.map((entry, index) =>
            entry === 'separator' ? (
              <DropdownMenuSeparator key={`sep-${index}`} className="my-1 bg-border-subtle" />
            ) : (
              <DropdownMenuItem
                key={entry.id}
                disabled={entry.disabled}
                variant={entry.danger ? 'destructive' : 'default'}
                className="gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] text-text-primary focus:bg-surface-hover focus:text-text-primary data-[variant=destructive]:text-error"
                onClick={() => {
                  setOpenWithNotify(false);
                  entry.onSelect();
                }}
              >
                {entry.icon ? (
                  <span className="flex size-4 shrink-0 items-center justify-center text-text-muted">
                    {entry.icon}
                  </span>
                ) : null}
                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                {entry.hint ? <span className="kbd">{entry.hint}</span> : null}
              </DropdownMenuItem>
            )
          )}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
