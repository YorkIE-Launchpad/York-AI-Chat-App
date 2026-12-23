import { describe, expect, it } from 'vitest';
import { SessionUiMirrorStore } from '../../../main/windows/session-ui-mirror';

describe('SessionUiMirrorStore', () => {
  it('accumulates partial text and clears on final message', () => {
    const mirror = new SessionUiMirrorStore();
    mirror.applyOutboundEvent({
      type: 'stream.partial',
      payload: { sessionId: 's1', delta: 'hel' },
    });
    mirror.applyOutboundEvent({
      type: 'stream.partial',
      payload: { sessionId: 's1', delta: 'lo' },
    });
    expect(mirror.getSnapshot('s1').partialMessage).toBe('hello');
    mirror.applyOutboundEvent({
      type: 'stream.message',
      payload: {
        sessionId: 's1',
        message: { id: 'm1', sessionId: 's1', role: 'assistant', content: [], timestamp: 1 },
      },
    });
    expect(mirror.getSnapshot('s1').partialMessage).toBe('');
  });

  it('clears partial text on session stop (idle) and error status', () => {
    const mirror = new SessionUiMirrorStore();
    mirror.applyOutboundEvent({
      type: 'stream.thinking',
      payload: { sessionId: 's1', delta: 'think' },
    });
    mirror.applyOutboundEvent({
      type: 'session.status',
      payload: { sessionId: 's1', status: 'idle' },
    });
    expect(mirror.getSnapshot('s1').partialThinking).toBe('');

    mirror.applyOutboundEvent({
      type: 'stream.partial',
      payload: { sessionId: 's1', delta: 'x' },
    });
    mirror.applyOutboundEvent({
      type: 'session.status',
      payload: { sessionId: 's1', status: 'error', error: 'fail' },
    });
    expect(mirror.getSnapshot('s1').partialMessage).toBe('');
  });

  it('tracks permission requests and clears on dismiss', () => {
    const mirror = new SessionUiMirrorStore();
    mirror.applyOutboundEvent({
      type: 'permission.request',
      payload: {
        toolUseId: 't1',
        toolName: 'bash',
        input: {},
        sessionId: 's1',
      },
    });
    expect(mirror.lookupPermissionSessionId('t1')).toBe('s1');
    mirror.applyOutboundEvent({
      type: 'permission.dismiss',
      payload: { toolUseId: 't1', reason: 'timeout' },
    });
    expect(mirror.lookupPermissionSessionId('t1')).toBeUndefined();
  });

  it('does not repopulate after clearSession (delete/sign-out barrier)', () => {
    const mirror = new SessionUiMirrorStore();
    mirror.applyOutboundEvent({
      type: 'permission.request',
      payload: { toolUseId: 't1', toolName: 'bash', input: {}, sessionId: 's1' },
    });
    mirror.clearSession('s1');
    mirror.applyOutboundEvent({
      type: 'permission.request',
      payload: { toolUseId: 't2', toolName: 'bash', input: {}, sessionId: 's1' },
    });
    expect(mirror.lookupPermissionSessionId('t2')).toBeUndefined();
    expect(mirror.isTerminalSession('s1')).toBe(true);
  });

  it('clearAll marks every session terminal and blocks late events', () => {
    const mirror = new SessionUiMirrorStore();
    mirror.applyOutboundEvent({
      type: 'stream.partial',
      payload: { sessionId: 's1', delta: 'x' },
    });
    mirror.applyOutboundEvent({
      type: 'stream.partial',
      payload: { sessionId: 's2', delta: 'y' },
    });
    mirror.clearAll();
    mirror.applyOutboundEvent({
      type: 'permission.request',
      payload: { toolUseId: 'late', toolName: 'bash', input: {}, sessionId: 's1' },
    });
    expect(mirror.getSnapshot('s1').permissions).toHaveLength(0);
    expect(mirror.isTerminalSession('s1')).toBe(true);
    expect(mirror.isTerminalSession('s2')).toBe(true);
  });

  it('does not store sudo passwords (request metadata only)', () => {
    const mirror = new SessionUiMirrorStore();
    mirror.applyOutboundEvent({
      type: 'sudo.password.request',
      payload: {
        toolUseId: 'sudo-1',
        sessionId: 's1',
        command: 'sudo rm -rf /',
      },
    });
    const snap = mirror.getSnapshot('s1');
    expect(snap.sudoPasswordRequest?.command).toContain('sudo');
    expect(Object.keys(snap.sudoPasswordRequest as object)).not.toContain('password');
  });
});
