/**
 * Agent tools for proposing/listing workflows (OpenHuman-inspired).
 * Authoring only in user chats — never while a workflow agent step is executing.
 * propose validates by default; save:true required to persist a draft.
 * workflow_update revises an existing automation and never creates a second one.
 */
import { Type } from '@sinclair/typebox';
import type { AgentRuntimeCustomTool } from '../extensions/agent-runtime-extension';
import type {
  AgentRuntimeExtension,
  BeforeSessionRunResult,
} from '../extensions/agent-runtime-extension';
import type {
  WorkflowBinding,
  WorkflowDefinition,
  WorkflowGraph,
  WorkflowNode,
  WorkflowEdge,
  WorkflowStatus,
  WorkflowTriggerKind,
} from '../../shared/workflows';
import { WORKFLOW_SCHEMA_VERSION, isWorkflowAgentExecutionContext } from '../../shared/workflows';
import {
  buildWorkflowFromDescriptionAsync,
  buildWorkflowFromGraphInput,
  WorkflowGraphValidationError,
} from './workflow-build';
import type { WorkflowService } from './workflow-service';

function formatDraftSummary(
  draft: { id: string; name: string; division: string; graph: { nodes: WorkflowNode[] } },
  summary: string[],
  reused: boolean
): string {
  return [
    reused
      ? `Reused existing draft (status: draft — not enabled).`
      : `Draft workflow saved (status: draft — not enabled).`,
    `id: ${draft.id}`,
    `name: ${draft.name}`,
    `workspace: ${draft.division}`,
    `structure: ${summary.join(' → ')}`,
    `nodes: ${draft.graph.nodes.map((n) => `${n.id}(${n.type})`).join(' → ')}`,
    'Open the Workflows panel from the sidebar to review, edit workspace binding, enable, or run.',
    'To change this automation later, call workflow_update with this id. Do not create another workflow.',
    'Enable will arm any cron trigger as a real schedule that runs this workflow.',
  ].join('\n');
}

function formatUpdatedSummary(
  workflow: { id: string; name: string; status: string; graph: { nodes: WorkflowNode[] } },
  summary: string[]
): string {
  return [
    `Updated existing workflow (status unchanged unless you set it: ${workflow.status}).`,
    `id: ${workflow.id}`,
    `name: ${workflow.name}`,
    `structure: ${summary.join(' → ')}`,
    `nodes: ${workflow.graph.nodes.map((n) => `${n.id}(${n.type})`).join(' → ')}`,
    'The Automations panel refreshes to this graph. It was not duplicated.',
  ].join('\n');
}

