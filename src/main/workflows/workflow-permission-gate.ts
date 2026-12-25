/**
 * Workflow HITL permission prompts (tool ask + approval nodes).
 * Fail-closed: unanswered prompts deny after timeout (never auto-allow).
 */
import {
  PERMISSION_ASK_TIMEOUT_MS,
  PERMISSION_AUTO_APPROVE_MS,
} from '../../shared/permission-policy';
import type { PermissionResult } from '../../renderer/types';

type WorkflowPermissionDecision = 'allow' | 'deny';

type PendingEntry = {
  resolve: (decision: WorkflowPermissionDecision) => void;
  /** Undefined after hold — prompt waits until explicit allow/deny. */
  timer?: ReturnType<typeof setTimeout>;
  settled: boolean;
};

export type WorkflowPermissionResolvedHandler = (
  toolUseId: string,
  decision: WorkflowPermissionDecision
) => void;

export type WorkflowPermissionRequestPayload = {
  sessionId: string;
  toolUseId: string;
  toolName: string;
  input: Record<string, unknown>;
};

export type WorkflowPermissionSend = (event: {
  type: 'permission.request' | 'permission.dismiss';
  payload: Record<string, unknown>;
}) => void;

export class WorkflowPermissionGate {
  private readonly pending = new Map<string, PendingEntry>();
  private onResolved: WorkflowPermissionResolvedHandler | null = null;

  constructor(private readonly send: WorkflowPermissionSend) {}

  setOnResolved(handler: WorkflowPermissionResolvedHandler | null): void {
    this.onResolved = handler;
  }

  private finish(
    toolUseId: string,
    entry: PendingEntry,
    decision: WorkflowPermissionDecision
  ): void {
    if (entry.settled) return;
    entry.settled = true;
    if (entry.timer) clearTimeout(entry.timer);
    this.pending.delete(toolUseId);
    this.send({
      type: 'permission.dismiss',
      payload: { toolUseId, reason: 'cancelled' },
    });
    entry.resolve(decision);
    this.onResolved?.(toolUseId, decision);
  }

  hold(toolUseId: string): boolean {
    const entry = this.pending.get(toolUseId);
    if (!entry?.timer) return false;
    clearTimeout(entry.timer);
    entry.timer = undefined;
    return true;
  }

  async request(payload: WorkflowPermissionRequestPayload): Promise<WorkflowPermissionDecision> {
    const expiresAt = Date.now() + PERMISSION_AUTO_APPROVE_MS;
    this.send({
      type: 'permission.request',
      payload: { ...payload, expiresAt },
    });

    return new Promise<WorkflowPermissionDecision>((resolve) => {
      const prior = this.pending.get(payload.toolUseId);
      if (prior) {
        this.finish(payload.toolUseId, prior, 'deny');
      }

      const timer = setTimeout(() => this.expire(payload.toolUseId), PERMISSION_ASK_TIMEOUT_MS);
      this.pending.set(payload.toolUseId, { resolve, timer, settled: false });
    });
  }

  /**
   * Resolve a user response. Returns true when this gate owned the toolUseId.
   */
  respond(toolUseId: string, result: PermissionResult): WorkflowPermissionDecision | null {
    const entry = this.pending.get(toolUseId);
    if (!entry || entry.settled) return null;

    const decision: WorkflowPermissionDecision =
      result === 'allow' || result === 'allow_always' ? 'allow' : 'deny';

    this.finish(toolUseId, entry, decision);
    return decision;
  }

  rejectAllForRun(runId: string): void {
    const prefix = `${runId}:`;
    for (const key of [...this.pending.keys()]) {
      if (!key.startsWith(prefix)) continue;
      this.respond(key, 'deny');
    }
  }

  private expire(toolUseId: string): void {
    const entry = this.pending.get(toolUseId);
    if (!entry || entry.settled) return;
    this.finish(toolUseId, entry, 'deny');
  }

  isPending(toolUseId: string): boolean {
    const entry = this.pending.get(toolUseId);
    return Boolean(entry && !entry.settled);
  }
}
