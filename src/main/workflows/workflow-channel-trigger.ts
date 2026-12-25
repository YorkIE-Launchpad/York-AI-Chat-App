/**
 * Slack channel workflow triggers — registry, dedupe, and history polling.
 */
import { WebClient } from '@slack/web-api';
import type { WorkflowDefinition } from '../../shared/workflows';
import {
  assertSlackChannelTriggerRef,
  buildSlackMessageDedupeKey,
  isSlackChannelIdRef,
  normalizeSlackChannelRef,
  slackMessageTriggersWorkflow,
} from '../../shared/workflow-slack';
import { getChannelTriggerConfig } from './workflow-build';
import { isAllowedSlackWorkspace } from '../connectors/connector-allowlist';
import { authConfig } from '../../shared/auth-config';
import {
  findSlackChannelByName,
  rememberSlackChannels,
  type SlackChannelSummary,
} from '../mcp/slack-channel-directory';
import { log, logWarn } from '../utils/logger';

const POLL_INTERVAL_MS = 15_000;
const DEDUPE_TTL_MS = 10 * 60_000;

export interface WorkflowSlackInboundMessage {
  teamId: string;
  channelId: string;
  channelRef: string;
  messageTs: string;
  text: string;
  userId: string;
  dedupeKey: string;
}

export interface WorkflowChannelTriggerRunRequest {
  workflowId: string;
  dedupeKey: string;
  event: WorkflowSlackInboundMessage;
}

export interface WorkflowChannelTriggerDeps {
  isSlackConnected: () => boolean;
  getSlackTeamId: () => string | null;
  getSlackAccountId: () => string | null;
  getAccessToken: () => Promise<string>;
  onRunWorkflow: (request: WorkflowChannelTriggerRunRequest) => Promise<void>;
  /** Defaults to York IE Slack allowlist + configured team id. */
  isWorkspaceAllowed?: (teamId: string) => boolean;
}

type RegistryEntry = {
  workflowId: string;
  channelRef: string;
  channelId: string;
  teamId: string;
};

export class WorkflowChannelTriggerService {
  private registry = new Map<string, RegistryEntry>();
  private channelIndex = new Map<string, Set<string>>();
  private dedupe = new Map<string, number>();
  private pollTimer: NodeJS.Timeout | null = null;
  private cursors = new Map<string, string>();
  private channelCache = new Map<string, SlackChannelSummary>();
  private runningPoll = false;
  private deps: WorkflowChannelTriggerDeps | null = null;

