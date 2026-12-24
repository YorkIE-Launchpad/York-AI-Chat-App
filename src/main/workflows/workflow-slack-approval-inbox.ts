/**
 * Post and update Slack approval threads for workflow HITL (Feature #2).
 */
import { WebClient } from '@slack/web-api';
import type { KnownBlock } from '@slack/web-api';
import {
  buildWorkflowHitlDeepLink,
  signWorkflowHitlToken,
  WORKFLOW_HITL_TOKEN_TTL_MS,
  type WorkflowHitlLinkDecision,
} from '../../shared/workflow-slack-approval';
import type {
  WorkflowApprovalSlackRef,
  WorkflowSlackTriggerContext,
} from '../../shared/workflow-slack';
import {
  isSlackMissingScopeError,
  sendSlackUserNotification,
  type SlackUserNotifyAuth,
} from '../notifications/slack-user-notify';
import { getWorkflowApprovalLinkSecret } from './workflow-approval-link-secret';
import { logWarn } from '../utils/logger';

export interface WorkflowSlackApprovalInboxDeps {
  auth: SlackUserNotifyAuth;
}

export function buildWorkflowApprovalBlocks(input: {
  workflowName: string;
  runId: string;
  message: string;
  links: Partial<Record<WorkflowHitlLinkDecision, string>>;
}): KnownBlock[] {
  const summary = input.message.trim() || 'This automation needs your approval to continue.';
  const blocks: KnownBlock[] = [
    {
      type: 'header',
      text: { type: 'plain_text', text: `Approval needed · ${input.workflowName}`, emoji: true },
    },
    {
      type: 'section',
      text: { type: 'mrkdwn', text: summary },
    },
    {
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `Run \`${input.runId.slice(0, 8)}\` · Open *GrowthOS* on this computer to complete actions.`,
        },
      ],
    },
  ];

  const buttons: Array<{
    type: 'button';
    text: { type: 'plain_text'; text: string; emoji?: boolean };
    url: string;
    style?: 'primary' | 'danger';
  }> = [];
  const add = (text: string, url: string | undefined, style?: 'primary' | 'danger') => {
    if (!url) return;
    buttons.push({
      type: 'button',
      text: { type: 'plain_text', text, emoji: true },
      url,
      ...(style ? { style } : {}),
    });
  };
  add('Approve run', input.links.allow, 'primary');
  add('Reject', input.links.deny, 'danger');
  add('Snooze', input.links.snooze);
  add('Open in GrowthOS', input.links.open);

  if (buttons.length > 0) {
    blocks.push({ type: 'actions', elements: buttons } as KnownBlock);
  }
  return blocks;
}

function signLink(runId: string, nodeId: string, decision: WorkflowHitlLinkDecision): string {
  const secret = getWorkflowApprovalLinkSecret();
  const token = signWorkflowHitlToken(
    {
      runId,
      nodeId,
      decision,
      exp: Date.now() + WORKFLOW_HITL_TOKEN_TTL_MS,
    },
    secret
  );
  return buildWorkflowHitlDeepLink(token);
}

export async function postWorkflowApprovalSlackThread(input: {
  deps: WorkflowSlackApprovalInboxDeps;
  runId: string;
  nodeId: string;
  workflowName: string;
  message: string;
  slackTrigger: WorkflowSlackTriggerContext | null;
}): Promise<WorkflowApprovalSlackRef | null> {
  if (!input.deps.auth.isConnected()) return null;

  const links = {
    allow: signLink(input.runId, input.nodeId, 'allow'),
    deny: signLink(input.runId, input.nodeId, 'deny'),
    snooze: signLink(input.runId, input.nodeId, 'snooze'),
    open: signLink(input.runId, input.nodeId, 'open'),
  };
  const blocks = buildWorkflowApprovalBlocks({
    workflowName: input.workflowName,
    runId: input.runId,
    message: input.message,
    links,
  });
  const fallback = `Approval needed for ${input.workflowName}`;

  if (input.slackTrigger) {
    try {
      const token = (await input.deps.auth.getToken()).accessToken;
      const client = new WebClient(token);
      const threadTs = input.slackTrigger.messageTs;
      const result = await client.chat.postMessage({
        channel: input.slackTrigger.channelId,
        thread_ts: threadTs,
        text: fallback,
        blocks,
        mrkdwn: true,
      });
      const messageTs = result.ts;
      if (!messageTs) return null;
      return {
        channelId: input.slackTrigger.channelId,
        messageTs,
        threadTs,
      };
    } catch (error) {
      logWarn('[WorkflowSlackApproval] Thread post failed:', error);
      if (isSlackMissingScopeError(error)) return null;
    }
  }

  try {
    const token = (await input.deps.auth.getToken()).accessToken;
    const client = new WebClient(token);
    const accountId = input.deps.auth.getAccountId();
    if (!accountId) {
      const dm = await sendSlackUserNotification(
        { title: 'Workflow approval', body: `${input.workflowName}: ${input.message}` },
        { auth: input.deps.auth }
      );
      if (dm.status !== 'sent') return null;
      return null;
    }
    const opened = await client.conversations.open({ users: accountId });
    const channelId = opened.channel?.id;
    if (!channelId) return null;
    const result = await client.chat.postMessage({
      channel: channelId,
      text: fallback,
      blocks,
      mrkdwn: true,
    });
    const messageTs = result.ts;
    if (!messageTs) return null;
    return { channelId, messageTs };
  } catch (error) {
    logWarn('[WorkflowSlackApproval] DM post failed:', error);
    return null;
  }
}

export async function finalizeWorkflowApprovalSlackMessage(input: {
  deps: WorkflowSlackApprovalInboxDeps;
  ref: WorkflowApprovalSlackRef;
  statusLabel: string;
}): Promise<void> {
  if (!input.deps.auth.isConnected()) return;
  try {
    const token = (await input.deps.auth.getToken()).accessToken;
    const client = new WebClient(token);
    await client.chat.update({
      channel: input.ref.channelId,
      ts: input.ref.messageTs,
      text: input.statusLabel,
      blocks: [
        {
          type: 'section',
          text: { type: 'mrkdwn', text: input.statusLabel },
        },
      ],
    });
  } catch (error) {
    logWarn('[WorkflowSlackApproval] Message finalize failed:', error);
  }
}
