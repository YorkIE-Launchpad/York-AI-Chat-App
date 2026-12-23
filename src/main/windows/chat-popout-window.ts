import { BrowserWindow, type WebContents } from 'electron';
import { join } from 'path';
import { chatPopoutHash } from '../../shared/chat-popout';
import {
  CHAT_POPOUT_DEFAULT_HEIGHT,
  CHAT_POPOUT_DEFAULT_WIDTH,
  CHAT_POPOUT_MIN_HEIGHT,
  CHAT_POPOUT_MIN_WIDTH,
  type SavedChatPopoutBounds,
} from './chat-window-bounds';

const CHAT_POPOUT_TITLE = 'York GrowthOS';

export type CreateChatPopoutWindowOptions = {
  preloadPath: string;
  backgroundColor: string;
  initialBounds?: SavedChatPopoutBounds;
  macTitleBar?: {
    titleBarStyle: 'hidden';
    trafficLightPosition: { x: number; y: number };
  };
  win32Frameless?: boolean;
  load: (win: BrowserWindow, sessionId: string) => Promise<void>;
  attachNavigationGuards: (webContents: WebContents) => void;
};

export function createChatPopoutWindow(
  sessionId: string,
  options: CreateChatPopoutWindowOptions
): BrowserWindow {
  const isMac = process.platform === 'darwin';
  const isWindows = process.platform === 'win32';

  const windowOptions: Electron.BrowserWindowConstructorOptions = {
    width: CHAT_POPOUT_DEFAULT_WIDTH,
    height: CHAT_POPOUT_DEFAULT_HEIGHT,
    minWidth: CHAT_POPOUT_MIN_WIDTH,
    minHeight: CHAT_POPOUT_MIN_HEIGHT,
    backgroundColor: options.backgroundColor,
    show: false,
    webPreferences: {
      preload: options.preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      spellcheck: true,
    },
  };

  if (isMac && options.macTitleBar) {
    windowOptions.titleBarStyle = options.macTitleBar.titleBarStyle;
    windowOptions.trafficLightPosition = options.macTitleBar.trafficLightPosition;
  } else if (isWindows || !isMac) {
    windowOptions.frame = options.win32Frameless === true ? false : undefined;
  }

  const win = new BrowserWindow(windowOptions);
  win.setTitle(`${CHAT_POPOUT_TITLE} — Chat`);

  options.attachNavigationGuards(win.webContents);

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show();
    }
  });

  void options.load(win, sessionId).catch((error: unknown) => {
    console.error('[ChatPopout] Failed to load window:', error);
    if (!win.isDestroyed()) {
      win.close();
    }
  });

  return win;
}

export async function loadChatPopoutRenderer(win: BrowserWindow, sessionId: string): Promise<void> {
  const hash = chatPopoutHash(sessionId);
  if (process.env.VITE_DEV_SERVER_URL) {
    const base = process.env.VITE_DEV_SERVER_URL.replace(/#.*$/, '');
    await win.loadURL(`${base}#${hash}`);
    return;
  }
  await win.loadFile(join(__dirname, '../../dist/index.html'), { hash });
}
