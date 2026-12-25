import { describe, expect, it } from 'vitest';
import type { CheckpointRun } from '../src/shared/orchestration';
import {
  assessWorkflowResume,
  assessWorkflowRetryFromStep,
  assertWorkflowRunnableTriggers,
  cloneWorkflowGraph,
  parseWorkflowGraphSnapshot,
  payloadAfterRetryFrom,
  resetWorkflowStepsFrom,
  workflowWaitResolved,
} from '../src/shared/workflow-run';
import {
  WORKFLOW_SCHEMA_VERSION,
  createEmptyWorkflowGraph,
  topologicalOrder,
  type WorkflowRunStep,
} from '../src/shared/workflows';

function baseRun(overrides: Partial<CheckpointRun> = {}): CheckpointRun {
  const now = Date.now();
  return {
    id: 'run_1',
    kind: 'workflow',
    stepId: 'agent_1',
    status: 'running',
    payload: {},
    error: null,
    costUsd: null,
    sessionId: null,
    sourceId: 'wf_1',
    title: 'Test',
    stuckSummary: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    ...overrides,
  };
}

describe('workflow-run helpers', () => {
  it('parseWorkflowGraphSnapshot returns graph when present', () => {
    const graph = createEmptyWorkflowGraph();
    const parsed = parseWorkflowGraphSnapshot({ graphSnapshot: graph });
    expect(parsed?.nodes.length).toBe(graph.nodes.length);
  });

  it('assertWorkflowRunnableTriggers rejects empty channel trigger', () => {
    const graph = createEmptyWorkflowGraph();
    const trigger = graph.nodes[0];
    if (trigger.type === 'trigger') {
      trigger.trigger = 'channel';
      trigger.channel = '';
    }
    expect(() => assertWorkflowRunnableTriggers(graph)).toThrow(/Slack channel/);
  });

  it('assessWorkflowResume fails legacy runs without snapshot', () => {
    const verdict = assessWorkflowResume(baseRun({ payload: { steps: [] } }));
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toMatch(/no frozen graph snapshot/i);
  });

  it('assessWorkflowResume fails interrupted side-effecting step', () => {
    const graph = cloneWorkflowGraph(createEmptyWorkflowGraph());
    graph.nodes.push({
      id: 'agent_1',
      type: 'agent',
      label: 'A',
      prompt: 'do',
    });
    const verdict = assessWorkflowResume(
      baseRun({
        stepId: 'agent_1',
        payload: {
          graphSnapshot: graph,
          steps: [
            {
              nodeId: 'agent_1',
              label: 'A',
              type: 'agent',
              status: 'running',
            },
          ],
        },
      })
    );
    expect(verdict.ok).toBe(false);
  });

  it('workflowWaitResolved reads resolution map', () => {
    const payload = {
      waitResolved: {
        n1: { at: 1, kind: 'input' as const },
      },
    };
    expect(workflowWaitResolved(payload, 'n1')?.kind).toBe('input');
    expect(workflowWaitResolved(payload, 'n2')).toBeNull();
  });

  it('cloneWorkflowGraph preserves version', () => {
    const g = createEmptyWorkflowGraph();
    expect(cloneWorkflowGraph(g).version).toBe(WORKFLOW_SCHEMA_VERSION);
  });
});
