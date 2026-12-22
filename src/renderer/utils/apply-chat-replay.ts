import type {
  PermissionRequest,
  SleepRequest,
  SudoPasswordRequest,
  UserQuestionRequest,
} from '../types';
import { useAppStore } from '../store';

export type ChatWindowReplayState = {
  sessionId: string;
  partialMessage: string;
  partialThinking: string;
  permissions: PermissionRequest[];
  questions: UserQuestionRequest[];
  sleeps: SleepRequest[];
  sudoPasswordRequest: SudoPasswordRequest | null;
};

/**
 * Apply main-process replay snapshot after the server-event listener is active.
 * Replaces partial text (never appends) and only enqueues prompts not already present.
 */
export function applyChatWindowReplay(state: ChatWindowReplayState): void {
  const store = useAppStore.getState();
  store.replaceStreamingPartials(state.sessionId, state.partialMessage, state.partialThinking);

  const current = useAppStore.getState();
  const pendingToolIds = new Set<string>();
  if (current.pendingPermission?.sessionId === state.sessionId) {
    pendingToolIds.add(current.pendingPermission.toolUseId);
  }
  for (const p of current.permissionQueue) {
    if (p.sessionId === state.sessionId) pendingToolIds.add(p.toolUseId);
  }

  for (const permission of state.permissions) {
    if (pendingToolIds.has(permission.toolUseId)) continue;
    store.enqueuePermission(permission);
  }

  for (const question of state.questions) {
    if (current.pendingQuestionsBySessionId[state.sessionId]?.questionId === question.questionId) {
      continue;
    }
    store.setPendingQuestion(question);
  }

  for (const sleep of state.sleeps) {
    if (current.pendingSleepBySessionId[state.sessionId]?.sleepId === sleep.sleepId) continue;
    store.setPendingSleep(sleep);
  }

  if (
    state.sudoPasswordRequest &&
    current.pendingSudoPassword?.toolUseId !== state.sudoPasswordRequest.toolUseId
  ) {
    store.setPendingSudoPassword(state.sudoPasswordRequest);
  }
}
