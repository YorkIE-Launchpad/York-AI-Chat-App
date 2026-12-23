import type { ServerEvent } from '../../renderer/types';
import type { InteractiveSessionOwner } from './session-interactive-owner';

export interface EventRouterTargets {
  /** Main window receives session-wide and global events (unchanged from single-window behavior). */
  deliverToMain: boolean;
  /** Pop-out windows that should receive this event (subset of registered session ids). */
  popoutSessionIds: string[];
}

export type ResolveEventTargetsOptions = {
  multiWindowChat: boolean;
  /** For dismiss events that omit sessionId (permission/sudo). */
  interactiveSessionId?: string;
  interactiveOwnerForSession?: (sessionId: string) => InteractiveSessionOwner;
};

function sessionIdFromPayload(event: ServerEvent): string | undefined {
  if (!('payload' in event) || event.payload == null || typeof event.payload !== 'object') {
    return undefined;
  }
  const sessionId = (event.payload as { sessionId?: unknown }).sessionId;
  return typeof sessionId === 'string' ? sessionId : undefined;
}

function deliverToAllPopouts(registeredPopoutSessionIds: ReadonlySet<string>): string[] {
  return [...registeredPopoutSessionIds];
}

/**
 * Classify which renderer windows should receive a ServerEvent.
 * Main process is the trust boundary; renderers must not filter for correctness.
 */
function interactiveSessionTargets(
  sessionId: string | undefined,
  registeredPopoutSessionIds: ReadonlySet<string>,
  multiWindowChat: boolean,
  ownerForSession?: (sessionId: string) => InteractiveSessionOwner
): EventRouterTargets {
  if (!multiWindowChat || !sessionId) {
    return { deliverToMain: true, popoutSessionIds: [] };
  }
  if (!registeredPopoutSessionIds.has(sessionId)) {
    return { deliverToMain: true, popoutSessionIds: [] };
  }
  const owner = ownerForSession?.(sessionId) ?? 'popout';
  if (owner === 'popout') {
    return { deliverToMain: false, popoutSessionIds: [sessionId] };
  }
  return { deliverToMain: true, popoutSessionIds: [] };
}

/** Live transcript/trace: main + pop-out stay in sync (per multi-window plan). */
function sessionScopedStreamTargets(
  sessionId: string | undefined,
  registeredPopoutSessionIds: ReadonlySet<string>,
  multiWindowChat: boolean
): EventRouterTargets {
  if (!multiWindowChat || !sessionId || !registeredPopoutSessionIds.has(sessionId)) {
    return { deliverToMain: true, popoutSessionIds: [] };
  }
  return { deliverToMain: true, popoutSessionIds: [sessionId] };
}

export function resolveEventTargets(
  event: ServerEvent,
  registeredPopoutSessionIds: ReadonlySet<string>,
  options?: ResolveEventTargetsOptions
): EventRouterTargets {
  const multiWindowChat = options?.multiWindowChat === true;

  switch (event.type) {
    case 'permission.request':
    case 'question.request':
    case 'sleep.request':
    case 'sudo.password.request': {
      const sessionId = options?.interactiveSessionId ?? sessionIdFromPayload(event);
      return interactiveSessionTargets(
        sessionId,
        registeredPopoutSessionIds,
        multiWindowChat,
        options?.interactiveOwnerForSession
      );
    }
    case 'permission.dismiss':
    case 'permission.sessionAlwaysAllow':
    case 'question.dismiss':
    case 'sleep.dismiss':
    case 'sudo.password.dismiss': {
      const sessionId = options?.interactiveSessionId ?? sessionIdFromPayload(event);
      return sessionScopedStreamTargets(sessionId, registeredPopoutSessionIds, multiWindowChat);
    }
    case 'stream.message':
    case 'stream.messageUpdate':
    case 'stream.partial':
    case 'stream.userDelivered':
    case 'stream.thinking':
    case 'stream.executionTime':
    case 'session.status':
    case 'session.update':
    case 'session.contextInfo':
    case 'session.autoRoute':
    case 'trace.step':
    case 'trace.update':
    case 'compaction.result':
    case 'plugins.runtimeApplied':
    case 'chat-loop.update':
      return sessionScopedStreamTargets(
        event.payload.sessionId,
        registeredPopoutSessionIds,
        multiWindowChat
      );

    case 'subagent.progress':
      return sessionScopedStreamTargets(
        event.payload.parentSessionId,
        registeredPopoutSessionIds,
        multiWindowChat
      );

    case 'yorkLlm.queue':
      return sessionScopedStreamTargets(
        event.payload.sessionId,
        registeredPopoutSessionIds,
        multiWindowChat
      );

    case 'config.status':
    case 'native-theme.changed':
      return {
        deliverToMain: true,
        popoutSessionIds: deliverToAllPopouts(registeredPopoutSessionIds),
      };

    case 'chat.window.popoutChanged':
      return {
        deliverToMain: true,
        popoutSessionIds: deliverToAllPopouts(registeredPopoutSessionIds),
      };

    case 'error': {
      const sessionId = sessionIdFromPayload(event);
      if (sessionId) {
        return sessionScopedStreamTargets(sessionId, registeredPopoutSessionIds, multiWindowChat);
      }
      return { deliverToMain: true, popoutSessionIds: [] };
    }

    case 'permission.rulesUpdated':
    case 'session.list':
    case 'navigate.to':
    case 'navigate':
    case 'new-session':
    case 'open-ask-growthos':
    case 'open-ask-growthos-toggle':
    case 'snap-open-session':
    case 'find-in-chat':
    case 'folder.selected':
    case 'sandbox.progress':
    case 'sandbox.sync':
    case 'skills.storageChanged':
    case 'workdir.changed':
    case 'chat.notification':
    case 'scheduled-task.error':
    case 'liveAssist.sessionStarted':
    case 'notice':
    case 'brainstorm.updated':
    case 'brainstorm.deleted':
      return { deliverToMain: true, popoutSessionIds: [] };

    default: {
      const unreachable: never = event;
      return unreachable;
    }
  }
}
