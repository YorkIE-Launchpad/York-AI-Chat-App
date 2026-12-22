import { useEffect } from 'react';
import { useSettings, useSystemDarkMode } from '../store/selectors';

/** Sync Zustand theme + system preference to `document.documentElement` (main and pop-out windows). */
export function useDocumentTheme(): void {
  const settings = useSettings();
  const systemDarkMode = useSystemDarkMode();

  useEffect(() => {
    const effectiveTheme =
      settings.theme === 'system' ? (systemDarkMode ? 'dark' : 'light') : settings.theme;

    if (effectiveTheme === 'light') {
      document.documentElement.classList.add('light');
    } else {
      document.documentElement.classList.remove('light');
    }
    document.documentElement.style.colorScheme = effectiveTheme;
  }, [settings.theme, systemDarkMode]);
}
