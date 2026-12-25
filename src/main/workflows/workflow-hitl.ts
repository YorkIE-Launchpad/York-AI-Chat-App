/**
 * Durable workflow human-in-the-loop helpers (payload markers + idempotent resolve).
 */
import type { CheckpointService } from '../orchestration/checkpoint-service';
import type { WorkflowInputField } from '../../shared/workflows';
import {
  workflowWaitResolved,
  type WorkflowWaitResolution,
  type WorkflowWaitToken,
} from '../../shared/workflow-run';

export function persistWorkflowWaitToken(
  checkpoints: CheckpointService,
  runId: string,
  stepId: string,
  token: WorkflowWaitToken,
  extra?: Record<string, unknown>,
  status?: 'paused_for_approval' | 'paused_for_input'
): void {
  checkpoints.checkpoint(
    runId,
    stepId,
    {
      waitToken: token,
      ...extra,
    },
    status
  );
}

export function markWorkflowWaitResolved(
  checkpoints: CheckpointService,
  runId: string,
  nodeId: string,
  resolution: WorkflowWaitResolution
): boolean {
  const run = checkpoints.get(runId);
  if (!run) return false;
  if (workflowWaitResolved(run.payload, nodeId)) return false;
  const prev =
    run.payload.waitResolved && typeof run.payload.waitResolved === 'object'
      ? { ...(run.payload.waitResolved as Record<string, WorkflowWaitResolution>) }
      : {};
  prev[nodeId] = resolution;
  checkpoints.checkpoint(runId, run.stepId, { waitResolved: prev });
  return true;
}

export function isWorkflowInputAlreadyResolved(
  checkpoints: CheckpointService,
  runId: string,
  nodeId: string
): boolean {
  const run = checkpoints.get(runId);
  if (!run) return false;
  return Boolean(workflowWaitResolved(run.payload, nodeId));
}

export function readWorkflowInputFieldsFromPayload(
  payload: Record<string, unknown>
): WorkflowInputField[] {
  const raw = payload.inputFields;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (f): f is WorkflowInputField =>
      typeof f === 'object' &&
      f !== null &&
      typeof (f as WorkflowInputField).key === 'string' &&
      typeof (f as WorkflowInputField).label === 'string'
  );
}
