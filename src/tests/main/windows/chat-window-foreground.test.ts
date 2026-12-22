import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

const getFocusedWindow = vi.fn();

vi.mock('electron', () => ({
  BrowserWindow: {
    getFocusedWindow: () => getFocusedWindow(),
  },
}));

import {
  isUserWatchingSessionFromFocusedWindow,
  registerChatRendererWebContents,
  resetChatWindowForegroundForTests,
  validateAndSetForegroundSession,
  unregisterChatRendererWebContents,
} from '../../../main/windows/chat-window-foreground';

describe('chat-window-foreground', () => {
  beforeEach(() => {
    resetChatWindowForegroundForTests();
    getFocusedWindow.mockReset();
  });

  afterEach(() => {
    resetChatWindowForegroundForTests();
  });

  it('rejects foreground updates from unregistered senders', () => {
    const result = validateAndSetForegroundSession({ id: 99 } as never, 's1');
    expect(result).toEqual({ ok: false, reason: 'UNREGISTERED_SENDER' });
  });

  it('requires pop-outs to report their bound session', () => {
    registerChatRendererWebContents(1, { kind: 'popout', boundSessionId: 's1' });
    expect(validateAndSetForegroundSession({ id: 1 } as never, 's2')).toEqual({
      ok: false,
      reason: 'POPOUT_SESSION_MISMATCH',
    });
    expect(validateAndSetForegroundSession({ id: 1 } as never, 's1')).toEqual({ ok: true });
  });

  it('tracks watching by focused window foreground session', () => {
    registerChatRendererWebContents(2, { kind: 'main' });
    getFocusedWindow.mockReturnValue({ webContents: { id: 2 }, isDestroyed: () => false });
    validateAndSetForegroundSession({ id: 2 } as never, 's1');
    expect(isUserWatchingSessionFromFocusedWindow('s1')).toBe(true);
    expect(isUserWatchingSessionFromFocusedWindow('s2')).toBe(false);
    unregisterChatRendererWebContents(2);
  });
});
