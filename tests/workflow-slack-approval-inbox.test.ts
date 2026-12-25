import { describe, expect, it } from 'vitest';
import { buildWorkflowApprovalBlocks } from '../src/main/workflows/workflow-slack-approval-inbox';

describe('workflow-slack-approval-inbox', () => {
  it('buildWorkflowApprovalBlocks includes link buttons', () => {
    const blocks = buildWorkflowApprovalBlocks({
      workflowName: 'Daily digest',
      runId: 'run_abc12345',
      message: 'Post summary to #growth',
      links: {
        allow: 'york://workflow-hitl?t=allow',
        deny: 'york://workflow-hitl?t=deny',
      },
    });
    const actions = blocks.find((b) => b.type === 'actions');
    expect(actions?.type).toBe('actions');
    if (actions?.type === 'actions') {
      expect(actions.elements.length).toBeGreaterThanOrEqual(2);
      expect(actions.elements[0]?.type).toBe('button');
    }
  });
});
