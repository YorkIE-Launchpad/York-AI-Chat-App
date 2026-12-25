import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Briefcase,
  Building2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Layers,
  Loader2,
  Folder,
  RefreshCw,
  Search,
  Users,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../store';
import type { ActiveDivision, PersonalFolder } from '../../shared/workspace-division';
import {
  activeDivisionFromUnifiedProject,
  clientDivisionFromProjects,
  companyProjectSourceLabel,
  divisionLabel,
} from '../../shared/workspace-division';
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
import { readProjectCatalogCache, writeProjectCatalogCache } from '../utils/project-catalog-cache';
import {
  rememberRecentProject,
  resolveRecentProjects,
  readRecentProjects,
} from '../utils/recent-projects';
import { TooltipButton } from './ui/Tooltip';

interface DivisionSwitcherProps {
  compact?: boolean;
  /**
   * `header` — Claude Projects–style identity control (name + kind subtitle).
   * `default` / compact — single-line switcher button.
   */
  variant?: 'default' | 'header';
  /** When true, show project picker inline after choosing Project. */
  allowClear?: boolean;
  /**
   * Renders inside a parent chrome card (sidebar). Omits outer border/radius so
   * workspace + collapse read as one control group.
   */
  embedded?: boolean;
}

function divisionKindSubtitle(active: ActiveDivision | null | undefined): string {
  if (!active) return '';
  if (active.kind === 'general') return 'Personal workspace';
  if (active.kind === 'hub') return 'Company workspace';
  if (active.kind === 'client') return 'Client';
  if (active.kind === 'folder') return 'Personal folders';
  return 'Project';
}

