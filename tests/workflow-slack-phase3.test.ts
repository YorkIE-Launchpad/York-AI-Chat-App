import { describe, expect, it } from 'vitest';
import {
  WORKFLOW_SLACK_NOTIFY_PREFIX,
  assertSlackChannelTriggerRef,
  buildSlackMessageDedupeKey,
  isSlackChannelTarget,
  slackMessageTriggersWorkflow,
} from '../src/shared/workflow-slack';
import { computeNextCronRunAt, formatCronNextRunLabel } from '../src/shared/workflow-schedule-time';
import { WorkflowChannelTriggerService } from '../src/main/workflows/workflow-channel-trigger';
import { createEmptyWorkflowGraph } from '../src/shared/workflows';
import { assertWorkflowRunnableTriggers } from '../src/shared/workflow-run';

describe('workflow-slack shared', () => {
  it('assertSlackChannelTriggerRef rejects email-style targets', () => {
    expect(() => assertSlackChannelTriggerRef('')).toThrow(/Slack channel/);
    expect(() => assertSlackChannelTriggerRef('email')).toThrow(/Only Slack/);
  });

  it('detects slack notify targets', () => {
    expect(isSlackChannelTarget('slack')).toBe(true);
    expect(isSlackChannelTarget('#alerts')).toBe(true);
    expect(isSlackChannelTarget('C01234567')).toBe(true);
    expect(isSlackChannelTarget('local')).toBe(false);
  });

  it('loop marker blocks trigger on notify posts', () => {
    expect(slackMessageTriggersWorkflow(`${WORKFLOW_SLACK_NOTIFY_PREFIX}\nhello`)).toBe(false);
    expect(slackMessageTriggersWorkflow('run the standup bot')).toBe(true);
  });

  it('buildSlackMessageDedupeKey is stable', () => {
    const key = buildSlackMessageDedupeKey({
      teamId: 'T1',
      channelId: 'C1',
      messageTs: '123.456',
    });
    expect(key).toBe('T1:C1:123.456');
  });
});

describe('workflow schedule time', () => {
  it('computeNextCronRunAt returns a future timestamp', () => {
    const now = Date.UTC(2026, 0, 1, 10, 0, 0);
    const next = computeNextCronRunAt(['09:00', '15:30'], [1, 2, 3, 4, 5], now);
    expect(next).not.toBeNull();
    expect(next!).toBeGreaterThan(now);
    const label = formatCronNextRunLabel(next!, now);
    expect(label).toBeTruthy();
  });
});

describe('WorkflowChannelTriggerService', () => {
  it('dedupes duplicate Slack events', async () => {
    const runs: string[] = [];
    const service = new WorkflowChannelTriggerService();
    const graph = createEmptyWorkflowGraph();
    const trigger = graph.nodes[0];
    if (trigger.type === 'trigger') {
      trigger.trigger = 'channel';
      trigger.channel = 'CCHAN123';
    }
    service.configure({
      isSlackConnected: () => true,
      getSlackTeamId: () => 'TTEAM',
      getSlackAccountId: () => 'UBOT',
      getAccessToken: async () => 'xoxp-test',
      isWorkspaceAllowed: () => true,
      onRunWorkflow: async (req) => {
        runs.push(req.workflowId);
      },
    });
    await service.syncWorkflow({
      id: 'wf-1',
      name: 'Test',
      description: '',
      status: 'enabled',
      graph,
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
    });

    const event = {
      teamId: 'TTEAM',
      channelId: 'CCHAN123',
      channelRef: 'CCHAN123',
      messageTs: '1.1',
      text: 'hello team',
      userId: 'UOTHER',
      dedupeKey: 'TTEAM:CCHAN123:1.1',
    };
    await service.handleInboundMessage(event);
    await service.handleInboundMessage(event);
    expect(runs).toEqual(['wf-1']);
  });

  it('ignores self posts, notify-prefix messages, and wrong team', async () => {
    const runs: string[] = [];
    const service = new WorkflowChannelTriggerService();
    const graph = createEmptyWorkflowGraph();
    const trigger = graph.nodes[0];
    if (trigger.type === 'trigger') {
      trigger.trigger = 'channel';
      trigger.channel = 'CCHAN123';
    }
    service.configure({
      isSlackConnected: () => true,
      getSlackTeamId: () => 'TTEAM',
      getSlackAccountId: () => 'UBOT',
      getAccessToken: async () => 'xoxp-test',
      isWorkspaceAllowed: () => true,
      onRunWorkflow: async (req) => {
        runs.push(req.workflowId);
      },
    });
    await service.syncWorkflow({
      id: 'wf-2',
      name: 'Test',
      description: '',
      status: 'enabled',
      graph,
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
    });

    const base = {
      channelId: 'CCHAN123',
      channelRef: 'CCHAN123',
      messageTs: '2.2',
      dedupeKey: 'TTEAM:CCHAN123:2.2',
    };
    await service.handleInboundMessage({
      ...base,
      teamId: 'TTEAM',
      text: 'hello',
      userId: 'UBOT',
    });
    await service.handleInboundMessage({
      ...base,
      teamId: 'TTEAM',
      text: `${WORKFLOW_SLACK_NOTIFY_PREFIX} done`,
      userId: 'UOTHER',
      dedupeKey: 'TTEAM:CCHAN123:2.3',
    });
    await service.handleInboundMessage({
      ...base,
      teamId: 'TWRONG',
      text: 'hello',
      userId: 'UOTHER',
      dedupeKey: 'TWRONG:CCHAN123:2.4',
    });
    expect(runs).toEqual([]);
  });

  it('assertWorkflowRunnableTriggers accepts slack channel refs', () => {
    const graph = createEmptyWorkflowGraph();
    const trigger = graph.nodes[0];
    if (trigger.type === 'trigger') {
      trigger.trigger = 'channel';
      trigger.channel = '#releases';
    }
    expect(() => assertWorkflowRunnableTriggers(graph)).not.toThrow();
  });
});
