/**
 * Workflow service — CRUD, propose draft, run via checkpoint executor.
 */
import type { DatabaseInstance } from '../db/database';
import type { CheckpointService } from '../orchestration/checkpoint-service';
import type { CheckpointRun } from '../../shared/orchestration';
import type {
  WorkflowBinding,
  WorkflowDefinition,
  WorkflowDefinitionInput,
  WorkflowGraph,
  WorkflowNode,
  WorkflowRunSummary,
  WorkflowStatus,
  WorkflowTriggerKind,
} from '../../shared/workflows';
import {
  buildInitialRunSteps,
  buildWorkflowTitle,
  createEmptyWorkflowGraph,
  defaultWorkflowInputFields,
  getWorkflowRunSteps,
  normalizeWorkflowBinding,
} from '../../shared/workflows';
import { patchWorkflowTrigger, updateNodeFields } from '../../shared/workflow-graph-edit';
import {
  buildWorkflowFromDescriptionAsync,
  buildWorkflowFromGraphInput,
  getChannelTriggerConfig,
  getCronTriggerConfig,
  validateWorkflowGraph,
  WorkflowGraphValidationError,
} from './workflow-build';
import type { WorkflowChannelTriggerService } from './workflow-channel-trigger';
import { computeNextCronRunAt } from '../../shared/workflow-schedule-time';
import { WorkflowStore, type WorkflowUpdateFields } from './workflow-store';
import { WorkflowExecutor, type WorkflowExecutorApi } from './workflow-executor';
import {
  assertWorkflowRunnableTriggers,
  assessWorkflowResume,
  assessWorkflowRetryFromStep,
  cloneWorkflowGraph,
  payloadAfterRetryFrom,
  resetWorkflowStepsFrom,
  type WorkflowRunStartResult,
} from '../../shared/workflow-run';
import { markStrictRemoteSession } from '../config/permission-rules-store';
import { workflowPermissionSessionId } from './workflow-tool-step';
import { log, logWarn } from '../utils/logger';
import type { WorkflowSlackTriggerContext } from '../../shared/workflow-slack';
import type { Message } from '../../renderer/types';
import {
  applySessionCaptureLlmPolish,
  buildSessionCaptureFromMessages,
  sessionCapturePreviewFromBuild,
  type SessionCaptureLlmPolish,
  type SessionCapturePreview,
  type WorkflowCaptureToolRef,
  sessionCaptureNeedsDefaultApproval,
} from '../../shared/workflow-session-capture';
import { polishSessionCaptureWithLlm } from './workflow-session-capture-llm';

export const WORKFLOW_DRAFT_RUN_CONFIRM_CODE = 'DRAFT_RUN_CONFIRM';

export type { WorkflowRunStartResult };

export interface WorkflowScheduleBridge {
  /** Create or update a schedule that runs this workflow id; return task id. */
  upsertCronSchedule: (input: {
    workflowId: string;
    workflowName: string;
    times: string[];
    weekdays: number[];
    existingTaskId: string | null;
  }) => Promise<string>;
  /** Disable/delete schedule when workflow disabled or deleted. */
  removeSchedule: (taskId: string) => Promise<void>;
  /** Remove all schedule arms for a workflow (by known task id and/or prompt marker). */
  removeSchedulesForWorkflow: (workflowId: string, knownTaskId?: string | null) => Promise<void>;
}

export type WorkflowTitleResolver = (description: string) => Promise<string | null>;

/** Fired after a workflow is created, updated, or deleted so the Automations panel can refresh. */
export interface WorkflowChangeEvent {
  id: string;
  deleted?: boolean;
}

/** Surgical edit of one node while revising an existing workflow. */
export interface WorkflowNodeRevision {
  nodeId: string;
  label?: string;
  prompt?: string;
  message?: string;
  toolName?: string;
  model?: string | null;
  provider?: string | null;
  trigger?: WorkflowTriggerKind;
  times?: string[];
  weekdays?: number[];
  channel?: string | null;
}

export interface WorkflowTriggerRevision {
  trigger?: WorkflowTriggerKind;
  times?: string[];
  weekdays?: number[];
  channel?: string | null;
  label?: string;
}