  configure(deps: WorkflowChannelTriggerDeps): void {
    this.deps = deps;
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  start(): void {
    if (this.pollTimer || !this.deps) return;
    this.pollTimer = setInterval(() => {
      void this.pollOnce();
    }, POLL_INTERVAL_MS);
    void this.pollOnce();
  }

  async refreshFromWorkflows(workflows: WorkflowDefinition[]): Promise<void> {
    this.registry.clear();
    this.channelIndex.clear();
    await this.bootstrap(workflows);
  }

  async syncWorkflow(workflow: WorkflowDefinition): Promise<void> {
    const cfg = getChannelTriggerConfig(workflow.graph);
    this.removeWorkflow(workflow.id);
    if (workflow.status !== 'enabled' || !cfg) return;

    assertSlackChannelTriggerRef(cfg.channelRef);
    const teamId = this.deps?.getSlackTeamId() ?? null;
    if (!teamId) {
      throw new Error(
        'Slack connector must be connected before enabling a channel trigger. Open Settings → Connectors.'
      );
    }
    const workspaceOk =
      this.deps?.isWorkspaceAllowed?.(teamId) ??
      isAllowedSlackWorkspace({
        teamId,
        allowedTeamId: authConfig.slackAllowedTeamId ?? null,
      });
    if (!workspaceOk) {
      throw new Error(
        'This Slack workspace is not allowed for automations. Connect the York IE Slack workspace.'
      );
    }

    const channelId = await this.resolveChannelIdForRef(cfg.channelRef);
    const entry: RegistryEntry = {
      workflowId: workflow.id,
      channelRef: cfg.channelRef,
      channelId,
      teamId,
    };
    this.registry.set(workflow.id, entry);
    let ids = this.channelIndex.get(channelId);
    if (!ids) {
      ids = new Set();
      this.channelIndex.set(channelId, ids);
    }
    ids.add(workflow.id);
  }

  removeWorkflow(workflowId: string): void {
    const existing = this.registry.get(workflowId);
    if (!existing) return;
    this.registry.delete(workflowId);
    const set = this.channelIndex.get(existing.channelId);
    set?.delete(workflowId);
    if (set?.size === 0) this.channelIndex.delete(existing.channelId);
  }

  async assertReadyToEnable(workflow: WorkflowDefinition): Promise<void> {
    const cfg = getChannelTriggerConfig(workflow.graph);
    if (!cfg) return;
    assertSlackChannelTriggerRef(cfg.channelRef);
    if (!this.deps?.isSlackConnected()) {
      throw new Error('Connect Slack in Settings → Connectors before enabling a channel trigger.');
    }
    await this.resolveChannelIdForRef(cfg.channelRef);
  }

  /** Test hook: process a synthetic Slack message. */
  async handleInboundMessage(message: WorkflowSlackInboundMessage): Promise<void> {
    await this.dispatchMessage(message);
  }

  private async dispatchMessage(message: WorkflowSlackInboundMessage): Promise<void> {
    if (!this.deps) return;
    this.pruneDedupe();
    if (this.dedupe.has(message.dedupeKey)) return;

    const workflowIds = this.channelIndex.get(message.channelId);
    if (!workflowIds?.size) return;

    const accountId = this.deps.getSlackAccountId();
    if (accountId && message.userId === accountId) {
      return;
    }

    if (!slackMessageTriggersWorkflow(message.text)) return;

    this.dedupe.set(message.dedupeKey, Date.now());

    for (const workflowId of workflowIds) {
      const entry = this.registry.get(workflowId);
      if (!entry || entry.teamId !== message.teamId) continue;
      try {
        await this.deps.onRunWorkflow({
          workflowId,
          dedupeKey: message.dedupeKey,
          event: message,
        });
      } catch (err) {
        logWarn('[Workflow] Channel trigger run failed', err);
      }
    }
  }

  private pruneDedupe(): void {
    const now = Date.now();
    for (const [key, at] of this.dedupe) {
      if (now - at > DEDUPE_TTL_MS) this.dedupe.delete(key);
    }
  }

  private async pollOnce(): Promise<void> {
    if (!this.deps || this.runningPoll || this.channelIndex.size === 0) return;
    if (!this.deps.isSlackConnected()) return;
    this.runningPoll = true;
    try {
      const token = await this.deps.getAccessToken();
      const client = new WebClient(token);
      const auth = await client.auth.test();
      const teamId = typeof auth.team_id === 'string' ? auth.team_id : '';
      if (!teamId) return;

      for (const channelId of this.channelIndex.keys()) {
        const cursor = this.cursors.get(channelId);
        const response = await client.conversations.history({
          channel: channelId,
          limit: 8,
          oldest: cursor,
        });
        const messages = [...(response.messages ?? [])].reverse();
        for (const msg of messages) {
          const ts = typeof msg.ts === 'string' ? msg.ts : '';
          if (!ts) continue;
          if (msg.subtype && msg.subtype !== 'file_share') continue;
          if (msg.bot_id) continue;
          const text = typeof msg.text === 'string' ? msg.text : '';
          const userId = typeof msg.user === 'string' ? msg.user : '';
          const dedupeKey = buildSlackMessageDedupeKey({ teamId, channelId, messageTs: ts });
          await this.dispatchMessage({
            teamId,
            channelId,
            channelRef: channelId,
            messageTs: ts,
            text,
            userId,
            dedupeKey,
          });
        }
        const latest = messages[messages.length - 1];
        if (latest?.ts) {
          this.cursors.set(channelId, latest.ts);
        }
      }
    } catch (err) {
      logWarn('[Workflow] Slack channel poll failed', err);
    } finally {
      this.runningPoll = false;
    }
  }

  private async resolveChannelIdForRef(ref: string): Promise<string> {
    const normalized = normalizeSlackChannelRef(ref);
    if (isSlackChannelIdRef(normalized)) return normalized;
    if (!this.deps) throw new Error('Workflow channel triggers not configured');
    const token = await this.deps.getAccessToken();
    const client = new WebClient(token);
    const found = await findSlackChannelByName(
      normalized,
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
        rememberSlackChannels(this.channelCache, channels);
        return {
          channels,
          nextCursor: response.response_metadata?.next_cursor?.trim() || null,
        };
      },
      this.channelCache
    );
    if (!found?.id) {
      throw new Error(
        `Slack channel "${ref}" was not found. Fix the trigger channel name before enabling.`
      );
    }
    return found.id;
  }

  async bootstrap(workflows: WorkflowDefinition[]): Promise<void> {
    for (const wf of workflows) {
      if (wf.status !== 'enabled') continue;
      const cfg = getChannelTriggerConfig(wf.graph);
      if (!cfg) continue;
      try {
        await this.syncWorkflow(wf);
      } catch (err) {
        logWarn(`[Workflow] Skipping channel trigger for ${wf.id}`, err);
      }
    }
    log(`[Workflow] Channel triggers armed: ${this.registry.size}`);
  }
}
