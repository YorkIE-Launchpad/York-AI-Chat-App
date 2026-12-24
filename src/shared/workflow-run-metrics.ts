/**
 * Run success and duration insights from existing checkpoint rows.
 */
import type { CheckpointRun } from './orchestration';

export interface WorkflowRunMetrics {
  total: number;
  completed: number;
  failed: number;
  cancelled: number;
  other: number;
  successRate: number | null;
  /** Median wall-clock duration for terminal runs with both timestamps (ms). */
  medianDurationMs: number | null;
  lastRunAt: number | null;
}

export function formatWorkflowDurationMs(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec < 10 ? sec.toFixed(1) : Math.round(sec)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  if (min < 60) return rem > 0 ? `${min}m ${rem}s` : `${min}m`;
  const hr = Math.floor(min / 60);
  const mRem = min % 60;
  return mRem > 0 ? `${hr}h ${mRem}m` : `${hr}h`;
}

export function runWallClockDurationMs(run: CheckpointRun): number | null {
  const start = run.createdAt;
  const end = run.completedAt ?? (run.status === 'running' ? Date.now() : null);
  if (start == null || end == null || !Number.isFinite(start) || !Number.isFinite(end)) {
    return null;
  }
  if (end < start) return null;
  return end - start;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

export function computeWorkflowRunMetrics(runs: CheckpointRun[]): WorkflowRunMetrics {
  let completed = 0;
  let failed = 0;
  let cancelled = 0;
  let other = 0;
  const durations: number[] = [];
  let lastRunAt: number | null = null;

  for (const run of runs) {
    const at = run.updatedAt || run.createdAt;
    if (at && (lastRunAt == null || at > lastRunAt)) lastRunAt = at;

    const status = run.status;
    if (status === 'completed') {
      completed += 1;
      const d = runWallClockDurationMs(run);
      if (d != null) durations.push(d);
    } else if (status === 'failed') {
      failed += 1;
      const d = runWallClockDurationMs(run);
      if (d != null) durations.push(d);
    } else if (status === 'cancelled') {
      cancelled += 1;
    } else {
      other += 1;
    }
  }

  const terminal = completed + failed;
  const successRate = terminal > 0 ? Math.round((completed / terminal) * 1000) / 10 : null;

  return {
    total: runs.length,
    completed,
    failed,
    cancelled,
    other,
    successRate,
    medianDurationMs: median(durations),
    lastRunAt,
  };
}

export function formatWorkflowRunMetricsLine(metrics: WorkflowRunMetrics): string | null {
  if (metrics.total === 0) return null;
  const parts: string[] = [];
  if (metrics.successRate != null) {
    parts.push(`${metrics.successRate}% success`);
  }
  const med = formatWorkflowDurationMs(metrics.medianDurationMs);
  if (med) parts.push(`median ${med}`);
  parts.push(`${metrics.total} run${metrics.total === 1 ? '' : 's'}`);
  return parts.join(' · ');
}
