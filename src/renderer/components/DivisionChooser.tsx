import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Briefcase,
  Building2,
  ChevronLeft,
  ChevronRight,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Users,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../store';
import type {
  ClientProjectGroup,
  UnifiedCompanyProject,
} from '../../shared/unified-company-projects';
import {
  canonicalKeyForUnified,
  filterClientProjectGroups,
  filterCompanyProjects,
  groupUnifiedProjectsByClient,
} from '../../shared/unified-company-projects';
import {
  activeDivisionFromUnifiedProject,
  clientDivisionFromProjects,
  companyProjectSourceLabel,
} from '../../shared/workspace-division';
import { readProjectCatalogCache, writeProjectCatalogCache } from '../utils/project-catalog-cache';
import {
  rememberRecentProject,
  resolveRecentProjects,
  readRecentProjects,
} from '../utils/recent-projects';
import { TooltipButton } from './ui/Tooltip';

/**
 * Full chooser shown on Welcome when no active division is selected.
 */
export function DivisionChooser() {
  const setActiveDivision = useAppStore((s) => s.setActiveDivision);
  const [pickingProject, setPickingProject] = useState(false);
  const [pickingClient, setPickingClient] = useState(false);
  const [projects, setProjects] = useState<UnifiedCompanyProject[]>(
    () => readProjectCatalogCache()?.projects ?? []
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [projectQuery, setProjectQuery] = useState('');
  const [clientQuery, setClientQuery] = useState('');
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const loadGenRef = useRef(0);

  const loadProjects = useCallback(async (forceRefresh = false) => {
    const gen = ++loadGenRef.current;
    const cached = forceRefresh ? null : readProjectCatalogCache();
    const previous = forceRefresh ? projectsRef.current : (cached?.projects ?? []);
    if (cached?.fresh) {
      setProjects(cached.projects);
      setError(null);
      setLoading(false);
      return;
    }
    if (cached?.projects.length) {
      setProjects(cached.projects);
    }
    setLoading(forceRefresh || !cached?.projects.length);
    setError(null);
    const stillCurrent = () => gen === loadGenRef.current;
    try {
      const api = window.electronAPI?.projects;
      if (!api?.listUnified) {
        // Fallback: Hub-only list when unified IPC missing
        const hubApi = window.electronAPI?.hub;
        if (!hubApi?.listAllocatedProjects) {
          if (!stillCurrent()) return;
          if (!previous.length) setProjects([]);
          setError('Projects unavailable in this environment');
          return;
        }
        const result = await hubApi.listAllocatedProjects(forceRefresh);
        if (!stillCurrent()) return;
        if (!result.success) {
          if (!previous.length) setProjects([]);
          setError(result.error || 'Failed to load projects');
          return;
        }
        const mapped = (result.projects || []).map((p) => ({
          canonicalKey: `hub:${p.id}`,
          name: p.name,
          sources: { hub: true as const },
          hubProjectId: p.id,
          hubProjectName: p.name,
          ...(p.clientName ? { clientName: p.clientName } : {}),
        }));
        setProjects(mapped);
        writeProjectCatalogCache(mapped);
        if (!(result.projects || []).length) {
          setError('No projects found for your account');
        }
        return;
      }
      const result = await api.listUnified(forceRefresh);
      if (!stillCurrent()) return;
      const loaded = result.projects || [];
      const partial: string[] = [];
      if (result.hubError) partial.push(`Hub: ${result.hubError}`);
      if (result.launchpadError) partial.push(`LaunchPad: ${result.launchpadError}`);
      if (!loaded.length && (!result.success || partial.length > 0)) {
        if (!previous.length) setProjects([]);
        setError(partial.join(' · ') || result.error || 'Failed to load projects');
        return;
      }
      setProjects(loaded);
      if (loaded.length > 0 || forceRefresh) writeProjectCatalogCache(loaded);
      if (!loaded.length) {
        setError('No projects found for your account');
      } else if (partial.length) {
        setError(partial.join(' · '));
      }
    } catch (err) {
      if (!stillCurrent()) return;
      if (!previous.length) setProjects([]);
      setError(err instanceof Error ? err.message : 'Failed to load projects');
    } finally {
      if (stillCurrent()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (pickingProject || pickingClient) {
      void loadProjects(pickingClient);
    }
  }, [pickingProject, pickingClient, loadProjects]);

  const selectProject = useCallback(
    (project: UnifiedCompanyProject) => {
      rememberRecentProject(project);
      setActiveDivision(activeDivisionFromUnifiedProject(project));
    },
    [setActiveDivision]
  );

  const recentProjects = useMemo(
    () => resolveRecentProjects(readRecentProjects(), projects),
    [projects]
  );

  const otherProjects = useMemo(() => {
    const recentKeys = new Set(recentProjects.map((p) => canonicalKeyForUnified(p)));
    return projects.filter((p) => !recentKeys.has(canonicalKeyForUnified(p)));
  }, [projects, recentProjects]);

  const visibleRecentProjects = useMemo(
    () => filterCompanyProjects(recentProjects, projectQuery),
    [recentProjects, projectQuery]
  );
  const visibleOtherProjects = useMemo(
    () => filterCompanyProjects(otherProjects, projectQuery),
    [otherProjects, projectQuery]
  );
  const hasProjectMatches = visibleRecentProjects.length > 0 || visibleOtherProjects.length > 0;

  const clientGroups = useMemo(() => groupUnifiedProjectsByClient(projects), [projects]);
  const visibleClientGroups = useMemo(
    () => filterClientProjectGroups(clientGroups, clientQuery),
    [clientGroups, clientQuery]
  );

  const selectClient = useCallback(
    (group: ClientProjectGroup) => {
      setActiveDivision(clientDivisionFromProjects(group.clientName, group.projects));
    },
    [setActiveDivision]
  );

  if (pickingClient) {
    return (
      <div className="mx-auto flex w-full max-w-lg min-h-0 flex-1 flex-col">
        <div className="relative mb-4 flex shrink-0 items-center justify-center">
          <WorkspacePickerBackButton
            className="absolute left-0"
            onClick={() => {
              setClientQuery('');
              setPickingClient(false);
            }}
          />
          <h2 className="text-sm font-medium text-text-primary">Choose a client</h2>
          <CatalogRefreshButton
            label="Refresh clients"
            busy={loading}
            onClick={() => void loadProjects(true)}
            className="absolute right-0"
          />
        </div>
        {loading && clientGroups.length === 0 && (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-text-muted">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading clients…
          </div>
        )}
        {!loading && error && clientGroups.length === 0 && (
          <p className="rounded-lg border border-border-subtle bg-bg-secondary px-4 py-6 text-center text-sm text-text-muted">
            {error}
          </p>
        )}
        {!loading && clientGroups.length === 0 && !error && (
          <p className="rounded-lg border border-border-subtle bg-bg-secondary px-4 py-6 text-center text-sm text-text-muted">
            No clients found — projects need a client_name from Hub.
          </p>
        )}
        {error && clientGroups.length > 0 && (
          <p className="mb-2 text-center text-xs text-text-muted">{error}</p>
        )}
        {clientGroups.length > 0 && (
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            <div className="relative shrink-0">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
              <input
                type="search"
                autoFocus
                value={clientQuery}
                onChange={(e) => setClientQuery(e.target.value)}
                placeholder="Search clients…"
                aria-label="Search clients"
                className="w-full rounded-xl border border-border-subtle bg-bg-secondary py-2.5 pl-10 pr-3 text-sm text-text-primary placeholder:text-text-muted"
              />
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain pr-1">
              {visibleClientGroups.map((group) => (
                <button
                  key={group.canonicalKey}
                  type="button"
                  onClick={() => selectClient(group)}
                  className="shrink-0 rounded-xl border border-border-subtle bg-bg-secondary px-4 py-3 text-left hover:border-accent/40 hover:bg-bg-tertiary transition-colors"
                >
                  <div className="font-medium text-text-primary">{group.clientName}</div>
                  <div className="mt-0.5 text-xs text-text-muted">
                    {group.projects.length} project{group.projects.length === 1 ? '' : 's'} ·{' '}
                    {group.projects
                      .slice(0, 3)
                      .map((p) => p.name)
                      .join(', ')}
                  </div>
                </button>
              ))}
              {visibleClientGroups.length === 0 && (
                <p className="rounded-lg border border-border-subtle bg-bg-secondary px-4 py-6 text-center text-sm text-text-muted">
                  No matching clients
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  if (pickingProject) {
    return (
      <div className="mx-auto flex w-full max-w-lg min-h-0 flex-1 flex-col">
        <div className="relative mb-4 flex shrink-0 items-center justify-center">
          <WorkspacePickerBackButton
            className="absolute left-0"
            onClick={() => {
              setProjectQuery('');
              setPickingProject(false);
            }}
          />
          <h2 className="text-sm font-medium text-text-primary">Choose a project</h2>
          <CatalogRefreshButton
            label="Refresh projects"
            busy={loading}
            onClick={() => void loadProjects(true)}
            className="absolute right-0"
          />
        </div>
        {loading && projects.length === 0 && (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-text-muted">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading projects…
          </div>
        )}
        {!loading && error && projects.length === 0 && (
          <p className="rounded-lg border border-border-subtle bg-bg-secondary px-4 py-6 text-center text-sm text-text-muted">
            {error}
          </p>
        )}
        {error && projects.length > 0 && (
          <p className="mb-2 text-center text-xs text-text-muted">{error}</p>
        )}
        {projects.length > 0 && (
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            <div className="relative shrink-0">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
              <input
                type="search"
                autoFocus
                value={projectQuery}
                onChange={(e) => setProjectQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return;
                  if (projectQuery) {
                    e.preventDefault();
                    setProjectQuery('');
                  }
                }}
                placeholder="Search projects…"
                aria-label="Search projects"
                className="w-full rounded-xl border border-border-subtle bg-bg-secondary py-2.5 pl-10 pr-3 text-sm text-text-primary placeholder:text-text-muted"
              />
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain pr-1">
              {visibleRecentProjects.length > 0 && (
                <>
                  <div className="px-1 text-[10px] font-medium uppercase tracking-wide text-text-muted">
                    Recent
                  </div>
                  {visibleRecentProjects.map((project) => (
                    <button
                      key={`recent:${project.canonicalKey}`}
                      type="button"
                      onClick={() => selectProject(project)}
                      className="shrink-0 rounded-xl border border-border-subtle bg-bg-secondary px-4 py-3 text-left hover:border-accent/40 hover:bg-bg-tertiary transition-colors"
                    >
                      <div className="font-medium text-text-primary">{project.name}</div>
                      <div className="mt-0.5 text-xs text-text-muted">
                        {companyProjectSourceLabel(project.sources)}
                      </div>
                    </button>
                  ))}
                  {visibleOtherProjects.length > 0 && (
                    <div className="px-1 pt-1 text-[10px] font-medium uppercase tracking-wide text-text-muted">
                      All projects
                    </div>
                  )}
                </>
              )}
              {visibleOtherProjects.map((project) => (
                <button
                  key={project.canonicalKey}
                  type="button"
                  onClick={() => selectProject(project)}
                  className="shrink-0 rounded-xl border border-border-subtle bg-bg-secondary px-4 py-3 text-left hover:border-accent/40 hover:bg-bg-tertiary transition-colors"
                >
                  <div className="font-medium text-text-primary">{project.name}</div>
                  <div className="mt-0.5 text-xs text-text-muted">
                    {companyProjectSourceLabel(project.sources)}
                  </div>
                </button>
              ))}
              {!hasProjectMatches && (
                <p className="rounded-lg border border-border-subtle bg-bg-secondary px-4 py-6 text-center text-sm text-text-muted">
                  No matching projects
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-2xl">
      <h2 className="mb-2 text-center text-lg font-semibold text-text-primary">
        Choose a workspace
      </h2>
      <p className="mb-6 text-center text-sm text-text-muted">
        Each workspace has its own chats and experience memory. Hub uses your personal York
        allowance; Project uses York-managed models.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <ChooserCard
          icon={Layers}
          title="General"
          description="Personal chats on York models."
          onClick={() => setActiveDivision({ kind: 'general' })}
        />
        <ChooserCard
          icon={Building2}
          title="Hub"
          description="People, culture, and HRMS — personal York models"
          onClick={() => setActiveDivision({ kind: 'hub' })}
        />
        <ChooserCard
          icon={Users}
          title="Client"
          description="All delivery projects for one client — York-managed models"
          showDrillIn
          onClick={() => setPickingClient(true)}
        />
        <ChooserCard
          icon={Briefcase}
          title="Project"
          description="Single Hub/LaunchPad project — York-managed models"
          showDrillIn
          onClick={() => setPickingProject(true)}
        />
      </div>
    </div>
  );
}

function WorkspacePickerBackButton({
  onClick,
  className = '',
}: {
  onClick: () => void;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <TooltipButton
      type="button"
      onClick={onClick}
      tooltip={t('nav.back')}
      tooltipSide="top"
      aria-label={t('nav.back')}
      className={`inline-flex h-7 w-7 items-center justify-center rounded-lg text-text-muted hover:bg-bg-tertiary hover:text-text-primary ${className}`}
    >
      <ChevronLeft className="h-4 w-4" />
    </TooltipButton>
  );
}

function CatalogRefreshButton({
  label,
  busy,
  onClick,
  className = '',
}: {
  label: string;
  busy: boolean;
  onClick: () => void;
  className?: string;
}) {
  return (
    <TooltipButton
      type="button"
      onClick={onClick}
      disabled={busy}
      tooltip={label}
      aria-label={label}
      className={`inline-flex h-7 w-7 items-center justify-center rounded-lg text-text-muted hover:bg-bg-tertiary hover:text-text-primary disabled:opacity-60 ${className}`}
    >
      <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
    </TooltipButton>
  );
}

function ChooserCard({
  icon: Icon,
  title,
  description,
  showDrillIn = false,
  onClick,
}: {
  icon: typeof Layers;
  title: string;
  description: string;
  showDrillIn?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="relative flex flex-col items-start gap-3 rounded-xl border border-border-subtle bg-bg-secondary p-4 text-left transition-colors hover:border-accent/40 hover:bg-bg-tertiary"
    >
      {showDrillIn ? (
        <ChevronRight className="absolute right-3 top-4 h-4 w-4 text-text-muted" aria-hidden />
      ) : null}
      <Icon className="h-5 w-5 text-text-muted" />
      <div>
        <div className="font-semibold text-text-primary">{title}</div>
        <div className="mt-1 text-xs leading-relaxed text-text-muted">{description}</div>
      </div>
    </button>
  );
}
