import { describe, expect, it, vi } from 'vitest';
import { WorkflowPermissionGate } from '../src/main/workflows/workflow-permission-gate';

describe('WorkflowPermissionGate', () => {
  it('deny response does not allow the workflow step', async () => {
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const gate = new WorkflowPermissionGate((event) => {
      events.push(event);
    });

    const pending = gate.request({
      sessionId: 'workflow:wf1',
      toolUseId: 'run_1:tool_a',
      toolName: 'mcp__Slack__post_message',
      input: { text: 'hello' },
    });

    expect(events.some((e) => e.type === 'permission.request')).toBe(true);

    const decision = gate.respond('run_1:tool_a', 'deny');
    expect(decision).toBe('deny');
    expect(await pending).toBe('deny');
    expect(events.some((e) => e.type === 'permission.dismiss')).toBe(true);
    expect(gate.respond('run_1:tool_a', 'allow')).toBe(null);
  });

  it('regression: double respond returns null (Slack + desktop race)', async () => {
    const gate = new WorkflowPermissionGate(() => {});
    const pending = gate.request({
      sessionId: 'workflow:wf1',
      toolUseId: 'run_3:approval',
      toolName: 'workflow_approval',
      input: {},
    });
    expect(gate.respond('run_3:approval', 'allow')).toBe('allow');
    expect(gate.respond('run_3:approval', 'deny')).toBe(null);
    expect(await pending).toBe('allow');
  });

  it('hold pauses the deny-on-timeout timer', async () => {
    vi.useFakeTimers();
    const gate = new WorkflowPermissionGate(() => {});

    const pending = gate.request({
      sessionId: 'workflow:wf1',
      toolUseId: 'run_2:approval',
      toolName: 'workflow_approval',
      input: { message: 'Approve?' },
    });

    expect(gate.hold('run_2:approval')).toBe(true);
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(gate.respond('run_2:approval', 'deny')).toBe('deny');
    expect(await pending).toBe('deny');

    vi.useRealTimers();
  });
});
