/**
 * Deterministic capture: chat session → draft workflow graph + provenance.
 */
import type { Message } from '../renderer/types';
import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from './workflows';
import {
  WORKFLOW_SCHEMA_VERSION,
  buildWorkflowTitle,
  isWorkflowAgentExecutionContext,
} from './workflows';
import {
  permissionInputRequiresExplicitAllow,
  truncatePermissionInputPreview,
} from './permission-policy';
import { collectWorkflowGraphValidationIssues } from './workflow-graph-validation';

const NODE_X_START = 240;
const NODE_X_STEP = 200;
const MAX_NARRATIVE_CHARS = 4_000;
const MIN_NARRATIVE_CHARS = 24;
const TOOL_RESULT_SNIPPET = 280;

/** Tools that must not become workflow steps (authoring / internal UX). */
export const SESSION_CAPTURE_TOOL_DENYLIST = new Set([
  'workflow_propose',
  'workflow_update',
  'workflow_list',
  'ask-user-question',
  'sleep-tool',
]);

/**
 * Chat built-ins (pi / local tools). Workflow **tool** nodes only run MCP (`mcp__…`);
 * these are captured as **agent** steps instead.
 */
export const SESSION_CAPTURE_CHAT_BUILTIN_TOOLS = new Set([
  'read',
  'write',
  'edit',
  'bash',
  'glob',
  'grep',
  'find',
  'ls',
  'list',
  'list_directory',
  'webfetch',
  'websearch',
  'todowrite',
  'todoread',
]);

const OUTBOUND_TOOL_RE =
  /\b(notify|send|post|slack|email|message|publish|share|invite|create_issue|comment)\b/i;

export type SessionCaptureTimelineEvent =
  | {
      kind: 'userMessage';
      messageId: string;
      timestamp: number;
      text: string;
      authorName?: string;
    }
  | {
      kind: 'assistantMessage';
      messageId: string;
      timestamp: number;
      text: string;
    }
  | {
      kind: 'toolCall';
      messageId: string;
      timestamp: number;
      toolUseId: string;
      name: string;
      displayName?: string;
      input: Record<string, unknown>;
    }
  | {
      kind: 'toolResult';
      messageId: string;
      timestamp: number;
      toolUseId: string;
      snippet: string;
      isError: boolean;
    };

export type CaptureProvenanceStep = {
  nodeId: string;
  nodeType: WorkflowNode['type'];
  label: string;
  sourceMessageId?: string;
  sourceTimestamp?: number;
  detail?: string;
};

export class SessionCaptureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionCaptureError';
  }
}

export type SessionCaptureBuildResult = {
  graph: WorkflowGraph;
  provenance: CaptureProvenanceStep[];
  warnings: string[];
  defaultName: string;
  defaultDescription: string;
};