/** In-place revision of an existing automation. Never creates a second workflow. */
export interface WorkflowRevisionInput {
  workflowId?: string | null;
  name?: string;
  description?: string;
  /** Natural-language change. Rebuilds the graph when no graph or node patches are given. */
  instruction?: string;
  graph?: WorkflowGraph;
  /** When replacing `graph`, inject an approval gate only if this is true. */
  requireApproval?: boolean;
  status?: WorkflowStatus;
  binding?: Partial<WorkflowBinding> | null;
  nodePatches?: WorkflowNodeRevision[];
  trigger?: WorkflowTriggerRevision;
}

function applyBindingToInput(
  input: WorkflowDefinitionInput,
  binding?: Partial<WorkflowBinding> | null
): WorkflowDefinitionInput {
  const b = normalizeWorkflowBinding(binding ?? input);
  return {
    ...input,
    name: buildWorkflowTitle(input.name),
    division: b.division,
    hubProjectId: b.hubProjectId ?? null,
    hubProjectName: b.hubProjectName ?? null,
    launchpadProjectId: b.launchpadProjectId ?? null,
    launchpadProjectName: b.launchpadProjectName ?? null,
    folderId: b.folderId ?? null,
    folderName: b.folderName ?? null,
    canonicalKey: b.canonicalKey ?? null,
    clientName: b.clientName ?? null,
    clientProjectIds: b.clientProjectIds ?? null,
  };
}

function summarizeGraph(graph: WorkflowGraph): string[] {
  return graph.nodes.map((n) => {
    if (n.type === 'trigger') {
      return `Trigger: ${n.trigger}${n.cron?.times ? ` @ ${n.cron.times.join(',')}` : ''}`;
    }
    if (n.type === 'agent') return `Agent: ${n.label}`;
    if (n.type === 'tool') return `Tool: ${n.toolName}`;
    if (n.type === 'approval') return 'Approval: gate';
    if (n.type === 'input') return `Input: ${n.label}`;
    if (n.type === 'notify') return `Notify: ${n.channel || 'local'}`;
    return 'step';
  });
}

export class WorkflowService {
  private readonly store: WorkflowStore;
  private executor: WorkflowExecutor | null = null;
  private scheduleBridge: WorkflowScheduleBridge | null = null;
  private channelTriggers: WorkflowChannelTriggerService | null = null;
  private titleResolver: WorkflowTitleResolver | null = null;
  /** Workflow the Automations panel has open, or the last one authored in chat. */
  private focusedId: string | null = null;
  private changeListener: ((event: WorkflowChangeEvent) => void) | null = null;

  constructor(
    db: DatabaseInstance,
    private readonly checkpoints: CheckpointService
  ) {
    this.store = new WorkflowStore(db);
  }

  configureExecutor(api: WorkflowExecutorApi): void {
    this.executor = new WorkflowExecutor(this.checkpoints, api);
  }

  setScheduleBridge(bridge: WorkflowScheduleBridge | null): void {
    this.scheduleBridge = bridge;
  }

  setChannelTriggerService(service: WorkflowChannelTriggerService | null): void {
    this.channelTriggers = service;
  }

  setTitleResolver(resolver: WorkflowTitleResolver | null): void {
    this.titleResolver = resolver;
  }

  setChangeListener(listener: ((event: WorkflowChangeEvent) => void) | null): void {
    this.changeListener = listener;
  }

  /** Remember which automation chat should update when the user says "this workflow". */
  setFocusedWorkflowId(id: string | null): WorkflowDefinition | null {
    if (!id) {
      this.focusedId = null;
      return null;
    }
    const existing = this.store.get(id);
    if (!existing) {
      this.focusedId = null;
      return null;
    }
    this.focusedId = existing.id;
    return existing;
  }

  getFocusedWorkflow(): WorkflowDefinition | null {
    if (!this.focusedId) return null;
    const existing = this.store.get(this.focusedId);
    if (!existing) {
      this.focusedId = null;
      return null;
    }
    return existing;
  }

  listRuns(workflowId: string, limit = 40): CheckpointRun[] {
    return this.checkpoints.listBySource(workflowId, 'workflow', limit);
  }

