import type { BrowserWindow } from 'electron';
import { loadChatPopoutRenderer } from './chat-popout-window';
import type { SavedChatPopoutBounds } from './chat-window-bounds';
import {
  registerChatRendererWebContents,
  unregisterChatRendererWebContents,
} from './chat-window-foreground';

export const MAX_CHAT_POPOUT_RENDERER_RELOADS = 3;

export function attachChatPopoutWindowLifecycle(options: {
  win: BrowserWindow;
  sessionId: string;
  onSaveBounds: (bounds: SavedChatPopoutBounds) => void;
  onBootstrapRenderer: () => void;
  onReloadBudgetExhausted?: () => void;
}): void {
  const { win, sessionId, onSaveBounds, onBootstrapRenderer, onReloadBudgetExhausted } = options;

  registerChatRendererWebContents(win.webContents.id, {
    kind: 'popout',
    boundSessionId: sessionId,
  });

  let boundsSaveTimer: ReturnType<typeof setTimeout> | null = null;
  const persistBounds = () => {
    if (win.isDestroyed()) return;
    onSaveBounds(win.getBounds());
  };
  const scheduleBoundsSave = () => {
    if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
    boundsSaveTimer = setTimeout(persistBounds, 400);
    boundsSaveTimer.unref?.();
  };

  win.on('move', scheduleBoundsSave);
  win.on('resize', scheduleBoundsSave);
  win.on('close', () => {
    if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
    if (!win.isDestroyed()) {
      persistBounds();
    }
    unregisterChatRendererWebContents(win.webContents.id);
  });

  let rendererReloadAttempts = 0;

  win.webContents.on('did-finish-load', () => {
    rendererReloadAttempts = 0;
    onBootstrapRenderer();
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    if (win.isDestroyed()) return;
    if (details.reason === 'clean-exit') return;
    rendererReloadAttempts += 1;
    if (rendererReloadAttempts > MAX_CHAT_POPOUT_RENDERER_RELOADS) {
      onReloadBudgetExhausted?.();
      return;
    }
    void loadChatPopoutRenderer(win, sessionId).catch(() => {
      // loadChatPopoutRenderer closes the window on failure.
    });
  });
}
