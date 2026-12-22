import { shell, type WebContents } from 'electron';
import { localPathFromAppUrlPathname, localPathFromFileUrl } from '../../shared/local-file-path';

export type RendererNavigationPolicy = {
  isExternalUrl: (url: string) => boolean;
  extractLocalPathFromNavigationUrl: (url: string) => string | null;
};

export function buildRendererNavigationPolicy(devServerUrl?: string): RendererNavigationPolicy {
  const allowedOrigins = new Set<string>();
  if (devServerUrl) {
    try {
      allowedOrigins.add(new URL(devServerUrl).origin);
    } catch {
      // Ignore invalid dev server URLs
    }
  }
  const allowedProtocols = new Set<string>(['file:', 'devtools:']);

  const isExternalUrl = (url: string) => {
    try {
      const parsed = new URL(url);
      if (allowedProtocols.has(parsed.protocol)) {
        return false;
      }
      if (allowedOrigins.has(parsed.origin)) {
        return false;
      }
      return true;
    } catch {
      return true;
    }
  };

  const extractLocalPathFromNavigationUrl = (url: string): string | null => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'file:') {
        return localPathFromFileUrl(url);
      }
      if (!allowedOrigins.has(parsed.origin)) {
        return null;
      }
      return localPathFromAppUrlPathname(parsed.pathname || '');
    } catch {
      return null;
    }
  };

  return { isExternalUrl, extractLocalPathFromNavigationUrl };
}

export type AttachRendererNavigationGuardsOptions = {
  policy: RendererNavigationPolicy;
  revealFileInFolder: (localPath: string) => Promise<boolean>;
};

export function attachRendererNavigationGuards(
  webContents: WebContents,
  options: AttachRendererNavigationGuardsOptions
): void {
  const { policy, revealFileInFolder } = options;

  async function revealNavigationTarget(url: string): Promise<boolean> {
    const localPath = policy.extractLocalPathFromNavigationUrl(url);
    if (!localPath) {
      return false;
    }
    return revealFileInFolder(localPath);
  }

  webContents.setWindowOpenHandler(({ url }) => {
    const localPath = policy.extractLocalPathFromNavigationUrl(url);
    if (localPath) {
      void revealNavigationTarget(url);
      return { action: 'deny' };
    }
    if (policy.isExternalUrl(url)) {
      void shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  webContents.on('will-navigate', (event, url) => {
    const localPath = policy.extractLocalPathFromNavigationUrl(url);
    if (localPath) {
      event.preventDefault();
      void revealNavigationTarget(url);
      return;
    }
    if (policy.isExternalUrl(url)) {
      event.preventDefault();
      void shell.openExternal(url);
    }
  });
}
