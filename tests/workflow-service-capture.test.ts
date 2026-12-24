import { existsSync, unlinkSync } from 'fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeDatabase, initDatabase } from '../src/main/db/database';
import { CheckpointService } from '../src/main/orchestration/checkpoint-service';
import { WorkflowService } from '../src/main/workflows/workflow-service';
import type { Message } from '../src/renderer/types';

const TEST_DB = '/tmp/york-ie-test/data/york-ie-session-capture.db';

function msg(partial: Partial<Message> & Pick<Message, 'id' | 'role' | 'content'>): Message {
  return { sessionId: 's1', timestamp: Date.now(), ...partial };
}

describe('WorkflowService session capture', () => {
  beforeEach(() => {
    closeDatabase();
    if (existsSync(TEST_DB)) unlinkSync(TEST_DB);
  });

  afterEach(() => {
    closeDatabase();
  });

  it('previewCaptureFromSession returns graph provenance', async () => {
    const db = initDatabase();
    const service = new WorkflowService(db, new CheckpointService(db));
    const messages: Message[] = [
      msg({
        id: 'm1',
        role: 'user',
        content: [{ type: 'text', text: 'List team' }],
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
            input: { limit: 2 },
          },
        ],
        timestamp: 2,
      }),
    ];
    const preview = await service.previewCaptureFromSession({
      messages,
      sessionTitle: 'Team',
      applyLlmPolish: false,
    });
    expect(preview.graph.nodes.some((n) => n.type === 'tool')).toBe(true);
    expect(preview.provenance.length).toBeGreaterThan(0);
    expect(preview.validationErrors).toHaveLength(0);
  });

  it('captureFromSession persists draft workflow', async () => {
    const db = initDatabase();
    const service = new WorkflowService(db, new CheckpointService(db));
    const messages: Message[] = [
      msg({
        id: 'm1',
        role: 'user',
        content: [{ type: 'text', text: 'Ping service' }],
        timestamp: 1,
      }),
      msg({
        id: 'm2',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'tu1',
            name: 'mcp__Test__ping',
            input: {},
          },
        ],
        timestamp: 2,
      }),
    ];
    const { workflow } = await service.captureFromSession({
      messages,
      applyLlmPolish: false,
    });
    expect(workflow.status).toBe('draft');
    const types = workflow.graph.nodes.map((n) => n.type);
    expect(types).toEqual(['trigger', 'tool']);
    const loaded = service.get(workflow.id);
    expect(loaded?.name).toBeTruthy();
  });
});
