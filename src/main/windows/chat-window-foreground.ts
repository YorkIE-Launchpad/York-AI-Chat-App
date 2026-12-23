import { BrowserWindow, type WebContents } from 'electron';

export type ChatRendererRegistration = {
  kind: 'main' | 'popout';
  /** Fixed session for pop-out windows. */
  boundSessionId?: string;
};

const registrationByWebContentsId = new Map<number, ChatRendererRegistration>();
const foregroundSessionByWebContentsId = new Map<number, string | null>();

export function registerChatRendererWebContents(
  webContentsId: number,
  registration: ChatRendererRegistration
): void {
  registrationByWebContentsId.set(webContentsId, registration);
}

export function unregisterChatRendererWebContents(webContentsId: number): void {
  registrationByWebContentsId.delete(webContentsId);
  foregroundSessionByWebContentsId.delete(webContentsId);
}

export function resetChatWindowForegroundForTests(): void {
  registrationByWebContentsId.clear();
  foregroundSessionByWebContentsId.clear();
}

/**
 * Accept foreground session reports only from registered chat renderers.
 * Pop-outs must report their bound session id (or null never allowed for popout).
 */
export function validateAndSetForegroundSession(
  sender: WebContents,
  sessionId: string | null
): { ok: true } | { ok: false; reason: string } {
  const registration = registrationByWebContentsId.get(sender.id);
  if (!registration) {
    return { ok: false, reason: 'UNREGISTERED_SENDER' };
  }
  if (registration.kind === 'popout') {
    const bound = registration.boundSessionId;
    if (!bound || sessionId !== bound) {
      return { ok: false, reason: 'POPOUT_SESSION_MISMATCH' };
    }
  }
  foregroundSessionByWebContentsId.set(sender.id, sessionId);
  return { ok: true };
}

function focusedRegisteredWebContentsId(): number | undefined {
  const focused = BrowserWindow.getFocusedWindow();
  if (!focused || focused.isDestroyed()) return undefined;
  const id = focused.webContents.id;
  return registrationByWebContentsId.has(id) ? id : undefined;
}

/**
 * The user is watching `sessionId` when a registered chat window is focused and
 * reports that session (or has not reported yet — main-only legacy behavior).
 */
export function isUserWatchingSessionFromFocusedWindow(sessionId: string): boolean {
  const focusedId = focusedRegisteredWebContentsId();
  if (focusedId === undefined) return false;

  const registration = registrationByWebContentsId.get(focusedId);
  if (!registration) return false;

  if (!foregroundSessionByWebContentsId.has(focusedId)) {
    if (registration.kind === 'popout' && registration.boundSessionId) {
      return registration.boundSessionId === sessionId;
    }
    return true;
  }
  return foregroundSessionByWebContentsId.get(focusedId) === sessionId;
}

/** Foreground session id for the main chat renderer (for interactive owner claims). */
export function getForegroundSessionIdForMainWindow(
  mainWebContentsId: number
): string | null | undefined {
  if (!registrationByWebContentsId.has(mainWebContentsId)) return undefined;
  if (!foregroundSessionByWebContentsId.has(mainWebContentsId)) return undefined;
  return foregroundSessionByWebContentsId.get(mainWebContentsId) ?? null;
}
