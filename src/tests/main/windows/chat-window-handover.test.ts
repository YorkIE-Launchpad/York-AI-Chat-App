import { describe, expect, it, vi } from 'vitest';
import {
  dismissPromptsTransferredToMain,
  replayPromptsToMain,
} from '../../../main/windows/chat-window-handover';
import { SessionUiMirrorStore } from '../../../main/windows/session-ui-mirror';
import type { ServerEvent } from '../../../renderer/types';

describe('chat-window-handover', () => {
  it('dismisses main copies with transferred reason on handover', () => {
    const mirror = new SessionUiMirrorStore();
    mirror.applyOutboundEvent({
      type: 'permission.request',
      payload: { toolUseId: 't1', toolName: 'bash', input: {}, sessionId: 's1' },
    });
    const sent: ServerEvent[] = [];
    dismissPromptsTransferredToMain('s1', mirror, {
      sendToMain: (event) => sent.push(event),
      sendToPopout: () => undefined,
    });
    expect(sent).toContainEqual({
      type: 'permission.dismiss',
      payload: { toolUseId: 't1', reason: 'transferred' },
    });
  });

  it('replays pending prompts to main on hand-back even without partial text', () => {
    const mirror = new SessionUiMirrorStore();
    mirror.applyOutboundEvent({
      type: 'permission.request',
      payload: { toolUseId: 't1', toolName: 'bash', input: {}, sessionId: 's1' },
    });
    const sendToMain = vi.fn();
    replayPromptsToMain('s1', mirror, {
      sendToMain,
      sendToPopout: () => undefined,
    });
    expect(sendToMain).toHaveBeenCalledWith({
      type: 'permission.request',
      payload: expect.objectContaining({ toolUseId: 't1' }),
    });
  });

  it('does not replay prompts when session is terminal (delete/sign-out barrier)', () => {
    const mirror = new SessionUiMirrorStore();
    mirror.applyOutboundEvent({
      type: 'permission.request',
      payload: { toolUseId: 't1', toolName: 'bash', input: {}, sessionId: 's1' },
    });
    mirror.clearSession('s1');
    const sendToMain = vi.fn();
    replayPromptsToMain('s1', mirror, {
      sendToMain,
      sendToPopout: () => undefined,
    });
    expect(sendToMain).not.toHaveBeenCalled();
  });

  it('replays prompts after partial streaming on hand-back', () => {
    const mirror = new SessionUiMirrorStore();
    mirror.applyOutboundEvent({
      type: 'permission.request',
      payload: { toolUseId: 't1', toolName: 'bash', input: {}, sessionId: 's1' },
    });
    mirror.applyOutboundEvent({
      type: 'stream.partial',
      payload: { sessionId: 's1', delta: 'typing' },
    });
    const sendToMain = vi.fn();
    replayPromptsToMain('s1', mirror, {
      sendToMain,
      sendToPopout: () => undefined,
    });
    expect(sendToMain).toHaveBeenCalledWith({
      type: 'permission.request',
      payload: expect.objectContaining({ toolUseId: 't1' }),
    });
  });
});
