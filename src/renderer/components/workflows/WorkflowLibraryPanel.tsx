import { useMemo, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import type { WorkflowDefinition, WorkflowStatus } from '../../../shared/workflows';
import { workflowWorkspaceLabel } from '../../../shared/workflows';
import { cn } from '../../lib/cn';
import { TooltipButton } from '../ui/Tooltip';
import { workflowMetaTextClass, workflowPanelClass, workflowSectionLabelClass } from './workflowUi';

function statusHint(status: WorkflowStatus): string {
  if (status === 'enabled') return 'Enabled';
  if (status === 'disabled') return 'Disabled';
  return 'Draft';
}

export interface WorkflowLibraryPanelProps {
  workflows: WorkflowDefinition[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onRefresh: () => void;
}

export function WorkflowLibraryPanel({
  workflows,
  selectedId,
  onSelect,
  onRefresh,
}: WorkflowLibraryPanelProps) {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return workflows;
    return workflows.filter((w) => {
      const haystack = [w.name, w.description, workflowWorkspaceLabel(w), w.status]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [workflows, query]);

  return (
    <aside
      className={cn(
        workflowPanelClass,
        'flex max-h-[32rem] flex-col lg:max-h-none lg:min-h-[28rem]'
      )}
    >
      <div className="shrink-0 space-y-2 border-b border-border-muted px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <p className={workflowSectionLabelClass}>Library</p>
          <div className="flex items-center gap-2">
            <span className={workflowMetaTextClass}>{workflows.length}</span>
            <TooltipButton
              type="button"
              onClick={onRefresh}
              className="rounded-lg p-1 text-text-muted transition hover:bg-surface-hover hover:text-text-primary"
              tooltip="Refresh"
              aria-label="Refresh library"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </TooltipButton>
          </div>
        </div>
        <label className="relative block">
          <span className="sr-only">Search automations</span>
          <Search
            className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-muted"
            aria-hidden
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search"
            className="h-8 w-full rounded-lg border border-border-muted bg-background-secondary/30 pl-8 pr-2 text-xs text-text-primary placeholder:text-text-muted focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/15"
          />
        </label>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {workflows.length === 0 ? (
          <p className={cn(workflowMetaTextClass, 'px-1 py-8 text-center leading-5')}>
            No automations yet. Describe one above.
          </p>
        ) : filtered.length === 0 ? (
          <p className={cn(workflowMetaTextClass, 'px-1 py-8 text-center')}>No matches.</p>
        ) : (
          <ul className="space-y-0.5" role="listbox" aria-label="Automation library">
            {filtered.map((w) => {
              const isSelected = selectedId === w.id;
              return (
                <li key={w.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => onSelect(w.id)}
                    className={cn(
                      'w-full rounded-lg px-2.5 py-2 text-left transition',
                      isSelected ? 'bg-background-secondary/50' : 'hover:bg-surface-hover/80'
                    )}
                  >
                    <p
                      className={cn(
                        'truncate text-sm font-medium',
                        isSelected ? 'text-text-primary' : 'text-text-secondary'
                      )}
                    >
                      {w.name}
                    </p>
                    <p className={cn('mt-0.5 truncate', workflowMetaTextClass)}>
                      {statusHint(w.status)} · {workflowWorkspaceLabel(w)} · {w.graph.nodes.length}{' '}
                      step{w.graph.nodes.length === 1 ? '' : 's'}
                    </p>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
