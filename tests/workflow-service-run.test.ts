import { existsSync, unlinkSync } from 'fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, initDatabase } from '../src/main/db/database';
import { CheckpointService } from '../src/main/orchestration/checkpoint-service';
import { WorkflowService } from '../src/main/workflows/workflow-service';
import type { WorkflowExecutorApi } from '../src/main/workflows/workflow-executor';
import { createEmptyWorkflowGraph, topologicalOrder } from '../src/shared/workflows';
import { cloneWorkflowGraph } from '../src/shared/workflow-run';

const stubApi: WorkflowExecutorApi = {
  runAgentStep: vi.fn().mockResolvedValue({ sessionId: 's1', summary: 'ok' }),
  runToolStep: vi.fn().mockResolvedValue({
    canonicalToolName: 'mcp__test__ping',
    args: {},
    summary: 'pong',
    preview: { ok: true },
  }),
  requestApproval: vi.fn().mockResolvedValue('allow'),
  requestUserInput: vi.fn().mockResolvedValue({ kind: 'submitted', answers: {} }),
};

const TEST_DB = '/tmp/york-ie-test/data/york-ie.db';

describe('WorkflowService.run (Phase 1)', () => {
  beforeEach(() => {
    closeDatabase();
    if (existsSync(TEST_DB)) unlinkSync(TEST_DB);
  });

  afterEach(() => {
    closeDatabase();
  });

  it('returns alreadyRunning when an active checkpoint exists for the workflow', async () => {
    const db = initDatabase();
    const checkpoints = new CheckpointService(db);
    const service = new WorkflowService(db, checkpoints);
    service.configureExecutor(stubApi);

    const wf = service.create({
      name: 'Mutex test',
      status: 'enabled',
      graph: createEmptyWorkflowGraph(),
    });

    const held = checkpoints.startRunExclusive({
      kind: 'workflow',
      sourceId: wf.id,
      stepId: 'trigger',
      title: wf.name,
      payload: { workflowId: wf.id, graphSnapshot: wf.graph, definitionUpdatedAt: wf.updatedAt },
    });
    expect(held.ok).toBe(true);

    const blocked = await service.run(wf.id);
    expect(blocked.alreadyRunning).toBe(true);
    expect(blocked.runId).toBe(held.ok ? held.run.id : '');
  });

  it('requires confirmDraft for draft workflows', async () => {
    const db = initDatabase();
    const checkpoints = new CheckpointService(db);
    const service = new WorkflowService(db, checkpoints);
    service.configureExecutor(stubApi);

    const wf = service.create({
      name: 'Draft',
      status: 'draft',
      graph: createEmptyWorkflowGraph(),
    });

    await expect(service.run(wf.id)).rejects.toThrow(/DRAFT_RUN_CONFIRM/);
  });

  it('blocks enable when channel trigger uses unsupported email ref', async () => {
    const db = initDatabase();
    const checkpoints = new CheckpointService(db);
    const service = new WorkflowService(db, checkpoints);

    const graph = createEmptyWorkflowGraph();
    const trigger = graph.nodes[0];
    if (trigger.type === 'trigger') {
      trigger.trigger = 'channel';
      trigger.channel = 'email';
    }

    const wf = service.create({
      name: 'Channel draft',
      status: 'draft',
      graph,
    });

    await expect(service.update(wf.id, { status: 'enabled' })).rejects.toThrow(/Only Slack/);
  });

  it('retryRunFromStep rejects when another run is active for the workflow', async () => {
    const db = initDatabase();
    const checkpoints = new CheckpointService(db);
    const service = new WorkflowService(db, checkpoints);
    service.configureExecutor(stubApi);

    const graph = cloneWorkflowGraph(createEmptyWorkflowGraph());
    graph.nodes.push({
      id: 'tool_1',
      type: 'tool',
      label: 'Ping',
      toolName: 'mcp__test__ping',
    });
    graph.edges.push({ id: 'e1', from: 'trigger_1', to: 'tool_1' });

    const wf = service.create({
      name: 'Retry mutex',
      status: 'enabled',
      graph,
    });

    const order = topologicalOrder(graph);
    const failed = checkpoints.startRun({
      kind: 'workflow',
      sourceId: wf.id,
      stepId: 'tool_1',
      title: wf.name,
      payload: {
        workflowId: wf.id,
        graphSnapshot: graph,
        steps: order.map((id) => {
          const node = graph.nodes.find((n) => n.id === id)!;
          return {
            nodeId: id,
            label: node.label || node.type,
            type: node.type,
            status:
              node.type === 'trigger'
                ? ('skipped' as const)
                : id === 'tool_1'
                  ? ('failed' as const)
                  : ('pending' as const),
          };
        }),
      },
    });
    checkpoints.fail(failed.id, 'tool failed');

    const active = checkpoints.startRunExclusive({
      kind: 'workflow',
      sourceId: wf.id,
      stepId: 'trigger',
      title: wf.name,
      payload: { workflowId: wf.id, graphSnapshot: graph, definitionUpdatedAt: wf.updatedAt },
    });
    expect(active.ok).toBe(true);

    await expect(service.retryRunFromStep(failed.id, 'tool_1')).rejects.toThrow(
      /Another run is active/
    );
  });
});
