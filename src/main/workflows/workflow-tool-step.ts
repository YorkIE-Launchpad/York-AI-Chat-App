/**
 * Deterministic MCP tool steps for workflow runs (Phase 2).
 * No agent fallback; permissions use the same rules cache as chat.
 */
import type { MCPManager, MCPTool } from '../mcp/mcp-manager';
import { leanMcpToolArgs, type McpInputSchema } from '../agent/mcp-tool-payload';
import { normalizeMcpToolResultForModel } from '../agent/tool-result-utils';
import {
  isStrictRemoteSession,
  resolveSessionToolPermission,
} from '../config/permission-rules-store';
import {
  isChatBuiltinToolName,
  lookupWorkflowMcpToolRef,
} from '../../shared/workflow-session-capture';

export const WORKFLOW_TOOL_STEP_TIMEOUT_MS = 3 * 60_000;
export const WORKFLOW_TOOL_HANDOFF_MAX_CHARS = 8_000;
export const WORKFLOW_TOOL_OUTPUT_MAX_CHARS = 12_000;

export class WorkflowRunAbortedError extends Error {
  constructor(message = 'Workflow run was cancelled') {
    super(message);
    this.name = 'WorkflowRunAbortedError';
  }
}

export function workflowPermissionSessionId(workflowId: string): string {
  return `workflow:${workflowId}`;
}

function raceTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new Error(
          `${label} timed out after ${Math.round(ms / 1000)}s. Check connectors and retry with a new run.`
        )
      );
    }, ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

export function resolveWorkflowMcpTool(mcpManager: MCPManager, rawToolName: string): MCPTool {
  const name = rawToolName.trim();
  if (!name) {
    throw new Error(
      'Tool step requires a tool name (for example mcp__York_IE_HUB__list_employees).'
    );
  }
  const catalog = mcpManager.getTools().map((t) => ({
    name: t.name,
    originalName: t.originalName,
  }));
  const ref = lookupWorkflowMcpToolRef(catalog, name);
  const effectiveName = ref?.name ?? name;
  const tool =
    mcpManager.getTool(effectiveName) ??
    mcpManager.getTools().find((t) => t.originalName === name || t.name === name);
  if (!tool) {
    if (isChatBuiltinToolName(name)) {
      throw new Error(
        `"${name}" is a chat built-in tool, not an MCP tool step. Use an Agent step, or re-capture the chat from the sidebar.`
      );
    }
    throw new Error(
      `MCP tool not found: ${name}. Connect the MCP server in Settings, then pick a tool name from the catalog.`
    );
  }
  return tool;
}

export function prepareWorkflowToolArgs(
  tool: MCPTool,
  args: Record<string, unknown> | undefined
): Record<string, unknown> {
  const schema = tool.inputSchema as McpInputSchema | undefined;
  const lean = leanMcpToolArgs(args ?? {}, schema);
  const required = new Set(schema?.required ?? []);
  for (const key of required) {
    if (!(key in lean)) {
      throw new Error(`Tool "${tool.name}" is missing required argument "${key}".`);
    }
    const value = lean[key];
    if (value === undefined || value === null || value === '') {
      throw new Error(`Tool "${tool.name}" argument "${key}" cannot be empty.`);
    }
  }
  return lean;
}

export function boundWorkflowToolResult(
  result: unknown,
  toolName: string
): {
  summary: string;
  preview: unknown;
} {
  const normalized = normalizeMcpToolResultForModel(result, {
    compress: true,
    maxChars: WORKFLOW_TOOL_HANDOFF_MAX_CHARS,
    toolName,
  });
  const summary = (normalized.text || '(no output)').trim();
  let preview: unknown = result;
  try {
    const asText = JSON.stringify(result);
    if (asText.length > WORKFLOW_TOOL_OUTPUT_MAX_CHARS) {
      preview = {
        truncated: true,
        preview: asText.slice(0, WORKFLOW_TOOL_OUTPUT_MAX_CHARS),
      };
    }
  } catch {
    preview = { truncated: true, preview: summary };
  }
  return { summary, preview };
}

export type WorkflowToolPermissionRequest = (input: {
  sessionId: string;
  toolUseId: string;
  toolName: string;
  args: Record<string, unknown>;
  message: string;
}) => Promise<'allow' | 'deny'>;

export async function executeWorkflowToolStep(input: {
  mcpManager: MCPManager;
  workflowId: string;
  runId: string;
  nodeId: string;
  toolName: string;
  args?: Record<string, unknown>;
  requestPermission: WorkflowToolPermissionRequest;
  isRunCancelled: () => boolean;
}): Promise<{
  canonicalToolName: string;
  args: Record<string, unknown>;
  summary: string;
  preview: unknown;
}> {
  if (input.isRunCancelled()) {
    throw new WorkflowRunAbortedError();
  }

  const tool = resolveWorkflowMcpTool(input.mcpManager, input.toolName);
  const preparedArgs = prepareWorkflowToolArgs(tool, input.args);
  const sessionId = workflowPermissionSessionId(input.workflowId);
  let permission = resolveSessionToolPermission(sessionId, tool.name, preparedArgs);
  if (isStrictRemoteSession(sessionId) && permission === 'allow') {
    permission = 'ask';
  }
  if (permission === 'deny') {
    throw new Error(
      `Tool "${tool.name}" is denied by your permission rules or connector write policy. Update Settings → Permissions or enable writes for this connector.`
    );
  }

  if (permission === 'ask') {
    const decision = await input.requestPermission({
      sessionId,
      toolUseId: `${input.runId}:${input.nodeId}`,
      toolName: tool.name,
      args: preparedArgs,
      message: `Workflow tool step requests "${tool.name}". Allow this call?`,
    });
    if (decision !== 'allow') {
      throw new Error(`Tool "${tool.name}" was not approved.`);
    }
  }

  if (input.isRunCancelled()) {
    throw new WorkflowRunAbortedError();
  }

  let result: unknown;
  try {
    result = await raceTimeout(
      input.mcpManager.callTool(tool.name, preparedArgs),
      WORKFLOW_TOOL_STEP_TIMEOUT_MS,
      `Tool "${tool.name}"`
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Tool "${tool.name}" failed: ${message}`);
  }

  const { summary, preview } = boundWorkflowToolResult(result, tool.name);
  return {
    canonicalToolName: tool.name,
    args: preparedArgs,
    summary,
    preview,
  };
}
