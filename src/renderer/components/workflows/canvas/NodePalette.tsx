/**
 * Compact add-step rail — row height and icon chrome match {@link WorkflowFlowNode}.
 */
import type { WorkflowNodeType } from '../../../../shared/workflows';
import { TooltipButton } from '../../ui/Tooltip';
import {
  ADDABLE_WORKFLOW_NODE_TYPES,
  NODE_META,
  WORKFLOW_NODE_ICON_BOX,
  WORKFLOW_NODE_ICON_CLASS,
} from './nodeMeta';

export function NodePalette({
  disabled,
  onAdd,
}: {
  disabled?: boolean;
  onAdd: (type: Exclude<WorkflowNodeType, 'trigger'>) => void;
}) {
  return (
    <aside
      className="flex w-32 shrink-0 flex-col border-r border-border-muted bg-background/80 p-1.5"
      aria-label="Add workflow step"
    >
      <p className="px-1.5 py-1 text-[10px] font-medium uppercase tracking-wide text-text-muted">
        Add step
      </p>
      <ul className="flex flex-col gap-0.5" role="list">
        {ADDABLE_WORKFLOW_NODE_TYPES.map((type) => {
          const meta = NODE_META[type];
          const Icon = meta.icon;
          return (
            <li key={type}>
              <TooltipButton
                type="button"
                disabled={disabled}
                onClick={() => onAdd(type)}
                tooltip={`Add ${meta.label}`}
                className="workflow-palette-card flex h-8 w-full items-center gap-2 rounded-md px-1.5 text-left transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/20 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className={`${WORKFLOW_NODE_ICON_BOX} ${meta.tint}`}>
                  <Icon className={WORKFLOW_NODE_ICON_CLASS} aria-hidden />
                </span>
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-text-secondary">
                  {meta.label}
                </span>
              </TooltipButton>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
