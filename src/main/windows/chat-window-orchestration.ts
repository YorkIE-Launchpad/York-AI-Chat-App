import type { BrowserWindow } from 'electron';
import type { ServerEvent } from '../../renderer/types';
import type { ChatWindowRegistry } from './chat-window-registry';
import {
  dismissPromptsTransferredToMain,
  dismissPromptsTransferredToPopout,
  type PopoutBroadcast,
  replayPromptsToMain,
  replayPromptsToPopout,
} from './chat-window-handover';
import {
  SessionInteractiveOwnerStore,
  type InteractiveSessionOwner,
} from './session-interactive-owner';
import {
  isInteractivePromptServerEvent,
  requestWindowAttention,
} from './main-window-prompt-attention';
import { PromptResponseGuard } from './prompt-response-guard';
import { resolveEventTargets } from './server-event-router';
import { SessionUiMirrorStore } from './session-ui-mirror';
import {
  applyPopoutWindowTitle,
  sessionIdForPopoutTitleEvent,
  shouldRefreshPopoutTitleFromEvent,
  type SessionTitleLookup,
} from './chat-window-title';

export const sessionUiMirror = new SessionUiMirrorStore();
export const promptResponseGuard = new PromptResponseGuard();
export const sessionInteractiveOwner = new SessionInteractiveOwnerStore();

function interactiveOwnerForSession(
  sessionId: string,
  registry: ChatWindowRegistry
): InteractiveSessionOwner {
  const hasPopout = Boolean(registry.getWindowForSession(sessionId));
  return sessionInteractiveOwner.resolve(sessionId, hasPopout);
}

export function resolveInteractiveSessionIdForRouting(event: ServerEvent): string | undefined {
  if (event.type === 'permission.dismiss') {
    return sessionUiMirror.lookupPermissionSessionId(event.payload.toolUseId);
  }
  if (event.type === 'sudo.password.dismiss') {
    return sessionUiMirror.lookupSudoSessionId(event.payload.toolUseId);
  }
  if (!('payload' in event) || event.payload == null || typeof event.payload !== 'object') {
    return undefined;
  }
  const sessionId = (event.payload as { sessionId?: unknown }).sessionId;
  return typeof sessionId === 'string' ? sessionId : undefined;
}

export function sessionIdFromInteractivePrompt(event: ServerEvent): string | undefined {
  return resolveInteractiveSessionIdForRouting(event);
}

export function syncPopoutWindowTitleAfterEvent(options: {
  uiEvent: ServerEvent;
  multiWindowChat: boolean;
  registry: ChatWindowRegistry;
  lookup: SessionTitleLookup;
  isLoopActive?: (sessionId: string) => boolean;
}): void {
  if (!options.multiWindowChat || !shouldRefreshPopoutTitleFromEvent(options.uiEvent)) {
    return;
  }
  const sessionId = sessionIdForPopoutTitleEvent(options.uiEvent);
  if (!sessionId) return;
  const win = options.registry.getWindowForSession(sessionId);
  if (!win || win.isDestroyed()) return;
  applyPopoutWindowTitle({
    win,
    sessionId,
    lookup: options.lookup,
    loopActive: options.isLoopActive?.(sessionId),
  });
}

export function deliverServerEventToChatRenderersWithRouting(options: {
  uiEvent: ServerEvent;
  multiWindowChat: boolean;
  registry: ChatWindowRegistry;
  mainWindow: BrowserWindow | null;
}): void {
  const { uiEvent, multiWindowChat, registry, mainWindow } = options;
  if (multiWindowChat) {
    sessionUiMirror.applyOutboundEvent(uiEvent);
  }
  const popoutIds = registry.registeredPopoutSessionIds();
  const targets = resolveEventTargets(uiEvent, popoutIds, {
    multiWindowChat,
    interactiveSessionId: resolveInteractiveSessionIdForRouting(uiEvent),
    interactiveOwnerForSession: (sessionId) => interactiveOwnerForSession(sessionId, registry),
  });
  if (targets.deliverToMain && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('server-event', uiEvent);
  }
  for (const sessionId of targets.popoutSessionIds) {
    const popout = registry.getWindowForSession(sessionId);
    if (popout && !popout.isDestroyed()) {
      popout.webContents.send('server-event', uiEvent);
    }
  }
}

