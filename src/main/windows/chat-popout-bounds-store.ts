import type { SavedChatPopoutBounds } from './chat-window-bounds';
import { clampBoundsToDisplays, normalizeSavedBounds } from './chat-window-bounds';

/** Max sessions with saved bounds per signed-in account. */
export const MAX_CHAT_POPOUT_BOUNDS_ENTRIES = 24;

export type ChatPopoutBoundsConfig = {
  byAccount?: Record<string, Record<string, SavedChatPopoutBounds>>;
};

function emptyConfig(): ChatPopoutBoundsConfig {
  return { byAccount: {} };
}

function normalizeAccountMap(raw: unknown): Record<string, SavedChatPopoutBounds> {
  if (raw == null || typeof raw !== 'object') return {};
  const out: Record<string, SavedChatPopoutBounds> = {};
  for (const [sessionId, bounds] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof sessionId !== 'string' || !sessionId.trim()) continue;
    const normalized = normalizeSavedBounds(bounds);
    if (normalized) {
      // Shape-only normalization; display clamp runs when bounds are read/applied (app ready).
      out[sessionId] = normalized;
    }
  }
  return out;
}

export function normalizeChatPopoutBoundsConfig(raw: unknown): ChatPopoutBoundsConfig {
  if (raw == null || typeof raw !== 'object') return emptyConfig();
  const byAccountRaw = (raw as ChatPopoutBoundsConfig).byAccount;
  if (byAccountRaw == null || typeof byAccountRaw !== 'object') return emptyConfig();
  const byAccount: Record<string, Record<string, SavedChatPopoutBounds>> = {};
  for (const [accountKey, sessions] of Object.entries(byAccountRaw)) {
    if (typeof accountKey !== 'string' || !accountKey.trim()) continue;
    byAccount[accountKey] = normalizeAccountMap(sessions);
  }
  return { byAccount };
}

function trimSessionMap(
  map: Record<string, SavedChatPopoutBounds>
): Record<string, SavedChatPopoutBounds> {
  const entries = Object.entries(map);
  if (entries.length <= MAX_CHAT_POPOUT_BOUNDS_ENTRIES) return map;
  return Object.fromEntries(entries.slice(entries.length - MAX_CHAT_POPOUT_BOUNDS_ENTRIES));
}

export function getChatPopoutBoundsFromConfig(
  config: ChatPopoutBoundsConfig | undefined,
  accountKey: string | null,
  sessionId: string
): SavedChatPopoutBounds | null {
  if (!accountKey || !config?.byAccount?.[accountKey]) return null;
  const saved = config.byAccount[accountKey]![sessionId];
  return saved ? clampBoundsToDisplays(saved) : null;
}

export function upsertChatPopoutBoundsInConfig(
  config: ChatPopoutBoundsConfig | undefined,
  accountKey: string,
  sessionId: string,
  bounds: SavedChatPopoutBounds
): ChatPopoutBoundsConfig {
  const base = normalizeChatPopoutBoundsConfig(config);
  const byAccount = { ...(base.byAccount ?? {}) };
  const sessionMap = { ...(byAccount[accountKey] ?? {}) };
  sessionMap[sessionId] = clampBoundsToDisplays(bounds);
  byAccount[accountKey] = trimSessionMap(sessionMap);
  return { byAccount };
}

export function removeChatPopoutBoundsFromConfig(
  config: ChatPopoutBoundsConfig | undefined,
  accountKey: string | null,
  sessionId: string
): ChatPopoutBoundsConfig {
  if (!accountKey || !config?.byAccount?.[accountKey]?.[sessionId]) {
    return normalizeChatPopoutBoundsConfig(config);
  }
  const byAccount = { ...config.byAccount };
  const sessionMap = { ...byAccount[accountKey]! };
  delete sessionMap[sessionId];
  byAccount[accountKey] = sessionMap;
  return { byAccount };
}