  listAllRuns(limit = 50): WorkflowRunSummary[] {
    const runs = this.checkpoints.listByKind('workflow', limit);
    return runs.map((run) => {
      const workflowId = String(run.sourceId || run.payload.workflowId || '');
      const def = workflowId ? this.store.get(workflowId) : null;
      return {
        run,
        workflowId,
        workflowName: def?.name || run.title || 'Unknown workflow',
      };
    });
  }

  getRun(runId: string): CheckpointRun | null {
    const run = this.checkpoints.get(runId);
    if (!run || run.kind !== 'workflow') return null;
    return run;
  }

  list(): WorkflowDefinition[] {
    return this.store.list();
  }

  get(id: string): WorkflowDefinition | null {
    return this.store.get(id);
  }

  create(input: WorkflowDefinitionInput): WorkflowDefinition {
    validateWorkflowGraph(input.graph);
    this.assertApprovalGates(input.graph);
    if ((input.status || 'draft') === 'enabled') {
      assertWorkflowRunnableTriggers(input.graph);
    }
    const created = this.store.create(
      applyBindingToInput({ ...input, status: input.status || 'draft' })
    );
    if (created.status === 'enabled') {
      void this.syncScheduleForWorkflow(created).catch((err) => {
        logWarn('[Workflow] Failed to sync schedule on create', err);
      });
      void this.syncChannelTriggerForWorkflow(created).catch((err) => {
        logWarn('[Workflow] Failed to sync channel trigger on create', err);
      });
    }
    this.focusedId = created.id;
    this.notifyChanged({ id: created.id });
    return created;
  }

  async update(id: string, updates: WorkflowUpdateFields): Promise<WorkflowDefinition | null> {
    const existing = this.store.get(id);
    if (!existing) return null;

    if (updates.graph) {
      validateWorkflowGraph(updates.graph);
      this.assertApprovalGates(updates.graph);
    }

    const nextStatus = updates.status ?? existing.status;
    const graphForEnable = updates.graph ?? existing.graph;
    if (nextStatus === 'enabled') {
      assertWorkflowRunnableTriggers(graphForEnable);
      if (this.channelTriggers && getChannelTriggerConfig(graphForEnable)) {
        await this.channelTriggers.assertReadyToEnable({
          ...existing,
          ...updates,
          graph: graphForEnable,
          status: 'enabled',
        });
      }
    }

    const next = this.store.update(id, {
      ...updates,
      ...(updates.name !== undefined ? { name: buildWorkflowTitle(updates.name) } : {}),
    });
    if (!next) return null;

    if (updates.status !== undefined || updates.graph !== undefined) {
      void this.syncScheduleForWorkflow(next).catch((err) => {
        logWarn('[Workflow] Failed to sync schedule', err);
      });
      void this.syncChannelTriggerForWorkflow(next).catch((err) => {
        logWarn('[Workflow] Failed to sync channel trigger', err);
      });
    }
    this.notifyChanged({ id: next.id });
    return next;
  }

  async delete(id: string): Promise<boolean> {
    const existing = this.store.get(id);
    this.channelTriggers?.removeWorkflow(id);
    if (this.scheduleBridge) {
      try {
        await this.scheduleBridge.removeSchedulesForWorkflow(id, existing?.scheduleTaskId ?? null);
      } catch (err) {
        logWarn('[Workflow] Failed to remove schedules on delete', err);
      }
    }
    const deleted = this.store.delete(id);
    if (deleted) {
      if (this.focusedId === id) this.focusedId = null;
      this.notifyChanged({ id, deleted: true });
    }
    return deleted;
  }

