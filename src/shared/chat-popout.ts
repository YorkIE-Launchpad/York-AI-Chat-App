export function chatPopoutHash(sessionId: string): string {
  return `chat-window/${encodeURIComponent(sessionId)}`;
}

export function parseChatPopoutSessionIdFromHash(hash: string): string | null {
  const match = hash.match(/^#chat-window\/(.+)$/);
  if (!match) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}