function clipText(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1)}…`;
}

function messageTextBlocks(message: Message): string {
  const parts: string[] = [];
  for (const block of message.content) {
    if (block.type === 'text' && block.text?.trim()) {
      parts.push(block.text.trim());
    }
  }
  return parts.join('\n').trim();
}

function isCapturableToolName(name: string): boolean {
  const base = name.trim();
  if (!base || SESSION_CAPTURE_TOOL_DENYLIST.has(base)) return false;
  const short = base.includes('__') ? base.split('__').pop() || base : base;
  if (SESSION_CAPTURE_TOOL_DENYLIST.has(short)) return false;
  return true;
}

export function toolRequiresApprovalGate(name: string, input: Record<string, unknown>): boolean {
  if (permissionInputRequiresExplicitAllow(input)) return true;
  if (OUTBOUND_TOOL_RE.test(name)) return true;
  const short = name.split('__').pop() || name;
  if (OUTBOUND_TOOL_RE.test(short)) return true;
  const lower = name.toLowerCase();
  if (lower === 'write' || lower === 'edit' || lower === 'bash') return true;
  return false;
}

/** Whether capture save should inject the default trailing “Approve side effects” node. */
export function sessionCaptureNeedsDefaultApproval(graph: WorkflowGraph): boolean {
  if (graph.nodes.some((n) => n.type === 'approval')) {
    return false;
  }
  for (const node of graph.nodes) {
    if (node.type === 'agent' || node.type === 'notify') {
      return true;
    }
    if (node.type === 'tool' && node.toolName) {
      if (toolRequiresApprovalGate(node.toolName, node.args ?? {})) {
        return true;
      }
    }
  }
  return false;
}

function clearNarrative(narrative: { user: string[]; assistant: string[] }): void {
  narrative.user = [];
  narrative.assistant = [];
}

/** Use the user’s ask as the tool step label; drop pre-tool assistant chatter. */
export function buildPostToolFormatAgentPrompt(userGoal: string): string {
  const goal = userGoal.trim();
  return [
    'The previous workflow step(s) already ran the MCP tool(s) captured from this chat.',
    'Use the prior step output in context — do not repeat the same fetch unless output is missing or invalid.',
    '',
    'Deliver what the user asked for in the original chat:',
    goal,
  ].join('\n');
}

/** After MCP tool step(s), add one Agent to format/summarize like the chat reply (not replay assistant text). */
function appendPostToolDeliverableAgentIfNeeded(
  firstUserGoal: string,
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
  provenance: CaptureProvenanceStep[],
  prevId: string,
  x: number,
  counters: { agent: number },
  warnings: string[]
): { prevId: string; x: number } {
  const toolCount = nodes.filter((n) => n.type === 'tool').length;
  const hasAgent = nodes.some((n) => n.type === 'agent');
  const goal = firstUserGoal.trim();
  if (toolCount === 0 || hasAgent || goal.length < MIN_NARRATIVE_CHARS) {
    return { prevId, x };
  }
  warnings.push(
    'Added an Agent step after tool step(s) to format output like your chat reply (tool steps stay deterministic).'
  );
  const label = clipText(goal, 60);
  return appendAgentStep(
    buildPostToolFormatAgentPrompt(goal),
    label,
    'Post-tool deliverable (format prior MCP output)',
    { messageId: 'capture-format', timestamp: Date.now() },
    nodes,
    edges,
    provenance,
    prevId,
    x,
    counters
  );
}

function absorbUserGoalForMcpTool(
  narrative: { user: string[]; assistant: string[] },
  fallbackLabel: string,
  consumeUserGoal: boolean
): string {
  const userText = narrative.user.join('\n').trim();
  clearNarrative(narrative);
  if (consumeUserGoal && userText.length >= MIN_NARRATIVE_CHARS) {
    return clipText(userText, 60);
  }
  return fallbackLabel;
}

/** Workflow executor tool steps resolve MCP catalog tools only (`mcp__Server__tool`). */
export function isWorkflowMcpToolName(name: string): boolean {
  return name.trim().startsWith('mcp__');
}

export function isChatBuiltinToolName(name: string): boolean {
  const base = name.trim().toLowerCase();
  const short = (base.split('__').pop() || base).toLowerCase();
  return (
    SESSION_CAPTURE_CHAT_BUILTIN_TOOLS.has(base) || SESSION_CAPTURE_CHAT_BUILTIN_TOOLS.has(short)
  );
}

export function builtInToolToAgentPrompt(name: string, input: Record<string, unknown>): string {
  const n = name.toLowerCase();
  const path = input.file_path ?? input.path;
  if (n === 'read') {
    return `Read the file at ${String(path ?? 'the path from the original chat')} and use its contents for the next steps in this automation.`;
  }
  if (n === 'grep') {
    return `Search for pattern "${String(input.pattern ?? '')}"${path ? ` under ${String(path)}` : ' in the workspace'} and summarize matches.`;
  }
  if (n === 'glob') {
    return `Find files matching "${String(input.pattern ?? input.glob_pattern ?? '*')}" and summarize results.`;
  }
  if (n === 'list_directory' || n === 'list' || n === 'ls') {
    return `List directory "${String(path ?? '.')}" and summarize entries needed for this automation.`;
  }
  if (n === 'write' || n === 'edit') {
    return `Apply the same ${n} operation as in the source chat (target: ${String(path ?? 'see prior context')}).`;
  }
  if (n === 'bash') {
    return `Run the shell command required for this step: ${String(input.command ?? 'as implied by the automation goal')}`;
  }
  const safe = truncatePermissionInputPreview(input);
  return `Repeat the chat step that used "${name}" with: ${JSON.stringify(safe)}`;
}

/** Snapshot of MCP tools at capture time (same shape the workflow executor resolves). */
export type WorkflowCaptureToolRef = {
  name: string;
  originalName?: string;
};

export type ResolvedWorkflowCaptureStep =
  | {
      kind: 'tool';
      toolName: string;
      label: string;
      mapNote?: string;
    }
  | {
      kind: 'agent';
      prompt: string;
      label: string;
      mapNote: string;
    };

function normalizeToolLookupKey(value: string): string {
  return value.trim().toLowerCase();
}

/** Resolve a chat/tool name against the live MCP catalog (exact name, then originalName). */
export function lookupWorkflowMcpToolRef(
  catalog: WorkflowCaptureToolRef[] | undefined,
  rawToolName: string
): WorkflowCaptureToolRef | null {
  if (!catalog?.length) return null;
  const name = rawToolName.trim();
  if (!name) return null;
  const exact = catalog.find((t) => t.name === name);
  if (exact) return exact;
  const lower = normalizeToolLookupKey(name);
  const byOriginal = catalog.find(
    (t) => t.originalName && normalizeToolLookupKey(t.originalName) === lower
  );
  if (byOriginal) return byOriginal;
  const short = name.includes('__') ? name.split('__').pop() || name : name;
  const shortLower = normalizeToolLookupKey(short);
  const byShort = catalog.find(
    (t) => t.originalName && normalizeToolLookupKey(t.originalName) === shortLower
  );
  if (byShort) return byShort;
  if (isWorkflowMcpToolName(name)) {
    return catalog.find((t) => t.name === name) ?? { name };
  }
  return null;
}

/**
 * Decide Tool vs Agent step from chat evidence + current MCP catalog.
 * Tool nodes always store a catalog `mcp__…` name when possible.
 */
export function resolveChatToolForWorkflowCapture(
  rawName: string,
  displayName: string | undefined,
  input: Record<string, unknown>,
  catalog: WorkflowCaptureToolRef[] | undefined
): ResolvedWorkflowCaptureStep {
  const label = displayName?.trim() || rawName.split('__').pop() || rawName.trim() || 'Step';
  const mcpRef = lookupWorkflowMcpToolRef(catalog, rawName);
  if (mcpRef) {
    const mapNote =
      mcpRef.name !== rawName.trim()
        ? `Mapped chat tool "${rawName}" → ${mcpRef.name}`
        : catalog?.some((t) => t.name === mcpRef.name)
          ? undefined
          : `MCP tool "${mcpRef.name}" is not in the current catalog — connect the server before running.`;
    return { kind: 'tool', toolName: mcpRef.name, label, mapNote };
  }
  if (isWorkflowMcpToolName(rawName)) {
    return {
      kind: 'tool',
      toolName: rawName.trim(),
      label,
      mapNote: `MCP tool "${rawName}" is not in the current catalog — connect the server before running.`,
    };
  }
  return {
    kind: 'agent',
    prompt: builtInToolToAgentPrompt(rawName, input),
    label,
    mapNote: catalog?.length
      ? `Chat tool "${rawName}" is not in the MCP catalog; captured as an Agent step.`
      : `Chat tool "${rawName}" captured as an Agent step (MCP catalog was empty).`,
  };
}

export function assertSessionCapturable(input: {
  sessionTitle?: string | null;
  firstUserPrompt?: string | null;
  incognito?: boolean;
  timeline: SessionCaptureTimelineEvent[];
}): void {
  if (input.incognito) {
    throw new SessionCaptureError('Incognito chats cannot be turned into workflows.');
  }
  if (
    isWorkflowAgentExecutionContext({
      title: input.sessionTitle,
      prompt: input.firstUserPrompt,
    })
  ) {
    throw new SessionCaptureError(
      'This chat is a workflow agent step. Open the parent automation run instead.'
    );
  }
  const toolCalls = input.timeline.filter((e) => e.kind === 'toolCall');
  const capturable = toolCalls.filter((e) => isCapturableToolName(e.name));
  if (capturable.length === 0) {
    throw new SessionCaptureError('No automatable tool steps found in this chat.');
  }
}

export function extractSessionCaptureTimeline(messages: Message[]): SessionCaptureTimelineEvent[] {
  const timeline: SessionCaptureTimelineEvent[] = [];
  for (const message of messages) {
    if (message.localStatus === 'cancelled') continue;
    const text = messageTextBlocks(message);
    if (message.role === 'user') {
      if (text) {
        timeline.push({
          kind: 'userMessage',
          messageId: message.id,
          timestamp: message.timestamp,
          text,
          authorName: message.authorName,
        });
      }
      for (const block of message.content) {
        if (block.type !== 'tool_result') continue;
        const snippet = clipText(
          typeof block.content === 'string' ? block.content : String(block.content),
          TOOL_RESULT_SNIPPET
        );
        timeline.push({
          kind: 'toolResult',
          messageId: message.id,
          timestamp: message.timestamp,
          toolUseId: block.toolUseId,
          snippet,
          isError: Boolean(block.isError),
        });
      }
    } else if (message.role === 'assistant') {
      if (text) {
        timeline.push({
          kind: 'assistantMessage',
          messageId: message.id,
          timestamp: message.timestamp,
          text,
        });
      }
      for (const block of message.content) {
        if (block.type !== 'tool_use') continue;
        timeline.push({
          kind: 'toolCall',
          messageId: message.id,
          timestamp: message.timestamp,
          toolUseId: block.id,
          name: block.name,
          displayName: block.displayName,
          input: block.input ?? {},
        });
      }
    }
  }
  return timeline;
}

export function firstUserMessageText(messages: Message[]): string | null {
  for (const message of messages) {
    if (message.role !== 'user') continue;
    const text = messageTextBlocks(message);
    if (text) return text;
  }
  return null;
}

function flushNarrativeNode(
  narrative: { user: string[]; assistant: string[] },
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
  provenance: CaptureProvenanceStep[],
  prevId: string,
  x: number,
  counters: { agent: number }
): { prevId: string; x: number } {
  const userText = narrative.user.join('\n').trim();
  const assistantText = narrative.assistant.join('\n').trim();
  narrative.user = [];
  narrative.assistant = [];
  const combined = [
    userText && `User goal:\n${userText}`,
    assistantText && `Context:\n${assistantText}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  if (combined.length < MIN_NARRATIVE_CHARS) {
    return { prevId, x };
  }
  counters.agent += 1;
  const id = `agent_${counters.agent}`;
  const prompt = clipText(combined, MAX_NARRATIVE_CHARS);
  nodes.push({
    id,
    type: 'agent',
    label: clipText(userText || `Agent step ${counters.agent}`, 60),
    prompt,
    x,
    y: 80,
  });
  edges.push({ id: `e_${prevId}_${id}`, from: prevId, to: id });
  provenance.push({
    nodeId: id,
    nodeType: 'agent',
    label: `Agent: ${clipText(userText || 'Follow-up', 48)}`,
    detail: 'Inferred from chat messages between tool steps',
  });
  return { prevId: id, x: x + NODE_X_STEP };
}

