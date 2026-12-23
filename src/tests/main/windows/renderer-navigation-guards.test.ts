import { describe, expect, it, vi } from 'vitest';

const { openExternal } = vi.hoisted(() => ({
  openExternal: vi.fn().mockResolvedValue(''),
}));

vi.mock('electron', () => ({
  shell: { openExternal },
}));

import {
  attachRendererNavigationGuards,
  buildRendererNavigationPolicy,
} from '../../../main/windows/renderer-navigation-guards';

describe('buildRendererNavigationPolicy', () => {
  const devUrl = 'http://localhost:6767/';

  it('treats dev app origin as internal', () => {
    const policy = buildRendererNavigationPolicy(devUrl);
    expect(policy.isExternalUrl('http://localhost:6767/#chat-window/s1')).toBe(false);
  });

  it('treats arbitrary https URLs as external', () => {
    const policy = buildRendererNavigationPolicy(devUrl);
    expect(policy.isExternalUrl('https://example.com/doc')).toBe(true);
  });
});

describe('attachRendererNavigationGuards', () => {
  it('opens external links in the system browser (same policy as main window)', () => {
    openExternal.mockClear();
    const policy = buildRendererNavigationPolicy('http://localhost:6767/');
    let windowOpenHandler: ((details: { url: string }) => { action: 'allow' | 'deny' }) | undefined;
    const webContents = {
      setWindowOpenHandler: (
        handler: (details: { url: string }) => { action: 'allow' | 'deny' }
      ) => {
        windowOpenHandler = handler;
      },
      on: vi.fn(),
    };

    attachRendererNavigationGuards(webContents as unknown as Electron.WebContents, {
      policy,
      revealFileInFolder: async () => true,
    });

    const result = windowOpenHandler!({ url: 'https://docs.example.com/page' });
    expect(result).toEqual({ action: 'deny' });
    expect(openExternal).toHaveBeenCalledWith('https://docs.example.com/page');
  });
});
