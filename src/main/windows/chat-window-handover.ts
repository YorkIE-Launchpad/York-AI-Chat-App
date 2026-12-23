import type { BrowserWindow } from 'electron';
import type { ServerEvent } from '../../renderer/types';
import type { SessionUiMirrorStore } from './session-ui-mirror';

export type PopoutBroadcast = {
  sendToMain: (event: ServerEvent) => void;
  sendToPopout: (sessionId: string, event: ServerEvent) => void;
};

export function dismissPromptsTransferredToPopout(
  sessionId: string,
  mirror: SessionUiMirrorStore,
  send: PopoutBroadcast
): void {
  const snap = mirror.getSnapshot(sessionId);
  for (const permission of snap.permissions) {
    send.sendToPopout(sessionId, {
      type: 'permission.dismiss',
      payload: { toolUseId: permission.toolUseId, reason: 'transferred' },
    });
  }
  for (const question of snap.questions) {
    send.sendToPopout(sessionId, {
      type: 'question.dismiss',
      payload: { questionId: question.questionId, sessionId },
    });
  }
  for (const sleep of snap.sleeps) {
    send.sendToPopout(sessionId, {
      type: 'sleep.dismiss',
      payload: { sleepId: sleep.sleepId, sessionId },
    });
  }
  if (snap.sudoPasswordRequest) {
    send.sendToPopout(sessionId, {
      type: 'sudo.password.dismiss',
      payload: { toolUseId: snap.sudoPasswordRequest.toolUseId },
    });
  }
}

export function dismissPromptsTransferredToMain(
  sessionId: string,
  mirror: SessionUiMirrorStore,
  send: PopoutBroadcast
): void {
  const snap = mirror.getSnapshot(sessionId);
  for (const permission of snap.permissions) {
    send.sendToMain({
      type: 'permission.dismiss',
      payload: { toolUseId: permission.toolUseId, reason: 'transferred' },
    });
  }
  for (const question of snap.questions) {
    send.sendToMain({
      type: 'question.dismiss',
      payload: { questionId: question.questionId, sessionId },
    });
  }
  for (const sleep of snap.sleeps) {
    send.sendToMain({
      type: 'sleep.dismiss',
      payload: { sleepId: sleep.sleepId, sessionId },
    });
  }
  if (snap.sudoPasswordRequest) {
    send.sendToMain({
      type: 'sudo.password.dismiss',
      payload: { toolUseId: snap.sudoPasswordRequest.toolUseId },
    });
  }
}

export function replayPromptsToMain(
  sessionId: string,
  mirror: SessionUiMirrorStore,
  send: PopoutBroadcast
): void {
  if (mirror.isTerminalSession(sessionId)) {
    return;
  }
  const snap = mirror.getSnapshot(sessionId);
  for (const permission of snap.permissions) {
    send.sendToMain({ type: 'permission.request', payload: permission });
  }
  for (const question of snap.questions) {
    send.sendToMain({ type: 'question.request', payload: question });
  }
  for (const sleep of snap.sleeps) {
    send.sendToMain({ type: 'sleep.request', payload: sleep });
  }
  if (snap.sudoPasswordRequest) {
    send.sendToMain({ type: 'sudo.password.request', payload: snap.sudoPasswordRequest });
  }
}

export function replayPromptsToPopout(
  sessionId: string,
  mirror: SessionUiMirrorStore,
  send: PopoutBroadcast
): void {
  if (mirror.isTerminalSession(sessionId)) {
    return;
  }
  const snap = mirror.getSnapshot(sessionId);
  for (const permission of snap.permissions) {
    send.sendToPopout(sessionId, { type: 'permission.request', payload: permission });
  }
  for (const question of snap.questions) {
    send.sendToPopout(sessionId, { type: 'question.request', payload: question });
  }
  for (const sleep of snap.sleeps) {
    send.sendToPopout(sessionId, { type: 'sleep.request', payload: sleep });
  }
  if (snap.sudoPasswordRequest) {
    send.sendToPopout(sessionId, {
      type: 'sudo.password.request',
      payload: snap.sudoPasswordRequest,
    });
  }
}

export function broadcastPopoutState(
  sessionId: string,
  open: boolean,
  send: PopoutBroadcast,
  otherPopoutSessionIds: readonly string[]
): void {
  const event: ServerEvent = {
    type: 'chat.window.popoutChanged',
    payload: { sessionId, open },
  };
  send.sendToMain(event);
  for (const id of otherPopoutSessionIds) {
    if (id !== sessionId) send.sendToPopout(id, event);
  }
}

export function focusPopoutWindow(win: BrowserWindow | undefined): boolean {
  if (!win || win.isDestroyed()) return false;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return true;
}