export function DivisionSwitcher({
  compact = false,
  variant = 'default',
  allowClear = false,
  embedded = false,
}: DivisionSwitcherProps) {
  const isHeader = variant === 'header';
  const isEmbeddedHeader = isHeader && embedded;
  const activeDivision = useAppStore((s) => s.activeDivision);
  const setActiveDivision = useAppStore((s) => s.setActiveDivision);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pickingProject, setPickingProject] = useState(false);
  const [pickingClient, setPickingClient] = useState(false);
  const [projects, setProjects] = useState<UnifiedCompanyProject[]>(
    () => readProjectCatalogCache()?.projects ?? []
  );
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [staleProjectWarning, setStaleProjectWarning] = useState<string | null>(null);
  const [staleClientWarning, setStaleClientWarning] = useState<string | null>(null);
  const [projectQuery, setProjectQuery] = useState('');
  const [clientQuery, setClientQuery] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);
  const menuPanelRef = useRef<HTMLDivElement>(null);
  const [menuCoords, setMenuCoords] = useState<{
    top: number;
    left: number;
    width: number;
  } | null>(null);
  const projectSearchRef = useRef<HTMLInputElement>(null);
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const loadGenRef = useRef(0);

  useLayoutEffect(() => {
    if (!menuOpen) {
      setMenuCoords(null);
      return;
    }
    const update = () => {
      const anchor = menuRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      setMenuCoords({ top: rect.bottom + 6, left: rect.left, width: rect.width });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [menuOpen, pickingProject, pickingClient]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || menuPanelRef.current?.contains(target)) return;
      setMenuOpen(false);
      setPickingProject(false);
      setPickingClient(false);
      setProjectQuery('');
      setClientQuery('');
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [menuOpen]);

  useEffect(() => {
    if (!pickingProject) {
      setProjectQuery('');
      return;
    }
    if (loadingProjects || projects.length === 0) return;
    const id = window.setTimeout(() => projectSearchRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [pickingProject, loadingProjects, projects.length]);

  const loadProjects = useCallback(
    async (forceRefresh = false): Promise<UnifiedCompanyProject[]> => {
      const gen = ++loadGenRef.current;
      const cached = forceRefresh ? null : readProjectCatalogCache();
      const previous = forceRefresh ? projectsRef.current : (cached?.projects ?? []);
      if (cached?.fresh) {
        setProjects(cached.projects);
        setProjectsError(null);
        setLoadingProjects(false);
        return cached.projects;
      }
      if (cached?.projects.length) {
        setProjects(cached.projects);
      }
      setLoadingProjects(forceRefresh || !cached?.projects.length);
      setProjectsError(null);
      const stillCurrent = () => gen === loadGenRef.current;
      try {
        const api = window.electronAPI?.projects;
        if (!api?.listUnified) {
          const hubApi = window.electronAPI?.hub;
          if (!hubApi?.listAllocatedProjects) {
            if (stillCurrent() && !previous.length) setProjects([]);
            if (stillCurrent()) setProjectsError('Projects unavailable');
            return previous;
          }
          const result = await hubApi.listAllocatedProjects(forceRefresh);
          if (!stillCurrent()) return previous;
          if (!result.success) {
            if (!previous.length) setProjects([]);
            setProjectsError(result.error || 'Failed to load projects');
            return previous;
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
          if (!mapped.length) {
            setProjectsError('No projects');
          }
          return mapped;
        }
        const result = await api.listUnified(forceRefresh);
        if (!stillCurrent()) return previous;
        const loaded = result.projects || [];
        const partial: string[] = [];
        if (result.hubError) partial.push(`Hub: ${result.hubError}`);
        if (result.launchpadError) partial.push(`LaunchPad: ${result.launchpadError}`);
        if (!loaded.length && (!result.success || partial.length > 0)) {
          if (!previous.length) setProjects([]);
          setProjectsError(partial.join(' · ') || result.error || 'Failed to load projects');
          return previous;
        }
        setProjects(loaded);
        if (loaded.length > 0 || forceRefresh) writeProjectCatalogCache(loaded);
        if (!loaded.length) {
          setProjectsError('No projects');
        } else if (partial.length) {
          setProjectsError(partial.join(' · '));
        }
        return loaded;
      } catch (error) {
        if (!stillCurrent()) return previous;
        if (!previous.length) setProjects([]);
        setProjectsError(error instanceof Error ? error.message : 'Failed to load projects');
        return previous;
      } finally {
        if (stillCurrent()) setLoadingProjects(false);
      }
    },
    []
  );

  // Warn when the stored project workspace is no longer in the live allocation list.
  useEffect(() => {
    if (activeDivision?.kind !== 'project') {
      setStaleProjectWarning(null);
      return;
    }

    const division = activeDivision;
    const activeKey = division.canonicalKey;
    const projectName = division.name || 'This project';
    let cancelled = false;

    void (async () => {
      const loaded = await loadProjects();
      if (cancelled) return;

      const found = loaded.some((p) => canonicalKeyForUnified(p) === activeKey);
      if (!found) {
        const message = `"${projectName}" is no longer in your project list. Hub lookups may fail — select another project in the sidebar.`;
        setStaleProjectWarning(message);
        useAppStore.getState().setGlobalNotice({
          id: `stale-project:${activeKey}`,
          type: 'warning',
          message,
          durationMs: 12_000,
        });
      } else {
        setStaleProjectWarning(null);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeDivision, loadProjects]);

  useEffect(() => {
    if (activeDivision?.kind !== 'client') {
      setStaleClientWarning(null);
      return;
    }

    const division = activeDivision;
    const activeKey = division.canonicalKey;
    const clientName = division.clientName || 'This client';
    let cancelled = false;

    void (async () => {
      const loaded = await loadProjects();
      if (cancelled) return;

      const groups = groupUnifiedProjectsByClient(loaded);
      const found = groups.some((g) => g.canonicalKey === activeKey);
      if (!found) {
        const message = `"${clientName}" is no longer in your client list. Project lookups may fail — select another client in the sidebar.`;
        setStaleClientWarning(message);
        useAppStore.getState().setGlobalNotice({
          id: `stale-client:${activeKey}`,
          type: 'warning',
          message,
          durationMs: 12_000,
        });
      } else {
        setStaleClientWarning(null);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeDivision, loadProjects]);

  const loadFolders = useCallback(async (): Promise<PersonalFolder[]> => {
    try {
      const api = window.electronAPI?.folders;
      if (!api?.list) return [];
      const result = await api.list();
      return result.folders || [];
    } catch {
      return [];
    }
  }, []);

  const selectDivision = useCallback(
    async (division: ActiveDivision) => {
      if (division.kind === 'project') {
        setPickingClient(false);
        setPickingProject(true);
        await loadProjects();
        return;
      }
      if (division.kind === 'client') {
        setPickingProject(false);
        setPickingClient(true);
        await loadProjects(true);
        return;
      }
      setActiveDivision(division);
      setMenuOpen(false);
      setPickingProject(false);
      setPickingClient(false);
    },
    [loadProjects, setActiveDivision]
  );

  const selectClient = useCallback(
    (group: ClientProjectGroup) => {
      setActiveDivision(clientDivisionFromProjects(group.clientName, group.projects));
      setMenuOpen(false);
      setPickingClient(false);
    },
    [setActiveDivision]
  );

  const clientGroups = useMemo(() => groupUnifiedProjectsByClient(projects), [projects]);
  const visibleClientGroups = useMemo(
    () => filterClientProjectGroups(clientGroups, clientQuery),
    [clientGroups, clientQuery]
  );

  const selectProject = useCallback(
    (project: UnifiedCompanyProject) => {
      rememberRecentProject(project);
      setActiveDivision(activeDivisionFromUnifiedProject(project));
      setMenuOpen(false);
      setPickingProject(false);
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

  const enterFoldersWorkspace = useCallback(async () => {
    const list = await loadFolders();
    if (list.length === 0) {
      // Enter Folders workspace with no active folder; create happens in chat history.
      setActiveDivision({ kind: 'folder', folderId: '', folderName: '' });
      setMenuOpen(false);
      setPickingProject(false);
      setPickingClient(false);
      return;
    }
    const preferred =
      activeDivision?.kind === 'folder' && activeDivision.folderId
        ? list.find((folder) => folder.id === activeDivision.folderId) || list[0]
        : [...list].sort((a, b) => b.updatedAt - a.updatedAt)[0];
    setActiveDivision({
      kind: 'folder',
      folderId: preferred.id,
      folderName: preferred.name,
    });
    setMenuOpen(false);
    setPickingProject(false);
    setPickingClient(false);
  }, [activeDivision, loadFolders, setActiveDivision]);

  const hasDivision = Boolean(activeDivision);
  const isFoldersWorkspace = activeDivision?.kind === 'folder';
  const label = !hasDivision
    ? 'Select workspace'
    : isFoldersWorkspace
      ? 'Folders'
      : divisionLabel(activeDivision);
  const kindSubtitle = isFoldersWorkspace
    ? 'Personal folders'
    : divisionKindSubtitle(activeDivision);
  const Icon =
    activeDivision?.kind === 'hub'
      ? Building2
      : activeDivision?.kind === 'client'
        ? Users
        : activeDivision?.kind === 'project'
          ? Briefcase
          : activeDivision?.kind === 'folder'
            ? Folder
            : Layers;

  return (
    <div className="relative w-full min-w-0" ref={menuRef}>
      <TooltipButton
        type="button"
        onClick={() => {
          setMenuOpen((open) => !open);
          setPickingProject(false);
          setPickingClient(false);
          setProjectQuery('');
          setClientQuery('');
        }}
        className={`flex w-full min-w-0 gap-2.5 text-left text-text-primary transition-colors ${
          isEmbeddedHeader
            ? 'items-center rounded-none border-0 bg-transparent px-2.5 py-2 hover:bg-surface-hover/80'
            : isHeader
              ? hasDivision
                ? 'items-center rounded-xl border border-border-subtle bg-background/80 px-2.5 py-2 hover:bg-surface-hover'
                : 'items-center rounded-xl border border-dashed border-border bg-background px-2.5 py-2 hover:bg-surface-hover'
              : compact
                ? 'h-8 items-center rounded-lg border border-border bg-background px-2 text-[12px] hover:bg-surface-hover'
                : 'items-center rounded-lg border border-border bg-background px-3 py-2 text-sm hover:bg-surface-hover'
        }`}
        tooltip={hasDivision ? 'Switch workspace' : 'Select workspace'}
        aria-label={hasDivision ? `Workspace: ${label}. Switch workspace` : 'Select workspace'}
        aria-expanded={menuOpen}
        aria-haspopup="listbox"
      >
        <Icon
          className={`${isHeader ? 'h-5 w-5' : compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} shrink-0 self-center ${
            hasDivision ? 'text-accent' : 'text-text-muted'
          }`}
        />
        {isHeader ? (
          <span className="min-w-0 flex-1 self-center leading-tight">
            <span
              className={`block truncate text-sm font-semibold leading-5 tracking-[-0.02em] ${
                hasDivision ? 'text-text-primary' : 'text-text-secondary'
              }`}
            >
              {label}
            </span>
            {hasDivision && kindSubtitle ? (
              <span className="block truncate text-[11px] font-medium leading-4 text-text-muted">
                {kindSubtitle}
              </span>
            ) : !hasDivision ? (
              <span className="block truncate text-[11px] font-medium leading-4 text-text-muted">
                General, Hub, Project, Client, or Folder
              </span>
            ) : null}
          </span>
        ) : (
          <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
        )}
        <span
          className={`flex shrink-0 items-center justify-center text-text-muted ${
            isHeader ? 'h-9 w-7' : 'h-6 w-5'
          }`}
          aria-hidden
        >
          <ChevronDown
            className={`${isHeader ? 'h-4 w-4' : compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} shrink-0`}
          />
        </span>
      </TooltipButton>

      {staleProjectWarning && !menuOpen && (
        <p className="mt-1 px-0.5 text-[10px] leading-snug text-amber-700 dark:text-amber-300">
          {staleProjectWarning}
        </p>
      )}
      {staleClientWarning && !menuOpen && (
        <p className="mt-1 px-0.5 text-[10px] leading-snug text-amber-700 dark:text-amber-300">
          {staleClientWarning}
        </p>
      )}

      {menuOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuPanelRef}
            role="listbox"
            style={{
              top: menuCoords?.top ?? 0,
              left: menuCoords?.left ?? 0,
              width: menuCoords?.width,
              visibility: menuCoords ? 'visible' : 'hidden',
            }}
            className="fixed z-[80] overflow-hidden rounded-lg border border-border bg-background shadow-lg"
          >
            {!pickingProject && !pickingClient ? (
              <div className="py-1">
                <MenuItem
                  icon={Layers}
                  label="General"
                  description="Personal chats · York models"
                  active={activeDivision?.kind === 'general'}
                  onClick={() => void selectDivision({ kind: 'general' })}
                />
                <MenuItem
                  icon={Folder}
                  label="Folders"
                  description="Personal folders · York models"
                  active={activeDivision?.kind === 'folder'}
                  onClick={() => void enterFoldersWorkspace()}
                />
                <MenuItem
                  icon={Building2}
                  label="Hub"
                  description="People & HR · your personal York allowance"
                  active={activeDivision?.kind === 'hub'}
                  onClick={() => void selectDivision({ kind: 'hub' })}
                />
                <MenuItem
                  icon={Users}
                  label="Client"
                  description="All projects for one client · York-managed models"
                  showDrillIn
                  active={activeDivision?.kind === 'client'}
                  onClick={() =>
                    void selectDivision({
                      kind: 'client',
                      canonicalKey: '',
                      clientName: '',
                      projects: [],
                    })
                  }
                />
                <MenuItem
                  icon={Briefcase}
                  label="Project"
                  description="Hub + LaunchPad · York-managed models"
                  showDrillIn
                  active={activeDivision?.kind === 'project'}
                  onClick={() =>
                    void selectDivision({
                      kind: 'project',
                      canonicalKey: '',
                      name: '',
                      sources: {},
                    })
                  }
                />
                {allowClear && activeDivision && (
                  <button
                    type="button"
                    className="w-full px-3 py-2 text-left text-xs text-text-muted hover:bg-bg-secondary"
                    onClick={() => {
                      setActiveDivision(null);
                      setMenuOpen(false);
                    }}
                  >
                    Clear workspace selection
                  </button>
                )}
              </div>
            ) : pickingClient ? (
              <div className="flex max-h-80 flex-col py-1">
                <div className="grid grid-cols-[1fr_auto_1fr] items-center px-3 py-2 text-xs text-text-muted">
                  <WorkspacePickerBackButton
                    className="justify-self-start"
                    onClick={() => {
                      setClientQuery('');
                      setPickingClient(false);
                    }}
                  />
                  <span className="font-medium text-text-primary">Clients</span>
                  <CatalogRefreshButton
                    label="Refresh clients"
                    busy={loadingProjects}
                    onClick={() => void loadProjects(true)}
                  />
                </div>
                {projectsError && clientGroups.length > 0 && (
                  <p className="px-3 pb-1 text-xs text-text-muted">{projectsError}</p>
                )}
                {clientGroups.length > 0 && (
                  <div className="px-2 pb-2">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-muted" />
                      <input
                        type="search"
                        value={clientQuery}
                        onChange={(e) => setClientQuery(e.target.value)}
                        placeholder="Search clients…"
                        aria-label="Search clients"
                        className="w-full rounded border border-border bg-bg-secondary py-1.5 pl-7 pr-2 text-xs text-text-primary placeholder:text-text-muted"
                      />
                    </div>
                  </div>
                )}
                <div className="min-h-0 flex-1 overflow-y-auto">
                  {loadingProjects && clientGroups.length === 0 && (
                    <div className="flex items-center gap-2 px-3 py-3 text-xs text-text-muted">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Loading…
                    </div>
                  )}
                  {!loadingProjects && projectsError && clientGroups.length === 0 && (
                    <p className="px-3 py-3 text-xs text-text-muted">{projectsError}</p>
                  )}
                  {!loadingProjects && clientGroups.length === 0 && !projectsError && (
                    <p className="px-3 py-3 text-xs text-text-muted">
                      No clients found — projects need a client_name from Hub.
                    </p>
                  )}
                  {visibleClientGroups.map((group) => (
                    <button
                      key={group.canonicalKey}
                      type="button"
                      className={`w-full px-3 py-2 text-left hover:bg-bg-secondary ${
                        activeDivision?.kind === 'client' &&
                        activeDivision.canonicalKey === group.canonicalKey
                          ? 'bg-bg-secondary'
                          : ''
                      }`}
                      onClick={() => selectClient(group)}
                    >
                      <div className="truncate text-sm font-medium text-text-primary">
                        {group.clientName}
                      </div>
                      <div className="truncate text-xs text-text-muted">
                        {group.projects.length} project{group.projects.length === 1 ? '' : 's'} ·{' '}
                        {group.projects
                          .slice(0, 3)
                          .map((p) => p.name)
                          .join(', ')}
                        {group.projects.length > 3 ? '…' : ''}
                      </div>
                    </button>
                  ))}
                  {!loadingProjects &&
                    clientGroups.length > 0 &&
                    visibleClientGroups.length === 0 && (
                      <p className="px-3 py-3 text-xs text-text-muted">No matching clients</p>
                    )}
                </div>
              </div>
            ) : pickingProject ? (
              <div className="flex max-h-80 flex-col py-1">
                <div className="grid grid-cols-[1fr_auto_1fr] items-center px-3 py-2 text-xs text-text-muted">
                  <WorkspacePickerBackButton
                    className="justify-self-start"
                    onClick={() => {
                      setProjectQuery('');
                      setPickingProject(false);
                    }}
                  />
                  <span className="font-medium text-text-primary">Company projects</span>
                  <CatalogRefreshButton
                    label="Refresh projects"
                    busy={loadingProjects}
                    onClick={() => void loadProjects(true)}
                  />
                </div>
                {projects.length > 0 && (
                  <div className="px-2 pb-2">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-muted" />
                      <input
                        ref={projectSearchRef}
                        type="search"
                        value={projectQuery}
                        onChange={(e) => setProjectQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key !== 'Escape') return;
                          e.stopPropagation();
                          if (projectQuery) {
                            setProjectQuery('');
                            return;
                          }
                          setPickingProject(false);
                        }}
                        placeholder="Search projects…"
                        aria-label="Search projects"
                        className="w-full rounded border border-border bg-bg-secondary py-1.5 pl-7 pr-2 text-xs text-text-primary placeholder:text-text-muted"
                      />
                    </div>
                  </div>
                )}
                <div className="min-h-0 flex-1 overflow-y-auto">
                  {loadingProjects && projects.length === 0 && (
                    <div className="flex items-center gap-2 px-3 py-3 text-xs text-text-muted">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Loading…
                    </div>
                  )}
                  {!loadingProjects && projectsError && projects.length === 0 && (
                    <p className="px-3 py-3 text-xs text-text-muted">{projectsError}</p>
                  )}
                  {projectsError && projects.length > 0 && (
                    <p className="px-3 py-1 text-xs text-text-muted">{projectsError}</p>
                  )}
                  {visibleRecentProjects.length > 0 && (
                    <>
                      <div className="px-3 pt-1 pb-0.5 text-[10px] font-medium uppercase tracking-wide text-text-muted">
                        Recent
                      </div>
                      {visibleRecentProjects.map((project) => (
                        <ProjectMenuRow
                          key={`recent:${project.canonicalKey}`}
                          project={project}
                          active={
                            activeDivision?.kind === 'project' &&
                            activeDivision.canonicalKey === project.canonicalKey
                          }
                          onSelect={selectProject}
                        />
                      ))}
                      {visibleOtherProjects.length > 0 && (
                        <div className="my-1 border-t border-border" />
                      )}
                    </>
                  )}
                  {visibleOtherProjects.length > 0 && visibleRecentProjects.length > 0 && (
                    <div className="px-3 pt-0.5 pb-0.5 text-[10px] font-medium uppercase tracking-wide text-text-muted">
                      All projects
                    </div>
                  )}
                  {visibleOtherProjects.map((project) => (
                    <ProjectMenuRow
                      key={project.canonicalKey}
                      project={project}
                      active={
                        activeDivision?.kind === 'project' &&
                        activeDivision.canonicalKey === project.canonicalKey
                      }
                      onSelect={selectProject}
                    />
                  ))}
                  {!loadingProjects && projects.length > 0 && !hasProjectMatches && (
                    <p className="px-3 py-3 text-xs text-text-muted">No matching projects</p>
                  )}
                </div>
              </div>
            ) : null}
          </div>,
          document.body
        )}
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
      className={`inline-flex h-6 w-6 items-center justify-center rounded text-text-muted hover:bg-bg-secondary hover:text-text-primary ${className}`}
    >
      <ChevronLeft className="h-4 w-4" />
    </TooltipButton>
  );
}

function CatalogRefreshButton({
  label,
  busy,
  onClick,
}: {
  label: string;
  busy: boolean;
  onClick: () => void;
}) {
  return (
    <TooltipButton
      type="button"
      onClick={onClick}
      disabled={busy}
      tooltip={label}
      tooltipSide="left"
      aria-label={label}
      className="inline-flex h-6 w-6 items-center justify-center justify-self-end rounded text-text-muted hover:bg-bg-secondary hover:text-text-primary disabled:opacity-60"
    >
      <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
    </TooltipButton>
  );
}

function ProjectMenuRow({
  project,
  active,
  onSelect,
}: {
  project: UnifiedCompanyProject;
  active: boolean;
  onSelect: (project: UnifiedCompanyProject) => void;
}) {
  return (
    <button
      type="button"
      className={`w-full px-3 py-2 text-left hover:bg-bg-secondary ${
        active ? 'bg-bg-secondary' : ''
      }`}
      onClick={() => onSelect(project)}
    >
      <div className="truncate text-sm font-medium text-text-primary">{project.name}</div>
      <div className="truncate text-xs text-text-muted">
        {companyProjectSourceLabel(project.sources)}
      </div>
    </button>
  );
}

function MenuItem({
  icon: Icon,
  label,
  description,
  active,
  showDrillIn = false,
  onClick,
}: {
  icon: typeof Layers;
  label: string;
  description: string;
  active: boolean;
  showDrillIn?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-start gap-2.5 px-3 py-2 text-left hover:bg-bg-secondary ${
        active ? 'bg-bg-secondary' : ''
      }`}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-text-muted" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-text-primary">{label}</span>
        <span className="block text-xs text-text-muted">{description}</span>
      </span>
      {showDrillIn ? (
        <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-text-muted" aria-hidden />
      ) : null}
    </button>
  );
}
