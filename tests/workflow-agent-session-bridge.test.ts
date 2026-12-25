import { describe, expect, it, beforeEach } from 'vitest';
import {
  collectWorkflowAgentSessionIds,
  linkWorkflowAgentSession,
  linkedAgentSessionIdsForRun,
  resetWorkflowAgentSessionBridgeForTests,
  unlinkWorkflowAgentSession,
  workflowRunIdForAgentSession,
} from '../src/main/workflows/workflow-agent-session-bridge';

describe('workflow-agent-session-bridge', () => {
  beforeEach(() => {
    resetWorkflowAgentSessionBridgeForTests();
  });

  it('links and resolves agent session to run id', () => {
    linkWorkflowAgentSession('run_a', 'sess_1');
    expect(workflowRunIdForAgentSession('sess_1')).toBe('run_a');
    unlinkWorkflowAgentSession('sess_1');
    expect(workflowRunIdForAgentSession('sess_1')).toBeUndefined();
  });

  it('collectWorkflowAgentSessionIds merges payload steps and live links', () => {
    linkWorkflowAgentSession('run_1', 'sess_live');
    const ids = collectWorkflowAgentSessionIds({
      id: 'run_1',
      payload: {
        sessionId: 'sess_payload',
        steps: [{ output: { sessionId: 'sess_step' } }],
      },
    });
    expect(ids.sort()).toEqual(['sess_live', 'sess_payload', 'sess_step'].sort());
    expect(linkedAgentSessionIdsForRun('run_1')).toEqual(['sess_live']);
  });
});
