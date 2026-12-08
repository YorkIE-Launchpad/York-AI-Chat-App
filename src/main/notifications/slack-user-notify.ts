/**
 * DM the connected Slack user a copy of a NotifyUser notice.
 * Auth is the Slack connector user token, not Slack remote control.
 */
import { WebClient } from '@slack/web-api';

export type SlackUserNotifyResult =
  | { status: 'sent' }
  | { status: 'not_connected' }
  | { status: 'failed'; reconnect?: boolean };

export interface SlackUserNotifyAuth {
  isConnected(): boolean;
  getAccountId(): string | null;
  getToken(): Promise<{ accessToken: string; scope: string[] }>;
}

export interface SlackUserNotifyClient {
  openDm(userId: string): Promise<string>;
  postMessage(channelId: string, text: string): Promise<void>;
}

const dmChannelByUserId = new Map<string, string>();

export function resetSlackUserNotifyCacheForTests(): void {
  dmChannelByUserId.clear();
}

function defaultClient(token: string): SlackUserNotifyClient {
  const client = new WebClient(token);
  return {
    async openDm(userId: string) {
      const opened = await client.conversations.open({ users: userId });
      const channelId = opened.channel?.id;
      if (!channelId) {
        throw new Error('Slack did not return a DM channel.');
      }
      return channelId;
    },
    async postMessage(channelId: string, text: string) {
      await client.chat.postMessage({
        channel: channelId,
        text,
        mrkdwn: true,
      });
    },
  };
}

export function isSlackMissingScopeError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const data = (error as { data?: { error?: unknown } }).data;
  if (data?.error === 'missing_scope') return true;
  const message = error instanceof Error ? error.message : '';
  return message.includes('missing_scope');
}

function noticeText(title: string, body: string): string {
  const heading = title.trim();
  const detail = body.trim();
  return [heading ? `*${heading}*` : '', detail].filter(Boolean).join('\n');
}

/**
 * Open the user's own DM and post the notice. Never throws.
 * Reuses the DM channel id for the same Slack user until a post fails.
 */
export async function sendSlackUserNotification(
  notice: { title: string; body: string },
  deps: {
    auth: SlackUserNotifyAuth;
    createClient?: (token: string) => SlackUserNotifyClient;
  }
): Promise<SlackUserNotifyResult> {
  if (!deps.auth.isConnected()) {
    return { status: 'not_connected' };
  }
  const accountId = deps.auth.getAccountId()?.trim() || '';
  if (!accountId) {
    return { status: 'not_connected' };
  }

  let token: { accessToken: string; scope: string[] };
  try {
    token = await deps.auth.getToken();
  } catch {
    return { status: 'failed' };
  }
  if (!token.accessToken.trim()) {
    return { status: 'not_connected' };
  }
  if (token.scope.length > 0 && !token.scope.includes('im:write')) {
    return { status: 'failed', reconnect: true };
  }

  const createClient = deps.createClient ?? defaultClient;
  const client = createClient(token.accessToken);
  const text = noticeText(notice.title, notice.body);
  if (!text) {
    return { status: 'failed' };
  }

  try {
    let channelId = dmChannelByUserId.get(accountId);
    if (!channelId) {
      channelId = await client.openDm(accountId);
      dmChannelByUserId.set(accountId, channelId);
    }
    try {
      await client.postMessage(channelId, text);
    } catch (postError) {
      dmChannelByUserId.delete(accountId);
      if (isSlackMissingScopeError(postError)) {
        return { status: 'failed', reconnect: true };
      }
      return { status: 'failed' };
    }
    return { status: 'sent' };
  } catch (error) {
    dmChannelByUserId.delete(accountId);
    if (isSlackMissingScopeError(error)) {
      return { status: 'failed', reconnect: true };
    }
    return { status: 'failed' };
  }
}
