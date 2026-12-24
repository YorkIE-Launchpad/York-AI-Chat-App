/**
 * Slack workflow triggers & notifications (Phase 3) — shared constants and guards.
 */

/** Prefix on Slack posts from workflow notify steps (loop prevention). */
export const WORKFLOW_SLACK_NOTIFY_PREFIX = '[[YORK_WORKFLOW_NOTIFY]]';

const SLACK_CHANNEL_ID_RE = /^[CGD][A-Z0-9]+$/i;

export function isSlackChannelIdRef(ref: string): boolean {
  return SLACK_CHANNEL_ID_RE.test(ref.trim());
}

export function normalizeSlackChannelRef(ref: string): string {
  return ref.trim().replace(/^#/, '');
}

/** Whether a notify/trigger channel field targets Slack (not OS-only). */
export function isSlackChannelTarget(channel: string | null | undefined): boolean {
  const raw = (channel ?? '').trim().toLowerCase();
  if (!raw || raw === 'local') return false;
  if (raw === 'slack') return true;
  if (raw.startsWith('#')) return true;
  if (isSlackChannelIdRef(raw)) return true;
  if (raw.startsWith('@')) return true;
  return /^[a-z0-9][a-z0-9-_]{0,79}$/i.test(raw);
}

/** Slack-only channel triggers; rejects email-style refs. */
export function assertSlackChannelTriggerRef(channel: string | null | undefined): void {
  const ref = (channel ?? '').trim();
  if (!ref) {
    throw new Error('Channel trigger needs a Slack channel (#name or channel ID).');
  }
  if (/^email$/i.test(ref) || /@.+\.(com|io|net|org)$/i.test(ref)) {
    throw new Error(
      'Only Slack channel triggers are supported. Use #channel or a Slack channel ID.'
    );
  }
  if (!isSlackChannelTarget(ref)) {
    throw new Error(
      'Channel trigger must be a Slack channel (#standup), channel ID (C…), or "slack" for DMs.'
    );
  }
}

export function buildSlackMessageDedupeKey(input: {
  teamId: string;
  channelId: string;
  messageTs: string;
}): string {
  return `${input.teamId}:${input.channelId}:${input.messageTs}`;
}

export function slackMessageTriggersWorkflow(
  text: string,
  options?: { ignorePrefix?: boolean }
): boolean {
  const body = text.trim();
  if (!body) return false;
  if (options?.ignorePrefix !== false && body.includes(WORKFLOW_SLACK_NOTIFY_PREFIX)) {
    return false;
  }
  return true;
}

/** Slack message that started a channel-triggered workflow run. */
export interface WorkflowSlackTriggerContext {
  teamId: string;
  channelId: string;
  channelRef: string;
  messageTs: string;
  text: string;
  userId: string;
}

/** Posted approval prompt in Slack (for thread updates). */
export interface WorkflowApprovalSlackRef {
  channelId: string;
  messageTs: string;
  /** Parent thread ts when posted as a reply. */
  threadTs?: string;
}

export function parseWorkflowSlackTrigger(
  payload: Record<string, unknown> | null | undefined
): WorkflowSlackTriggerContext | null {
  const raw = payload?.slackTrigger;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const t = raw as WorkflowSlackTriggerContext;
  if (
    typeof t.teamId !== 'string' ||
    typeof t.channelId !== 'string' ||
    typeof t.messageTs !== 'string'
  ) {
    return null;
  }
  return {
    teamId: t.teamId,
    channelId: t.channelId,
    channelRef: typeof t.channelRef === 'string' ? t.channelRef : t.channelId,
    messageTs: t.messageTs,
    text: typeof t.text === 'string' ? t.text : '',
    userId: typeof t.userId === 'string' ? t.userId : '',
  };
}

export function parseWorkflowApprovalSlackRef(
  payload: Record<string, unknown> | null | undefined
): WorkflowApprovalSlackRef | null {
  const raw = payload?.approvalSlack;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as WorkflowApprovalSlackRef;
  if (typeof r.channelId !== 'string' || typeof r.messageTs !== 'string') return null;
  return {
    channelId: r.channelId,
    messageTs: r.messageTs,
    threadTs: typeof r.threadTs === 'string' ? r.threadTs : undefined,
  };
}

export function formatWorkflowSlackTriggerLabel(ctx: WorkflowSlackTriggerContext): string {
  const ch = ctx.channelRef.startsWith('#') ? ctx.channelRef : `#${ctx.channelRef}`;
  return `Slack ${ch}`;
}
