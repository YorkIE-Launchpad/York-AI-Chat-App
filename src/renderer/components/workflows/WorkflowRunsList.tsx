/**
 * Compact scannable list of workflow runs.
 */
import type { CheckpointRun } from '../../../shared/orchestration';
import {
  formatWorkflowDurationMs,
  runWallClockDurationMs,
} from '../../../shared/workflow-run-metrics';
import { ChevronRight } from 'lucide-react';
import { cn } from '../../lib/cn';
import {
  relativeTime,
  runDisplayStatus,
  runStatusDotClass,
  runStatusLabel,
} from './WorkflowRunStatus';
import { workflowMetaTextClass } from './workflowUi';

export interface WorkflowRunsListProps {
  runs: CheckpointRun[];
  selectedRunId?: string | null;
  onSelect: (runId: string) => void;
  emptyLabel?: string;
  subtitleForRun?: (run: CheckpointRun) => string | null;
  loading?: boolean;
}

export function WorkflowRunsList({
  runs,
  selectedRunId,
  onSelect,
  emptyLabel = 'No runs yet.',
  subtitleForRun,
  loading,
}: WorkflowRunsListProps) {
  if (loading && runs.length === 0) {
    return <p className={cn(workflowMetaTextClass, 'py-4 text-center')}>Loading…</p>;
  }

  if (runs.length === 0) {
    return <p className={cn(workflowMetaTextClass, 'py-4 text-center leading-5')}>{emptyLabel}</p>;
  }

  return (
    <ul className="divide-y divide-border-muted/80">
      {runs.map((run) => {
        const display = runDisplayStatus(run.status);
        const selected = selectedRunId === run.id;
        const sub = subtitleForRun?.(run);
        const duration = formatWorkflowDurationMs(runWallClockDurationMs(run));
        const when = relativeTime(run.updatedAt || run.createdAt);

        return (
          <li key={run.id}>
            <button
              type="button"
              onClick={() => onSelect(run.id)}
              aria-label={`View run details — ${runStatusLabel(display)}`}
              aria-pressed={selected}
              className={cn(
                'group flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left transition',
                selected ? 'bg-accent/10 ring-1 ring-accent/25' : 'hover:bg-surface-hover/60'
              )}
            >
              <span
                className={cn('h-1.5 w-1.5 shrink-0 rounded-full', runStatusDotClass(display))}
                aria-hidden
              />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="text-xs font-medium text-text-secondary">
                    {runStatusLabel(display)}
                  </span>
                  <span className={cn('shrink-0 tabular-nums', workflowMetaTextClass)}>
                    {when}
                    {duration ? ` · ${duration}` : ''}
                  </span>
                </span>
                {sub ? (
                  <span className={cn('mt-0.5 block truncate', workflowMetaTextClass)}>{sub}</span>
                ) : (
                  <span
                    className={cn('mt-0.5 block truncate font-mono', workflowMetaTextClass)}
                    title={run.id}
                  >
                    {run.id.slice(0, 8)}
                  </span>
                )}
                <span
                  className={cn(
                    'mt-1 block text-[10px] font-medium',
                    selected ? 'text-accent' : 'text-text-muted group-hover:text-text-secondary'
                  )}
                >
                  {selected ? 'Timeline open in panel →' : 'Click to open timeline & steps'}
                </span>
                {run.error ? (
                  <span className="mt-0.5 block line-clamp-1 text-[11px] text-error">
                    {run.error}
                  </span>
                ) : null}
              </span>
              <ChevronRight
                className={cn(
                  'h-4 w-4 shrink-0 text-text-muted transition group-hover:text-text-secondary',
                  selected && 'text-accent'
                )}
                aria-hidden
              />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