export function signalAttentionForInteractivePrompt(options: {
  uiEvent: ServerEvent;
  multiWindowChat: boolean;
  registry: ChatWindowRegistry;
  mainWindow: BrowserWindow | null;
}): void {
  if (!options.multiWindowChat || !isInteractivePromptServerEvent(options.uiEvent)) return;
  const sessionId = sessionIdFromInteractivePrompt(options.uiEvent);
  if (!sessionId) return;
  const popout = options.registry.getWindowForSession(sessionId);
  const hasPopout = Boolean(popout && !popout.isDestroyed());
  const which = sessionInteractiveOwner.resolve(sessionId, hasPopout);
  const ownerWindow =
    which === 'popout' && popout && !popout.isDestroyed()
      ? popout
      : options.mainWindow && !options.mainWindow.isDestroyed()
        ? options.mainWindow
        : null;
  if (!ownerWindow || ownerWindow.isFocused()) return;
  requestWindowAttention(ownerWindow);
}

export function createPopoutBroadcast(
  registry: ChatWindowRegistry,
  mainWindow: BrowserWindow | null
): PopoutBroadcast {
  return {
    sendToMain: (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('server-event', event);
      }
    },
    sendToPopout: (sessionId, event) => {
      const win = registry.getWindowForSession(sessionId);
      if (win && !win.isDestroyed()) {
        win.webContents.send('server-event', event);
      }
    },
  };
}

export function handleChatPopoutOpened(
  sessionId: string,
  registry: ChatWindowRegistry,
  mainWindow: BrowserWindow | null
): void {
  sessionInteractiveOwner.set(sessionId, 'popout');
  const broadcast = createPopoutBroadcast(registry, mainWindow);
  dismissPromptsTransferredToMain(sessionId, sessionUiMirror, broadcast);
  replayPromptsToPopout(sessionId, sessionUiMirror, broadcast);
}

export function handleChatPopoutHandBack(
  sessionId: string,
  registry: ChatWindowRegistry,
  mainWindow: BrowserWindow | null
): void {
  sessionInteractiveOwner.set(sessionId, 'main');
  const broadcast = createPopoutBroadcast(registry, mainWindow);
  dismissPromptsTransferredToPopout(sessionId, sessionUiMirror, broadcast);
  replayPromptsToMain(sessionId, sessionUiMirror, broadcast);
}

export function setInteractiveSessionOwner(
  sessionId: string,
  owner: InteractiveSessionOwner,
  registry: ChatWindowRegistry,
  mainWindow: BrowserWindow | null
): boolean {
  const hasPopout = Boolean(registry.getWindowForSession(sessionId));
  if (!hasPopout) {
    return owner === 'main';
  }
  const current = sessionInteractiveOwner.resolve(sessionId, true);
  if (current === owner) {
    return true;
  }
  sessionInteractiveOwner.set(sessionId, owner);
  const broadcast = createPopoutBroadcast(registry, mainWindow);
  if (owner === 'main') {
    dismissPromptsTransferredToPopout(sessionId, sessionUiMirror, broadcast);
    replayPromptsToMain(sessionId, sessionUiMirror, broadcast);
  } else {
    dismissPromptsTransferredToMain(sessionId, sessionUiMirror, broadcast);
    replayPromptsToPopout(sessionId, sessionUiMirror, broadcast);
  }
  return true;
}

/** @deprecated Use setInteractiveSessionOwner(sessionId, 'main', …). */
export function claimInteractiveOwnerInMain(
  sessionId: string,
  registry: ChatWindowRegistry,
  mainWindow: BrowserWindow | null
): boolean {
  return setInteractiveSessionOwner(sessionId, 'main', registry, mainWindow);
}

let mainInteractiveFocusAttached = false;

export function ensureMainWindowInteractiveFocusClaim(options: {
  mainWindow: BrowserWindow | null;
  registry: ChatWindowRegistry;
  multiWindowChatEnabled: () => boolean;
  foregroundSessionId: () => string | null | undefined;
}): void {
  const { mainWindow, registry, multiWindowChatEnabled, foregroundSessionId } = options;
  if (!mainWindow || mainWindow.isDestroyed() || mainInteractiveFocusAttached) return;
  mainInteractiveFocusAttached = true;
  mainWindow.on('focus', () => {
    if (!multiWindowChatEnabled()) return;
    const sessionId = foregroundSessionId();
    if (!sessionId || !registry.getWindowForSession(sessionId)) return;
    setInteractiveSessionOwner(sessionId, 'main', registry, mainWindow);
  });
}

export function attachPopoutInteractiveFocusClaim(
  win: BrowserWindow,
  sessionId: string,
  registry: ChatWindowRegistry,
  mainWindow: BrowserWindow | null,
  multiWindowChatEnabled: () => boolean
): void {
  win.on('focus', () => {
    if (!multiWindowChatEnabled()) return;
    setInteractiveSessionOwner(sessionId, 'popout', registry, mainWindow);
  });
}
