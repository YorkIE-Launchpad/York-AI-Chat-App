import { RefreshCw } from 'lucide-react';
import type { CheckpointRun } from '../../../shared/orchestration';
import { cn } from '../../lib/cn';
import {
  relativeTime,
  runDisplayStatus,
  runStatusDotClass,
  runStatusLabel,
} from '../workflows/WorkflowRunStatus';
import {
  workflowInsetClass,
  workflowMetaTextClass,
  workflowSectionLabelClass,
} from '../workflows/workflowUi';

function canResume(run: CheckpointRun): boolean {
  return (
    run.status === 'running' ||
    run.status === 'paused_for_approval' ||
    run.status === 'paused_for_input' ||
    run.status === 'stuck'
  );
}

function canCancel(run: CheckpointRun): boolean {
  return run.status !== 'completed' && run.status !== 'cancelled' && run.status !== 'failed';
}

export function DurableCheckpointRunsList({
  runs,
  emptyLabel,
  showKind = false,
  onResume,
  onCancel,
}: {
  runs: CheckpointRun[];
  emptyLabel: string;
  showKind?: boolean;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
}) {
  if (runs.length === 0) {
    return <p className={cn(workflowMetaTextClass, 'py-4 text-center leading-5')}>{emptyLabel}</p>;
  }

  return (
    <ul className="divide-y divide-border-muted/80">
      {runs.map((run) => {
        const display = runDisplayStatus(run.status);
        const title = run.title?.trim() || run.kind;
        const when = relativeTime(run.updatedAt || run.createdAt);

        return (
          <li key={run.id}>
            <div className="flex flex-col gap-2 px-1 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-start gap-2">
                <span
                  className={cn(
                    'mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full',
                    runStatusDotClass(display)
                  )}
                  aria-hidden
                />
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-text-primary">{title}</p>
                  <p className={cn('mt-0.5 truncate', workflowMetaTextClass)}>
                    {runStatusLabel(display)}
                    {showKind ? ` · ${run.kind}` : ''}
                    {run.stepId ? ` · step ${run.stepId}` : ''}
                    {' · '}
                    {when}
                  </p>
                  {run.stuckSummary ? (
                    <p className="mt-0.5 line-clamp-2 text-[11px] text-amber-800 dark:text-amber-200">
                      {run.stuckSummary}
                    </p>
                  ) : null}
                  {run.error ? (
                    <p className="mt-0.5 line-clamp-2 text-[11px] text-error">{run.error}</p>
                  ) : null}
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap gap-1 sm:pl-2">
                {canResume(run) ? (
                  <button
                    type="button"
                    onClick={() => onResume(run.id)}
                    className="rounded-md bg-accent px-2.5 py-1 text-[11px] font-medium text-white transition hover:opacity-95"
                  >
                    Resume
                  </button>
                ) : null}
                {canCancel(run) ? (
                  <button
                    type="button"
                    onClick={() => onCancel(run.id)}
                    className="rounded-md px-2.5 py-1 text-[11px] font-medium text-text-secondary ring-1 ring-border-muted transition hover:bg-surface-hover"
                  >
                    Cancel
                  </button>
                ) : null}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function ScheduleRunHistoryPanel({
  runs,
  onRefresh,
  onResume,
  onCancel,
  statusMessage,
  refreshing,
}: {
  runs: CheckpointRun[];
  onRefresh: () => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  statusMessage: string | null;
  refreshing?: boolean;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className={workflowSectionLabelClass}>Schedule run history</p>
          <p className={cn('mt-0.5', workflowMetaTextClass)}>
            Checkpointed schedule fires. Resume after restart or cancel stuck runs.
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="rounded-lg p-1 text-text-muted transition hover:bg-surface-hover hover:text-text-primary"
          aria-label="Refresh schedule run history"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
        </button>
      </div>
      <div className={cn(workflowInsetClass, 'max-h-64 overflow-y-auto p-2 sm:max-h-72')}>
        <DurableCheckpointRunsList
          runs={runs}
          emptyLabel="No schedule runs yet. Enable a task and wait for the next fire, or use Run now."
          onResume={onResume}
          onCancel={onCancel}
        />
      </div>
      {statusMessage ? (
        <p className={cn(workflowMetaTextClass, 'px-0.5')} role="status">
          {statusMessage}
        </p>
      ) : null}
    </div>
  );
}