function appendAgentStep(
  prompt: string,
  label: string,
  provenanceDetail: string,
  source: { messageId: string; timestamp: number },
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
  provenance: CaptureProvenanceStep[],
  prevId: string,
  x: number,
  counters: { agent: number }
): { prevId: string; x: number } {
  counters.agent += 1;
  const id = `agent_${counters.agent}`;
  nodes.push({
    id,
    type: 'agent',
    label: clipText(label, 60),
    prompt: clipText(prompt, MAX_NARRATIVE_CHARS),
    x,
    y: 80,
  });
  edges.push({ id: `e_${prevId}_${id}`, from: prevId, to: id });
  provenance.push({
    nodeId: id,
    nodeType: 'agent',
    label: `Agent: ${clipText(label, 48)}`,
    sourceMessageId: source.messageId,
    sourceTimestamp: source.timestamp,
    detail: provenanceDetail,
  });
  return { prevId: id, x: x + NODE_X_STEP };
}

function pushApprovalBeforeStep(
  label: string,
  source: { messageId: string; timestamp: number },
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
  provenance: CaptureProvenanceStep[],
  prevId: string,
  x: number,
  counters: { approval: number }
): { prevId: string; x: number } {
  counters.approval += 1;
  const approvalId = `approval_${counters.approval}`;
  nodes.push({
    id: approvalId,
    type: 'approval',
    label: `Approve ${clipText(label, 40)}`,
    message: `Approve running “${clipText(label, 80)}” in this automation?`,
    requireApproval: true,
    x,
    y: 80,
  });
  edges.push({ id: `e_${prevId}_${approvalId}`, from: prevId, to: approvalId });
  provenance.push({
    nodeId: approvalId,
    nodeType: 'approval',
    label: `Approval before ${label}`,
    sourceMessageId: source.messageId,
    sourceTimestamp: source.timestamp,
    detail: 'Sensitive or outbound tool — gate added from chat evidence',
  });
  return { prevId: approvalId, x: x + NODE_X_STEP };
}

