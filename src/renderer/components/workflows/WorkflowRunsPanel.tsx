import { RefreshCw } from 'lucide-react';
import type { CheckpointRun } from '../../../shared/orchestration';
import {
  computeWorkflowRunMetrics,
  formatWorkflowRunMetricsLine,
} from '../../../shared/workflow-run-metrics';
import { cn } from '../../lib/cn';
import { TooltipButton } from '../ui/Tooltip';
import { WorkflowRunsList } from './WorkflowRunsList';
import { workflowInsetClass, workflowMetaTextClass, workflowSectionLabelClass } from './workflowUi';

export interface WorkflowRunsPanelProps {
  runs: CheckpointRun[];
  selectedRunId: string | null;
  loading: boolean;
  onSelect: (runId: string) => void;
  onRefresh: () => void;
}

export function WorkflowRunsPanel({
  runs,
  selectedRunId,
  loading,
  onSelect,
  onRefresh,
}: WorkflowRunsPanelProps) {
  const metricsLine = formatWorkflowRunMetricsLine(computeWorkflowRunMetrics(runs));

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className={workflowSectionLabelClass}>Runs</p>
          <p className={cn(workflowMetaTextClass, 'mt-0.5 leading-4')}>
            Pick a run to see each step, logs, and retry options.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {metricsLine ? (
            <p
              className={cn(workflowMetaTextClass, 'hidden truncate sm:block')}
              title={metricsLine}
            >
              {metricsLine}
            </p>
          ) : null}
          <TooltipButton
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="rounded-lg p-1 text-text-muted transition hover:bg-surface-hover hover:text-text-primary disabled:opacity-50"
            tooltip={metricsLine ? `Refresh · ${metricsLine}` : 'Refresh runs'}
            aria-label="Refresh runs"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          </TooltipButton>
        </div>
      </div>
      <div className={cn(workflowInsetClass, 'max-h-56 overflow-y-auto p-2 sm:max-h-64')}>
        <WorkflowRunsList
          runs={runs}
          selectedRunId={selectedRunId}
          onSelect={onSelect}
          loading={loading}
          emptyLabel="No runs yet. Save the graph, then use Run now."
        />
      </div>
    </div>
  );
}
