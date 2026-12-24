import { describe, expect, it } from 'vitest';
import type {
  CheckpointPayload,
  CheckpointRun,
  CheckpointRunStatus,
} from '../src/shared/orchestration';
import { CheckpointService } from '../src/main/orchestration/checkpoint-service';
import {
  isWorkflowInputAlreadyResolved,
  markWorkflowWaitResolved,
} from '../src/main/workflows/workflow-hitl';

function createMemoryCheckpoints(): CheckpointService {
  const runs = new Map<string, CheckpointRun>();
  let seq = 0;

  const service = {
    startRun(input: {
      kind: CheckpointRun['kind'];
      stepId?: string;
      payload?: CheckpointPayload;
      sourceId?: string | null;
    }): CheckpointRun {
      seq += 1;
      const now = Date.now();
      const run: CheckpointRun = {
        id: `run_${seq}`,
        kind: input.kind,
        stepId: input.stepId || 'start',
        status: 'running',
        payload: { ...(input.payload || {}) },
        error: null,
        costUsd: null,
        sessionId: null,
        sourceId: input.sourceId ?? null,
        title: null,
        stuckSummary: null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      };
      runs.set(run.id, run);
      return { ...run, payload: { ...run.payload } };
    },
    checkpoint(
      id: string,
      stepId: string,
      payload?: CheckpointPayload,
      status?: CheckpointRunStatus
    ): CheckpointRun | null {
      const run = runs.get(id);
      if (!run) return null;
      run.stepId = stepId;
      run.payload = { ...run.payload, ...(payload || {}) };
      if (status) run.status = status;
      run.updatedAt = Date.now();
      return { ...run, payload: { ...run.payload } };
    },
    get(id: string): CheckpointRun | null {
      const run = runs.get(id);
      return run ? { ...run, payload: { ...run.payload } } : null;
    },
  };

  return service as unknown as CheckpointService;
}

describe('workflow-hitl', () => {
  it('markWorkflowWaitResolved is idempotent per node', () => {
    const checkpoints = createMemoryCheckpoints();
    const run = checkpoints.startRun({
      kind: 'workflow',
      sourceId: 'wf',
      stepId: 'input_1',
      payload: {},
    });

    const first = markWorkflowWaitResolved(checkpoints, run.id, 'input_1', {
      at: 100,
      kind: 'input',
    });
    const second = markWorkflowWaitResolved(checkpoints, run.id, 'input_1', {
      at: 200,
      kind: 'input',
    });

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(isWorkflowInputAlreadyResolved(checkpoints, run.id, 'input_1')).toBe(true);
  });
});
