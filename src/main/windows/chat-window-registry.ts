import type { BrowserWindow } from 'electron';

export type ChatWindowFactory = (sessionId: string) => BrowserWindow;

export type ChatWindowRegistryOptions = {
  onSessionClosed?: (sessionId: string) => void;
  onPopoutCreated?: (sessionId: string, win: BrowserWindow) => void;
};

export class ChatWindowRegistry {
  private readonly bySession = new Map<string, BrowserWindow>();

  constructor(
    private readonly createWindow: ChatWindowFactory,
    private readonly options: ChatWindowRegistryOptions = {}
  ) {}

  open(sessionId: string): BrowserWindow {
    const existing = this.bySession.get(sessionId);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) {
        existing.restore();
      }
      existing.focus();
      return existing;
    }

    const win = this.createWindow(sessionId);
    this.bySession.set(sessionId, win);
    this.options.onPopoutCreated?.(sessionId, win);
    win.on('closed', () => {
      if (this.bySession.get(sessionId) === win) {
        this.bySession.delete(sessionId);
        this.options.onSessionClosed?.(sessionId);
      }
    });
    return win;
  }

  getWindowForSession(sessionId: string): BrowserWindow | undefined {
    const win = this.bySession.get(sessionId);
    if (!win || win.isDestroyed()) {
      if (win) {
        this.bySession.delete(sessionId);
      }
      return undefined;
    }
    return win;
  }

  registeredPopoutSessionIds(): ReadonlySet<string> {
    const ids = new Set<string>();
    for (const [sessionId, win] of this.bySession) {
      if (!win.isDestroyed()) {
        ids.add(sessionId);
      }
    }
    return ids;
  }

  allChatWindows(): BrowserWindow[] {
    const windows: BrowserWindow[] = [];
    for (const win of this.bySession.values()) {
      if (!win.isDestroyed()) {
        windows.push(win);
      }
    }
    return windows;
  }

  closeAll(): void {
    for (const win of this.allChatWindows()) {
      win.close();
    }
    this.bySession.clear();
  }

  closeForSession(sessionId: string): void {
    const win = this.bySession.get(sessionId);
    if (win && !win.isDestroyed()) {
      win.close();
      return;
    }
    this.bySession.delete(sessionId);
  }
}
