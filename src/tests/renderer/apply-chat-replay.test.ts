import { describe, expect, it, beforeEach } from 'vitest';
import { useAppStore } from '../../renderer/store';
import { applyChatWindowReplay } from '../../renderer/utils/apply-chat-replay';

describe('applyChatWindowReplay', () => {
  beforeEach(() => {
    useAppStore.setState({
      sessionStates: {},
      sessions: [],
      activeSessionId: null,
      pendingPermission: null,
      permissionQueue: [],
      pendingQuestionsBySessionId: {},
      pendingSleepBySessionId: {},
      pendingSudoPassword: null,
    });
    useAppStore.getState().initializeChatPopoutSession('sess-1');
  });

  it('replaces partial text instead of appending', () => {
    useAppStore.getState().setPartialMessage('sess-1', 'stale-append');
    applyChatWindowReplay({
      sessionId: 'sess-1',
      partialMessage: 'replaced',
      partialThinking: 'think',
      permissions: [],
      questions: [],
      sleeps: [],
      sudoPasswordRequest: null,
    });
    const ss = useAppStore.getState().sessionStates['sess-1'];
    expect(ss.partialMessage).toBe('replaced');
    expect(ss.partialThinking).toBe('think');
  });

  it('does not enqueue duplicate permission prompts', () => {
    useAppStore.getState().enqueuePermission({
      toolUseId: 't1',
      toolName: 'bash',
      input: {},
      sessionId: 'sess-1',
    });
    applyChatWindowReplay({
      sessionId: 'sess-1',
      partialMessage: '',
      partialThinking: '',
      permissions: [{ toolUseId: 't1', toolName: 'bash', input: {}, sessionId: 'sess-1' }],
      questions: [],
      sleeps: [],
      sudoPasswordRequest: null,
    });
    const state = useAppStore.getState();
    expect(state.pendingPermission?.toolUseId).toBe('t1');
    expect(state.permissionQueue).toHaveLength(0);
  });
});
