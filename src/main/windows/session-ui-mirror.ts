import type { ServerEvent } from '../../renderer/types';
import type {
  PermissionRequest,
  SleepRequest,
  SudoPasswordRequest,
  UserQuestionRequest,
} from '../../renderer/types';

export type SessionUiMirrorSnapshot = {
  partialMessage: string;
  partialThinking: string;
  permissions: PermissionRequest[];
  questions: UserQuestionRequest[];
  sleeps: SleepRequest[];
  /** Request metadata only — never stores a password. */
  sudoPasswordRequest: SudoPasswordRequest | null;
};

function emptySnapshot(): SessionUiMirrorSnapshot {
  return {
    partialMessage: '',
    partialThinking: '',
    permissions: [],
    questions: [],
    sleeps: [],
    sudoPasswordRequest: null,
  };
}

function sessionIdFromEvent(event: ServerEvent): string | undefined {
  if (!('payload' in event) || event.payload == null || typeof event.payload !== 'object') {
    return undefined;
  }
  const payload = event.payload as { sessionId?: unknown };
  return typeof payload.sessionId === 'string' ? payload.sessionId : undefined;
}

/**
 * Main-process mirror of per-session renderer UI state for multi-window replay/hand-back.
 * Updated from outbound ServerEvents when multiWindowChat is enabled.
 */
export class SessionUiMirrorStore {
  private readonly bySession = new Map<string, SessionUiMirrorSnapshot>();
  /** Deleted / signed-out sessions: ignore late outbound events that would repopulate mirror. */
  private readonly terminalSessionIds = new Set<string>();

  private ensure(sessionId: string): SessionUiMirrorSnapshot {
    let snap = this.bySession.get(sessionId);
    if (!snap) {
      snap = emptySnapshot();
      this.bySession.set(sessionId, snap);
    }
    return snap;
  }

  getSnapshot(sessionId: string): SessionUiMirrorSnapshot {
    const snap = this.bySession.get(sessionId);
    return snap
      ? {
          ...snap,
          permissions: [...snap.permissions],
          questions: [...snap.questions],
          sleeps: [...snap.sleeps],
        }
      : emptySnapshot();
  }

  hasPartialText(sessionId: string): boolean {
    const snap = this.bySession.get(sessionId);
    if (!snap) return false;
    return Boolean(snap.partialMessage.trim() || snap.partialThinking.trim());
  }

  clearSession(sessionId: string): void {
    this.bySession.delete(sessionId);
    this.terminalSessionIds.add(sessionId);
  }

  clearAll(): void {
    for (const sessionId of this.bySession.keys()) {
      this.terminalSessionIds.add(sessionId);
    }
    this.bySession.clear();
  }

  isTerminalSession(sessionId: string): boolean {
    return this.terminalSessionIds.has(sessionId);
  }

