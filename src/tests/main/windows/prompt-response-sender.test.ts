import { describe, expect, it } from 'vitest';
import { validatePromptResponseSender } from '../../../main/windows/prompt-response-sender';
import { ChatWindowRegistry } from '../../../main/windows/chat-window-registry';

function mockWebContents(id: number, destroyed = false) {
  return { id, isDestroyed: () => destroyed } as import('electron').WebContents;
}

function mockWindow(webContentsId: number, destroyed = false) {
  return {
    isDestroyed: () => destroyed,
    webContents: mockWebContents(webContentsId),
    on: () => undefined,
    close: () => undefined,
  } as unknown as import('electron').BrowserWindow;
}

describe('validatePromptResponseSender', () => {
  it('requires sender and rejects destroyed webContents', () => {
    const registry = new ChatWindowRegistry(() => mockWindow(2));
    const main = mockWindow(1);
    expect(
      validatePromptResponseSender({
        sessionId: 's1',
        sender: undefined,
        mainWindow: main,
        registry,
      })
    ).toEqual({ ok: false, reason: 'NO_SENDER' });
    expect(
      validatePromptResponseSender({
        sessionId: 's1',
        sender: mockWebContents(1, true),
        mainWindow: main,
        registry,
      })
    ).toEqual({ ok: false, reason: 'SENDER_DESTROYED' });
  });

  it('allows main only when no pop-out is registered', () => {
    const registry = new ChatWindowRegistry(() => mockWindow(99));
    const main = mockWindow(1);
    expect(
      validatePromptResponseSender({
        sessionId: 's1',
        sender: mockWebContents(1),
        mainWindow: main,
        registry,
      }).ok
    ).toBe(true);
    expect(
      validatePromptResponseSender({
        sessionId: 's1',
        sender: mockWebContents(2),
        mainWindow: main,
        registry,
      })
    ).toEqual({ ok: false, reason: 'WRONG_WINDOW' });
  });

  it('allows only the pop-out owner when session is popped out', () => {
    const registry = new ChatWindowRegistry((sessionId) =>
      mockWindow(sessionId === 's1' ? 42 : 99)
    );
    registry.open('s1');
    const main = mockWindow(1);
    expect(
      validatePromptResponseSender({
        sessionId: 's1',
        sender: mockWebContents(42),
        mainWindow: main,
        registry,
      }).ok
    ).toBe(true);
    expect(
      validatePromptResponseSender({
        sessionId: 's1',
        sender: mockWebContents(1),
        mainWindow: main,
        registry,
      })
    ).toEqual({ ok: false, reason: 'WRONG_WINDOW' });
  });

  it('allows authorizeAlternateSender without main or pop-out ownership', () => {
    const registry = new ChatWindowRegistry((sessionId) =>
      mockWindow(sessionId === 's1' ? 42 : 99)
    );
    registry.open('s1');
    const main = mockWindow(1);
    const snapSender = mockWebContents(7);
    expect(
      validatePromptResponseSender({
        sessionId: 's1',
        sender: snapSender,
        mainWindow: main,
        registry,
        interactiveOwner: 'popout',
        authorizeAlternateSender: (sender, sid) => sender.id === 7 && sid === 's1',
      }).ok
    ).toBe(true);
    expect(
      validatePromptResponseSender({
        sessionId: 's1',
        sender: snapSender,
        mainWindow: main,
        registry,
        interactiveOwner: 'popout',
        authorizeAlternateSender: (sender, sid) => sender.id === 7 && sid === 'other',
      })
    ).toEqual({ ok: false, reason: 'WRONG_WINDOW' });
  });

  it('allows main when interactive owner is main even with a pop-out open', () => {
    const registry = new ChatWindowRegistry((sessionId) =>
      mockWindow(sessionId === 's1' ? 42 : 99)
    );
    registry.open('s1');
    const main = mockWindow(1);
    expect(
      validatePromptResponseSender({
        sessionId: 's1',
        sender: mockWebContents(1),
        mainWindow: main,
        registry,
        interactiveOwner: 'main',
      }).ok
    ).toBe(true);
    expect(
      validatePromptResponseSender({
        sessionId: 's1',
        sender: mockWebContents(42),
        mainWindow: main,
        registry,
        interactiveOwner: 'main',
      })
    ).toEqual({ ok: false, reason: 'WRONG_WINDOW' });
  });
});
