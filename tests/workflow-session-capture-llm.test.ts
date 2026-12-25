import { describe, expect, it } from 'vitest';
import type { Message } from '../src/renderer/types';
import { buildSessionCaptureFromMessages } from '../src/shared/workflow-session-capture';
import { polishSessionCaptureWithLlm } from '../src/main/workflows/workflow-session-capture-llm';

function msg(partial: Partial<Message> & Pick<Message, 'id' | 'role' | 'content'>): Message {
  return { sessionId: 's1', timestamp: Date.now(), ...partial };
}

describe('workflow-session-capture-llm', () => {
  it('polish changes name via resolver without changing node count', async () => {
    const messages: Message[] = [
      msg({
        id: 'm1',
        role: 'user',
        content: [{ type: 'text', text: 'Do fetch' }],
        timestamp: 1,
      }),
      msg({
        id: 'm2',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'tu1',
            name: 'mcp__Hub__list_employees',
            input: {},
          },
        ],
        timestamp: 2,
      }),
    ];
    const built = buildSessionCaptureFromMessages(messages, {});
    const patch = await polishSessionCaptureWithLlm(built, {
      titleResolver: async () => 'Weekly employee pull',
    });
    expect(patch.name).toBe('Weekly employee pull');
    const countBefore = built.graph.nodes.length;
    expect(countBefore).toBeGreaterThan(1);
    expect(patch.agentPromptPatches).toBeUndefined();
  });
});