function clip(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1)}…`;
}

export function formatFocusedWorkflowPrompt(workflow: WorkflowDefinition): string {
  const nodes = workflow.graph.nodes
    .map((n) => {
      if (n.type === 'trigger') {
        const when = n.cron?.times?.length
          ? ` times=${n.cron.times.join(',')} weekdays=${(n.cron.weekdays || []).join(',')}`
          : '';
        return `- ${n.id} trigger=${n.trigger}${when} label="${clip(n.label, 80)}"`;
      }
      if (n.type === 'agent')
        return `- ${n.id} agent label="${clip(n.label, 80)}" prompt="${clip(n.prompt)}"`;
      if (n.type === 'tool') return `- ${n.id} tool=${n.toolName} label="${clip(n.label, 80)}"`;
      if (n.type === 'approval') return `- ${n.id} approval "${clip(n.message, 80)}"`;
      if (n.type === 'input') return `- ${n.id} input "${clip(n.prompt, 80)}"`;
      if (n.type === 'notify') return `- ${n.id} notify "${clip(n.message, 80)}"`;
      return `- ${n.id}`;
    })
    .join('\n');
  const edges = workflow.graph.edges.map((e) => `${e.from}→${e.to}`).join(', ');
  return [
    'Current automation workflow (the one open in Automations, or the last one created in this chat).',
    'When the user asks to change, edit, update, or revise this automation, call workflow_update.',
    'Do not call workflow_propose for an edit — that creates a separate draft.',
    `id: ${workflow.id}`,
    `name: ${workflow.name}`,
    `status: ${workflow.status}`,
    workflow.description ? `description: ${clip(workflow.description, 400)}` : '',
    'nodes:',
    nodes,
    edges ? `edges: ${edges}` : '',
    'workflow_update with no workflow_id revises this workflow. Pass node_patches or trigger for a small edit, or graph to replace the steps.',
  ]
    .filter(Boolean)
    .join('\n');
}

function formatPreviewSummary(name: string, summary: string[], nodes: WorkflowNode[]): string {
  return [
    `Validated workflow graph (not saved). Pass save:true only if the user asked to keep a draft.`,
    `name: ${name}`,
    `structure: ${summary.join(' → ')}`,
    `nodes: ${nodes.map((n) => `${n.id}(${n.type})`).join(' → ')}`,
  ].join('\n');
}

function normalizeTriggerKind(value: string | undefined): WorkflowTriggerKind | undefined {
  if (value === 'cron' || value === 'channel' || value === 'manual') return value;
  return undefined;
}

function parseBinding(params: Record<string, unknown>): Partial<WorkflowBinding> | null {
  if (!params.division && !params.hub_project_id && !params.folder_id) return null;
  return {
    division: (params.division as WorkflowBinding['division']) || 'general',
    hubProjectId: (params.hub_project_id as string) || null,
    hubProjectName: (params.hub_project_name as string) || null,
    launchpadProjectId:
      typeof params.launchpad_project_id === 'number' ? params.launchpad_project_id : null,
    launchpadProjectName: (params.launchpad_project_name as string) || null,
    folderId: (params.folder_id as string) || null,
    folderName: (params.folder_name as string) || null,
    canonicalKey: (params.canonical_key as string) || null,
  };
}

export function createWorkflowTools(workflowService: WorkflowService): AgentRuntimeCustomTool[] {
  const proposeTool: AgentRuntimeCustomTool = {
    name: 'workflow_propose',
    label: 'workflow_propose',
    description: [
      'Propose or validate a NEW durable automation workflow.',
      'ONLY call when the user explicitly asks to create, set up, automate, or save a new workflow.',
      'To change an existing automation, call workflow_update instead.',
      'Never call proactively, on app launch, while briefing, or while executing another workflow.',
      'Default is validation-only (does not write). Pass save:true to persist a DRAFT — never enables.',
      'Optional workspace binding: division general|hub|project|folder plus hub_project_id / folder_id when relevant.',
      'Prefer name + structured graph. Prose-only: pass description.',
    ].join(' '),
    parameters: Type.Object({
      description: Type.Optional(
        Type.String({
          minLength: 3,
          description: 'Natural-language automation request when graph is not provided.',
        })
      ),
      name: Type.Optional(
        Type.String({
          description: 'Short human title (required when graph is provided).',
        })
      ),
      graph: Type.Optional(
        Type.Object({
          nodes: Type.Array(Type.Any()),
          edges: Type.Array(Type.Any()),
        })
      ),
      require_approval: Type.Optional(
        Type.Boolean({
          description: 'Default true — inject approval gate if missing from graph.',
        })
      ),
      save: Type.Optional(
        Type.Boolean({
          description:
            'If true, persist as a draft. Default false. Only true when the user asked to save/create.',
        })
      ),
      division: Type.Optional(
        Type.String({ description: 'Workspace: general | hub | project | folder' })
      ),
      hub_project_id: Type.Optional(Type.String()),
      hub_project_name: Type.Optional(Type.String()),
      launchpad_project_id: Type.Optional(Type.Number()),
      launchpad_project_name: Type.Optional(Type.String()),
      folder_id: Type.Optional(Type.String()),
      folder_name: Type.Optional(Type.String()),
      canonical_key: Type.Optional(Type.String()),
    }),
    async execute(_toolCallId, params) {
      const p = params as {
        description?: string;
        name?: string;
        graph?: { nodes?: unknown[]; edges?: unknown[] };
        require_approval?: boolean;
        save?: boolean;
        division?: string;
        hub_project_id?: string;
        hub_project_name?: string;
        launchpad_project_id?: number;
        launchpad_project_name?: string;
        folder_id?: string;
        folder_name?: string;
        canonical_key?: string;
      };
      const save = p.save === true;
      const binding = parseBinding(p as Record<string, unknown>);

      try {
        if (p.graph?.nodes && p.graph?.edges && p.name?.trim()) {
          const graph: WorkflowGraph = {
            version: WORKFLOW_SCHEMA_VERSION,
            nodes: p.graph.nodes as WorkflowNode[],
            edges: (p.graph.edges as WorkflowEdge[]).map((e, i) => ({
              id: e.id || `e_${i}`,
              from: e.from,
              to: e.to,
            })),
          };
          const built = buildWorkflowFromGraphInput({
            name: p.name.trim(),
            description: p.description,
            graph,
            requireApproval: p.require_approval !== false,
          });
          if (!save) {
            return {
              content: [
                {
                  type: 'text' as const,
                  text: formatPreviewSummary(
                    built.input.name,
                    built.summary,
                    built.input.graph.nodes
                  ),
                },
              ],
              details: built.input,
            };
          }
          const result = workflowService.proposeFromGraph({
            name: p.name.trim(),
            description: p.description,
            graph,
            requireApproval: p.require_approval !== false,
            binding,
          });
          return {
            content: [
              {
                type: 'text' as const,
                text: formatDraftSummary(result.workflow, result.summary, result.reused),
              },
            ],
            details: result.workflow,
          };
        }

        const description = String(p.description || p.name || '').trim();
        if (description.length < 3) {
          return {
            content: [
              {
                type: 'text' as const,
                text: 'Provide description (prose) or name+graph (structured). Graph needs name, nodes[], edges[].',
              },
            ],
            details: undefined,
          };
        }

        if (!save) {
          const built = await buildWorkflowFromDescriptionAsync(description);
          return {
            content: [
              {
                type: 'text' as const,
                text: formatPreviewSummary(
                  built.input.name,
                  built.summary,
                  built.input.graph.nodes
                ),
              },
            ],
            details: built.input,
          };
        }

        const result = await workflowService.proposeFromDescription(description, { binding });
        const summary = result.workflow.graph.nodes.map((n) => {
          if (n.type === 'trigger') return `trigger:${n.trigger}`;
          return n.type;
        });
        return {
          content: [
            {
              type: 'text' as const,
              text: formatDraftSummary(result.workflow, summary, result.reused),
            },
          ],
          details: result.workflow,
        };
      } catch (error) {
        const message =
          error instanceof WorkflowGraphValidationError
            ? error.message
            : error instanceof Error
              ? error.message
              : String(error);
        return {
          content: [
            {
              type: 'text' as const,
              text: `Workflow proposal failed validation: ${message}. Fix the graph/description and try again.`,
            },
          ],
          details: undefined,
        };
      }
    },
  };

  const listTool: AgentRuntimeCustomTool = {
    name: 'workflow_list',
    label: 'workflow_list',
    description:
      'List saved visual workflows and their status. Use workflow_update to change one. Do not call workflow_propose unless the user asks to create a new one.',
    parameters: Type.Object({}),
    async execute() {
      const items = workflowService.list();
      if (!items.length) {
        return {
          content: [{ type: 'text' as const, text: 'No workflows saved yet.' }],
          details: undefined,
        };
      }
      const lines = items.map((w) => {
        const trigger = w.graph.nodes.find((n) => n.type === 'trigger');
        const trig =
          trigger && trigger.type === 'trigger'
            ? `${trigger.trigger}${trigger.cron?.times ? `@${trigger.cron.times.join(',')}` : ''}`
            : 'none';
        return `- ${w.id}: ${w.name} [${w.status}] workspace=${w.division} trigger=${trig} nodes=${w.graph.nodes.length}`;
      });
      return {
        content: [{ type: 'text' as const, text: lines.join('\n') }],
        details: undefined,
      };
    },
  };

  const updateTool: AgentRuntimeCustomTool = {
    name: 'workflow_update',
    label: 'workflow_update',
    description: [
      'Update the current automation workflow in place. Never creates a second workflow.',
      'Call when the user asks to change, edit, revise, or update an existing automation.',
      'Omit workflow_id to update the automation open in Automations (or the last one created in this chat).',
      'Prefer trigger and node_patches for a small change (new time, rewritten step).',
      'Pass graph only when replacing the steps. Pass instruction alone to rebuild from the current description plus that change.',
      'Status stays as-is unless the user asked to enable or disable it.',
    ].join(' '),
    parameters: Type.Object({
      workflow_id: Type.Optional(
        Type.String({
          description: 'Existing workflow id. Omit to update the current automation.',
        })
      ),
      name: Type.Optional(
        Type.String({ description: 'New title. Omit to keep the current title.' })
      ),
      description: Type.Optional(Type.String({ description: 'Replacement stored description.' })),
      instruction: Type.Optional(
        Type.String({
          description:
            'What to change, in prose. Without graph or node_patches, rebuilds the workflow from the current description plus this text.',
        })
      ),
      graph: Type.Optional(
        Type.Object({
          nodes: Type.Array(Type.Any()),
          edges: Type.Array(Type.Any()),
        })
      ),
      require_approval: Type.Optional(
        Type.Boolean({
          description: 'Only when replacing graph. Default false — do not add an approval gate.',
        })
      ),
      status: Type.Optional(
        Type.String({
          description: 'draft | enabled | disabled. Set only when the user asked to change status.',
        })
      ),
      trigger: Type.Optional(
        Type.Object({
          trigger: Type.Optional(Type.String({ description: 'cron | channel | manual' })),
          times: Type.Optional(Type.Array(Type.String({ description: 'HH:MM' }))),
          weekdays: Type.Optional(Type.Array(Type.Number({ description: '0=Sun … 6=Sat' }))),
          channel: Type.Optional(Type.String()),
          label: Type.Optional(Type.String()),
        })
      ),
      node_patches: Type.Optional(
        Type.Array(
          Type.Object({
            node_id: Type.String(),
            label: Type.Optional(Type.String()),
            prompt: Type.Optional(Type.String()),
            message: Type.Optional(Type.String()),
            tool_name: Type.Optional(Type.String()),
            model: Type.Optional(Type.String()),
            times: Type.Optional(Type.Array(Type.String())),
            weekdays: Type.Optional(Type.Array(Type.Number())),
            channel: Type.Optional(Type.String()),
            trigger: Type.Optional(Type.String()),
          })
        )
      ),
    }),
    async execute(_toolCallId, params) {
      const p = params as {
        workflow_id?: string;
        name?: string;
        description?: string;
        instruction?: string;
        graph?: { nodes?: unknown[]; edges?: unknown[] };
        require_approval?: boolean;
        status?: string;
        trigger?: {
          trigger?: string;
          times?: string[];
          weekdays?: number[];
          channel?: string;
          label?: string;
        };
        node_patches?: Array<{
          node_id: string;
          label?: string;
          prompt?: string;
          message?: string;
          tool_name?: string;
          model?: string;
          times?: string[];
          weekdays?: number[];
          channel?: string;
          trigger?: string;
        }>;
      };

      const status = p.status?.trim();
      if (status && status !== 'draft' && status !== 'enabled' && status !== 'disabled') {
        return {
          content: [
            {
              type: 'text' as const,
              text: 'status must be draft, enabled, or disabled.',
            },
          ],
          details: undefined,
        };
      }

      try {
        const result = await workflowService.revise({
          workflowId: p.workflow_id,
          name: p.name,
          description: p.description,
          instruction: p.instruction,
          graph:
            p.graph?.nodes && p.graph?.edges
              ? {
                  version: WORKFLOW_SCHEMA_VERSION,
                  nodes: p.graph.nodes as WorkflowNode[],
                  edges: (p.graph.edges as WorkflowEdge[]).map((e, i) => ({
                    id: e.id || `e_${i}`,
                    from: e.from,
                    to: e.to,
                  })),
                }
              : undefined,
          requireApproval: p.require_approval === true,
          status: status as WorkflowStatus | undefined,
          trigger: p.trigger
            ? {
                trigger: normalizeTriggerKind(p.trigger.trigger),
                times: p.trigger.times,
                weekdays: p.trigger.weekdays,
                channel: p.trigger.channel,
                label: p.trigger.label,
              }
            : undefined,
          nodePatches: p.node_patches?.map((patch) => ({
            nodeId: patch.node_id,
            label: patch.label,
            prompt: patch.prompt,
            message: patch.message,
            toolName: patch.tool_name,
            model: patch.model,
            times: patch.times,
            weekdays: patch.weekdays,
            channel: patch.channel,
            trigger: normalizeTriggerKind(patch.trigger),
          })),
        });
        return {
          content: [
            {
              type: 'text' as const,
              text: formatUpdatedSummary(result.workflow, result.summary),
            },
          ],
          details: result.workflow,
        };
      } catch (error) {
        const message =
          error instanceof WorkflowGraphValidationError
            ? error.message
            : error instanceof Error
              ? error.message
              : String(error);
        return {
          content: [
            {
              type: 'text' as const,
              text: `Workflow update failed: ${message}`,
            },
          ],
          details: undefined,
        };
      }
    },
  };

  return [proposeTool, listTool, updateTool];
}

export class WorkflowExtension implements AgentRuntimeExtension {
  readonly name = 'workflows';

  constructor(private readonly workflowService: WorkflowService) {}

  async beforeSessionRun({
    session,
    prompt,
  }: Parameters<
    NonNullable<AgentRuntimeExtension['beforeSessionRun']>
  >[0]): Promise<BeforeSessionRunResult | void> {
    if (session.incognito) return;
    if (
      isWorkflowAgentExecutionContext({
        title: session.title,
        prompt,
      })
    ) {
      return;
    }
    const focused = this.workflowService.getFocusedWorkflow();
    return {
      customTools: createWorkflowTools(this.workflowService),
      ...(focused ? { promptPrefix: formatFocusedWorkflowPrompt(focused) } : {}),
    };
  }
}
