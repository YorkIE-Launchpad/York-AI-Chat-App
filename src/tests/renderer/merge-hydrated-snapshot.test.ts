import { describe, expect, it, beforeEach } from 'vitest';
import { useAppStore } from '../../renderer/store';
import type { Message, TraceStep } from '../../renderer/types';

function userMessage(id: string, timestamp: number, text: string): Message {
  return {
    id,
    sessionId: 'sess-1',
    role: 'user',
    content: [{ type: 'text', text }],
    timestamp,
  };
}

function traceStep(
  id: string,
  status: TraceStep['status'],
  timestamp: number,
  title = id
): TraceStep {
  return { id, type: 'tool_call', status, title, timestamp };
}

describe('chat pop-out hydration merge', () => {
  beforeEach(() => {
    useAppStore.setState({
      sessionStates: {},
      sessions: [],
      activeSessionId: null,
    });
    useAppStore.getState().initializeChatPopoutSession('sess-1');
  });

  it('keeps live IPC messages not yet in persisted history', () => {
    useAppStore.getState().addMessage('sess-1', userMessage('live-1', 2, 'live'));
    useAppStore.getState().mergeHydratedMessages('sess-1', [userMessage('hist-1', 1, 'hist')]);

    const ids = useAppStore.getState().sessionStates['sess-1'].messages.map((m) => m.id);
    expect(ids).toEqual(['hist-1', 'live-1']);
  });

  it('prefers newer live message content for the same id', () => {
    useAppStore.getState().addMessage('sess-1', userMessage('m1', 5, 'live-new'));
    useAppStore.getState().mergeHydratedMessages('sess-1', [userMessage('m1', 1, 'stale-db')]);

    const message = useAppStore.getState().sessionStates['sess-1'].messages[0];
    expect(message.content[0]).toMatchObject({ type: 'text', text: 'live-new' });
  });

  it('prefers live message on timestamp tie (IPC authoritative)', () => {
    useAppStore.getState().addMessage('sess-1', userMessage('m1', 3, 'live'));
    useAppStore.getState().mergeHydratedMessages('sess-1', [userMessage('m1', 3, 'snap')]);

    expect(useAppStore.getState().sessionStates['sess-1'].messages).toHaveLength(1);
    expect(
      (useAppStore.getState().sessionStates['sess-1'].messages[0].content[0] as { text: string })
        .text
    ).toBe('live');
  });

  it('keeps live trace steps not yet in persisted history', () => {
    useAppStore.getState().addTraceStep('sess-1', traceStep('live', 'running', 2));
    useAppStore.getState().mergeHydratedTraceSteps('sess-1', [traceStep('hist', 'completed', 1)]);

    const ids = useAppStore.getState().sessionStates['sess-1'].traceSteps.map((s) => s.id);
    expect(ids).toEqual(['hist', 'live']);
  });

  it('prefers newer live trace status for the same id', () => {
    useAppStore.getState().addTraceStep('sess-1', traceStep('step-1', 'running', 2));
    useAppStore
      .getState()
      .mergeHydratedTraceSteps('sess-1', [traceStep('step-1', 'pending', 2, 'stale')]);

    const step = useAppStore
      .getState()
      .sessionStates['sess-1'].traceSteps.find((s) => s.id === 'step-1');
    expect(step?.status).toBe('running');
  });
});
