import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UnifiedCompanyProject } from '../../shared/unified-company-projects';
import {
  PROJECT_CATALOG_CACHE_KEY,
  readProjectCatalogCache,
  writeProjectCatalogCache,
} from '../../renderer/utils/project-catalog-cache';

function project(key: string, name: string): UnifiedCompanyProject {
  return {
    canonicalKey: key,
    name,
    sources: { hub: true },
    hubProjectId: key.replace(/^hub:/, ''),
    hubProjectName: name,
  };
}

describe('project-catalog-cache', () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
      },
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'localStorage');
  });

  it('keeps a catalog fresh indefinitely', () => {
    const now = 1_000_000;
    writeProjectCatalogCache([project('hub:a', 'A')], now);
    const cached = readProjectCatalogCache(now + 365 * 24 * 60 * 60 * 1000);
    expect(cached?.fresh).toBe(true);
    expect(cached?.projects.map((p) => p.name)).toEqual(['A']);
    expect(store.has(PROJECT_CATALOG_CACHE_KEY)).toBe(true);
  });

  it('clears a stored catalog when refresh writes an empty list', () => {
    writeProjectCatalogCache([project('hub:a', 'A')]);
    writeProjectCatalogCache([]);
    expect(readProjectCatalogCache()).toBeNull();
    expect(store.has(PROJECT_CATALOG_CACHE_KEY)).toBe(false);
  });

  it('ignores corrupt cache entries', () => {
    localStorage.setItem(PROJECT_CATALOG_CACHE_KEY, '{');
    expect(readProjectCatalogCache()).toBeNull();
  });
});
