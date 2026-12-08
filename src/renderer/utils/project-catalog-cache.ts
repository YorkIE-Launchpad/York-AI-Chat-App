import type { UnifiedCompanyProject } from '../../shared/unified-company-projects';
import { canonicalKeyForUnified } from '../../shared/unified-company-projects';
import { PROJECT_CATALOG_CACHE_TTL_MS } from '../../shared/project-catalog-cache';

export const PROJECT_CATALOG_CACHE_KEY = 'york:company-project-catalog';

export type ProjectCatalogCache = {
  projects: UnifiedCompanyProject[];
  fetchedAt: number;
  fresh: boolean;
};

function isCachedProject(value: unknown): value is UnifiedCompanyProject {
  if (!value || typeof value !== 'object') return false;
  const project = value as Partial<UnifiedCompanyProject>;
  return (
    typeof project.canonicalKey === 'string' &&
    project.canonicalKey.length > 0 &&
    typeof project.name === 'string'
  );
}

export function readProjectCatalogCache(now = Date.now()): ProjectCatalogCache | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(PROJECT_CATALOG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { projects?: unknown; fetchedAt?: unknown };
    if (!Array.isArray(parsed.projects) || typeof parsed.fetchedAt !== 'number') return null;
    const projects = parsed.projects.filter(isCachedProject).map((project) => ({
      ...project,
      canonicalKey: canonicalKeyForUnified(project),
      sources: project.sources && typeof project.sources === 'object' ? project.sources : {},
    }));
    if (projects.length === 0) return null;
    return {
      projects,
      fetchedAt: parsed.fetchedAt,
      fresh: now - parsed.fetchedAt < PROJECT_CATALOG_CACHE_TTL_MS,
    };
  } catch {
    return null;
  }
}

export function writeProjectCatalogCache(
  projects: UnifiedCompanyProject[],
  now = Date.now()
): void {
  try {
    if (typeof localStorage === 'undefined') return;
    // Empty replaces the stored catalog so refresh can drop stale entries.
    if (projects.length === 0) {
      localStorage.removeItem(PROJECT_CATALOG_CACHE_KEY);
      return;
    }
    localStorage.setItem(PROJECT_CATALOG_CACHE_KEY, JSON.stringify({ projects, fetchedAt: now }));
  } catch {
    // Ignore quota / private mode failures
  }
}