  /**
   * Agent / UI: draft from natural language.
   * De-duplicates identical draft descriptions so re-runs don't spam the library.
   */
  async proposeFromDescription(
    description: string,
    options?: { binding?: Partial<WorkflowBinding> | null }
  ): Promise<{
    workflow: WorkflowDefinition;
    reused: boolean;
  }> {
    const raw = description.trim();
    const existing = this.findDuplicateDraft(raw);
    if (existing) {
      log(`[Workflow] Reusing draft ${existing.id} for identical description`);
      this.focusedId = existing.id;
      return { workflow: existing, reused: true };
    }
    const built = await buildWorkflowFromDescriptionAsync(raw);
    let name = built.input.name;
    if (this.titleResolver) {
      try {
        const generated = await this.titleResolver(raw);
        if (generated?.trim()) name = buildWorkflowTitle(generated);
      } catch (err) {
        logWarn('[Workflow] Title generation failed; using deriveName', err);
      }
    }
    const draft = this.store.create(
      applyBindingToInput(
        {
          ...built.input,
          name,
        },
        options?.binding
      )
    );
    log(
      `[Workflow] Proposed draft ${draft.id}: ${draft.name} | ${built.summary.join(' · ')}${
        built.warnings.length ? ` | warnings: ${built.warnings.join('; ')}` : ''
      } | space=${draft.division}`
    );
    this.focusedId = draft.id;
    this.notifyChanged({ id: draft.id });
    return { workflow: draft, reused: false };
  }

  /**
   * Agent: propose with explicit graph. Persists as draft only — never enables.
   */
  proposeFromGraph(input: {
    name: string;
    description?: string;
    graph: WorkflowGraph;
    requireApproval?: boolean;
    binding?: Partial<WorkflowBinding> | null;
  }): { workflow: WorkflowDefinition; summary: string[]; warnings: string[]; reused: boolean } {
    const built = buildWorkflowFromGraphInput(input);
    const key = `${built.input.name}\n${built.input.description || ''}`.trim();
    const existing = this.findDuplicateDraft(key, built.input.name);
    if (existing) {
      log(`[Workflow] Reusing graph draft ${existing.id}`);
      this.focusedId = existing.id;
      return {
        workflow: existing,
        summary: built.summary,
        warnings: built.warnings,
        reused: true,
      };
    }
    const workflow = this.store.create(
      applyBindingToInput(
        {
          ...built.input,
          name: buildWorkflowTitle(input.name || built.input.name),
        },
        input.binding
      )
    );
    log(`[Workflow] Proposed graph draft ${workflow.id}: ${workflow.name}`);
    this.focusedId = workflow.id;
    this.notifyChanged({ id: workflow.id });
    return {
      workflow,
      summary: built.summary,
      warnings: built.warnings,
      reused: false,
    };
  }

  /**
   * Revise an existing automation in place. Uses workflowId, or the focused
   * (currently open) workflow when omitted. Does not create a new draft.
   */
  async revise(input: WorkflowRevisionInput): Promise<{
    workflow: WorkflowDefinition;
    summary: string[];
  }> {
    const id = (input.workflowId || this.focusedId || '').trim();
    if (!id) {
      throw new Error(
        'No current automation. Open one in Automations, or pass workflow_id from workflow_list.'
      );
    }
    const existing = this.store.get(id);
    if (!existing) throw new Error(`Workflow not found: ${id}`);

    const instruction = input.instruction?.trim() || '';
    const hasGraph = Boolean(input.graph?.nodes && input.graph?.edges);
    const hasPatches = Boolean(input.nodePatches?.length || input.trigger);

    let graph = existing.graph;
    let summary = summarizeGraph(existing.graph);
    let description = input.description?.trim();
    let graphChanged = false;

    if (hasGraph && input.graph) {
      const built = buildWorkflowFromGraphInput({
        name: input.name?.trim() || existing.name,
        description: description || instruction || existing.description,
        graph: input.graph,
        requireApproval: input.requireApproval === true,
      });
      graph = built.input.graph;
      summary = built.summary;
      if (!description) description = built.input.description;
      graphChanged = true;
    } else if (instruction && !hasPatches) {
      const combined = [existing.description, `Update: ${instruction}`]
        .filter(Boolean)
        .join('\n\n');
      const built = await buildWorkflowFromDescriptionAsync(combined);
      graph = built.input.graph;
      summary = built.summary;
      if (!description) description = combined;
      graphChanged = true;
    } else if (hasPatches) {
      if (input.trigger) {
        graph = patchWorkflowTrigger(graph, input.trigger);
      }
      for (const patch of input.nodePatches || []) {
        const node = graph.nodes.find((n) => n.id === patch.nodeId);
        if (!node) throw new Error(`Node not found: ${patch.nodeId}`);
        if (
          node.type === 'trigger' &&
          (patch.trigger || patch.times || patch.weekdays || patch.channel !== undefined)
        ) {
          graph = patchWorkflowTrigger(graph, {
            trigger: patch.trigger,
            times: patch.times,
            weekdays: patch.weekdays,
            channel: patch.channel,
            label: patch.label,
          });
        }
        graph = updateNodeFields(graph, patch.nodeId, {
          label: patch.label,
          prompt: patch.prompt,
          message: patch.message,
          toolName: patch.toolName,
          model: patch.model,
          provider: patch.provider,
        });
      }
      if (instruction && !description) {
        description = [existing.description, instruction].filter(Boolean).join('\n\n');
      }
      summary = summarizeGraph(graph);
      graphChanged = true;
    }

    const updated = await this.update(id, {
      ...(graphChanged ? { graph } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.binding || {}),
    });
    if (!updated) throw new Error('Workflow update failed');
    this.focusedId = updated.id;
    log(`[Workflow] Revised ${updated.id}: ${updated.name} | ${summary.join(' · ')}`);
    return { workflow: updated, summary };
  }