export function buildDeterministicWorkflowGraph(
  timeline: SessionCaptureTimelineEvent[],
  options?: { workflowNameHint?: string; toolCatalog?: WorkflowCaptureToolRef[] }
): SessionCaptureBuildResult {
  const warnings: string[] = [];
  const provenance: CaptureProvenanceStep[] = [];
  const nodes: WorkflowNode[] = [
    {
      id: 'trigger_1',
      type: 'trigger',
      label: 'Manual trigger',
      trigger: 'manual',
      x: 40,
      y: 80,
    },
  ];
  const edges: WorkflowEdge[] = [];
  let prevId = 'trigger_1';
  let x = NODE_X_START;
  const narrative = { user: [] as string[], assistant: [] as string[] };
  const counters = { tool: 0, agent: 0, approval: 0 };
  let firstUserForName = options?.workflowNameHint || '';
  let userGoalBoundToTool = false;

  for (const event of timeline) {
    if (event.kind === 'userMessage') {
      if (!firstUserForName) firstUserForName = event.text;
      narrative.user.push(event.text);
    } else if (event.kind === 'assistantMessage') {
      narrative.assistant.push(event.text);
    } else if (event.kind === 'toolResult') {
      continue;
    } else if (event.kind === 'toolCall') {
      if (!isCapturableToolName(event.name)) {
        warnings.push(`Skipped tool (not capturable): ${event.name}`);
        continue;
      }

      const resolved = resolveChatToolForWorkflowCapture(
        event.name,
        event.displayName,
        event.input,
        options?.toolCatalog
      );
      if (resolved.mapNote) warnings.push(resolved.mapNote);

      const source = { messageId: event.messageId, timestamp: event.timestamp };
      if (resolved.kind === 'agent') {
        ({ prevId, x } = flushNarrativeNode(
          narrative,
          nodes,
          edges,
          provenance,
          prevId,
          x,
          counters
        ));
        if (toolRequiresApprovalGate(event.name, event.input)) {
          ({ prevId, x } = pushApprovalBeforeStep(
            resolved.label,
            source,
            nodes,
            edges,
            provenance,
            prevId,
            x,
            counters
          ));
        }
        ({ prevId, x } = appendAgentStep(
          resolved.prompt,
          resolved.label,
          resolved.mapNote,
          source,
          nodes,
          edges,
          provenance,
          prevId,
          x,
          counters
        ));
        continue;
      }

      const toolLabel = absorbUserGoalForMcpTool(narrative, resolved.label, !userGoalBoundToTool);
      userGoalBoundToTool = true;

      if (toolRequiresApprovalGate(event.name, event.input)) {
        ({ prevId, x } = pushApprovalBeforeStep(
          toolLabel,
          source,
          nodes,
          edges,
          provenance,
          prevId,
          x,
          counters
        ));
      }

      const sanitizedArgs = truncatePermissionInputPreview(event.input);
      counters.tool += 1;
      const toolId = `tool_${counters.tool}`;
      nodes.push({
        id: toolId,
        type: 'tool',
        label: clipText(toolLabel, 60),
        toolName: resolved.toolName,
        args: Object.keys(sanitizedArgs).length > 0 ? sanitizedArgs : undefined,
        x,
        y: 80,
      });
      edges.push({ id: `e_${prevId}_${toolId}`, from: prevId, to: toolId });
      provenance.push({
        nodeId: toolId,
        nodeType: 'tool',
        label: `Tool: ${toolLabel}`,
        sourceMessageId: event.messageId,
        sourceTimestamp: event.timestamp,
        detail: resolved.toolName,
      });
      prevId = toolId;
      x += NODE_X_STEP;
    }
  }

  ({ prevId, x } = appendPostToolDeliverableAgentIfNeeded(
    firstUserForName,
    nodes,
    edges,
    provenance,
    prevId,
    x,
    counters,
    warnings
  ));

  const trailingUser = narrative.user.join('\n').trim();
  clearNarrative(narrative);
  if (trailingUser.length >= MIN_NARRATIVE_CHARS) {
    narrative.user = [trailingUser];
    ({ prevId, x } = flushNarrativeNode(narrative, nodes, edges, provenance, prevId, x, counters));
  }

  const graph: WorkflowGraph = {
    version: WORKFLOW_SCHEMA_VERSION,
    nodes,
    edges,
  };

  const defaultName = buildWorkflowTitle(firstUserForName || 'From chat');
  const defaultDescription = `Captured from chat. Review each step before enabling.`;

  const validation = collectWorkflowGraphValidationIssues(graph);
  for (const issue of validation) {
    if (issue.severity === 'warning') {
      warnings.push(issue.message);
    }
  }

  return {
    graph,
    provenance,
    warnings,
    defaultName,
    defaultDescription,
  };
}

