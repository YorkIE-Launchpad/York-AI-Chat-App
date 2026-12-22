import { describe, expect, it, vi } from 'vitest';
import {
  isInteractivePromptServerEvent,
  requestMainWindowAttention,
  shouldSignalMainWindowForInteractivePrompt,
} from '../../../main/windows/main-window-prompt-attention';
import type { ServerEvent } from '../../../renderer/types';

describe('main-window-prompt-attention', () => {
  it('does not signal when no pop-outs are open', () => {
    expect(
      shouldSignalMainWindowForInteractivePrompt({
        hasOpenPopouts: false,
        mainWindowFocused: false,
      })
    ).toBe(false);
  });

  it('does not signal when the main window is already focused', () => {
    expect(
      shouldSignalMainWindowForInteractivePrompt({
        hasOpenPopouts: true,
        mainWindowFocused: true,
      })
    ).toBe(false);
  });

  it('signals when pop-outs are open and main is not focused', () => {
    expect(
      shouldSignalMainWindowForInteractivePrompt({
        hasOpenPopouts: true,
        mainWindowFocused: false,
      })
    ).toBe(true);
  });

  it('recognizes interactive prompt server events', () => {
    const event: ServerEvent = {
      type: 'permission.request',
      payload: {
        toolUseId: 't1',
        toolName: 'bash',
        input: {},
        sessionId: 's1',
      },
    };
    expect(isInteractivePromptServerEvent(event)).toBe(true);
    expect(
      isInteractivePromptServerEvent({
        type: 'stream.partial',
        payload: { sessionId: 's1', delta: 'x' },
      })
    ).toBe(false);
  });

  it('requestMainWindowAttention flashes frame on Windows without focusing', () => {
    const flashFrame = vi.fn();
    const win = {
      isDestroyed: () => false,
      flashFrame,
      focus: vi.fn(),
      restore: vi.fn(),
      show: vi.fn(),
    };
    requestMainWindowAttention(win as unknown as Electron.BrowserWindow, 'win32');
    expect(flashFrame).toHaveBeenCalledWith(true);
    expect(win.focus).not.toHaveBeenCalled();
  });
});