  private notifyChanged(event: WorkflowChangeEvent): void {
    try {
      this.changeListener?.(event);
    } catch (err) {
      logWarn('[Workflow] Change listener failed', err);
    }
  }

  private findDuplicateDraft(description: string, name?: string): WorkflowDefinition | null {
    const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
    const wantDesc = norm(description);
    const wantName = name ? norm(name) : '';
    return (
      this.store.list().find((w) => {
        if (w.status !== 'draft') return false;
        if (wantDesc && norm(w.description) === wantDesc) return true;
        if (wantName && norm(w.name) === wantName && norm(w.description) === wantDesc) {
          return true;
        }
        return false;
      }) || null
    );
  }

  estimateNextCronRun(id: string): number | null {
    const workflow = this.store.get(id);
    if (!workflow || workflow.status !== 'enabled') return null;
    const cron = getCronTriggerConfig(workflow.graph);
    if (!cron) return null;
    return computeNextCronRunAt(cron.times, cron.weekdays);
  }

  async run(
    id: string,
    options?: {
      confirmDraft?: boolean;
      triggerDedupeKey?: string;
      triggerSource?: 'manual' | 'schedule' | 'slack_channel';
      slackTrigger?: WorkflowSlackTriggerContext;
    }
  ): Promise<WorkflowRunStartResult> {
    const workflow = this.store.get(id);
    if (!workflow) throw new Error('Workflow not found');
    if (!this.executor) throw new Error('Workflow executor not configured');
    if (workflow.status === 'disabled') throw new Error('Workflow is disabled');
    if (workflow.status === 'draft' && !options?.confirmDraft) {
      throw new Error(
        `${WORKFLOW_DRAFT_RUN_CONFIRM_CODE}: Workflow is still a draft. Enable it, or confirm a test run.`
      );
    }
    assertWorkflowRunnableTriggers(workflow.graph);
    markStrictRemoteSession(workflowPermissionSessionId(workflow.id));

    const exclusive = this.checkpoints.startRunExclusive({
      kind: 'workflow',
      stepId: 'trigger',
      sourceId: workflow.id,
      title: workflow.name,
      payload: {
        workflowId: workflow.id,
        graphSnapshot: cloneWorkflowGraph(workflow.graph),
        definitionUpdatedAt: workflow.updatedAt,
        steps: buildInitialRunSteps(workflow.graph),
        nodeResults: {},
        ...(options?.triggerDedupeKey ? { triggerDedupeKey: options.triggerDedupeKey } : {}),
        ...(options?.triggerSource ? { triggerSource: options.triggerSource } : {}),
        ...(options?.slackTrigger ? { slackTrigger: options.slackTrigger } : {}),
      },
    });

    if (!exclusive.ok) {
      return {
        runId: exclusive.active.id,
        status: exclusive.active.status,
        alreadyRunning: true,
      };
    }

    const graph = cloneWorkflowGraph(workflow.graph);
    return this.executor.startWorkflow(workflow, {
      prestartedRunId: exclusive.run.id,
      executionGraph: graph,
    });
  }

