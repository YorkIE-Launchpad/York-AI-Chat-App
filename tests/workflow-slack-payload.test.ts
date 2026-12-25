import { describe, expect, it } from 'vitest';
import {
  formatWorkflowSlackTriggerLabel,
  parseWorkflowApprovalSlackRef,
  parseWorkflowSlackTrigger,
} from '../src/shared/workflow-slack';

describe('workflow slack payload helpers', () => {
  it('parseWorkflowSlackTrigger round-trips', () => {
    const ctx = {
      teamId: 'T1',
      channelId: 'C1',
      channelRef: '#standup',
      messageTs: '123.456',
      text: 'run this',
      userId: 'U1',
    };
    const parsed = parseWorkflowSlackTrigger({ slackTrigger: ctx, triggerSource: 'slack_channel' });
    expect(parsed).toEqual(ctx);
    expect(formatWorkflowSlackTriggerLabel(ctx)).toBe('Slack #standup');
  });

  it('parseWorkflowApprovalSlackRef requires channel and ts', () => {
    expect(
      parseWorkflowApprovalSlackRef({
        approvalSlack: { channelId: 'C1', messageTs: '9.9', threadTs: '1.1' },
      })
    ).toEqual({ channelId: 'C1', messageTs: '9.9', threadTs: '1.1' });
    expect(parseWorkflowApprovalSlackRef({ approvalSlack: { channelId: 'C1' } })).toBeNull();
  });
});
