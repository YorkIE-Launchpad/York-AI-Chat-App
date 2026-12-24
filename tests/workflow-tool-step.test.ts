import { describe, expect, it, vi } from 'vitest';
import type { MCPManager, MCPTool } from '../src/main/mcp/mcp-manager';
import {
  executeWorkflowToolStep,
  prepareWorkflowToolArgs,
  WorkflowRunAbortedError,
} from '../src/main/workflows/workflow-tool-step';

function mockTool(overrides: Partial<MCPTool> = {}): MCPTool {
  return {
    name: 'mcp__Hub__list_items',
    description: 'List items',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number' } },
      required: ['limit'],
    },
    toolDefinition: {} as MCPTool['toolDefinition'],
    serverId: 'srv',
    serverName: 'Hub',
    ...overrides,
  };
}

describe('workflow-tool-step', () => {
  it('prepareWorkflowToolArgs rejects missing required fields', () => {
    const tool = mockTool({
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
      },
    });
    expect(() => prepareWorkflowToolArgs(tool, {})).toThrow(/missing required argument "query"/);
  });

  it('executeWorkflowToolStep calls MCP after allow permission', async () => {
    const tool = mockTool();
    const mcpManager = {
      getTool: vi.fn(() => tool),
      getTools: vi.fn(() => [tool]),
      callTool: vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] })),
    } as unknown as MCPManager;

    const result = await executeWorkflowToolStep({
      mcpManager,
      workflowId: 'wf_1',
      runId: 'run_1',
      nodeId: 'tool_1',
      toolName: tool.name,
      args: { limit: 5 },
      requestPermission: vi.fn(),
      isRunCancelled: () => false,
    });

    expect(mcpManager.callTool).toHaveBeenCalledWith(tool.name, { limit: 5 });
    expect(result.summary).toContain('ok');
  });

  it('executeWorkflowToolStep throws when run cancelled before call', async () => {
    const tool = mockTool();
    const mcpManager = {
      getTool: vi.fn(() => tool),
      getTools: vi.fn(() => [tool]),
      callTool: vi.fn(),
    } as unknown as MCPManager;

    await expect(
      executeWorkflowToolStep({
        mcpManager,
        workflowId: 'wf_1',
        runId: 'run_1',
        nodeId: 'tool_1',
        toolName: tool.name,
        args: { limit: 1 },
        requestPermission: vi.fn(),
        isRunCancelled: () => true,
      })
    ).rejects.toBeInstanceOf(WorkflowRunAbortedError);
  });

  it('executeWorkflowToolStep aborts after allow when run cancelled', async () => {
    const tool = mockTool();
    const mcpManager = {
      getTool: vi.fn(() => tool),
      getTools: vi.fn(() => [tool]),
      callTool: vi.fn(),
    } as unknown as MCPManager;
    let checks = 0;

    await expect(
      executeWorkflowToolStep({
        mcpManager,
        workflowId: 'wf_1',
        runId: 'run_1',
        nodeId: 'tool_1',
        toolName: tool.name,
        args: { limit: 1 },
        requestPermission: vi.fn(async () => 'allow'),
        isRunCancelled: () => {
          checks += 1;
          return checks > 1;
        },
      })
    ).rejects.toBeInstanceOf(WorkflowRunAbortedError);
    expect(mcpManager.callTool).not.toHaveBeenCalled();
  });
});