  async resumeRun(runId: string): Promise<{ runId: string; status: string }> {
    if (!this.executor) throw new Error('Workflow executor not configured');
    const run = this.checkpoints.get(runId);
    if (!run || run.kind !== 'workflow') throw new Error('Workflow run not found');
    const verdict = assessWorkflowResume(run);
    if (!verdict.ok) throw new Error(verdict.reason);
    const workflowId = String(run.sourceId || run.payload.workflowId || '');
    const workflow = this.store.get(workflowId);
    if (!workflow) throw new Error('Workflow definition missing for run');
    markStrictRemoteSession(workflowPermissionSessionId(workflow.id));
    return this.executor.startWorkflow(workflow, {
      resumeRunId: runId,
      fromStepId: run.stepId,
      executionGraph: verdict.graph,
    });
  }

  async retryRunFromStep(
    runId: string,
    fromNodeId: string
  ): Promise<{ runId: string; status: string }> {
    if (!this.executor) throw new Error('Workflow executor not configured');
    const run = this.checkpoints.get(runId);
    if (!run || run.kind !== 'workflow') throw new Error('Workflow run not found');

    const verdict = assessWorkflowRetryFromStep(run, fromNodeId);
    if (!verdict.ok) throw new Error(verdict.reason);

    const workflowId = String(run.sourceId || run.payload.workflowId || '');
    const active = this.checkpoints.findActiveForSource(workflowId, 'workflow');
    if (active && active.id !== runId) {
      throw new Error(
        'Another run is active for this automation. Cancel or wait for it to finish before retrying.'
      );
    }

    const priorSteps = getWorkflowRunSteps(run.payload);
    const resetSteps = resetWorkflowStepsFrom(priorSteps, verdict.order, fromNodeId);
    let payload = payloadAfterRetryFrom(
      { ...run.payload, steps: resetSteps },
      fromNodeId,
      verdict.order
    );
    payload = { ...payload, steps: resetSteps };

    const stepped = this.checkpoints.checkpoint(runId, fromNodeId, payload, 'running');
    if (!stepped) throw new Error('Failed to prepare run for retry');

    const resumed = this.checkpoints.resume(runId, fromNodeId);
    if (!resumed) throw new Error('Failed to resume run for retry');

    const workflow = this.store.get(workflowId);
    if (!workflow) throw new Error('Workflow definition missing for run');
    markStrictRemoteSession(workflowPermissionSessionId(workflow.id));

    return this.executor.startWorkflow(workflow, {
      resumeRunId: runId,
      fromStepId: fromNodeId,
      executionGraph: verdict.graph,
    });
  }

  /** Boot resume gate — skip unsafe legacy runs without mutating them. */
  async resumeRunAfterBoot(runId: string): Promise<void> {
    const run = this.checkpoints.get(runId);
    if (!run || run.kind !== 'workflow') return;
    const verdict = assessWorkflowResume(run);
    if (!verdict.ok) {
      logWarn(`[Workflow] Skipping boot resume for ${runId}: ${verdict.reason}`);
      return;
    }
    await this.resumeRun(runId);
  }

  /** Ensure approval nodes always gate; input nodes have usable fields. */
  assertApprovalGates(graph: WorkflowGraph): void {
    for (const node of graph.nodes) {
      if (node.type === 'approval' && !(node as { requireApproval?: boolean }).requireApproval) {
        (node as WorkflowNode & { requireApproval: true }).requireApproval = true;
      }
      if (node.type === 'input') {
        if (!node.prompt?.trim()) {
          node.prompt = 'Provide the information needed to continue.';
        }
        if (!Array.isArray(node.fields) || node.fields.length === 0) {
          node.fields = defaultWorkflowInputFields();
        }
      }
    }
  }

  emptyGraph(): WorkflowGraph {
    return createEmptyWorkflowGraph();
  }

