import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Building2, Folder, Layers, Loader2, Users } from 'lucide-react';
import type { Session } from '../../types';
import type { PersonalFolder, SessionDivisionFields } from '../../../shared/workspace-division';
import {
  activeDivisionFromUnifiedProject,
  clientDivisionFromProjects,
  divisionLabel,
  divisionPayloadFromActiveDivision,
  sessionMatchesActiveDivision,
  type ActiveDivision,
} from '../../../shared/workspace-division';
import type { UnifiedCompanyProject } from '../../../shared/unified-company-projects';
import { groupUnifiedProjectsByClient } from '../../../shared/unified-company-projects';
import { readProjectCatalogCache } from '../../utils/project-catalog-cache';

interface MoveDestination {
  id: string;
  label: string;
  group: 'workspace' | 'project' | 'client' | 'folder';
  fields: SessionDivisionFields;
  current: boolean;
}

async function loadProjects(): Promise<UnifiedCompanyProject[]> {
  const cached = readProjectCatalogCache();
  const api = window.electronAPI?.projects;
  if (!api?.listUnified) return cached?.projects ?? [];
  try {
    const result = await api.listUnified(false);
    if (result.projects?.length) return result.projects;
  } catch {
    // Fall through to the cached catalog.
  }
  return cached?.projects ?? [];
}

export function MoveChatDialog({
  session,
  folders,
  busy,
  error,
  onClose,
  onMove,
}: {
  session: Session;
  folders: PersonalFolder[];
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onMove: (fields: SessionDivisionFields) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [projects, setProjects] = useState<UnifiedCompanyProject[]>(
    () => readProjectCatalogCache()?.projects ?? []
  );
  const [knownFolders, setKnownFolders] = useState<PersonalFolder[]>(folders);
  const [loadingProjects, setLoadingProjects] = useState(false);

  useEffect(() => {
    setKnownFolders(folders);
  }, [folders]);

  useEffect(() => {
    let cancelled = false;
    setLoadingProjects(true);
    void (async () => {
      const [loadedProjects, folderResult] = await Promise.all([
        loadProjects(),
        window.electronAPI?.folders?.list?.().catch(() => null) ?? null,
      ]);
      if (cancelled) return;
      setProjects(loadedProjects);
      if (folderResult?.folders?.length) {
        setKnownFolders(folderResult.folders);
      }
      setLoadingProjects(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const destinations = useMemo(() => {
    const items: MoveDestination[] = [];
    const push = (division: ActiveDivision, group: MoveDestination['group']) => {
      items.push({
        id: `${division.kind}:${'folderId' in division ? division.folderId : ''}:${
          'canonicalKey' in division ? division.canonicalKey : ''
        }`,
        label: divisionLabel(division),
        group,
        fields: divisionPayloadFromActiveDivision(division),
        current: sessionMatchesActiveDivision(session, division),
      });
    };

    push({ kind: 'general' }, 'workspace');
    push({ kind: 'hub' }, 'workspace');
    for (const project of projects) {
      push(activeDivisionFromUnifiedProject(project), 'project');
    }
    for (const group of groupUnifiedProjectsByClient(projects)) {
      push(clientDivisionFromProjects(group.clientName, group.projects), 'client');
    }
    for (const folder of knownFolders) {
      push({ kind: 'folder', folderId: folder.id, folderName: folder.name }, 'folder');
    }
    return items;
  }, [knownFolders, projects, session]);

  const normalizedQuery = query.trim().toLowerCase();
  const visible = normalizedQuery
    ? destinations.filter((item) => item.label.toLowerCase().includes(normalizedQuery))
    : destinations;

  const groups: Array<{ id: MoveDestination['group']; title: string }> = [
    { id: 'workspace', title: t('sidebar.moveGroupWorkspace') },
    { id: 'folder', title: t('sidebar.moveGroupFolder') },
    { id: 'project', title: t('sidebar.moveGroupProject') },
    { id: 'client', title: t('sidebar.moveGroupClient') },
  ];

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/20 p-4 backdrop-blur-sm"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="move-chat-title"
        className="flex max-h-[min(32rem,80vh)] w-full max-w-md flex-col rounded-2xl border border-border-subtle bg-background p-4 shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <h3 id="move-chat-title" className="text-sm font-medium text-text-primary">
          {t('sidebar.moveChat')}
        </h3>
        <p className="mt-1 truncate text-xs text-text-muted">{session.title}</p>
        <input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('sidebar.moveSearch')}
          className="mt-3 w-full rounded-lg border border-border-muted bg-background px-2.5 py-1.5 text-[13px] text-text-primary outline-none focus:border-accent"
        />
        <div className="mt-3 min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {groups.map((group) => {
            const rows = visible.filter((item) => item.group === group.id);
            if (rows.length === 0) return null;
            return (
              <div key={group.id}>
                <div className="mb-1 px-1 text-[10px] font-medium uppercase tracking-[0.04em] text-text-muted">
                  {group.title}
                </div>
                <div className="space-y-0.5">
                  {rows.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      disabled={busy || item.current}
                      onClick={() => onMove(item.fields)}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] text-text-primary hover:bg-surface-hover disabled:cursor-default disabled:opacity-60"
                    >
                      {item.group === 'folder' ? (
                        <Folder className="h-3.5 w-3.5 shrink-0 text-text-muted" />
                      ) : item.group === 'project' ? (
                        <Layers className="h-3.5 w-3.5 shrink-0 text-text-muted" />
                      ) : item.group === 'client' ? (
                        <Users className="h-3.5 w-3.5 shrink-0 text-text-muted" />
                      ) : (
                        <Building2 className="h-3.5 w-3.5 shrink-0 text-text-muted" />
                      )}
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {item.current ? (
                        <span className="text-[11px] text-text-muted">
                          {t('sidebar.moveCurrent')}
                        </span>
                      ) : null}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
          {loadingProjects && projects.length === 0 ? (
            <div className="flex items-center gap-2 px-1 text-xs text-text-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {t('sidebar.moveLoadingProjects')}
            </div>
          ) : null}
          {!loadingProjects && visible.length === 0 ? (
            <p className="px-1 text-xs text-text-muted">{t('sidebar.moveNoMatches')}</p>
          ) : null}
        </div>
        {error ? <p className="mt-2 text-xs text-error">{error}</p> : null}
      </div>
    </div>,
    document.body
  );
}
