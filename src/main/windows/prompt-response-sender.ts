import type { BrowserWindow, WebContents } from 'electron';
import type { ChatWindowRegistry } from './chat-window-registry';
import type { InteractiveSessionOwner } from './session-interactive-owner';

export type PromptSenderRejectReason = 'NO_SENDER' | 'SENDER_DESTROYED' | 'WRONG_WINDOW';

export type PromptSenderValidation = { ok: true } | { ok: false; reason: PromptSenderRejectReason };

/**
 * Ensures an interactive prompt response IPC came from the window that owns the session UI.
 * Pop-out registered → only that window; otherwise only main.
 */
export function validatePromptResponseSender(options: {
  sessionId: string;
  sender: WebContents | null | undefined;
  mainWindow: BrowserWindow | null;
  registry: ChatWindowRegistry;
  interactiveOwner?: InteractiveSessionOwner;
  /** e.g. Screen Snap composer for the bound chat session */
  authorizeAlternateSender?: (sender: WebContents, sessionId: string) => boolean;
}): PromptSenderValidation {
  const { sessionId, sender, mainWindow, registry, interactiveOwner, authorizeAlternateSender } =
    options;
  if (!sender) {
    return { ok: false, reason: 'NO_SENDER' };
  }
  if (sender.isDestroyed()) {
    return { ok: false, reason: 'SENDER_DESTROYED' };
  }
  if (authorizeAlternateSender?.(sender, sessionId)) {
    return { ok: true };
  }

  const popout = registry.getWindowForSession(sessionId);
  const hasPopout = Boolean(popout && !popout.isDestroyed());
  const owner: InteractiveSessionOwner = interactiveOwner ?? (hasPopout ? 'popout' : 'main');

  if (owner === 'popout' && hasPopout && popout) {
    if (popout.webContents.id === sender.id) {
      return { ok: true };
    }
    return { ok: false, reason: 'WRONG_WINDOW' };
  }

  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.id === sender.id) {
    return { ok: true };
  }
  return { ok: false, reason: 'WRONG_WINDOW' };
}
