import { describe, expect, it } from 'vitest';
import type { CheckpointRun } from '../src/shared/orchestration';
import {
  computeWorkflowRunMetrics,
  formatWorkflowDurationMs,
} from '../src/shared/workflow-run-metrics';

describe('workflow run metrics', () => {
  it('computes success rate and median duration', () => {
    const runs: CheckpointRun[] = [
      {
        id: '1',
        kind: 'workflow',
        stepId: 't',
        status: 'completed',
        payload: {},
        error: null,
        costUsd: null,
        sessionId: null,
        sourceId: 'wf1',
        title: null,
        stuckSummary: null,
        createdAt: 0,
        updatedAt: 1000,
        completedAt: 2000,
      },
      {
        id: '2',
        kind: 'workflow',
        stepId: 't',
        status: 'failed',
        payload: {},
        error: 'x',
        costUsd: null,
        sessionId: null,
        sourceId: 'wf1',
        title: null,
        stuckSummary: null,
        createdAt: 0,
        updatedAt: 500,
        completedAt: 4000,
      },
    ];
    const m = computeWorkflowRunMetrics(runs);
    expect(m.completed).toBe(1);
    expect(m.failed).toBe(1);
    expect(m.successRate).toBe(50);
    expect(m.medianDurationMs).toBe(3000);
    expect(formatWorkflowDurationMs(1500)).toBe('1.5s');
  });
});
