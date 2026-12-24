import type { ReactNode } from 'react';
import { cn } from '@renderer/lib/utils';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from './select';

export type AppSelectOption = {
  value: string;
  label: ReactNode;
  disabled?: boolean;
};

export type AppSelectGroup = {
  label: string;
  options: AppSelectOption[];
};

const defaultTriggerClass =
  'h-9 w-full min-w-[8rem] rounded-lg border border-border bg-background px-2.5 text-sm text-text-primary shadow-none focus-visible:border-accent/40 focus-visible:ring-2 focus-visible:ring-accent/15 disabled:opacity-60 dark:bg-background dark:hover:bg-surface-hover';

export function AppSelect({
  id,
  value,
  onValueChange,
  options,
  groups,
  disabled,
  placeholder,
  className,
  triggerClassName,
  contentClassName,
  onOpenChange,
  onFocus,
  'aria-label': ariaLabel,
}: {
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  options?: AppSelectOption[];
  groups?: AppSelectGroup[];
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  triggerClassName?: string;
  contentClassName?: string;
  onOpenChange?: (open: boolean) => void;
  onFocus?: () => void;
  'aria-label'?: string;
}) {
  const flatOptions = options ?? [];
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next != null) onValueChange(String(next));
      }}
      disabled={disabled}
      onOpenChange={(open) => {
        onOpenChange?.(open);
        if (open) onFocus?.();
      }}
    >
      <SelectTrigger
        id={id}
        aria-label={ariaLabel}
        onFocus={onFocus}
        className={cn(defaultTriggerClass, triggerClassName, className)}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent
        side="bottom"
        sideOffset={6}
        align="start"
        alignItemWithTrigger={false}
        className={cn(
          'z-50 max-h-72 min-w-[var(--anchor-width)] rounded-xl border-border-subtle bg-surface-raised text-text-primary shadow-elevated',
          contentClassName
        )}
      >
        {flatOptions.map((opt) => (
          <SelectItem
            key={opt.value === '' ? '__empty__' : opt.value}
            value={opt.value}
            disabled={opt.disabled}
            className="rounded-lg text-sm focus:bg-surface-hover focus:text-text-primary"
          >
            {opt.label}
          </SelectItem>
        ))}
        {groups?.map((group) => (
          <SelectGroup key={group.label}>
            <SelectLabel className="px-2 py-1.5 text-xs font-medium text-text-muted">
              {group.label}
            </SelectLabel>
            {group.options.map((opt) => (
              <SelectItem
                key={opt.value}
                value={opt.value}
                disabled={opt.disabled}
                className="rounded-lg text-sm focus:bg-surface-hover focus:text-text-primary"
              >
                {opt.label}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}
