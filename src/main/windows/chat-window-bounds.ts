import { app, screen, type Rectangle } from 'electron';

function canClampToDisplays(): boolean {
  try {
    return app.isReady();
  } catch {
    return false;
  }
}

export const CHAT_POPOUT_MIN_WIDTH = 640;
export const CHAT_POPOUT_MIN_HEIGHT = 480;
export const CHAT_POPOUT_DEFAULT_WIDTH = 1000;
export const CHAT_POPOUT_DEFAULT_HEIGHT = 800;

export type SavedChatPopoutBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export function normalizeSavedBounds(raw: unknown): SavedChatPopoutBounds | null {
  if (raw == null || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  const x = candidate.x;
  const y = candidate.y;
  const width = candidate.width;
  const height = candidate.height;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return null;
  }
  const w = Math.max(CHAT_POPOUT_MIN_WIDTH, Math.round(width));
  const h = Math.max(CHAT_POPOUT_MIN_HEIGHT, Math.round(height));
  return { x: Math.round(x), y: Math.round(y), width: w, height: h };
}

function unionWorkArea(): Rectangle {
  const displays = screen.getAllDisplays();
  if (displays.length === 0) {
    return { x: 0, y: 0, width: CHAT_POPOUT_DEFAULT_WIDTH, height: CHAT_POPOUT_DEFAULT_HEIGHT };
  }
  let minX = displays[0]!.workArea.x;
  let minY = displays[0]!.workArea.y;
  let maxX = displays[0]!.workArea.x + displays[0]!.workArea.width;
  let maxY = displays[0]!.workArea.y + displays[0]!.workArea.height;
  for (const display of displays.slice(1)) {
    const wa = display.workArea;
    minX = Math.min(minX, wa.x);
    minY = Math.min(minY, wa.y);
    maxX = Math.max(maxX, wa.x + wa.width);
    maxY = Math.max(maxY, wa.y + wa.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Clamp size and shift onto a visible display work area. */
export function clampBoundsToDisplays(bounds: SavedChatPopoutBounds): SavedChatPopoutBounds {
  const normalized = normalizeSavedBounds(bounds);
  if (!normalized) {
    return defaultChatPopoutBounds();
  }
  if (!canClampToDisplays()) {
    return normalized;
  }
  let { x, y, width, height } = normalized;
  const work = unionWorkArea();
  width = Math.min(width, work.width);
  height = Math.min(height, work.height);
  if (x + width < work.x) x = work.x;
  if (y + height < work.y) y = work.y;
  if (x > work.x + work.width - CHAT_POPOUT_MIN_WIDTH) {
    x = work.x + Math.max(0, work.width - width);
  }
  if (y > work.y + work.height - CHAT_POPOUT_MIN_HEIGHT) {
    y = work.y + Math.max(0, work.height - height);
  }
  return { x, y, width, height };
}

export function defaultChatPopoutBounds(): SavedChatPopoutBounds {
  if (!canClampToDisplays()) {
    return {
      x: 0,
      y: 0,
      width: CHAT_POPOUT_DEFAULT_WIDTH,
      height: CHAT_POPOUT_DEFAULT_HEIGHT,
    };
  }
  const primary = screen.getPrimaryDisplay().workArea;
  const width = Math.min(CHAT_POPOUT_DEFAULT_WIDTH, primary.width);
  const height = Math.min(CHAT_POPOUT_DEFAULT_HEIGHT, primary.height);
  const x = primary.x + Math.max(0, Math.floor((primary.width - width) / 2));
  const y = primary.y + Math.max(0, Math.floor((primary.height - height) / 2));
  return clampBoundsToDisplays({ x, y, width, height });
}

export function isBoundsVisibleOnAnyDisplay(bounds: SavedChatPopoutBounds): boolean {
  const rect = clampBoundsToDisplays(bounds);
  for (const display of screen.getAllDisplays()) {
    const wa = display.workArea;
    if (
      rect.x < wa.x + wa.width &&
      rect.x + rect.width > wa.x &&
      rect.y < wa.y + wa.height &&
      rect.y + rect.height > wa.y
    ) {
      return true;
    }
  }
  return false;
}
