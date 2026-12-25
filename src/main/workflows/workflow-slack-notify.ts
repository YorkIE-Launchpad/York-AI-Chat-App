import { WebClient } from '@slack/web-api';
import {
  WORKFLOW_SLACK_NOTIFY_PREFIX,
  isSlackChannelIdRef,
  isSlackChannelTarget,
  normalizeSlackChannelRef,
} from '../../shared/workflow-slack';
import { assertSlackWriteAllowed } from '../mcp/slack-write-guard';
import {
  findSlackChannelByName,
  rememberSlackChannels,
  type SlackChannelSummary,
} from '../mcp/slack-channel-directory';
import {
  isSlackMissingScopeError,
  sendSlackUserNotification,
  type SlackUserNotifyAuth,
} from '../notifications/slack-user-notify';

export class WorkflowSlackNotifyError extends Error {
  constructor(
    message: string,
    readonly reconnect?: boolean
  ) {
    super(message);
    this.name = 'WorkflowSlackNotifyError';
  }
}

export interface WorkflowSlackNotifyDeps {
  auth: SlackUserNotifyAuth;
  resolveChannelName?: (channelId: string) => Promise<string | null>;
}

const channelCache = new Map<string, SlackChannelSummary>();

export function resetWorkflowSlackNotifyCacheForTests(): void {
  channelCache.clear();
}

function connectorReconnectMessage(scopeHint?: string): string {
  return scopeHint
    ? `Slack connector is missing scope (${scopeHint}). Disconnect and reconnect Slack in Settings → Connectors, then retry.`
    : 'Slack connector is not connected. Connect Slack in Settings → Connectors, then retry.';
}

async function resolveChannelId(
  client: WebClient,
  target: string
): Promise<{ channelId: string; channelName: string | null }> {
  const ref = normalizeSlackChannelRef(target);
  if (isSlackChannelIdRef(ref)) {
    return { channelId: ref, channelName: null };
  }
  const found = await findSlackChannelByName(
    ref,
    async ({ types, limit, cursor }) => {
      const response = await client.conversations.list({
        types,
        limit,
        cursor,
        exclude_archived: true,
      });
      const channels = (response.channels ?? []).map((c) => ({
        id: String(c.id ?? ''),
        name: String(c.name ?? ''),
        is_private: Boolean(c.is_private),
        is_im: types === 'im',
      }));
      rememberSlackChannels(channelCache, channels);
      return {
        channels,
        nextCursor: response.response_metadata?.next_cursor?.trim() || null,
      };
    },
    channelCache
  );
  if (!found?.id) {
    throw new WorkflowSlackNotifyError(
      `Slack channel "${target}" was not found. Check the name or pick a channel your account can access.`
    );
  }
  return { channelId: found.id, channelName: found.name || null };
}

/**
 * Post a workflow notify message to Slack (DM or channel). Throws actionable errors.
 */
export async function sendWorkflowSlackNotification(
  input: { message: string; channel?: string | null; workflowName?: string },
  deps: WorkflowSlackNotifyDeps
): Promise<{ mode: 'dm' | 'channel'; channelId?: string }> {
  const body = input.message.trim();
  if (!body) {
    throw new WorkflowSlackNotifyError('Notify step message is empty.');
  }

  const target = (input.channel ?? 'slack').trim();
  if (!isSlackChannelTarget(target)) {
    throw new WorkflowSlackNotifyError(
      'Only Slack notifications are supported. Set channel to "slack", #channel, or a channel ID.'
    );
  }

  const title = input.workflowName?.trim() || 'Workflow';
  const text = `${WORKFLOW_SLACK_NOTIFY_PREFIX}\n*${title}*\n${body}`;

  const useDm = !target || target.toLowerCase() === 'slack';
  if (useDm) {
    const result = await sendSlackUserNotification(
      { title: 'Workflow', body },
      { auth: deps.auth }
    );
    if (result.status === 'sent') return { mode: 'dm' };
    if (result.status === 'not_connected') {
      throw new WorkflowSlackNotifyError(connectorReconnectMessage());
    }
    throw new WorkflowSlackNotifyError(
      connectorReconnectMessage(result.reconnect ? 'chat:write' : undefined),
      result.reconnect
    );
  }

  if (!deps.auth.isConnected()) {
    throw new WorkflowSlackNotifyError(connectorReconnectMessage());
  }
  const token = (await deps.auth.getToken()).accessToken;
  const client = new WebClient(token);

  try {
    const { channelId, channelName } = await resolveChannelId(client, target);
    const nameForGuard =
      channelName ?? (deps.resolveChannelName ? await deps.resolveChannelName(channelId) : null);
    assertSlackWriteAllowed(nameForGuard, channelId);
    await client.chat.postMessage({
      channel: channelId,
      text,
      mrkdwn: true,
    });
    return { mode: 'channel', channelId };
  } catch (error) {
    if (error instanceof WorkflowSlackNotifyError) throw error;
    if (isSlackMissingScopeError(error)) {
      throw new WorkflowSlackNotifyError(connectorReconnectMessage('chat:write'), true);
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new WorkflowSlackNotifyError(`Slack notify failed: ${message}`);
  }
}
