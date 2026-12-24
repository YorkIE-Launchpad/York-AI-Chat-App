/**
 * Shared node chrome metadata for workflow canvas cards.
 */
import {
  Bell,
  FormInput,
  ShieldCheck,
  Sparkles,
  Workflow,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { WorkflowNodeType } from '../../../../shared/workflows';

export const ACCENT_TINT = 'bg-accent/12 text-accent';
export const ACCENT_RING = 'ring-accent/40';

/** Shared chrome sizes — palette rows and canvas cards stay aligned. */
export const WORKFLOW_NODE_ICON_BOX =
  'inline-flex size-6 shrink-0 items-center justify-center rounded-md';
export const WORKFLOW_NODE_ICON_CLASS = 'size-3';
export const WORKFLOW_KIND_LABEL =
  'text-[10px] font-medium uppercase tracking-wide text-text-muted';

/** Non-trigger kinds shown in the graph palette (order = display order). */
export const ADDABLE_WORKFLOW_NODE_TYPES = [
  'agent',
  'tool',
  'input',
  'approval',
  'notify',
] as const satisfies readonly Exclude<WorkflowNodeType, 'trigger'>[];

export const NODE_META: Record<
  WorkflowNodeType,
  { label: string; icon: LucideIcon; tint: string; ring: string }
> = {
  trigger: {
    label: 'Trigger',
    icon: Zap,
    tint: ACCENT_TINT,
    ring: ACCENT_RING,
  },
  agent: {
    label: 'Agent',
    icon: Sparkles,
    tint: ACCENT_TINT,
    ring: ACCENT_RING,
  },
  tool: {
    label: 'Tool',
    icon: Workflow,
    tint: ACCENT_TINT,
    ring: ACCENT_RING,
  },
  input: {
    label: 'Input',
    icon: FormInput,
    tint: ACCENT_TINT,
    ring: ACCENT_RING,
  },
  approval: {
    label: 'Approval',
    icon: ShieldCheck,
    tint: ACCENT_TINT,
    ring: ACCENT_RING,
  },
  notify: {
    label: 'Notify',
    icon: Bell,
    tint: ACCENT_TINT,
    ring: ACCENT_RING,
  },
};
