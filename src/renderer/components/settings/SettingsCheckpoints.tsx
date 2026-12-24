/**
 * Durable checkpoint run list (M3) — resume/cancel.
 * `full`: workflow runs + all non-workflow checkpoints (Settings).
 * `schedule-automations`: schedule-kind checkpoints only (Automations → Scheduled).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { CheckpointRun } from '../../../shared/orchestration';
import type { WorkflowRunSummary } from '../../../shared/workflows';
import {
  DurableCheckpointRunsList,
  ScheduleRunHistoryPanel,
} from '../schedules/DurableCheckpointRunsList';
import { WorkflowRunInspector } from '../workflows/WorkflowRunInspector';
import { WorkflowRunsList } from '../workflows/WorkflowRunsList';
import { useWorkflowRunsLiveRefresh } from '../workflows/useWorkflowRunsLiveRefresh';
import { cn } from '../../lib/cn';
import {
  workflowInsetClass,
  workflowMetaTextClass,
  workflowSectionLabelClass,
} from '../workflows/workflowUi';
import { SettingsContentSection } from './shared';

export type SettingsCheckpointsScope = 'full' | 'schedule-automations';

export function SettingsCheckpoints({ scope = 'full' }: { scope?: SettingsCheckpointsScope }) {
  const scheduleOnly = scope === 'schedule-automations';
  const [runs, setRuns] = useState<CheckpointRun[]>([]);
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRunSummary[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const refresh = useCallback(async () => {
    if (!window.electronAPI?.checkpoints) return;
    setRefreshing(true);
    try {
      setRuns(await window.electronAPI.checkpoints.list(40));
    } finally {
      setRefreshing(false);
    }
  }, []);

  const refreshWorkflowRuns = useCallback(async () => {
    if (!window.electronAPI?.workflows?.listAllRuns) {
      setWorkflowRuns([]);
      return;
    }
    setWorkflowRuns(await window.electronAPI.workflows.listAllRuns(50));
  }, []);

  useEffect(() => {
    void refresh();
    if (!scheduleOnly) void refreshWorkflowRuns();
  }, [refresh, refreshWorkflowRuns, scheduleOnly]);

  const workflowCheckpointRuns = useMemo(() => workflowRuns.map((w) => w.run), [workflowRuns]);
  const nameByRunId = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of workflowRuns) {
      map.set(item.run.id, item.workflowName);
    }
    return map;
  }, [workflowRuns]);

  const scheduleRuns = useMemo(() => runs.filter((r) => r.kind === 'schedule'), [runs]);
  const otherRuns = useMemo(() => runs.filter((r) => r.kind !== 'workflow'), [runs]);

  useWorkflowRunsLiveRefresh(scheduleOnly ? scheduleRuns : workflowCheckpointRuns, () => {
    if (!scheduleOnly) void refreshWorkflowRuns();
    void refresh();
  });

  useWorkflowRunsLiveRefresh(scheduleOnly ? [] : otherRuns, refresh);

  const resume = async (id: string) => {
    try {
      await window.electronAPI.checkpoints.resume(id);
      setStatus(`Resumed ${id.slice(0, 8)}…`);
      await refresh();
      if (!scheduleOnly) await refreshWorkflowRuns();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  };

  const cancel = async (id: string) => {
    await window.electronAPI.checkpoints.cancel(id);
    setStatus(`Cancelled ${id.slice(0, 8)}…`);
    await refresh();
    if (!scheduleOnly) await refreshWorkflowRuns();
  };

  if (scheduleOnly) {
    return (
      <ScheduleRunHistoryPanel
        runs={scheduleRuns}
        onRefresh={() => void refresh()}
        onResume={(id) => void resume(id)}
        onCancel={(id) => void cancel(id)}
        statusMessage={status}
        refreshing={refreshing}
      />
    );
  }

  return (
    <div className="space-y-6">
      <SettingsContentSection
        title="Workflow runs"
        description="Every workflow run across all automations, newest first. Click a row for the step timeline."
      >
        <div className="mb-2 flex justify-end">
          <button
            type="button"
            onClick={() => void refreshWorkflowRuns()}
            className="inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs hover:bg-surface-hover"
          >
            <RefreshCw className="h-3 w-3" />
            Refresh
          </button>
        </div>
        <WorkflowRunsList
          runs={workflowCheckpointRuns}
          selectedRunId={selectedRunId}
          onSelect={setSelectedRunId}
          emptyLabel="No workflow runs yet. Start one from the sidebar Workflows panel."
          subtitleForRun={(run) => nameByRunId.get(run.id) || run.title || null}
        />
      </SettingsContentSection>

      <div className="space-y-2">
        <div>
          <p className={workflowSectionLabelClass}>Durable runs</p>
          <p className={cn('mt-0.5', workflowMetaTextClass)}>
            Checkpointed goal ticks, schedule fires, and other long-running work. Resume after
            restart or cancel stuck work.
          </p>
        </div>
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => void refresh()}
            className="inline-flex items-center gap-1.5 rounded-lg p-1 text-xs text-text-muted hover:bg-surface-hover hover:text-text-primary"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
            Refresh
          </button>
        </div>
        <div className={cn(workflowInsetClass, 'max-h-80 overflow-y-auto p-2')}>
          <DurableCheckpointRunsList
            runs={otherRuns}
            showKind
            emptyLabel="No non-workflow checkpoint runs yet."
            onResume={(id) => void resume(id)}
            onCancel={(id) => void cancel(id)}
          />
        </div>
        {status ? (
          <p className={cn(workflowMetaTextClass, 'px-0.5')} role="status">
            {status}
          </p>
        ) : null}
      </div>

      <WorkflowRunInspector
        runId={selectedRunId}
        onClose={() => setSelectedRunId(null)}
        onMutated={() => {
          void refresh();
          void refreshWorkflowRuns();
        }}
      />
    </div>
  );
}