  /**
   * Reflect outbound UI events into the mirror (same events sent to renderers).
   *
   * Resolution paths mirrored (no SessionManager changes):
   * - UI answer: *.response handled in guard + dismiss/request pairs
   * - permission timer: permission.dismiss (timeout | auto_approved)
   * - question timeout/cancel: question.dismiss (extension)
   * - sleep complete/skip/abort: sleep.dismiss
   * - sudo timeout/response: sudo.password.dismiss
   * - stop/delete: permission.dismiss (cancelled) + question/sleep/sudo dismiss via SM;
   *   session.status idle clears partials; prompts cleared on matching dismiss events
   *   and defensively on session.status idle/error for that session
   * - remote/headless: intercepted before GUI; mirror not updated on remote-only path
   * - handover transferred: permission.dismiss etc. with reason transferred
   * - sign-out: clearAll() from index auth handler
   */
  applyOutboundEvent(event: ServerEvent): void {
    const sessionId = sessionIdFromEvent(event);
    if (sessionId && this.terminalSessionIds.has(sessionId)) {
      return;
    }
    switch (event.type) {
      case 'stream.partial': {
        const sessionId = event.payload.sessionId;
        const snap = this.ensure(sessionId);
        snap.partialMessage = `${snap.partialMessage}${event.payload.delta}`;
        break;
      }
      case 'stream.thinking': {
        const sessionId = event.payload.sessionId;
        const snap = this.ensure(sessionId);
        snap.partialThinking = `${snap.partialThinking}${event.payload.delta}`;
        break;
      }
      case 'stream.message': {
        const sessionId = event.payload.sessionId;
        const snap = this.ensure(sessionId);
        snap.partialMessage = '';
        snap.partialThinking = '';
        break;
      }
      case 'session.status': {
        const { sessionId, status } = event.payload;
        if (status === 'idle' || status === 'error') {
          const snap = this.ensure(sessionId);
          snap.partialMessage = '';
          snap.partialThinking = '';
          this.clearSessionPrompts(sessionId, snap);
        }
        break;
      }
      case 'permission.request': {
        const snap = this.ensure(event.payload.sessionId);
        snap.permissions = [
          ...snap.permissions.filter((p) => p.toolUseId !== event.payload.toolUseId),
          event.payload,
        ];
        break;
      }
      case 'permission.dismiss': {
        for (const [sessionId, snap] of this.bySession) {
          snap.permissions = snap.permissions.filter(
            (p) => p.toolUseId !== event.payload.toolUseId
          );
          if (snap.permissions.length === 0 && !this.hasSnapshotContent(snap)) {
            this.maybeDeleteSession(sessionId);
          }
        }
        break;
      }
      case 'question.request': {
        const snap = this.ensure(event.payload.sessionId);
        snap.questions = [
          ...snap.questions.filter((q) => q.questionId !== event.payload.questionId),
          event.payload,
        ];
        break;
      }
      case 'question.dismiss': {
        const snap = this.ensure(event.payload.sessionId);
        snap.questions = snap.questions.filter((q) => q.questionId !== event.payload.questionId);
        break;
      }
      case 'sleep.request': {
        const snap = this.ensure(event.payload.sessionId);
        snap.sleeps = [
          ...snap.sleeps.filter((s) => s.sleepId !== event.payload.sleepId),
          event.payload,
        ];
        break;
      }
      case 'sleep.dismiss': {
        const snap = this.ensure(event.payload.sessionId);
        snap.sleeps = snap.sleeps.filter((s) => s.sleepId !== event.payload.sleepId);
        break;
      }
      case 'sudo.password.request': {
        const snap = this.ensure(event.payload.sessionId);
        snap.sudoPasswordRequest = { ...event.payload };
        break;
      }
      case 'sudo.password.dismiss': {
        for (const [, snap] of this.bySession) {
          if (snap.sudoPasswordRequest?.toolUseId === event.payload.toolUseId) {
            snap.sudoPasswordRequest = null;
          }
        }
        break;
      }
      default: {
        const sessionId = sessionIdFromEvent(event);
        if (sessionId && event.type === 'error') {
          const snap = this.ensure(sessionId);
          snap.partialMessage = '';
          snap.partialThinking = '';
        }
        break;
      }
    }
  }

  private clearSessionPrompts(sessionId: string, snap: SessionUiMirrorSnapshot): void {
    snap.permissions = [];
    snap.questions = [];
    snap.sleeps = [];
    snap.sudoPasswordRequest = null;
    this.maybeDeleteSession(sessionId);
  }

  private hasSnapshotContent(snap: SessionUiMirrorSnapshot): boolean {
    return (
      Boolean(snap.partialMessage.trim() || snap.partialThinking.trim()) ||
      snap.permissions.length > 0 ||
      snap.questions.length > 0 ||
      snap.sleeps.length > 0 ||
      snap.sudoPasswordRequest !== null
    );
  }

  private maybeDeleteSession(sessionId: string): void {
    const snap = this.bySession.get(sessionId);
    if (snap && !this.hasSnapshotContent(snap)) {
      this.bySession.delete(sessionId);
    }
  }

  lookupPermissionSessionId(toolUseId: string): string | undefined {
    for (const [sessionId, snap] of this.bySession) {
      if (snap.permissions.some((p) => p.toolUseId === toolUseId)) return sessionId;
    }
    return undefined;
  }

  lookupQuestionSessionId(questionId: string): string | undefined {
    for (const [sessionId, snap] of this.bySession) {
      if (snap.questions.some((q) => q.questionId === questionId)) return sessionId;
    }
    return undefined;
  }

  lookupSleepSessionId(sleepId: string): string | undefined {
    for (const [sessionId, snap] of this.bySession) {
      if (snap.sleeps.some((s) => s.sleepId === sleepId)) return sessionId;
    }
    return undefined;
  }

  lookupSudoSessionId(toolUseId: string): string | undefined {
    for (const [, snap] of this.bySession) {
      if (snap.sudoPasswordRequest?.toolUseId === toolUseId) {
        return snap.sudoPasswordRequest.sessionId;
      }
    }
    return undefined;
  }
}
