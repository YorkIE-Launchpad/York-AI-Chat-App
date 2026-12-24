import { describe, expect, it } from 'vitest';
import type { Message } from '../src/renderer/types';
import {
  SessionCaptureError,
  SESSION_CAPTURE_TOOL_DENYLIST,
  applySessionCaptureLlmPolish,
  buildSessionCaptureFromMessages,
  extractSessionCaptureTimeline,
  resolveChatToolForWorkflowCapture,
  sessionCaptureNeedsDefaultApproval,
} from '../src/shared/workflow-session-capture';
import { WORKFLOW_AGENT_STEP_MARKER } from '../src/shared/workflows';

function msg(partial: Partial<Message> & Pick<Message, 'id' | 'role' | 'content'>): Message {
  return {
    sessionId: 's1',
    timestamp: Date.now(),
    ...partial,
  };
}

describe('workflow-session-capture', () => {
  it('extracts user, assistant, tool_use, and tool_result in order', () => {
    const messages: Message[] = [
      msg({
        id: 'm1',
        role: 'user',
        content: [{ type: 'text', text: 'List employees' }],
        timestamp: 1,
      }),
      msg({
        id: 'm2',
        role: 'assistant',
        content: [
          { type: 'text', text: 'Fetching list.' },
          {
            type: 'tool_use',
            id: 'tu1',
            name: 'mcp__Hub__list_employees',
            input: { limit: 5 },
          },
        ],
        timestamp: 2,
      }),
      msg({
        id: 'm3',
        role: 'user',
        content: [{ type: 'tool_result', toolUseId: 'tu1', content: 'ok', isError: false }],
        timestamp: 3,
      }),
    ];
    const timeline = extractSessionCaptureTimeline(messages);
    expect(timeline.map((e) => e.kind)).toEqual([
      'userMessage',
      'assistantMessage',
      'toolCall',
      'toolResult',
    ]);
  });

  it('resolveChatToolForWorkflowCapture uses live MCP catalog when chat used short name', () => {
    const catalog = [{ name: 'mcp__Hub__list_employees', originalName: 'list_employees' }];
    const resolved = resolveChatToolForWorkflowCapture(
      'list_employees',
      'List employees',
      { limit: 3 },
      catalog
    );
    expect(resolved.kind).toBe('tool');
    if (resolved.kind === 'tool') {
      expect(resolved.toolName).toBe('mcp__Hub__list_employees');
    }
  });

  it('resolveChatToolForWorkflowCapture falls back to agent for read when not in catalog', () => {
    const resolved = resolveChatToolForWorkflowCapture(
      'read',
      'Read',
      { file_path: 'package.json' },
      [{ name: 'mcp__Hub__list_employees', originalName: 'list_employees' }]
    );
    expect(resolved.kind).toBe('agent');
  });

  it('maps chat builtin read to agent step not MCP tool node', () => {
    const messages: Message[] = [
      msg({
        id: 'm1',
        role: 'user',
        content: [{ type: 'text', text: 'Read package.json version' }],
        timestamp: 1,
      }),
      msg({
        id: 'm2',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'tu1',
            name: 'read',
            input: { file_path: 'package.json' },
          },
        ],
        timestamp: 2,
      }),
    ];
    const built = buildSessionCaptureFromMessages(messages, {});
    expect(
      built.graph.nodes.some(
        (n) => n.type === 'tool' && (n as { toolName?: string }).toolName === 'read'
      )
    ).toBe(false);
    expect(built.graph.nodes.some((n) => n.type === 'agent')).toBe(true);
    expect(built.warnings.some((w) => w.includes('Agent step'))).toBe(true);
  });

  it('captures MCP chat as trigger, tool, and format agent (not replay of assistant summary)', () => {
    const messages: Message[] = [
      msg({
        id: 'm1',
        role: 'user',
        content: [
          {
            type: 'text',
            text: 'Use the Hub MCP tool to list employees (limit 3). Reply with names only.',
          },
        ],
        timestamp: 1,
      }),
      msg({
        id: 'm2',
        role: 'assistant',
        content: [
          { type: 'text', text: 'I will call list_employees with limit 3.' },
          {
            type: 'tool_use',
            id: 'tu1',
            name: 'list_employees',
            displayName: 'list_employees',
            input: { limit: 3 },
          },
        ],
        timestamp: 2,
      }),
      msg({
        id: 'm3',
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: 'Nishil Thakkar — Jiyanshi Patel — Shraddha Bagadi.',
          },
        ],
        timestamp: 3,
      }),
    ];
    const catalog = [{ name: 'mcp__York_IE_HUB__list_employees', originalName: 'list_employees' }];
    const built = buildSessionCaptureFromMessages(messages, { toolCatalog: catalog });
    expect(built.graph.nodes.map((n) => n.type)).toEqual(['trigger', 'tool', 'agent']);
    expect(sessionCaptureNeedsDefaultApproval(built.graph)).toBe(true);
    const formatAgent = built.graph.nodes.find((n) => n.type === 'agent');
    expect(
      formatAgent &&
        formatAgent.type === 'agent' &&
        formatAgent.prompt.includes('Reply with names only')
    ).toBe(true);
    expect(built.warnings.some((w) => w.includes('Agent step after tool step'))).toBe(true);
    const tool = built.graph.nodes.find((n) => n.type === 'tool');
    expect(tool && tool.type === 'tool' && tool.toolName).toBe('mcp__York_IE_HUB__list_employees');
  });

  it('builds linear graph with tool and skips denylisted workflow tools', () => {
    const messages: Message[] = [
      msg({
        id: 'm1',
        role: 'user',
        content: [{ type: 'text', text: 'Automate my weekly report' }],
        timestamp: 1,
      }),
      msg({
        id: 'm2',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'tu0',
            name: 'workflow_propose',
            input: { description: 'x' },
          },
          {
            type: 'tool_use',
            id: 'tu1',
            name: 'mcp__Hub__list_employees',
            input: { limit: 3 },
          },
        ],
        timestamp: 2,
      }),
    ];
    const built = buildSessionCaptureFromMessages(messages, { sessionTitle: 'Weekly report' });
    const types = built.graph.nodes.map((n) => n.type);
    expect(types).toContain('trigger');
    expect(types).toContain('tool');
    expect(types.filter((t) => t === 'tool')).toHaveLength(1);
    expect(built.provenance.some((p) => p.nodeType === 'tool')).toBe(true);
    expect(
      built.warnings.some((w) => w.includes('workflow_propose')) ||
        !built.graph.nodes.some(
          (n) => n.type === 'tool' && (n as { toolName?: string }).toolName === 'workflow_propose'
        )
    ).toBe(true);
  });

  it('injects approval before outbound-style tools', () => {
    const messages: Message[] = [
      msg({
        id: 'm1',
        role: 'user',
        content: [{ type: 'text', text: 'Post update' }],
        timestamp: 1,
      }),
      msg({
        id: 'm2',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'tu1',
            name: 'notify-user',
            input: { title: 'Hi', message: 'Hello team', level: 'info' },
          },
        ],
        timestamp: 2,
      }),
    ];
    const built = buildSessionCaptureFromMessages(messages, {});
    const idxApproval = built.graph.nodes.findIndex((n) => n.type === 'approval');
    const idxAgent = built.graph.nodes.findIndex((n) => n.type === 'agent');
    expect(idxApproval).toBeGreaterThan(-1);
    expect(idxAgent).toBeGreaterThan(idxApproval);
  });

  it('rejects workflow agent execution sessions', () => {
    const messages: Message[] = [
      msg({
        id: 'm1',
        role: 'user',
        content: [{ type: 'text', text: WORKFLOW_AGENT_STEP_MARKER + '\nDo step' }],
        timestamp: 1,
      }),
      msg({
        id: 'm2',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'tu1',
            name: 'mcp__X__ping',
            input: {},
          },
        ],
        timestamp: 2,
      }),
    ];
    expect(() => buildSessionCaptureFromMessages(messages, { sessionTitle: 'Chat' })).toThrow(
      SessionCaptureError
    );
  });

  it('rejects chats with no capturable tools', () => {
    const messages: Message[] = [
      msg({
        id: 'm1',
        role: 'user',
        content: [{ type: 'text', text: 'Just chatting' }],
        timestamp: 1,
      }),
      msg({
        id: 'm2',
        role: 'assistant',
        content: [{ type: 'text', text: 'Sure thing.' }],
        timestamp: 2,
      }),
    ];
    expect(() => buildSessionCaptureFromMessages(messages, {})).toThrow(/No automatable tool/);
  });

  it('applySessionCaptureLlmPolish patches agent prompts only', () => {
    const messages: Message[] = [
      msg({
        id: 'm1',
        role: 'user',
        content: [{ type: 'text', text: 'Read package.json for the project version field' }],
        timestamp: 1,
      }),
      msg({
        id: 'm2',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'tu1',
            name: 'read',
            input: { file_path: 'package.json' },
          },
        ],
        timestamp: 2,
      }),
    ];
    const built = buildSessionCaptureFromMessages(messages, {});
    const agent = built.graph.nodes.find((n) => n.type === 'agent');
    if (!agent || agent.type !== 'agent') {
      expect(agent).toBeTruthy();
      return;
    }
    const polished = applySessionCaptureLlmPolish(built, {
      name: 'Employee list automation',
      agentPromptPatches: { [agent.id]: 'Polished agent instruction.' },
    });
    expect(polished.defaultName).toContain('Employee');
    expect(polished.graph.nodes.length).toBe(built.graph.nodes.length);
    const patched = polished.graph.nodes.find((n) => n.id === agent.id);
    expect(patched && patched.type === 'agent' && patched.prompt).toContain('Polished');
  });

  it('denylist includes workflow authoring tools', () => {
    expect(SESSION_CAPTURE_TOOL_DENYLIST.has('workflow_propose')).toBe(true);
    expect(SESSION_CAPTURE_TOOL_DENYLIST.has('ask-user-question')).toBe(true);
  });
});
