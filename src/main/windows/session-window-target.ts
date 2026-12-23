import type { BrowserWindow } from 'electron';
import type { ChatWindowRegistry } from './chat-window-registry';

/** Prefer the pop-out for a session when it is open; otherwise the main window. */
export function resolveChatWindowForSession(
  sessionId: string,
  registry: ChatWindowRegistry,
  mainWindow: BrowserWindow | null
): BrowserWindow | null {
  const popout = registry.getWindowForSession(sessionId);
  if (popout && !popout.isDestroyed()) {
    return popout;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    return mainWindow;
  }
  return null;
}
