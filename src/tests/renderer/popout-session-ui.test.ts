import { describe, expect, it } from 'vitest';
import { useAppStore } from '../../renderer/store';

describe('popout session UI state', () => {
  it('tracks popped-out sessions for main-window composer hiding', () => {
    useAppStore.getState().setPopoutSessionOpen('sess-a', true);
    expect(useAppStore.getState().poppedOutSessionIds['sess-a']).toBe(true);
    useAppStore.getState().setPopoutSessionOpen('sess-a', false);
    expect(useAppStore.getState().poppedOutSessionIds['sess-a']).toBeUndefined();
  });

  it('ingestCommittedUserMessage replaces optimistic send and mirrors to peer', () => {
    const sessionId = 'sess-mirror';
    useAppStore.getState().setMessages(sessionId, []);
    useAppStore.getState().addMessage(sessionId, {
      id: 'msg-user-123',
      sessionId,
      role: 'user',
      content: [{ type: 'text', text: 'test11' }],
      timestamp: 1,
    });
    useAppStore.getState().ingestCommittedUserMessage(sessionId, {
      id: 'uuid-from-server',
      sessionId,
      role: 'user',
      content: [{ type: 'text', text: 'test11' }],
      timestamp: 2,
    });
    const messages = useAppStore.getState().sessionStates[sessionId]?.messages ?? [];
    expect(messages).toHaveLength(1);
    expect(messages[0]?.id).toBe('uuid-from-server');

    useAppStore.getState().setMessages(sessionId, []);
    useAppStore.getState().ingestCommittedUserMessage(sessionId, {
      id: 'uuid-peer',
      sessionId,
      role: 'user',
      content: [{ type: 'text', text: 'from main' }],
      timestamp: 3,
    });
    const peer = useAppStore.getState().sessionStates[sessionId]?.messages ?? [];
    expect(peer).toHaveLength(1);
    expect(peer[0]?.content[0]).toMatchObject({ type: 'text', text: 'from main' });
  });
});