export function buildSessionCaptureFromMessages(
  messages: Message[],
  meta: {
    sessionTitle?: string | null;
    incognito?: boolean;
    workflowNameHint?: string;
    toolCatalog?: WorkflowCaptureToolRef[];
  }
): SessionCaptureBuildResult {
  const timeline = extractSessionCaptureTimeline(messages);
  assertSessionCapturable({
    sessionTitle: meta.sessionTitle,
    firstUserPrompt: firstUserMessageText(messages),
    incognito: meta.incognito,
    timeline,
  });
  return buildDeterministicWorkflowGraph(timeline, {
    workflowNameHint: meta.workflowNameHint,
    toolCatalog: meta.toolCatalog,
  });
}

export type SessionCaptureLlmPolish = {
  name?: string;
  description?: string;
  agentPromptPatches?: Record<string, string>;
  warnings?: string[];
};

export type SessionCapturePreview = {
  name: string;
  description: string;
  graph: WorkflowGraph;
  provenance: CaptureProvenanceStep[];
  warnings: string[];
  validationErrors: string[];
};

export function sessionCapturePreviewFromBuild(
  built: SessionCaptureBuildResult
): SessionCapturePreview {
  const validationErrors = collectWorkflowGraphValidationIssues(built.graph)
    .filter((i) => i.severity === 'error')
    .map((i) => i.message);
  return {
    name: built.defaultName,
    description: built.defaultDescription,
    graph: built.graph,
    provenance: built.provenance,
    warnings: built.warnings,
    validationErrors,
  };
}

/** Apply LLM-only patches (never changes node count or tool args). */
export function applySessionCaptureLlmPolish(
  built: SessionCaptureBuildResult,
  polish: SessionCaptureLlmPolish | null | undefined
): SessionCaptureBuildResult {
  if (!polish) return built;
  const warnings = [...built.warnings, ...(polish.warnings ?? [])];
  const name = polish.name?.trim() ? buildWorkflowTitle(polish.name) : built.defaultName;
  const description = polish.description?.trim() || built.defaultDescription;
  const patches = polish.agentPromptPatches ?? {};
  const nodes = built.graph.nodes.map((node) => {
    if (node.type !== 'agent') return node;
    const patch = patches[node.id];
    if (!patch?.trim()) return node;
    return { ...node, prompt: clipText(patch.trim(), MAX_NARRATIVE_CHARS) };
  });
  return {
    ...built,
    defaultName: name,
    defaultDescription: description,
    warnings,
    graph: { ...built.graph, nodes },
  };
}
