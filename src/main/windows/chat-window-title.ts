import type { BrowserWindow } from 'electron';
import type { ServerEvent } from '../../renderer/types';

const BASE_TITLE = 'York GrowthOS';

export type SessionTitleLookup = (
  sessionId: string
) => { title: string; status?: string } | null | undefined;

function runningSuffix(status: string | undefined, loopActive: boolean): string {
  if (loopActive) return ' • Running';
  if (status === 'running') return ' • Running';
  return '';
}

export function formatChatPopoutWindowTitle(
  sessionTitle: string,
  status?: string,
  loopActive?: boolean
): string {
  const trimmed = sessionTitle.trim() || 'Chat';
  const suffix = runningSuffix(status, loopActive === true);
  return `${BASE_TITLE} — ${trimmed}${suffix}`;
}

const TITLE_EVENTS = new Set<ServerEvent['type']>([
  'session.update',
  'session.status',
  'chat-loop.update',
]);

export function shouldRefreshPopoutTitleFromEvent(event: ServerEvent): boolean {
  return TITLE_EVENTS.has(event.type);
}

export function sessionIdForPopoutTitleEvent(event: ServerEvent): string | undefined {
  if (!('payload' in event) || event.payload == null || typeof event.payload !== 'object') {
    return undefined;
  }
  const payload = event.payload as { sessionId?: unknown };
  return typeof payload.sessionId === 'string' ? payload.sessionId : undefined;
}

export function applyPopoutWindowTitle(options: {
  win: BrowserWindow;
  sessionId: string;
  lookup: SessionTitleLookup;
  loopActive?: boolean;
}): void {
  const { win, sessionId, lookup, loopActive } = options;
  if (win.isDestroyed()) return;
  const session = lookup(sessionId);
  const title = formatChatPopoutWindowTitle(session?.title ?? 'Chat', session?.status, loopActive);
  win.setTitle(title);
}
