import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('electron', () => ({
  app: { isReady: () => true },
  screen: {
    getAllDisplays: () => [
      { workArea: { x: 0, y: 0, width: 1920, height: 1080 } },
      { workArea: { x: 1920, y: 0, width: 1280, height: 800 } },
    ],
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
  },
}));

import {
  clampBoundsToDisplays,
  defaultChatPopoutBounds,
  normalizeSavedBounds,
} from '../../../main/windows/chat-window-bounds';

describe('chat-window-bounds', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects non-finite bounds and enforces minimum size', () => {
    expect(normalizeSavedBounds({ x: NaN, y: 0, width: 800, height: 600 })).toBeNull();
    const small = normalizeSavedBounds({ x: 0, y: 0, width: 100, height: 100 });
    expect(small?.width).toBe(640);
    expect(small?.height).toBe(480);
  });

  it('clamps off-screen coordinates onto a visible display', () => {
    const clamped = clampBoundsToDisplays({ x: 5000, y: 5000, width: 900, height: 700 });
    expect(clamped.width).toBeGreaterThanOrEqual(640);
    expect(clamped.x + clamped.width).toBeLessThanOrEqual(3200);
    expect(clamped.y + clamped.height).toBeLessThanOrEqual(1080);
  });

  it('returns default bounds within primary work area', () => {
    const bounds = defaultChatPopoutBounds();
    expect(bounds.width).toBeLessThanOrEqual(1920);
    expect(bounds.height).toBeLessThanOrEqual(1080);
  });
});
