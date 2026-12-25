/**
 * Workflow run payload helpers — snapshots, HITL tokens, safe resume (Phase 1).
 */
import type { CheckpointPayload, CheckpointRun } from './orchestration';
import type { WorkflowGraph, WorkflowNode, WorkflowNodeType } from './workflows';
import {
  WORKFLOW_SCHEMA_VERSION,
  getWorkflowRunSteps,
  topologicalOrder,
  type WorkflowRunStep,
} from './workflows';
import { assertSlackChannelTriggerRef } from './workflow-slack';

export interface WorkflowWaitToken {
  kind: 'approval' | 'input';
  nodeId: string;
  createdAt: number;
}

export interface WorkflowWaitResolution {
  at: number;
  kind: 'approval' | 'input';
  decision?: 'allow' | 'deny';
}

export interface WorkflowRunStartResult {
  runId: string;
  status: string;
  alreadyRunning?: boolean;
}

const SIDE_EFFECTING: WorkflowNodeType[] = ['agent', 'tool'];

export function isSideEffectingWorkflowNode(
  node: Pick<WorkflowNode, 'type'> | null | undefined
): boolean {
  if (!node) return false;
  return SIDE_EFFECTING.includes(node.type);
}

export function parseWorkflowGraphSnapshot(payload: CheckpointPayload): WorkflowGraph | null {
  const raw = payload.graphSnapshot;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const g = raw as WorkflowGraph;
  if (!Array.isArray(g.nodes) || !Array.isArray(g.edges)) return null;
  return {
    version: WORKFLOW_SCHEMA_VERSION,
    nodes: g.nodes,
    edges: g.edges,
  };
}

