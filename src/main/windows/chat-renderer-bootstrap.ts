import type { BrowserWindow } from 'electron';
import type { AppTheme } from '../config/config-store';

export function postChatRendererLoadEvents(options: {
  win: BrowserWindow;
  isConfigured: boolean;
  config: unknown;
  theme: AppTheme;
  effectiveTheme: 'dark' | 'light';
  authChanged: (win: BrowserWindow) => void;
}): void {
  const { win, isConfigured, config, effectiveTheme, authChanged } = options;
  if (win.isDestroyed()) return;
  win.webContents.send('server-event', {
    type: 'config.status',
    payload: { isConfigured, config },
  });
  win.webContents.send('server-event', {
    type: 'native-theme.changed',
    payload: { shouldUseDarkColors: effectiveTheme === 'dark' },
  });
  authChanged(win);
}