  async previewCaptureFromSession(input: {
    messages: Message[];
    sessionTitle?: string | null;
    incognito?: boolean;
    applyLlmPolish?: boolean;
    toolCatalog?: WorkflowCaptureToolRef[];
  }): Promise<SessionCapturePreview> {
    const built = buildSessionCaptureFromMessages(input.messages, {
      sessionTitle: input.sessionTitle,
      incognito: input.incognito,
      toolCatalog: input.toolCatalog,
    });
    let polished = built;
    const extraWarnings: string[] = [];
    if (input.applyLlmPolish !== false) {
      try {
        const patch = await polishSessionCaptureWithLlm(built, {
          titleResolver: this.titleResolver,
        });
        polished = applySessionCaptureLlmPolish(built, patch);
        if (patch.warnings?.length) extraWarnings.push(...patch.warnings);
      } catch (err) {
        logWarn('[Workflow] Session capture LLM polish failed', err);
        extraWarnings.push('Title polish unavailable; using deterministic capture.');
      }
    }
    const preview = sessionCapturePreviewFromBuild(polished);
    return {
      ...preview,
      warnings: [...preview.warnings, ...extraWarnings],
    };
  }

  async captureFromSession(input: {
    messages: Message[];
    sessionTitle?: string | null;
    incognito?: boolean;
    binding?: Partial<WorkflowBinding> | null;
    applyLlmPolish?: boolean;
    llmPolish?: SessionCaptureLlmPolish | null;
    toolCatalog?: WorkflowCaptureToolRef[];
  }): Promise<{ workflow: WorkflowDefinition }> {
    const built = buildSessionCaptureFromMessages(input.messages, {
      sessionTitle: input.sessionTitle,
      incognito: input.incognito,
      toolCatalog: input.toolCatalog,
    });
    let finalBuild = built;
    if (input.llmPolish) {
      finalBuild = applySessionCaptureLlmPolish(built, input.llmPolish);
    } else if (input.applyLlmPolish !== false) {
      const patch = await polishSessionCaptureWithLlm(built, {
        titleResolver: this.titleResolver,
      });
      finalBuild = applySessionCaptureLlmPolish(built, patch);
    }
    const preview = sessionCapturePreviewFromBuild(finalBuild);
    if (preview.validationErrors.length > 0) {
      throw new WorkflowGraphValidationError(preview.validationErrors[0]!);
    }
    const requireDefaultApproval = sessionCaptureNeedsDefaultApproval(preview.graph);
    const graphResult = buildWorkflowFromGraphInput({
      name: preview.name,
      description: preview.description,
      graph: preview.graph,
      requireApproval: requireDefaultApproval,
    });
    validateWorkflowGraph(graphResult.input.graph);
    const { workflow } = this.proposeFromGraph({
      name: graphResult.input.name,
      description: graphResult.input.description,
      graph: graphResult.input.graph,
      requireApproval: requireDefaultApproval,
      binding: input.binding,
    });
    log(`[Workflow] Captured draft ${workflow.id} from chat session`);
    return { workflow };
  }

  private async syncChannelTriggerForWorkflow(workflow: WorkflowDefinition): Promise<void> {
    if (!this.channelTriggers) return;
    const channel = getChannelTriggerConfig(workflow.graph);
    if (workflow.status !== 'enabled' || !channel) {
      this.channelTriggers.removeWorkflow(workflow.id);
      return;
    }
    await this.channelTriggers.assertReadyToEnable(workflow);
    await this.channelTriggers.syncWorkflow(workflow);
  }

  private async syncScheduleForWorkflow(workflow: WorkflowDefinition): Promise<void> {
    if (!this.scheduleBridge) return;

    const cron = getCronTriggerConfig(workflow.graph);
    if (workflow.status === 'enabled' && cron) {
      const taskId = await this.scheduleBridge.upsertCronSchedule({
        workflowId: workflow.id,
        workflowName: workflow.name,
        times: cron.times,
        weekdays: cron.weekdays,
        existingTaskId: workflow.scheduleTaskId,
      });
      if (taskId !== workflow.scheduleTaskId) {
        this.store.update(workflow.id, { scheduleTaskId: taskId });
      }
      return;
    }

    if (workflow.scheduleTaskId) {
      await this.scheduleBridge.removeSchedule(workflow.scheduleTaskId);
      if (workflow.status !== 'enabled') {
        this.store.update(workflow.id, { scheduleTaskId: null });
      }
    }
  }
}

export { WorkflowGraphValidationError };
