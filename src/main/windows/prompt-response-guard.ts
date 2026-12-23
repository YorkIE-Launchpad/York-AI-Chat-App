import type { SessionUiMirrorStore } from './session-ui-mirror';

export type PromptResponseRejectReason =
  | 'MISSING_SESSION_ID'
  | 'WRONG_SESSION'
  | 'UNKNOWN_REQUEST'
  | 'ALREADY_CONSUMED';

export type PromptResponseValidation =
  | { ok: true }
  | { ok: false; reason: PromptResponseRejectReason };

type ConsumedKind = 'permission' | 'question' | 'sleep' | 'sudo';

function consumedKey(kind: ConsumedKind, id: string): string {
  return `${kind}:${id}`;
}

export class PromptResponseGuard {
  private readonly consumed = new Set<string>();

  validatePermissionResponse(
    mirror: SessionUiMirrorStore,
    sessionId: string | undefined,
    toolUseId: string
  ): PromptResponseValidation {
    if (!sessionId?.trim()) return { ok: false, reason: 'MISSING_SESSION_ID' };
    if (this.consumed.has(consumedKey('permission', toolUseId))) {
      return { ok: false, reason: 'ALREADY_CONSUMED' };
    }
    const expected = mirror.lookupPermissionSessionId(toolUseId);
    if (!expected) return { ok: false, reason: 'UNKNOWN_REQUEST' };
    if (expected !== sessionId) return { ok: false, reason: 'WRONG_SESSION' };
    return { ok: true };
  }

  markPermissionConsumed(toolUseId: string): void {
    this.consumed.add(consumedKey('permission', toolUseId));
  }

  validateQuestionResponse(
    mirror: SessionUiMirrorStore,
    sessionId: string | undefined,
    questionId: string
  ): PromptResponseValidation {
    if (!sessionId?.trim()) return { ok: false, reason: 'MISSING_SESSION_ID' };
    if (this.consumed.has(consumedKey('question', questionId))) {
      return { ok: false, reason: 'ALREADY_CONSUMED' };
    }
    const expected = mirror.lookupQuestionSessionId(questionId);
    if (!expected) return { ok: false, reason: 'UNKNOWN_REQUEST' };
    if (expected !== sessionId) return { ok: false, reason: 'WRONG_SESSION' };
    return { ok: true };
  }

  markQuestionConsumed(questionId: string): void {
    this.consumed.add(consumedKey('question', questionId));
  }

  validateSleepSkip(
    mirror: SessionUiMirrorStore,
    sessionId: string | undefined,
    sleepId: string
  ): PromptResponseValidation {
    if (!sessionId?.trim()) return { ok: false, reason: 'MISSING_SESSION_ID' };
    if (this.consumed.has(consumedKey('sleep', sleepId))) {
      return { ok: false, reason: 'ALREADY_CONSUMED' };
    }
    const expected = mirror.lookupSleepSessionId(sleepId);
    if (!expected) return { ok: false, reason: 'UNKNOWN_REQUEST' };
    if (expected !== sessionId) return { ok: false, reason: 'WRONG_SESSION' };
    return { ok: true };
  }

  markSleepConsumed(sleepId: string): void {
    this.consumed.add(consumedKey('sleep', sleepId));
  }

  validateSudoResponse(
    mirror: SessionUiMirrorStore,
    sessionId: string | undefined,
    toolUseId: string
  ): PromptResponseValidation {
    if (!sessionId?.trim()) return { ok: false, reason: 'MISSING_SESSION_ID' };
    if (this.consumed.has(consumedKey('sudo', toolUseId))) {
      return { ok: false, reason: 'ALREADY_CONSUMED' };
    }
    const expected = mirror.lookupSudoSessionId(toolUseId);
    if (!expected) return { ok: false, reason: 'UNKNOWN_REQUEST' };
    if (expected !== sessionId) return { ok: false, reason: 'WRONG_SESSION' };
    return { ok: true };
  }

  markSudoConsumed(toolUseId: string): void {
    this.consumed.add(consumedKey('sudo', toolUseId));
  }

  reset(): void {
    this.consumed.clear();
  }
}
