import { describe, expect, it } from 'vitest';
import {
  buildWorkflowHitlDeepLink,
  parseWorkflowHitlDeepLink,
  signWorkflowHitlToken,
  verifyWorkflowHitlToken,
  WORKFLOW_HITL_TOKEN_TTL_MS,
} from '../src/shared/workflow-slack-approval';

const SECRET = 'test-secret-key-for-hmac-only';

describe('workflow-slack-approval tokens', () => {
  it('signs and verifies allow token', () => {
    const exp = Date.now() + WORKFLOW_HITL_TOKEN_TTL_MS;
    const token = signWorkflowHitlToken(
      { runId: 'run_1', nodeId: 'approval_1', decision: 'allow', exp },
      SECRET
    );
    const url = buildWorkflowHitlDeepLink(token);
    const extracted = parseWorkflowHitlDeepLink(url);
    expect(extracted).toBe(token);
    expect(verifyWorkflowHitlToken(token, SECRET, exp - 1)).toEqual({
      runId: 'run_1',
      nodeId: 'approval_1',
      decision: 'allow',
      exp,
    });
  });

  it('rejects tampered signature', () => {
    const exp = Date.now() + 60_000;
    const token = signWorkflowHitlToken(
      { runId: 'run_1', nodeId: 'n1', decision: 'deny', exp },
      SECRET
    );
    const parts = token.split('.');
    parts[2] = 'deadbeef'.repeat(8);
    expect(verifyWorkflowHitlToken(parts.join('.'), SECRET, exp)).toBeNull();
  });

  it('rejects expired token', () => {
    const exp = Date.now() - 1;
    const token = signWorkflowHitlToken(
      { runId: 'run_1', nodeId: 'n1', decision: 'allow', exp },
      SECRET
    );
    expect(verifyWorkflowHitlToken(token, SECRET, Date.now())).toBeNull();
  });
});
