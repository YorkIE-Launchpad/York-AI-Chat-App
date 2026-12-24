import {
  cloneElement,
  isValidElement,
  type ButtonHTMLAttributes,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Tooltip as TooltipRoot, TooltipContent, TooltipTrigger } from './tooltip-primitives';

type TooltipProps = {
  label: string;
  children: ReactNode;
  /** When true, omit the tooltip entirely (child renders unchanged). */
  disabled?: boolean;
  side?: 'top' | 'bottom' | 'left' | 'right';
  /** Pointer hover only (no focus-triggered popover). Use when aria-label is enough for keyboard. */
  hoverOnly?: boolean;
};

/** Sidebar-friendly tooltip (Radix / shadcn-style with enter/exit animation). */
export function Tooltip({
  label,
  children,
  disabled = false,
  side = 'top',
  hoverOnly = false,
}: TooltipProps) {
  if (disabled || !label.trim() || !isValidElement(children)) {
    return <>{children}</>;
  }

  const child = children as ReactElement<{
    disabled?: boolean;
    className?: string;
    title?: string;
  }>;

  if (hoverOnly) {
    return cloneElement(child, { title: label });
  }
  const childClass = child.props.className ?? '';
  const triggerWrapClass = (() => {
    if (/\bw-full\b/.test(childClass)) {
      return 'flex w-full min-w-0 leading-none';
    }
    if (
      /\bflex-1\b/.test(childClass) ||
      (/\bmin-w-0\b/.test(childClass) && /\btruncate\b/.test(childClass))
    ) {
      return 'flex min-w-0 flex-1 leading-none';
    }
    if (/\bh-full\b/.test(childClass)) {
      return 'flex h-full shrink-0 leading-none';
    }
    if (/\bh-\d+\b/.test(childClass)) {
      return 'inline-flex shrink-0 items-center leading-none';
    }
    return 'inline-flex shrink-0 leading-none';
  })();
  const triggerChild = <span className={triggerWrapClass}>{cloneElement(child)}</span>;

  return (
    <TooltipRoot>
      <TooltipTrigger asChild>{triggerChild as ReactElement}</TooltipTrigger>
      <TooltipContent side={side} sideOffset={6}>
        {label}
      </TooltipContent>
    </TooltipRoot>
  );
}

export type IconTooltipButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  tooltip: string;
  tooltipSide?: 'top' | 'bottom' | 'left' | 'right';
  tooltipHoverOnly?: boolean;
};

/** @alias TooltipButton */
export type TooltipButtonProps = IconTooltipButtonProps;

/** Button with Radix tooltip (replaces native `title` on controls). */
export function TooltipButton({
  tooltip,
  tooltipSide = 'top',
  tooltipHoverOnly = false,
  children,
  ...buttonProps
}: TooltipButtonProps) {
  const ariaLabel = buttonProps['aria-label'] ?? tooltip;
  return (
    <Tooltip label={tooltip} side={tooltipSide} hoverOnly={tooltipHoverOnly}>
      <button {...buttonProps} aria-label={ariaLabel}>
        {children}
      </button>
    </Tooltip>
  );
}

export const IconTooltipButton = TooltipButton;

export {
  TooltipProvider,
  Tooltip as TooltipRoot,
  TooltipTrigger,
  TooltipContent,
} from './tooltip-primitives';
