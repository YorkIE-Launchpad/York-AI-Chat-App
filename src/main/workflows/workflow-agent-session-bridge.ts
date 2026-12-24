/**
 * In-memory map from workflow agent chat sessions to their parent checkpoint run.
 * Used so chat Stop and automation Cancel stay in sync.
 */
import { sessionIdsFromWorkflowRun } from '../../shared/workflow-graph-edit';

const agentSessionToRunId = new Map<string, string>();

export function linkWorkflowAgentSession(runId: string, sessionId: string): void {
  const rid = runId.trim();
  const sid = sessionId.trim();
  if (!rid || !sid) return;
  agentSessionToRunId.set(sid, rid);
}

export function unlinkWorkflowAgentSession(sessionId: string): void {
  agentSessionToRunId.delete(sessionId.trim());
}

export function workflowRunIdForAgentSession(sessionId: string): string | undefined {
  return agentSessionToRunId.get(sessionId.trim());
}

export function linkedAgentSessionIdsForRun(runId: string): string[] {
  const rid = runId.trim();
  const out: string[] = [];
  for (const [sessionId, mappedRunId] of agentSessionToRunId) {
    if (mappedRunId === rid) out.push(sessionId);
  }
  return out;
}

export function collectWorkflowAgentSessionIds(run: {
  id: string;
  payload: { sessionId?: unknown; steps?: unknown };
}): string[] {
  const fromPayload = sessionIdsFromWorkflowRun(run.payload);
  const fromLinks = linkedAgentSessionIdsForRun(run.id);
  return Array.from(new Set([...fromPayload, ...fromLinks]));
}

/** Test helper */
export function resetWorkflowAgentSessionBridgeForTests(): void {
  agentSessionToRunId.clear();
}
