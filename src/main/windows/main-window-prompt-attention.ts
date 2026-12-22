import { app, type BrowserWindow } from 'electron';
import type { ServerEvent } from '../../renderer/types';

const INTERACTIVE_PROMPT_TYPES = new Set<ServerEvent['type']>([
  'permission.request',
  'question.request',
  'sleep.request',
  'sudo.password.request',
]);

export function isInteractivePromptServerEvent(event: ServerEvent): boolean {
  return INTERACTIVE_PROMPT_TYPES.has(event.type);
}

export function shouldSignalMainWindowForInteractivePrompt(options: {
  hasOpenPopouts: boolean;
  mainWindowFocused: boolean;
}): boolean {
  if (!options.hasOpenPopouts) return false;
  if (options.mainWindowFocused) return false;
  return true;
}

/**
 * Draw attention to the main window without focusing it (dock bounce / taskbar flash).
 */
export function requestWindowAttention(
  win: BrowserWindow,
  platform: NodeJS.Platform = process.platform
): void {
  if (win.isDestroyed()) return;
  if (platform === 'darwin') {
    app.dock?.bounce('informational');
    return;
  }
  if (platform === 'win32') {
    win.flashFrame(true);
  }
}

/** @deprecated Use requestWindowAttention */
export const requestMainWindowAttention = requestWindowAttention;