export function workflowDefinitionUpdatedAt(payload: CheckpointPayload): number | null {
  const v = payload.definitionUpdatedAt;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function workflowWaitToken(payload: CheckpointPayload): WorkflowWaitToken | null {
  const raw = payload.waitToken;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const t = raw as WorkflowWaitToken;
  if (t.kind !== 'approval' && t.kind !== 'input') return null;
  if (typeof t.nodeId !== 'string' || !t.nodeId.trim()) return null;
  if (typeof t.createdAt !== 'number') return null;
  return t;
}

export function workflowWaitResolved(
  payload: CheckpointPayload,
  nodeId: string
): WorkflowWaitResolution | null {
  const raw = payload.waitResolved;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entry = (raw as Record<string, unknown>)[nodeId];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const r = entry as WorkflowWaitResolution;
  if (r.kind !== 'approval' && r.kind !== 'input') return null;
  if (typeof r.at !== 'number') return null;
  return r;
}

export function assertWorkflowRunnableTriggers(graph: WorkflowGraph): void {
  const trigger = graph.nodes.find((n) => n.type === 'trigger');
  if (trigger?.type === 'trigger' && trigger.trigger === 'channel') {
    assertSlackChannelTriggerRef(trigger.channel);
  }
}

export type WorkflowResumeVerdict =
  | { ok: true; graph: WorkflowGraph }
  | { ok: false; reason: string };

export function assessWorkflowResume(run: CheckpointRun): WorkflowResumeVerdict {
  const graph = parseWorkflowGraphSnapshot(run.payload);
  if (!graph) {
    return {
      ok: false,
      reason:
        'This run has no frozen graph snapshot and cannot be resumed safely. Cancel it and start a new run.',
    };
  }

  const steps = getWorkflowRunSteps(run.payload);
  const stepId = typeof run.stepId === 'string' && run.stepId.trim() ? run.stepId : 'trigger';
  const step = steps.find((s) => s.nodeId === stepId);
  const node = graph.nodes.find((n) => n.id === stepId);

  if (step?.status === 'running' && isSideEffectingWorkflowNode(node)) {
    return {
      ok: false,
      reason:
        'This step was interrupted during an agent or tool action. It cannot be retried automatically. Cancel the run and start a new one.',
    };
  }

  if (run.status === 'running' && step?.status === 'running' && isSideEffectingWorkflowNode(node)) {
    return {
      ok: false,
      reason:
        'Run is still marked active on a side-effecting step after a crash. Cancel and start a new run.',
    };
  }

  return { ok: true, graph };
}

export type WorkflowRetryVerdict =
  | { ok: true; graph: WorkflowGraph; order: string[] }
  | { ok: false; reason: string };

const RETRYABLE_TERMINAL: CheckpointRun['status'][] = ['failed', 'cancelled', 'stuck'];

/** Whether a finished run may retry execution from a specific step (same run id). */
export function assessWorkflowRetryFromStep(
  run: CheckpointRun,
  fromNodeId: string
): WorkflowRetryVerdict {
  if (run.status === 'running') {
    return {
      ok: false,
      reason:
        'This run is still active. Cancel it or wait for it to finish before retrying a step.',
    };
  }

  if (run.status === 'completed') {
    return {
      ok: false,
      reason: 'This run already completed. Start a new run instead of retrying a step.',
    };
  }

  const graph = parseWorkflowGraphSnapshot(run.payload);
  if (!graph) {
    return {
      ok: false,
      reason:
        'This run has no frozen graph snapshot and cannot be retried safely. Start a new run.',
    };
  }

  const order = topologicalOrder(graph);
  const fromIndex = order.indexOf(fromNodeId);
  if (fromIndex < 0) {
    return { ok: false, reason: "That step is not part of this run's frozen graph." };
  }

  const fromNode = graph.nodes.find((n) => n.id === fromNodeId);
  if (fromNode?.type === 'trigger') {
    return {
      ok: false,
      reason: 'Retry from the trigger is not supported. Retry from the first action step instead.',
    };
  }

  const paused = run.status === 'paused_for_approval' || run.status === 'paused_for_input';
  if (paused) {
    const waitAt =
      workflowWaitToken(run.payload)?.nodeId ?? (typeof run.stepId === 'string' ? run.stepId : '');
    if (fromNodeId !== waitAt) {
      return {
        ok: false,
        reason:
          'This run is waiting for input or approval on another step. Resolve or cancel that step first.',
      };
    }
  } else if (!RETRYABLE_TERMINAL.includes(run.status)) {
    return {
      ok: false,
      reason: 'This run cannot be retried from a step in its current state.',
    };
  }

  const steps = getWorkflowRunSteps(run.payload);
  const targetStep = steps.find((s) => s.nodeId === fromNodeId);
  const targetNode = graph.nodes.find((n) => n.id === fromNodeId);

  if (targetStep?.status === 'running' && isSideEffectingWorkflowNode(targetNode)) {
    return {
      ok: false,
      reason:
        'This step was interrupted during an agent or tool action. Cancel the run and start a new one.',
    };
  }

  for (let i = 0; i < fromIndex; i += 1) {
    const id = order[i]!;
    const node = graph.nodes.find((n) => n.id === id);
    if (node?.type === 'trigger') continue;
    const upstream = steps.find((s) => s.nodeId === id);
    if (!upstream) continue;
    if (upstream.status !== 'success' && upstream.status !== 'skipped') {
      return {
        ok: false,
        reason:
          'An earlier step did not finish successfully. Retry from that step or start a new run.',
      };
    }
  }

  return { ok: true, graph, order };
}

/** Reset timeline from a step onward so it can execute again. */
export function resetWorkflowStepsFrom(
  steps: WorkflowRunStep[],
  order: string[],
  fromNodeId: string
): WorkflowRunStep[] {
  const fromIndex = order.indexOf(fromNodeId);
  if (fromIndex < 0) return steps;
  const downstream = new Set(order.slice(fromIndex));
  return steps.map((step) => {
    if (!downstream.has(step.nodeId)) return step;
    return {
      ...step,
      status: 'pending' as const,
      summary: undefined,
      output: undefined,
      error: undefined,
      startedAt: undefined,
      finishedAt: undefined,
    };
  });
}

function orderIndexFrom(order: string[], nodeId: string): number {
  const idx = order.indexOf(nodeId);
  return idx >= 0 ? idx : Number.MAX_SAFE_INTEGER;
}

/** Strip wait metadata and run error when rewinding execution from a step. */
export function payloadAfterRetryFrom(
  payload: CheckpointPayload,
  fromNodeId: string,
  order: string[]
): CheckpointPayload {
  const fromIndex = orderIndexFrom(order, fromNodeId);
  const next: CheckpointPayload = { ...payload };
  delete next.error;

  const token = workflowWaitToken(payload);
  if (token && orderIndexFrom(order, token.nodeId) >= fromIndex) {
    delete next.waitToken;
    delete next.approvalMessage;
    delete next.inputPrompt;
    delete next.inputFields;
  }

  const rawResolved = payload.waitResolved;
  if (rawResolved && typeof rawResolved === 'object' && !Array.isArray(rawResolved)) {
    const resolved = { ...(rawResolved as Record<string, unknown>) };
    let changed = false;
    for (const nodeId of Object.keys(resolved)) {
      if (orderIndexFrom(order, nodeId) >= fromIndex) {
        delete resolved[nodeId];
        changed = true;
      }
    }
    if (changed) {
      next.waitResolved = Object.keys(resolved).length > 0 ? resolved : undefined;
    }
  }

  for (const nodeId of order.slice(fromIndex)) {
    delete next[`node_${nodeId}`];
  }

  return next;
}

export function cloneWorkflowGraph(graph: WorkflowGraph): WorkflowGraph {
  return {
    version: graph.version ?? WORKFLOW_SCHEMA_VERSION,
    nodes: graph.nodes.map((n) => ({ ...n })),
    edges: graph.edges.map((e) => ({ ...e })),
  };
}
