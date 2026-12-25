import { describe, expect, it, vi } from 'vitest';
import type { WorkflowDefinition } from '../src/shared/workflows';
import {
  WORKFLOW_SCHEMA_VERSION,
  getWorkflowRunSteps,
  topologicalOrder,
} from '../src/shared/workflows';
import { payloadAfterRetryFrom, resetWorkflowStepsFrom } from '../src/shared/workflow-run';
import {
  WorkflowExecutor,
  type WorkflowExecutorApi,
} from '../src/main/workflows/workflow-executor';
import type { CheckpointService } from '../src/main/orchestration/checkpoint-service';
import type {
  CheckpointPayload,
  CheckpointRun,
  CheckpointRunStatus,
} from '../src/shared/orchestration';

function createMemoryCheckpoints(): CheckpointService {
  const runs = new Map<string, CheckpointRun>();
  let seq = 0;
  const service = {
    startRun(input: {
      kind: CheckpointRun['kind'];
      stepId?: string;
      payload?: CheckpointPayload;
      sourceId?: string | null;
      title?: string | null;
    }): CheckpointRun {
      seq += 1;
      const now = Date.now();
      const run: CheckpointRun = {
        id: `run_${seq}`,
        kind: input.kind,
        stepId: input.stepId || 'trigger',
        status: 'running',
        payload: { ...(input.payload || {}) },
        error: null,
        costUsd: null,
        sessionId: null,
        sourceId: input.sourceId ?? null,
        title: input.title ?? null,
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
    cancel(id: string): CheckpointRun | null {
      const run = runs.get(id);
      if (!run) return null;
      run.status = 'cancelled';
      return { ...run, payload: { ...run.payload } };
    },
    fail(id: string, error: string): CheckpointRun | null {
      const run = runs.get(id);
      if (!run) return null;
      run.status = 'failed';
      run.error = error;
      return { ...run, payload: { ...run.payload } };
    },
    resume(id: string): CheckpointRun | null {
      const run = runs.get(id);
      if (!run) return null;
      run.status = 'running';
      return { ...run, payload: { ...run.payload } };
    },
    get(id: string): CheckpointRun | null {
      const run = runs.get(id);
      return run ? { ...run, payload: { ...run.payload } } : null;
    },
  };
  return service as unknown as CheckpointService;
}

function graphDef(): WorkflowDefinition {
  return {
    id: 'wf_tool',
    name: 'Tool chain',
    description: '',
    status: 'enabled',
    graph: {
      version: WORKFLOW_SCHEMA_VERSION,
      nodes: [
        { id: 'trigger_1', type: 'trigger', label: 'T', trigger: 'manual' },
        {
          id: 'tool_1',
          type: 'tool',
          label: 'Ping',
          toolName: 'mcp__Hub__ping',
          args: { limit: 3 },
        },
        {
          id: 'agent_1',
          type: 'agent',
          label: 'Summarize',
          prompt: 'Summarize prior tool output.',
        },
      ],
      edges: [
        { id: 'e1', from: 'trigger_1', to: 'tool_1' },
        { id: 'e2', from: 'tool_1', to: 'agent_1' },
      ],
    },
    scheduleTaskId: null,
    division: 'general',
    hubProjectId: null,
    hubProjectName: null,
    launchpadProjectId: null,
    launchpadProjectName: null,
    folderId: null,
    folderName: null,
    canonicalKey: null,
    clientName: null,
    clientProjectIds: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('WorkflowExecutor tool steps (Phase 2)', () => {
  it('runs tool step via runToolStep and passes result to agent prompt', async () => {
    const checkpoints = createMemoryCheckpoints();
    const runToolStep = vi.fn(async () => ({
      canonicalToolName: 'mcp__Hub__ping',
      args: { limit: 3 },
      summary: 'hub payload line',
      preview: { ok: true },
    }));
    const runAgentStep = vi.fn(async ({ prompt }: { prompt: string }) => ({
      sessionId: 's1',
      summary: 'done',
    }));

    const api: WorkflowExecutorApi = {
      runToolStep,
      runAgentStep,
      requestApproval: async () => 'allow',
      requestUserInput: async () => ({ kind: 'submitted', answers: {} }),
    };

    const executor = new WorkflowExecutor(checkpoints, api);
    const wf = graphDef();
    const result = await executor.startWorkflow(wf, {
      executionGraph: wf.graph,
    });

    expect(result.status).toBe('completed');
    expect(runToolStep).toHaveBeenCalledTimes(1);
    expect(runAgentStep).toHaveBeenCalledTimes(1);
    const prompt = runAgentStep.mock.calls[0][0].prompt as string;
    expect(prompt).toContain('hub payload line');
    expect(runToolStep.mock.invocationCallOrder[0]).toBeLessThan(
      runAgentStep.mock.invocationCallOrder[0]
    );
  });

  it('re-runs a failed tool step after timeline reset on same run', async () => {
    const checkpoints = createMemoryCheckpoints();
    let toolCalls = 0;
    const runToolStep = vi.fn(async () => {
      toolCalls += 1;
      if (toolCalls === 1) {
        throw new Error('tool blew up');
      }
      return {
        canonicalToolName: 'mcp__Hub__ping',
        args: { limit: 3 },
        summary: 'recovered',
        preview: { ok: true },
      };
    });
    const runAgentStep = vi.fn(async () => ({ sessionId: 's1', summary: 'done' }));

    const api: WorkflowExecutorApi = {
      runToolStep,
      runAgentStep,
      requestApproval: async () => 'allow',
      requestUserInput: async () => ({ kind: 'submitted', answers: {} }),
    };

    const executor = new WorkflowExecutor(checkpoints, api);
    const wf = graphDef();
    const first = await executor.startWorkflow(wf, { executionGraph: wf.graph });
    expect(first.status).toBe('failed');
    expect(runToolStep).toHaveBeenCalledTimes(1);

    const failedRun = checkpoints.get(first.runId)!;
    const order = topologicalOrder(wf.graph);
    const steps = getWorkflowRunSteps(failedRun.payload);
    const resetSteps = resetWorkflowStepsFrom(steps, order, 'tool_1');
    const payload = payloadAfterRetryFrom(
      { ...failedRun.payload, steps: resetSteps },
      'tool_1',
      order
    );
    checkpoints.checkpoint(first.runId, 'tool_1', { ...payload, steps: resetSteps }, 'running');
    checkpoints.resume(first.runId);

    const second = await executor.startWorkflow(wf, {
      resumeRunId: first.runId,
      fromStepId: 'tool_1',
      executionGraph: wf.graph,
    });
    expect(second.runId).toBe(first.runId);
    expect(second.status).toBe('completed');
    expect(runToolStep).toHaveBeenCalledTimes(2);
  });
});
