import { describe, expect, it, vi } from 'vitest';
import { ChatWindowRegistry } from '../../../main/windows/chat-window-registry';

function mockWindow(id: string) {
  return {
    id,
    isDestroyed: () => false,
    isMinimized: () => false,
    restore: vi.fn(),
    focus: vi.fn(),
    close: vi.fn(),
    on: vi.fn(),
  } as unknown as Electron.BrowserWindow & { id: string };
}

describe('ChatWindowRegistry', () => {
  it('reuses an existing window for the same session', () => {
    const factory = vi.fn((sessionId: string) => mockWindow(sessionId));
    const registry = new ChatWindowRegistry(factory);

    const first = registry.open('sess-1');
    const second = registry.open('sess-1');

    expect(factory).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect((second as unknown as { focus: ReturnType<typeof vi.fn> }).focus).toHaveBeenCalled();
  });

  it('tracks session ids for routing', () => {
    const registry = new ChatWindowRegistry((sessionId) => mockWindow(sessionId));
    registry.open('a');
    registry.open('b');
    expect([...registry.registeredPopoutSessionIds()].sort()).toEqual(['a', 'b']);
  });

  it('closeForSession closes the bound window', () => {
    const onSessionClosed = vi.fn();
    const registry = new ChatWindowRegistry((sessionId) => mockWindow(sessionId), {
      onSessionClosed,
    });
    const win = registry.open('sess-x') as unknown as {
      close: ReturnType<typeof vi.fn>;
      on: ReturnType<typeof vi.fn>;
    };
    const closedHandler = win.on.mock.calls.find((call) => call[0] === 'closed')?.[1] as
      | (() => void)
      | undefined;
    registry.closeForSession('sess-x');
    expect(win.close).toHaveBeenCalled();
    closedHandler?.();
    expect(onSessionClosed).toHaveBeenCalledWith('sess-x');
    expect(registry.registeredPopoutSessionIds().size).toBe(0);
  });
});
