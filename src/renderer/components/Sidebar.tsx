import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../store';
import { useIPC } from '../hooks/useIPC';
import { useNavigation } from '../hooks/useNavigation';
import { useAuth } from '../auth/AuthContext';
import {
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Trash2,
  Pin,
  Pencil,
  Moon,
  Sun,
  Monitor,
  Settings,
  Search as SearchIcon,
  Plus,
  ListChecks,
  Check,
  LogOut,
  RefreshCw,
  Ghost,
  FileDown,
  Radar,
  Target,
  Workflow,
  Briefcase,
  Building2,
  Folder,
  FolderPlus,
  Layers,
  Users,
  Lightbulb,
  Link2,
  CircleDashed,
  MoreHorizontal,
  Download,
  FolderInput,
  Loader2,
  AppWindow,
} from 'lucide-react';
import type { Session } from '../types';
import { renameKeyAction, resolveRenameTitle } from '../utils/session-rename';
import { MAX_RENAMED_SESSION_TITLE_LENGTH } from '../../shared/session-title';
import { DivisionSwitcher } from './DivisionSwitcher';
import { Menu, type MenuEntry } from './ui/Menu';
import { ContextMenu } from './ui/ContextMenu';
import { WorkflowSessionCaptureDialog } from './workflows/WorkflowSessionCaptureDialog';
import { Tooltip, TooltipButton } from './ui/Tooltip';
import { MOD, SIDEBAR_IMPORT_EVENT, SIDEBAR_JOIN_EVENT } from './CommandPalette';
import {
  activeDivisionFromSession,
  divisionLabel,
  divisionPayloadFromActiveDivision,
  sessionMatchesActiveDivision,
  type ActiveDivision,
  type PersonalFolder,
  type SessionDivisionFields,
} from '../../shared/workspace-division';
import { MoveChatDialog } from './sidebar/MoveChatDialog';
import type { ChatSearchHit } from '../../shared/chat-search';
import { useUpdaterStatus } from '../hooks/useUpdaterStatus';
import { shouldShowRestartToUpdate } from '../../shared/updater-types';

const FOLDER_TREE_COLLAPSE_KEY = 'yorkie.sidebar.collapsedFolders';

function SidebarNavItem({
  icon: Icon,
  label,
  hint,
  shortcut,
  active,
  badge = 0,
  badgeTone = 'urgent',
  tag,
  onClick,
}: {
  icon: typeof Radar;
  label: string;
  hint: string;
  shortcut?: string;
  active: boolean;
  badge?: number;
  badgeTone?: 'urgent' | 'neutral';
  tag?: string;
  onClick: () => void;
}) {
  const tip = shortcut ? `${hint} (${shortcut})` : hint;
  return (
    <Tooltip label={tip} side="right">
      <button
        type="button"
        onClick={onClick}
        aria-label={tip}
        aria-current={active ? 'page' : undefined}
        className={`group flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] font-medium transition-colors ${
          active
            ? 'bg-accent-muted text-text-primary'
            : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary'
        }`}
      >
        <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-accent-text' : 'text-text-muted'}`} />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {tag ? (
          <span className="shrink-0 rounded px-1 py-px text-[9px] font-semibold uppercase tracking-wide text-accent-text ring-1 ring-accent-text/40">
            {tag}
          </span>
        ) : null}
        {badge > 0 ? (
          <span
            className={`min-w-[18px] rounded-full px-1.5 text-center text-[10.5px] font-bold leading-[18px] ${
              badgeTone === 'urgent'
                ? 'bg-error/15 text-error'
                : 'bg-surface-hover text-text-secondary'
            }`}
          >
            {badge > 99 ? '99+' : badge}
          </span>
        ) : null}
      </button>
    </Tooltip>
  );
}

function SidebarRailButton({
  icon: Icon,
  label,
  active = false,
  badge = 0,
  tag,
  onClick,
  disabled,
  dashed,
}: {
  icon: typeof Radar;
  label: string;
  active?: boolean;
  badge?: number;
  tag?: string;
  onClick?: () => void;
  disabled?: boolean;
  dashed?: boolean;
}) {
  const tip = tag ? `${label} (${tag})` : label;
  return (
    <Tooltip label={tip} side="right">
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-label={tag ? `${label}, ${tag}` : label}
        aria-current={active ? 'page' : undefined}
        className={`relative flex h-9 w-9 flex-col items-center justify-center rounded-lg transition-colors disabled:opacity-50 ${
          active
            ? 'bg-accent-muted text-accent-text'
            : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary'
        } ${dashed ? 'border border-dashed border-border' : ''}`}
      >
        <Icon className={tag ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
        {tag ? (
          <span className="text-[8px] font-bold uppercase leading-none tracking-wide text-accent-text">
            {tag}
          </span>
        ) : null}
        {badge > 0 ? (
          <span className="absolute -right-0.5 -top-0.5 flex h-[14px] min-w-[14px] items-center justify-center rounded-full bg-error px-0.5 text-[9px] font-bold text-white">
            {badge > 9 ? '9+' : badge}
          </span>
        ) : null}
      </button>
    </Tooltip>
  );
}

function readCollapsedFolderIds(): Set<string> {
  try {
    const raw = localStorage.getItem(FOLDER_TREE_COLLAPSE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === 'string'));
  } catch {
    return new Set();
  }
}

function writeCollapsedFolderIds(ids: Set<string>) {
  try {
    localStorage.setItem(FOLDER_TREE_COLLAPSE_KEY, JSON.stringify([...ids]));
  } catch {
    // ignore quota / private mode
  }
}

function workspaceKindIcon(active: ActiveDivision | null | undefined) {
  if (active?.kind === 'hub') return Building2;
  if (active?.kind === 'client') return Users;
  if (active?.kind === 'project') return Briefcase;
  if (active?.kind === 'folder') return Folder;
  return Layers;
}

// Monotonic per-session load tokens so a slow history fetch cannot apply after
// a newer click for the same session (rapid switching).
const sessionMessageLoadIds: Record<string, number> = {};
const sessionTraceLoadIds: Record<string, number> = {};

function sortSessionsLatestFirst(sessions: Session[]): Session[] {
  const sortByUpdatedAt = (a: Session, b: Session) =>
    (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt);

  const pinned: Session[] = [];
  const unpinned: Session[] = [];
  for (const session of sessions) {
    if (session.pinned) pinned.push(session);
    else unpinned.push(session);
  }
  pinned.sort(sortByUpdatedAt);
  unpinned.sort(sortByUpdatedAt);
  return [...pinned, ...unpinned];
}

function userInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function SidebarUserAvatar({
  name,
  image,
  className = 'w-8 h-8 text-[11px]',
}: {
  name: string;
  image?: string | null;
  className?: string;
}) {
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const loadedImageKeyRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    if (!image?.trim()) {
      loadedImageKeyRef.current = null;
      setImageFailed(false);
      setResolvedSrc(null);
      return;
    }

    const trimmed = image.trim();
    if (loadedImageKeyRef.current === trimmed && !imageFailed) {
      return;
    }

    if (loadedImageKeyRef.current !== trimmed) {
      setImageFailed(false);
      setResolvedSrc(null);
    }

    const loadViaProxy = async () => {
      const authApi = window.electronAPI?.auth;
      if (authApi?.getAvatarDataUrl) {
        const result = await authApi.getAvatarDataUrl(trimmed);
        if (!cancelled && result.success && result.dataUrl) {
          loadedImageKeyRef.current = trimmed;
          setResolvedSrc(result.dataUrl);
          return;
        }
        // Hub document keys need the main-process proxy; do not fall back to raw src.
        return;
      }
      // Browser / no IPC: only try direct https URLs (not S3 keys).
      if (!cancelled && /^https?:\/\//i.test(trimmed)) {
        loadedImageKeyRef.current = trimmed;
        setResolvedSrc(trimmed);
      }
    };

    if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
      loadedImageKeyRef.current = trimmed;
      setResolvedSrc(trimmed);
      return;
    }

    void loadViaProxy();
    return () => {
      cancelled = true;
    };
  }, [image, imageFailed]);

  const showImage = Boolean(resolvedSrc) && !imageFailed;

  if (showImage && resolvedSrc) {
    return (
      <img
        src={resolvedSrc}
        alt=""
        className={`rounded-full object-cover flex-shrink-0 ${className}`}
        onError={() => setImageFailed(true)}
        referrerPolicy="no-referrer"
      />
    );
  }
  return (
    <div
      className={`rounded-full flex items-center justify-center font-medium bg-accent/15 text-accent flex-shrink-0 ${className}`}
      aria-hidden
    >
      {userInitials(name)}
    </div>
  );
}

function SidebarUpdateButton({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const {
    status: updaterStatus,
    installing: updaterInstalling,
    quitAndInstall,
  } = useUpdaterStatus();

  const showRestart = shouldShowRestartToUpdate(updaterStatus.status, {
    isViteDev: import.meta.env.DEV,
    installPrepared: updaterStatus.installPrepared,
  });

  if (!showRestart) return null;

  if (compact) {
    return (
      <TooltipButton
        type="button"
        onClick={() => void quitAndInstall()}
        disabled={updaterInstalling}
        className="w-9 h-9 rounded-2xl flex items-center justify-center bg-accent text-white hover:opacity-90 disabled:opacity-50 transition-opacity"
        tooltip={t('sidebar.restartToUpdate')}
        tooltipSide="right"
      >
        <RefreshCw className={`w-4 h-4 ${updaterInstalling ? 'animate-spin' : ''}`} />
      </TooltipButton>
    );
  }

  return (
    <button
      type="button"
      onClick={() => void quitAndInstall()}
      disabled={updaterInstalling}
      className="mt-1 w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50 transition-opacity"
    >
      <RefreshCw className={`w-3.5 h-3.5 ${updaterInstalling ? 'animate-spin' : ''}`} />
      {t('sidebar.restartToUpdate')}
    </button>
  );
}

export function Sidebar() {
  const { t } = useTranslation();
  const { user, logout } = useAuth();
  const sessions = useAppStore((s) => s.sessions);
  const activeDivision = useAppStore((s) => s.activeDivision);
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const settings = useAppStore((s) => s.settings);
  const setActiveSession = useAppStore((s) => s.setActiveSession);
  const openSessionWithDivision = useAppStore((s) => s.openSessionWithDivision);
  const setActiveDivision = useAppStore((s) => s.setActiveDivision);
  const setIncognitoDraft = useAppStore((s) => s.setIncognitoDraft);
  const setMessages = useAppStore((s) => s.setMessages);
  const setTraceSteps = useAppStore((s) => s.setTraceSteps);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const setShowSettings = useAppStore((s) => s.setShowSettings);
  const setShowMatter = useAppStore((s) => s.setShowMatter);
  const setShowWorkflows = useAppStore((s) => s.setShowWorkflows);
  const showSettings = useAppStore((s) => s.showSettings);
  const showWorkflows = useAppStore((s) => s.showWorkflows);
  const setShowLoops = useAppStore((s) => s.setShowLoops);
  const showLoops = useAppStore((s) => s.showLoops);
  const showBrainstorm = useAppStore((s) => s.showBrainstorm);
  const setShowBrainstorm = useAppStore((s) => s.setShowBrainstorm);
  const setActiveBrainstormId = useAppStore((s) => s.setActiveBrainstormId);
  const loopsBadgeCount = useAppStore((s) => s.loopsBadgeCount);
  const matterBadgeCount = useAppStore((s) => s.matterBadgeCount);
  const matterEnabled =
    useAppStore((s) => s.appConfig?.matterEnabled ?? s.appConfig?.matterRuntime?.enabled) !== false;
  const multiWindowChat = useAppStore((s) => s.appConfig?.multiWindowChat === true);
  const poppedOutSessionIds = useAppStore((s) => s.poppedOutSessionIds);
  const chatLoopBySessionId = useAppStore((s) => s.chatLoopBySessionId);
  const {
    deleteSession,
    batchDeleteSessions,
    setSessionPinned,
    renameSession,
    getSessionMessages,
    getSessionTraceSteps,
    importSession,
    exportSession,
    moveSession,
    joinCollabSession,
    invoke,
    isElectron,
  } = useIPC();
  const nav = useNavigation();
  const setGlobalNotice = useAppStore((s) => s.setGlobalNotice);
  const [hoveredSession, setHoveredSession] = useState<string | null>(null);
  const [openSessionMenuId, setOpenSessionMenuId] = useState<string | null>(null);
  const [sessionContextMenu, setSessionContextMenu] = useState<{
    sessionId: string;
    x: number;
    y: number;
  } | null>(null);
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const skipRenameCommitRef = useRef(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [isSelectMode, setIsSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [pendingDeleteSession, setPendingDeleteSession] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [exportError, setExportError] = useState<
    'sidebar.exportFailed' | 'sidebar.exportPending' | null
  >(null);
  const [exportingSessionId, setExportingSessionId] = useState<string | null>(null);
  const [captureSessionTarget, setCaptureSessionTarget] = useState<Session | null>(null);
  const [importing, setImporting] = useState(false);
  const [moveSessionTarget, setMoveSessionTarget] = useState<Session | null>(null);
  const [movingChat, setMovingChat] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [joinModalOpen, setJoinModalOpen] = useState(false);
  const [joinInviteDraft, setJoinInviteDraft] = useState('');
  const [joiningShared, setJoiningShared] = useState(false);
  const joinInputRef = useRef<HTMLInputElement>(null);
  const [searchHits, setSearchHits] = useState<ChatSearchHit[]>([]);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchAllWorkspaces, setSearchAllWorkspaces] = useState(false);
  const [personalFolders, setPersonalFolders] = useState<PersonalFolder[]>([]);
  const [collapsedFolderIds, setCollapsedFolderIds] = useState<Set<string>>(readCollapsedFolderIds);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const foldersSeededRef = useRef(false);

  const isFoldersWorkspace = activeDivision?.kind === 'folder';
  const normalizedQuery = useMemo(() => searchQuery.trim().toLowerCase(), [searchQuery]);
  const isSearching = normalizedQuery.length > 0;
  const divisionSessions = useMemo(
    () =>
      sessions.filter(
        (session) =>
          session.kind !== 'brainstorm' && sessionMatchesActiveDivision(session, activeDivision)
      ),
    [sessions, activeDivision]
  );

  useEffect(() => {
    if (!isFoldersWorkspace) {
      foldersSeededRef.current = false;
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const api = window.electronAPI?.folders;
        if (!api?.list) {
          if (!cancelled) setPersonalFolders([]);
          return;
        }
        const result = await api.list();
        if (cancelled) return;
        const list = result.folders || [];
        setPersonalFolders(list);
        if (!foldersSeededRef.current && list.length > 0) {
          foldersSeededRef.current = true;
          const activeId = activeDivision?.kind === 'folder' ? activeDivision.folderId : null;
          setCollapsedFolderIds((prev) => {
            // First visit: collapse every folder except the active one.
            if (prev.size === 0) {
              const next = new Set(list.map((folder) => folder.id).filter((id) => id !== activeId));
              writeCollapsedFolderIds(next);
              return next;
            }
            if (activeId) {
              const next = new Set(prev);
              next.delete(activeId);
              writeCollapsedFolderIds(next);
              return next;
            }
            return prev;
          });
        }
      } catch {
        if (!cancelled) setPersonalFolders([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isFoldersWorkspace, activeDivision]);

  useEffect(() => {
    if (activeDivision?.kind !== 'folder') return;
    const activeId = activeDivision.folderId;
    setCollapsedFolderIds((prev) => {
      if (!prev.has(activeId)) return prev;
      const next = new Set(prev);
      next.delete(activeId);
      writeCollapsedFolderIds(next);
      return next;
    });
  }, [activeDivision]);

  const sessionsByFolderId = useMemo(() => {
    const map = new Map<string, Session[]>();
    for (const session of sessions) {
      if (session.division !== 'folder' || !session.folderId) continue;
      const list = map.get(session.folderId);
      if (list) list.push(session);
      else map.set(session.folderId, [session]);
    }
    for (const [folderId, list] of map) {
      map.set(folderId, sortSessionsLatestFirst(list));
    }
    return map;
  }, [sessions]);

  const displayFolders = useMemo(() => {
    const byId = new Map<string, PersonalFolder>();
    for (const folder of personalFolders) {
      byId.set(folder.id, folder);
    }
    for (const session of sessions) {
      if (session.division !== 'folder' || !session.folderId || byId.has(session.folderId)) {
        continue;
      }
      byId.set(session.folderId, {
        id: session.folderId,
        name: session.folderName || 'Folder',
        createdAt: 0,
        updatedAt: 0,
      });
    }
    return [...byId.values()].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    );
  }, [personalFolders, sessions]);
  const toggleFolderCollapsed = useCallback((folderId: string) => {
    setCollapsedFolderIds((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      writeCollapsedFolderIds(next);
      return next;
    });
  }, []);

  const selectPersonalFolder = useCallback(
    (folder: PersonalFolder) => {
      setActiveDivision({
        kind: 'folder',
        folderId: folder.id,
        folderName: folder.name,
      });
      setCollapsedFolderIds((prev) => {
        if (!prev.has(folder.id)) return prev;
        const next = new Set(prev);
        next.delete(folder.id);
        writeCollapsedFolderIds(next);
        return next;
      });
    },
    [setActiveDivision]
  );

  const refreshPersonalFolders = useCallback(async () => {
    try {
      const api = window.electronAPI?.folders;
      if (!api?.list) {
        setPersonalFolders([]);
        return [];
      }
      const result = await api.list();
      const list = result.folders || [];
      setPersonalFolders(list);
      return list;
    } catch {
      setPersonalFolders([]);
      return [];
    }
  }, []);

  const createPersonalFolder = useCallback(async () => {
    const name = newFolderName.trim();
    if (!name || creatingFolder) return;
    const api = window.electronAPI?.folders;
    if (!api?.create) return;
    setCreatingFolder(true);
    try {
      const result = await api.create(name);
      if (result.success && result.folder) {
        setNewFolderName('');
        await refreshPersonalFolders();
        selectPersonalFolder(result.folder);
      } else {
        setGlobalNotice({
          id: `notice-folder-create-${Date.now()}`,
          type: 'error',
          message: result.error || 'Failed to create folder',
        });
      }
    } catch (error) {
      setGlobalNotice({
        id: `notice-folder-create-${Date.now()}`,
        type: 'error',
        message: error instanceof Error ? error.message : 'Failed to create folder',
      });
    } finally {
      setCreatingFolder(false);
    }
  }, [
    creatingFolder,
    newFolderName,
    refreshPersonalFolders,
    selectPersonalFolder,
    setGlobalNotice,
  ]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits([]);
      setSearchBusy(false);
      return;
    }
    if (typeof window === 'undefined' || !window.electronAPI?.session?.searchChats) {
      setSearchHits([]);
      return;
    }
    let cancelled = false;
    setSearchBusy(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const hits = await window.electronAPI.session.searchChats(q, 40, {
            scope: searchAllWorkspaces ? 'all' : 'workspace',
            activeDivision,
          });
          if (!cancelled) setSearchHits(hits);
        } catch {
          if (!cancelled) setSearchHits([]);
        } finally {
          if (!cancelled) setSearchBusy(false);
        }
      })();
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery, searchAllWorkspaces, activeDivision]);

  const snippetBySessionId = useMemo(() => {
    const map = new Map<string, ChatSearchHit>();
    for (const hit of searchHits) map.set(hit.sessionId, hit);
    return map;
  }, [searchHits]);

  const filteredSessions = useMemo(() => {
    if (!isSearching) return divisionSessions;
    const found: Session[] = [];
    for (const hit of searchHits) {
      const session = sessions.find((item) => item.id === hit.sessionId);
      if (session) found.push(session);
    }
    return found;
  }, [divisionSessions, isSearching, searchHits, sessions]);

  const orderedSessions = useMemo(
    () => (isSearching ? filteredSessions : sortSessionsLatestFirst(filteredSessions)),
    [filteredSessions, isSearching]
  );

  // Exit select mode when sidebar collapses
  useEffect(() => {
    if (!sidebarCollapsed) return;
    setPendingDeleteSession(null);
    if (isSelectMode) {
      setIsSelectMode(false);
      setSelectedIds(new Set());
      setShowDeleteConfirm(false);
    }
  }, [sidebarCollapsed, isSelectMode]);

  useEffect(() => {
    if (!pendingDeleteSession) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPendingDeleteSession(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [pendingDeleteSession]);

  useEffect(() => {
    if (!exportError) return;
    const timeout = window.setTimeout(() => setExportError(null), 5000);
    return () => window.clearTimeout(timeout);
  }, [exportError]);

  // Escape key exits select mode
  useEffect(() => {
    if (!isSelectMode) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsSelectMode(false);
        setSelectedIds(new Set());
        setShowDeleteConfirm(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isSelectMode]);

  // Reset selection when search query changes to avoid deleting hidden sessions
  useEffect(() => {
    if (isSelectMode) {
      setSelectedIds(new Set());
    }
  }, [searchQuery]); // eslint-disable-line react-hooks/exhaustive-deps

  const exitSelectMode = useCallback(() => {
    setIsSelectMode(false);
    setSelectedIds(new Set());
    setShowDeleteConfirm(false);
  }, []);

  const toggleSelectSession = useCallback((sessionId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(sessionId)) {
        next.delete(sessionId);
      } else {
        next.add(sessionId);
      }
      return next;
    });
  }, []);

  const visibleSessionIds = useMemo(() => filteredSessions.map((s) => s.id), [filteredSessions]);

  const allVisibleSelected =
    visibleSessionIds.length > 0 && visibleSessionIds.every((id) => selectedIds.has(id));

  const toggleSelectAll = useCallback(() => {
    if (allVisibleSelected) {
      // Deselect all visible, keep others
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of visibleSessionIds) {
          next.delete(id);
        }
        return next;
      });
    } else {
      // Select all visible, keep existing selections
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of visibleSessionIds) {
          next.add(id);
        }
        return next;
      });
    }
  }, [allVisibleSelected, visibleSessionIds]);

  const handleBatchDelete = useCallback(() => {
    const visibleSet = new Set(visibleSessionIds);
    const ids = Array.from(selectedIds).filter((id) => visibleSet.has(id));
    if (ids.length === 0) return;
    batchDeleteSessions(ids);
    exitSelectMode();
  }, [selectedIds, visibleSessionIds, batchDeleteSessions, exitSelectMode]);

  const discardActiveIncognitoIfLeaving = useCallback(
    (nextSessionId: string | null) => {
      const state = useAppStore.getState();
      const currentId = state.activeSessionId;
      if (!currentId || currentId === nextSessionId) return;
      const current = state.sessions.find((s) => s.id === currentId);
      if (current?.incognito) {
        deleteSession(currentId);
      }
    },
    [deleteSession]
  );

  const handleSessionClick = useCallback(
    async (sessionId: string) => {
      // Pop-out windows are separate views; sidebar clicks always navigate this window.
      // Use ChatView "Show chat window" (window.focusSession) to raise the pop-out.

      if (multiWindowChat && isElectron) {
        const poppedOut = Boolean(useAppStore.getState().poppedOutSessionIds[sessionId]);
        if (poppedOut) {
          try {
            await invoke<{ success: boolean }>({
              type: 'window.claimSession',
              payload: { sessionId, owner: 'main' },
            });
          } catch {
            /* continue — main still opens the chat */
          }
        }
      }

      const clicked = useAppStore.getState().sessions.find((item) => item.id === sessionId);
      if (clicked?.kind === 'brainstorm') {
        await nav.openChat(sessionId);
        return;
      }
      setShowSettings(false);
      setShowMatter(false);
      setShowWorkflows(false);

      // Read at call-time — do not close over activeSessionId / sessionStates.
      // sessionStates gets a new object ref on every patchSession, and including
      // it in deps caused React #185 when switching sessions (issue #217).
      const state = useAppStore.getState();
      const alreadyActive = state.activeSessionId === sessionId;
      const existingMessages = state.sessionStates[sessionId]?.messages ?? [];
      const existingSteps = state.sessionStates[sessionId]?.traceSteps ?? [];
      const isPoppedOutInOtherWindow = Boolean(state.poppedOutSessionIds[sessionId]);

      // Already viewing this chat with messages loaded — nothing to do.
      // If messages are empty (failed/racy prior load), fall through and retry.
      // Popped-out chats do not receive live stream IPC in main — always re-hydrate.
      if (alreadyActive && existingMessages.length > 0 && !isPoppedOutInOtherWindow) return;

      if (!alreadyActive) {
        discardActiveIncognitoIfLeaving(sessionId);
        setIncognitoDraft(false);
        openSessionWithDivision(sessionId);
      }

      if (!isElectron) return;

      const messageLoadId = (sessionMessageLoadIds[sessionId] ?? 0) + 1;
      sessionMessageLoadIds[sessionId] = messageLoadId;

      try {
        const messages = await getSessionMessages(sessionId);
        if (sessionMessageLoadIds[sessionId] !== messageLoadId) return;

        const latestExisting = useAppStore.getState().sessionStates[sessionId]?.messages ?? [];
        const poppedOut = Boolean(useAppStore.getState().poppedOutSessionIds[sessionId]);
        // Apply when empty, when disk has more than memory, or when this chat is
        // open in a pop-out (main no longer receives live stream events).
        if (
          messages.length > 0 &&
          (poppedOut || latestExisting.length === 0 || messages.length > latestExisting.length)
        ) {
          useAppStore.getState().mergeHydratedMessages(sessionId, messages);
        }
      } catch (error) {
        console.error('[Sidebar] Failed to load messages:', error);
      }

      if (existingSteps.length > 0) return;

      const traceLoadId = (sessionTraceLoadIds[sessionId] ?? 0) + 1;
      sessionTraceLoadIds[sessionId] = traceLoadId;

      try {
        const steps = await getSessionTraceSteps(sessionId);
        if (sessionTraceLoadIds[sessionId] !== traceLoadId) return;
        setTraceSteps(sessionId, steps || []);
      } catch (error) {
        console.error('[Sidebar] Failed to load trace steps:', error);
      }
    },
    [
      discardActiveIncognitoIfLeaving,
      getSessionMessages,
      getSessionTraceSteps,
      invoke,
      isElectron,
      multiWindowChat,
      nav,
      openSessionWithDivision,
      setIncognitoDraft,
      setMessages,
      setShowMatter,
      setShowSettings,
      setShowWorkflows,
      setTraceSteps,
    ]
  );

  const handleGoHome = () => {
    discardActiveIncognitoIfLeaving(null);
    setIncognitoDraft(false);
    setActiveSession(null);
    setShowSettings(false);
    setShowMatter(false);
    setShowWorkflows(false);
    setShowLoops(false);
    setShowBrainstorm(false);
  };

  const handleNewSession = () => {
    handleGoHome();
  };

  const handleIncognitoSession = () => {
    discardActiveIncognitoIfLeaving(null);
    setIncognitoDraft(true);
    setActiveSession(null);
    setShowSettings(false);
    setShowMatter(false);
    setShowWorkflows(false);
    setShowLoops(false);
    setShowBrainstorm(false);
  };

  const handleOpenMatter = () => {
    discardActiveIncognitoIfLeaving(null);
    setIncognitoDraft(false);
    setShowMatter(true);
  };

  const handleOpenWorkflows = () => {
    discardActiveIncognitoIfLeaving(null);
    setIncognitoDraft(false);
    setShowWorkflows(true);
  };

  const handleOpenLoops = () => {
    discardActiveIncognitoIfLeaving(null);
    setIncognitoDraft(false);
    setShowLoops(true);
  };

  const handleOpenBrainstorm = () => {
    discardActiveIncognitoIfLeaving(null);
    setIncognitoDraft(false);
    setActiveBrainstormId(null);
    setShowBrainstorm(true);
  };

  const handleOpenSettings = () => {
    setShowWorkflows(false);
    setShowSettings(true);
  };

  const handleImportChat = async () => {
    if (!isElectron || importing) return;
    if (activeDivision?.kind === 'folder' && !activeDivision.folderId) {
      setGlobalNotice({
        id: `notice-import-${Date.now()}`,
        type: 'error',
        message: t('sidebar.importNeedsFolder'),
      });
      return;
    }
    const destination = divisionPayloadFromActiveDivision(activeDivision);
    setImporting(true);
    try {
      const result = await importSession(destination);
      if (result.cancelled) return;
      if (result.success && result.source === 'york-backup') {
        const imported = result.importedCount ?? 0;
        const skipped = result.skippedCount ?? 0;
        const parts = [`Imported ${imported} ${imported === 1 ? 'chat' : 'chats'}.`];
        if (skipped > 0) {
          parts.push(`Skipped ${skipped} already on this machine.`);
        }
        if (result.memoryMerged) {
          parts.push(
            result.memoryChanged
              ? 'Missing memory entries were added.'
              : 'Existing memory was left unchanged.'
          );
        }
        if (result.error) {
          parts.push(result.error);
        }
        setGlobalNotice({
          id: `notice-import-${Date.now()}`,
          type: 'success',
          message: parts.join(' '),
        });
      } else if (result.success && result.session) {
        const count = result.importedCount || result.sessions?.length || 1;
        setGlobalNotice({
          id: `notice-import-${Date.now()}`,
          type: 'success',
          message: '',
          messageKey: count > 1 ? 'sidebar.importSuccessCount' : 'sidebar.importSuccess',
          messageValues: count > 1 ? { count } : undefined,
        });
      } else {
        setGlobalNotice({
          id: `notice-import-${Date.now()}`,
          type: 'error',
          message: result.error || t('sidebar.importFailed'),
        });
      }
    } catch (error) {
      setGlobalNotice({
        id: `notice-import-${Date.now()}`,
        type: 'error',
        message: error instanceof Error ? error.message : t('sidebar.importFailed'),
      });
    } finally {
      setImporting(false);
    }
  };

  const handleJoinSharedChat = () => {
    if (!isElectron) return;
    setJoinInviteDraft('');
    setJoinModalOpen(true);
    requestAnimationFrame(() => joinInputRef.current?.focus());
  };

  const handleCloseJoinModal = () => {
    if (joiningShared) return;
    setJoinModalOpen(false);
    setJoinInviteDraft('');
  };

  const handleSubmitJoinShared = async () => {
    const inviteToken = joinInviteDraft.trim();
    if (!inviteToken || joiningShared) return;
    setJoiningShared(true);
    try {
      const result = await joinCollabSession(inviteToken);
      if (result.success) {
        setJoinModalOpen(false);
        setJoinInviteDraft('');
        setGlobalNotice({
          id: `notice-join-${Date.now()}`,
          type: 'success',
          message: '',
          messageKey: 'sidebar.joinSharedSuccess',
        });
      } else {
        setGlobalNotice({
          id: `notice-join-${Date.now()}`,
          type: 'error',
          message: result.error || t('sidebar.joinSharedFailed'),
        });
      }
    } catch (error) {
      setGlobalNotice({
        id: `notice-join-${Date.now()}`,
        type: 'error',
        message: error instanceof Error ? error.message : t('sidebar.joinSharedFailed'),
      });
    } finally {
      setJoiningShared(false);
    }
  };

  const confirmPendingDelete = () => {
    if (!pendingDeleteSession) return;
    deleteSession(pendingDeleteSession.id);
    setPendingDeleteSession(null);
  };

  const handleExportSession = async (session: Session) => {
    if (!isElectron || session.incognito) return;
    if (session.status === 'running') {
      setExportError('sidebar.exportPending');
      return;
    }
    setExportError(null);
    setExportingSessionId(session.id);
    try {
      const result = await exportSession(session.id);
      if (result.cancelled) return;
      if (result.success && result.path) {
        setGlobalNotice({
          id: `notice-export-${Date.now()}`,
          type: 'success',
          message: '',
          messageKey: 'chat.exportSuccess',
          messageValues: { path: result.path },
        });
      } else {
        setExportError('sidebar.exportFailed');
      }
    } catch (error) {
      console.error('[Sidebar] Failed to export session:', error);
      setExportError('sidebar.exportFailed');
    } finally {
      setExportingSessionId(null);
    }
  };

  const handleMoveChat = async (fields: SessionDivisionFields) => {
    if (!moveSessionTarget || movingChat) return;
    setMovingChat(true);
    setMoveError(null);
    try {
      const result = await moveSession(moveSessionTarget.id, fields);
      if (!result.success || !result.session) {
        setMoveError(result.error || t('sidebar.moveFailed'));
        return;
      }
      if (activeSessionId === result.session.id) {
        setActiveDivision(activeDivisionFromSession(result.session));
      }
      setGlobalNotice({
        id: `notice-move-${Date.now()}`,
        type: 'success',
        message: '',
        messageKey: 'sidebar.moveSuccess',
        messageValues: { name: divisionLabel(activeDivisionFromSession(result.session)) },
      });
      setMoveSessionTarget(null);
    } catch (error) {
      setMoveError(error instanceof Error ? error.message : t('sidebar.moveFailed'));
    } finally {
      setMovingChat(false);
    }
  };

  const SESSION_ROW_ACTION_BTN =
    'flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-active hover:text-text-primary disabled:cursor-not-allowed disabled:text-text-muted/35';

  const focusChatPopoutWindow = useCallback(
    async (sessionId: string) => {
      if (!multiWindowChat || !isElectron) return;
      try {
        await invoke<{ success: boolean }>({
          type: 'window.focusSession',
          payload: { sessionId },
        });
      } catch (error) {
        console.error('[Sidebar] Focus chat window failed:', error);
      }
    },
    [invoke, isElectron, multiWindowChat]
  );

  const openSessionInNewWindow = useCallback(
    async (sessionId: string) => {
      if (!multiWindowChat || !isElectron) return;
      if (poppedOutSessionIds[sessionId]) {
        await focusChatPopoutWindow(sessionId);
        return;
      }
      try {
        const result = await invoke<{ success: boolean; error?: string }>({
          type: 'window.openSession',
          payload: { sessionId },
        });
        if (result?.success) return;
        const messageKey =
          result?.error === 'COLLAB_NOT_SUPPORTED'
            ? 'sidebar.openInNewWindowCollab'
            : 'sidebar.openInNewWindowFailed';
        setGlobalNotice({
          id: `notice-popout-${Date.now()}`,
          type: 'error',
          message: '',
          messageKey,
        });
      } catch (error) {
        console.error('[Sidebar] Open in new window failed:', error);
        setGlobalNotice({
          id: `notice-popout-${Date.now()}`,
          type: 'error',
          message: '',
          messageKey: 'sidebar.openInNewWindowFailed',
        });
      }
    },
    [
      focusChatPopoutWindow,
      invoke,
      isElectron,
      multiWindowChat,
      poppedOutSessionIds,
      setGlobalNotice,
    ]
  );

  const buildSessionContextMenuItems = useCallback(
    (session: Session): MenuEntry[] => {
      const exportPending = session.status === 'running';
      const exportDisabled = exportingSessionId !== null || exportPending;
      const canPopOut =
        multiWindowChat && isElectron && !session.incognito && !session.collabRoomId;
      const items: MenuEntry[] = [];

      if (multiWindowChat && isElectron) {
        const isPoppedOut = Boolean(poppedOutSessionIds[session.id]);
        items.push({
          id: 'open-new-window',
          label: isPoppedOut ? t('chat.focusPopoutWindow') : t('sidebar.openInNewWindow'),
          icon: <AppWindow className="h-3.5 w-3.5" />,
          disabled: !canPopOut && !isPoppedOut,
          onSelect: () => void openSessionInNewWindow(session.id),
        });
        items.push('separator');
      }

      items.push({
        id: 'rename',
        label: t('sidebar.rename'),
        icon: <Pencil className="h-3.5 w-3.5" />,
        onSelect: () => {
          skipRenameCommitRef.current = false;
          setRenamingSessionId(session.id);
          setRenameDraft(session.title);
        },
      });

      if (!session.incognito) {
        items.push({
          id: 'pin',
          label: session.pinned ? t('sidebar.unpin') : t('sidebar.pin'),
          icon: <Pin className="h-3.5 w-3.5" />,
          onSelect: () => setSessionPinned(session.id, !session.pinned),
        });
      }

      if (isElectron && !session.incognito) {
        items.push({
          id: 'move',
          label: t('sidebar.moveChat'),
          icon: <FolderInput className="h-3.5 w-3.5" />,
          onSelect: () => {
            setMoveError(null);
            setMoveSessionTarget(session);
          },
        });
        items.push({
          id: 'export',
          label: t(exportPending ? 'sidebar.exportPending' : 'sidebar.exportSession'),
          icon: <Download className="h-3.5 w-3.5" />,
          disabled: exportDisabled,
          onSelect: () => void handleExportSession(session),
        });
        items.push({
          id: 'turn-into-workflow',
          label: t('sidebar.turnIntoWorkflow'),
          icon: <Workflow className="h-3.5 w-3.5" />,
          disabled: exportPending,
          onSelect: () => setCaptureSessionTarget(session),
        });
      }

      items.push('separator', {
        id: 'delete',
        label: t('common.delete'),
        icon: <Trash2 className="h-3.5 w-3.5" />,
        danger: true,
        onSelect: () => setPendingDeleteSession({ id: session.id, title: session.title ?? '' }),
      });

      return items;
    },
    [
      exportingSessionId,
      isElectron,
      multiWindowChat,
      openSessionInNewWindow,
      poppedOutSessionIds,
      setSessionPinned,
      t,
    ]
  );

  const handleSessionContextMenu = (e: React.MouseEvent, session: Session) => {
    if (isSelectMode || renamingSessionId === session.id) return;
    e.preventDefault();
    e.stopPropagation();
    setSessionContextMenu({ sessionId: session.id, x: e.clientX, y: e.clientY });
  };

  const renderPoppedOutSessionBadge = (session: Session) => {
    if (!multiWindowChat || session.incognito || session.collabRoomId || !isElectron) return null;
    if (!poppedOutSessionIds[session.id]) return null;
    return (
      <Tooltip label={t('chat.focusPopoutWindow')} side="top">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void focusChatPopoutWindow(session.id);
          }}
          className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-lg text-accent transition-colors hover:bg-surface-active"
          aria-label={t('chat.focusPopoutWindow')}
        >
          <AppWindow className="h-3.5 w-3.5" />
        </button>
      </Tooltip>
    );
  };

  const renderSessionRowActions = (session: Session, isIncognitoRow: boolean) => {
    const showMenuTrigger = hoveredSession === session.id || openSessionMenuId === session.id;
    const showPin = !isIncognitoRow && session.pinned && !showMenuTrigger;
    if (!showMenuTrigger && !showPin) return null;

    return (
      <div className="flex shrink-0 items-center" data-session-row-actions="">
        {showPin ? (
          <Tooltip side="top" label={t('sidebar.unpin')}>
            <button
              type="button"
              onClick={(e) => handleTogglePinSession(e, session)}
              className={`${SESSION_ROW_ACTION_BTN} text-accent`}
              aria-label={t('sidebar.unpin')}
            >
              <Pin className="h-3.5 w-3.5 fill-current" />
            </button>
          </Tooltip>
        ) : null}
        {showMenuTrigger ? (
          <Menu
            align="right"
            side="bottom"
            items={buildSessionContextMenuItems(session)}
            onOpenChange={(open) => {
              setOpenSessionMenuId(open ? session.id : null);
            }}
            trigger={({ open }) => (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                }}
                aria-label={t('sidebar.chatActions')}
                aria-expanded={open}
                aria-haspopup="menu"
                className={`${SESSION_ROW_ACTION_BTN} ${open ? 'bg-surface-active text-text-primary' : ''}`}
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
            )}
          />
        ) : null}
      </div>
    );
  };

  const renderSessionActivityIndicators = (session: Session, isRenaming: boolean) => {
    const showRunning = session.status === 'running' && !isRenaming;
    const showPopout =
      !isRenaming &&
      multiWindowChat &&
      !session.incognito &&
      !session.collabRoomId &&
      isElectron &&
      Boolean(poppedOutSessionIds[session.id]);
    if (!showRunning && !showPopout) return null;

    return (
      <div className="flex shrink-0 items-center gap-0.5">
        {showRunning ? (
          <span className="flex h-6 w-6 items-center justify-center" aria-hidden>
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
          </span>
        ) : null}
        {showPopout ? renderPoppedOutSessionBadge(session) : null}
      </div>
    );
  };

  const handleTogglePinSession = (e: React.MouseEvent, session: Session) => {
    e.stopPropagation();
    if (session.incognito) return;
    setSessionPinned(session.id, !session.pinned);
  };

  const handleStartRename = (e: React.MouseEvent, session: Session) => {
    e.stopPropagation();
    skipRenameCommitRef.current = false;
    setRenamingSessionId(session.id);
    setRenameDraft(session.title);
  };

  const handleCancelRename = () => {
    skipRenameCommitRef.current = true;
    setRenamingSessionId(null);
    setRenameDraft('');
  };

  const handleCommitRename = (session: Session) => {
    if (skipRenameCommitRef.current) {
      skipRenameCommitRef.current = false;
      return;
    }
    const title = resolveRenameTitle(session.title, renameDraft);
    setRenamingSessionId(null);
    setRenameDraft('');
    if (title) void renameSession(session, title);
  };

  const importChatRef = useRef(handleImportChat);
  importChatRef.current = handleImportChat;
  const joinSharedRef = useRef(handleJoinSharedChat);
  joinSharedRef.current = handleJoinSharedChat;
  useEffect(() => {
    const onImport = () => void importChatRef.current();
    const onJoin = () => joinSharedRef.current();
    window.addEventListener(SIDEBAR_IMPORT_EVENT, onImport);
    window.addEventListener(SIDEBAR_JOIN_EVENT, onJoin);
    return () => {
      window.removeEventListener(SIDEBAR_IMPORT_EVENT, onImport);
      window.removeEventListener(SIDEBAR_JOIN_EVENT, onJoin);
    };
  }, []);

  const showToday =
    !activeSessionId && !showSettings && !showWorkflows && !showLoops && !showBrainstorm;

  const newChatMenu = [
    {
      id: 'private',
      label: t('sidebar.incognitoTask'),
      icon: <Ghost className="h-3.5 w-3.5" />,
      hint: `⇧${MOD}N`,
      onSelect: handleIncognitoSession,
    },
    {
      id: 'import',
      label: t('sidebar.importChat'),
      icon: <FileDown className="h-3.5 w-3.5" />,
      disabled: !isElectron || importing,
      onSelect: () => void handleImportChat(),
    },
    {
      id: 'join',
      label: t('sidebar.joinSharedChat'),
      icon: <Link2 className="h-3.5 w-3.5" />,
      disabled: !isElectron,
      onSelect: handleJoinSharedChat,
    },
  ];

  const toggleTheme = () => {
    const next =
      settings.theme === 'dark' ? 'light' : settings.theme === 'light' ? 'system' : 'dark';
    updateSettings({ theme: next });
  };

  const themeIcon =
    settings.theme === 'dark' ? (
      <Sun className="w-4 h-4" />
    ) : settings.theme === 'light' ? (
      <Moon className="w-4 h-4" />
    ) : (
      <Monitor className="w-4 h-4" />
    );

  const WorkspaceIcon = workspaceKindIcon(activeDivision);
  const workspaceName = divisionLabel(activeDivision);

  const joinSharedModal =
    joinModalOpen && typeof document !== 'undefined'
      ? createPortal(
          <div
            className="fixed inset-0 z-[90] flex items-center justify-center bg-black/20 p-4 backdrop-blur-sm animate-fade-in"
            onClick={handleCloseJoinModal}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="join-shared-chat-title"
              className="w-full max-w-md rounded-2xl border border-border-subtle bg-background p-4 shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 id="join-shared-chat-title" className="text-sm font-medium text-text-primary">
                {t('sidebar.joinSharedChat')}
              </h3>
              <p className="mt-1 text-xs text-text-muted">{t('sidebar.joinSharedPrompt')}</p>
              <input
                ref={joinInputRef}
                type="text"
                value={joinInviteDraft}
                onChange={(e) => setJoinInviteDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleSubmitJoinShared();
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    handleCloseJoinModal();
                  }
                }}
                placeholder={t('sidebar.joinSharedPrompt')}
                disabled={joiningShared}
                className="mt-3 w-full rounded-xl border border-border-subtle bg-surface px-3 py-2 text-sm text-text-primary outline-none placeholder:text-text-muted focus:border-accent"
              />
              <div className="mt-3 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={handleCloseJoinModal}
                  disabled={joiningShared}
                  className="rounded-xl px-3 py-1.5 text-sm text-text-secondary hover:bg-surface-hover disabled:opacity-50"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleSubmitJoinShared()}
                  disabled={joiningShared || !joinInviteDraft.trim()}
                  className="rounded-xl bg-accent px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {joiningShared
                    ? t('common.loading', { defaultValue: 'Joining…' })
                    : t('sidebar.joinSharedChat')}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )
      : null;

  const moveChatDialog = moveSessionTarget ? (
    <MoveChatDialog
      session={moveSessionTarget}
      folders={displayFolders}
      busy={movingChat}
      error={moveError}
      onClose={() => {
        if (movingChat) return;
        setMoveSessionTarget(null);
        setMoveError(null);
      }}
      onMove={(fields) => void handleMoveChat(fields)}
    />
  ) : null;

  if (sidebarCollapsed) {
    return (
      <>
        <aside className="relative z-20 flex w-[3.75rem] shrink-0 flex-col items-center overflow-hidden border-r border-border-subtle bg-background-secondary py-2.5">
          <div className="flex flex-col items-center gap-1">
            <SidebarRailButton
              icon={ChevronRight}
              label={t('context.expandPanel')}
              onClick={toggleSidebar}
            />
            <TooltipButton
              type="button"
              onClick={toggleSidebar}
              className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
                activeDivision
                  ? 'text-accent-text hover:bg-surface-hover'
                  : 'border border-dashed border-border text-text-muted hover:bg-surface-hover'
              }`}
              tooltip={
                activeDivision
                  ? t('nav.workspaceTitle', { name: workspaceName })
                  : t('nav.selectWorkspace')
              }
              tooltipSide="right"
              aria-label={
                activeDivision
                  ? t('nav.workspaceTitle', { name: workspaceName })
                  : t('nav.selectWorkspace')
              }
            >
              <WorkspaceIcon className="h-4 w-4" />
            </TooltipButton>
            <TooltipButton
              type="button"
              onClick={handleNewSession}
              tooltip={`${t('nav.newChat')} (${MOD}N)`}
              tooltipSide="right"
              aria-label={t('nav.newChat')}
              className="mt-1 flex h-9 w-9 items-center justify-center rounded-lg bg-accent text-white transition-colors hover:bg-accent-hover"
            >
              <Plus className="h-4 w-4" />
            </TooltipButton>
            <SidebarRailButton
              icon={Ghost}
              label={t('sidebar.incognitoTask')}
              onClick={handleIncognitoSession}
              dashed
            />
          </div>
          <div className="mt-3 flex flex-col items-center gap-1 border-t border-border-subtle pt-3">
            <SidebarRailButton
              icon={Radar}
              label={t('nav.today')}
              active={showToday}
              badge={matterEnabled ? matterBadgeCount : 0}
              onClick={handleOpenMatter}
            />
            <SidebarRailButton
              icon={CircleDashed}
              label={t('nav.followUps')}
              active={showLoops}
              badge={loopsBadgeCount}
              onClick={handleOpenLoops}
            />
            <SidebarRailButton
              icon={Lightbulb}
              label={t('nav.brainstorm', 'Brainstorm')}
              active={showBrainstorm}
              tag="Beta"
              onClick={handleOpenBrainstorm}
            />
            <SidebarRailButton
              icon={Workflow}
              label={t('nav.automations')}
              active={showWorkflows}
              onClick={handleOpenWorkflows}
            />
          </div>
          <div className="flex-1" />
          <div className="flex flex-col items-center gap-1">
            <SidebarUpdateButton compact />
            <Menu
              side="top"
              align="left"
              items={newChatMenu}
              trigger={() => <SidebarRailButton icon={MoreHorizontal} label={t('nav.more')} />}
            />
            <SidebarRailButton
              icon={Settings}
              label={t('sidebar.settings')}
              onClick={handleOpenSettings}
            />
            <TooltipButton
              type="button"
              onClick={toggleTheme}
              className="flex h-9 w-9 items-center justify-center rounded-lg text-text-secondary transition-colors hover:bg-surface-hover"
              tooltip={t('sidebar.themeToggle')}
              tooltipSide="right"
            >
              {themeIcon}
            </TooltipButton>
            {user ? (
              <>
                <Tooltip label={user.name} side="right">
                  <div className="flex h-9 w-9 items-center justify-center">
                    <SidebarUserAvatar
                      name={user.name}
                      image={user.image}
                      className="h-7 w-7 text-[10px]"
                    />
                  </div>
                </Tooltip>
                <SidebarRailButton
                  icon={LogOut}
                  label={t('sidebar.signOut')}
                  onClick={() => void logout()}
                />
              </>
            ) : null}
          </div>
        </aside>
        {joinSharedModal}
        {moveChatDialog}
      </>
    );
  }

  return (
    <>
      <aside className="relative z-20 flex w-[16.5rem] shrink-0 flex-col overflow-hidden border-r border-border-subtle bg-background-secondary">
        <div className="space-y-2 px-2.5 pb-2 pt-2.5">
          {/* Workspace context + panel collapse = one chrome unit (one border, one rhythm). */}
          <div className="flex min-h-11 rounded-xl border border-border-subtle bg-background/80">
            <div className="min-w-0 flex-1">
              <DivisionSwitcher variant="header" embedded />
            </div>
            <div className="w-px shrink-0 self-stretch bg-border-subtle" aria-hidden />
            <TooltipButton
              onClick={toggleSidebar}
              className="flex w-10 shrink-0 items-center justify-center rounded-none text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary"
              tooltip={t('context.collapsePanel')}
              aria-label={t('context.collapsePanel')}
            >
              <ChevronLeft className="h-4 w-4 shrink-0" aria-hidden />
            </TooltipButton>
          </div>

          <div className="flex h-9 w-full overflow-hidden rounded-lg">
            <TooltipButton
              type="button"
              onClick={handleNewSession}
              className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-none bg-accent px-2.5 text-[13px] font-semibold leading-none text-white transition-colors hover:bg-accent-hover"
              tooltip={`${t('nav.newChat')} (${MOD}N)`}
              aria-label={t('nav.newChat')}
            >
              <Plus className="h-4 w-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-left">{t('nav.newChat')}</span>
              <span className="shrink-0 text-[11px] font-medium tabular-nums text-white/75">
                {MOD}N
              </span>
            </TooltipButton>
            <Menu
              className="flex shrink-0"
              items={newChatMenu}
              align="right"
              trigger={({ open }) => (
                <TooltipButton
                  type="button"
                  aria-expanded={open}
                  aria-label={t('nav.newChatOptions')}
                  tooltip={t('nav.newChatOptions')}
                  className="flex h-9 w-8 shrink-0 items-center justify-center rounded-none border-l border-white/25 bg-accent text-white transition-colors hover:bg-accent-hover"
                >
                  <ChevronDown className="h-4 w-4 shrink-0" aria-hidden />
                </TooltipButton>
              )}
            />
          </div>

          <nav className="mt-2.5 space-y-0.5" aria-label={t('nav.label')}>
            <SidebarNavItem
              icon={Radar}
              label={t('nav.today')}
              hint={t('nav.todayHint')}
              shortcut={`${MOD}1`}
              active={showToday}
              badge={matterEnabled ? matterBadgeCount : 0}
              onClick={handleOpenMatter}
            />
            <SidebarNavItem
              icon={CircleDashed}
              label={t('nav.followUps')}
              hint={t('nav.followUpsHint')}
              shortcut={`${MOD}2`}
              active={showLoops}
              badge={loopsBadgeCount}
              onClick={handleOpenLoops}
            />
            <SidebarNavItem
              icon={Lightbulb}
              label={t('nav.brainstorm', 'Brainstorm')}
              hint={t('nav.brainstormHint', 'Facilitated idea boards')}
              active={showBrainstorm}
              tag="Beta"
              onClick={handleOpenBrainstorm}
            />
            <SidebarNavItem
              icon={Workflow}
              label={t('nav.automations')}
              hint={t('nav.automationsHint')}
              shortcut={`${MOD}3`}
              active={showWorkflows}
              onClick={handleOpenWorkflows}
            />
          </nav>
        </div>

        <div className="flex-1 overflow-y-auto px-2 pb-2">
          <div className="sticky top-0 z-10 mb-1 space-y-1.5 bg-background-secondary pb-1 pt-2">
            <div className="flex items-center gap-1 px-1">
              <span className="flex-1 text-[11px] font-bold uppercase tracking-[0.05em] text-text-muted">
                {t('nav.chats')}
              </span>
              <TooltipButton
                onClick={() => {
                  if (isSelectMode) {
                    exitSelectMode();
                  } else {
                    setIsSelectMode(true);
                  }
                }}
                className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
                  isSelectMode
                    ? 'bg-accent text-white'
                    : 'text-text-muted hover:bg-surface-hover hover:text-text-primary'
                }`}
                tooltip={t('sidebar.manage')}
                aria-label={t('sidebar.manage')}
              >
                <ListChecks className="h-3.5 w-3.5" />
              </TooltipButton>
            </div>
            <div className="flex items-center gap-1">
              <div className="relative min-w-0 flex-1">
                <SearchIcon className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-muted" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t('sidebar.search')}
                  className="h-7 w-full rounded-md border border-transparent bg-surface pl-8 pr-2.5 text-[12px] text-text-primary transition-colors placeholder:text-text-muted focus:border-border focus:outline-none"
                />
              </div>
              <TooltipButton
                onClick={() => setSearchAllWorkspaces((prev) => !prev)}
                className={`h-7 shrink-0 rounded-md border px-2 text-[10.5px] font-medium transition-colors ${
                  searchAllWorkspaces
                    ? 'border-accent/40 bg-accent-muted text-accent-text'
                    : 'border-border-subtle text-text-muted hover:bg-surface-hover hover:text-text-secondary'
                }`}
                tooltip={
                  searchAllWorkspaces ? t('palette.scopeAllHint') : t('palette.scopeHereHint')
                }
                type="button"
              >
                {searchAllWorkspaces ? t('palette.scopeAll') : t('palette.scopeHere')}
              </TooltipButton>
            </div>
          </div>

          {isSearching && orderedSessions.length === 0 ? (
            <div className="relative ml-0 border-l border-border-muted pl-2">
              <div className="px-1 py-4">
                <p className="text-sm text-text-secondary">
                  {searchBusy ? t('common.loading') : t('sidebar.searchNoResults')}
                </p>
                <p className="mt-1 text-xs leading-5 text-text-muted">
                  {t('sidebar.searchAllHint')}
                </p>
              </div>
            </div>
          ) : isFoldersWorkspace && !isSearching ? (
            <div className="relative ml-0 border-l border-border-muted pl-2">
              <div className="mb-1.5 flex gap-1 px-0.5">
                <input
                  type="text"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void createPersonalFolder();
                  }}
                  placeholder="New folder name"
                  disabled={creatingFolder}
                  className="min-w-0 flex-1 rounded-lg border border-border-subtle bg-background px-2 py-1.5 text-[12px] text-text-primary placeholder:text-text-muted focus:outline-none focus:border-border"
                />
                <TooltipButton
                  type="button"
                  onClick={() => void createPersonalFolder()}
                  disabled={creatingFolder || !newFolderName.trim()}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-background text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary disabled:opacity-40"
                  tooltip="Create folder"
                  aria-label="Create folder"
                >
                  <FolderPlus className={`h-3.5 w-3.5 ${creatingFolder ? 'animate-pulse' : ''}`} />
                </TooltipButton>
              </div>
              {displayFolders.length === 0 ? (
                <div className="px-1 py-3">
                  <p className="text-sm text-text-secondary">No folders yet</p>
                  <p className="mt-1 text-xs leading-5 text-text-muted">
                    Create a personal folder above to get started.
                  </p>
                </div>
              ) : (
                <div className="space-y-1">
                  {displayFolders.map((folder) => {
                    const isActiveFolder =
                      activeDivision?.kind === 'folder' && activeDivision.folderId === folder.id;
                    const isCollapsed = collapsedFolderIds.has(folder.id);
                    const folderChats = sessionsByFolderId.get(folder.id) || [];
                    return (
                      <div key={folder.id} className="relative">
                        <span
                          aria-hidden
                          className="pointer-events-none absolute -left-[calc(0.5rem+1px)] top-[14px] h-px w-2 bg-border-muted"
                        />
                        <TooltipButton
                          type="button"
                          onClick={() => selectPersonalFolder(folder)}
                          className={`flex w-full items-center gap-1.5 rounded-lg px-1.5 py-1.5 text-left transition-colors ${
                            isActiveFolder
                              ? 'bg-accent/10 text-accent'
                              : 'text-text-primary hover:bg-surface-hover/60'
                          }`}
                          tooltip={folder.name}
                          aria-expanded={!isCollapsed}
                        >
                          <span
                            role="presentation"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleFolderCollapsed(folder.id);
                            }}
                            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-surface-hover hover:text-text-primary"
                          >
                            {isCollapsed ? (
                              <ChevronRight className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" />
                            )}
                          </span>
                          <Folder className="h-3.5 w-3.5 shrink-0" />
                          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold tracking-[-0.01em]">
                            {folder.name}
                          </span>
                          <span className="shrink-0 text-[10px] font-medium text-text-muted">
                            {folderChats.length}
                          </span>
                        </TooltipButton>
                        {!isCollapsed ? (
                          <div className="relative ml-2 mt-0.5 border-l border-border-muted/80 pl-2">
                            {folderChats.length === 0 ? (
                              <p className="px-2 py-2 text-[11px] text-text-muted">
                                No chats in this folder yet
                              </p>
                            ) : (
                              <div className="space-y-0.5">
                                {folderChats.map((session) => {
                                  const isActive = activeSessionId === session.id;
                                  const isSelected = selectedIds.has(session.id);
                                  const isIncognito = session.incognito === true;
                                  const isRenaming = renamingSessionId === session.id;
                                  const loopStatus = chatLoopBySessionId[session.id];
                                  const isActiveLoop = Boolean(
                                    loopStatus && !loopStatus.stopReason
                                  );
                                  return (
                                    <div
                                      key={session.id}
                                      onClick={() => {
                                        if (isRenaming) return;
                                        if (isSelectMode) {
                                          toggleSelectSession(session.id);
                                        } else {
                                          handleSessionClick(session.id);
                                        }
                                      }}
                                      onMouseEnter={() => setHoveredSession(session.id)}
                                      onMouseLeave={() => setHoveredSession(null)}
                                      onContextMenu={(e) => handleSessionContextMenu(e, session)}
                                      className={`group/session relative cursor-pointer overflow-hidden rounded-lg px-2 py-1.5 transition-colors ${
                                        isSelectMode && isSelected
                                          ? 'bg-accent-muted/20'
                                          : isActive && !isSelectMode
                                            ? 'bg-surface-hover/80'
                                            : 'hover:bg-surface-hover/60'
                                      } ${isIncognito ? 'border border-dashed border-border-subtle/80' : ''}`}
                                    >
                                      <span
                                        aria-hidden
                                        className="pointer-events-none absolute -left-[calc(0.5rem+1px)] top-1/2 h-px w-2 -translate-y-1/2 bg-border-muted/80"
                                      />
                                      <div className="flex min-w-0 flex-nowrap items-center gap-1">
                                        {isSelectMode && (
                                          <div
                                            className={`w-4 h-4 rounded flex items-center justify-center flex-shrink-0 transition-colors ${
                                              isSelected
                                                ? 'bg-accent text-white'
                                                : 'border border-border-muted bg-background'
                                            }`}
                                          >
                                            {isSelected && <Check className="w-2.5 h-2.5" />}
                                          </div>
                                        )}
                                        {isIncognito && !isSelectMode && (
                                          <Ghost className="w-3.5 h-3.5 text-text-muted flex-shrink-0" />
                                        )}
                                        {Boolean(session.collabRoomId) && !isSelectMode && (
                                          <Tooltip label={t('chat.collabSharedBadge')}>
                                            <span className="flex-shrink-0">
                                              <Users
                                                className="w-3.5 h-3.5 text-text-muted"
                                                aria-hidden
                                              />
                                            </span>
                                          </Tooltip>
                                        )}
                                        {isActiveLoop && !isSelectMode && (
                                          <Tooltip
                                            label={
                                              loopStatus?.kind === 'goal'
                                                ? t('loop.modeGoal')
                                                : t('loop.modeLoop')
                                            }
                                          >
                                            <span className="flex-shrink-0 text-accent">
                                              {loopStatus?.kind === 'goal' ? (
                                                <Target className="w-3.5 h-3.5" />
                                              ) : (
                                                <RefreshCw
                                                  className="w-3.5 h-3.5 animate-spin"
                                                  style={{ animationDuration: '3s' }}
                                                />
                                              )}
                                            </span>
                                          </Tooltip>
                                        )}
                                        {!isSelectMode &&
                                          renderSessionActivityIndicators(session, isRenaming)}
                                        <div className="min-w-0 flex-1">
                                          {isRenaming ? (
                                            <input
                                              autoFocus
                                              value={renameDraft}
                                              onChange={(e) => setRenameDraft(e.target.value)}
                                              onClick={(e) => e.stopPropagation()}
                                              onBlur={() => handleCommitRename(session)}
                                              maxLength={MAX_RENAMED_SESSION_TITLE_LENGTH}
                                              onKeyDown={(e) => {
                                                const action = renameKeyAction(e.nativeEvent);
                                                if (!action) return;
                                                e.preventDefault();
                                                if (action === 'save') handleCommitRename(session);
                                                else handleCancelRename();
                                              }}
                                              className="w-full min-w-0 rounded-md border border-border-muted bg-background px-1.5 py-0.5 text-[13px] font-medium leading-5 text-text-primary outline-none focus:border-accent"
                                              aria-label={t('sidebar.rename')}
                                            />
                                          ) : (
                                            <div
                                              className="truncate text-[13px] font-medium leading-6 text-text-primary"
                                              onDoubleClick={(e) => {
                                                if (!isSelectMode) handleStartRename(e, session);
                                              }}
                                            >
                                              {session.title}
                                            </div>
                                          )}
                                        </div>
                                        {!isSelectMode &&
                                          !isRenaming &&
                                          renderSessionRowActions(session, isIncognito)}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : orderedSessions.length === 0 && !isSearching ? (
            <div className="relative ml-0 border-l border-border-muted pl-2">
              <div className="px-1 py-4">
                <p className="text-sm text-text-secondary">
                  {activeDivision?.kind === 'hub'
                    ? 'No chats in Hub yet'
                    : activeDivision?.kind === 'project'
                      ? 'No chats in this project yet'
                      : activeDivision?.kind === 'client'
                        ? 'No chats in this client yet'
                        : activeDivision?.kind === 'general'
                          ? 'No chats in General yet'
                          : t('sidebar.noTasks')}
                </p>
                <p className="mt-1 text-xs leading-5 text-text-muted">{t('sidebar.noTasksHint')}</p>
              </div>
            </div>
          ) : (
            <div className="relative ml-0 border-l border-border-muted pl-2">
              {isSearching ? (
                <div className="mb-1 px-1.5 text-[10px] font-medium tracking-[0.04em] text-text-muted">
                  {t('sidebar.searchResults')}
                </div>
              ) : null}
              <div className="space-y-0.5">
                {orderedSessions.map((session) => {
                  const isActive = activeSessionId === session.id;
                  const isSelected = selectedIds.has(session.id);
                  const isIncognito = session.incognito === true;
                  const isRenaming = renamingSessionId === session.id;
                  const loopStatus = chatLoopBySessionId[session.id];
                  const isActiveLoop = Boolean(loopStatus && !loopStatus.stopReason);
                  return (
                    <div
                      key={session.id}
                      onClick={() => {
                        if (isRenaming) return;
                        if (isSelectMode) {
                          toggleSelectSession(session.id);
                        } else {
                          handleSessionClick(session.id);
                        }
                      }}
                      onMouseEnter={() => setHoveredSession(session.id)}
                      onMouseLeave={() => setHoveredSession(null)}
                      onContextMenu={(e) => handleSessionContextMenu(e, session)}
                      className={`group/session relative cursor-pointer overflow-hidden rounded-lg px-2 py-1.5 transition-colors ${
                        isSelectMode && isSelected
                          ? 'bg-accent-muted/20'
                          : isActive && !isSelectMode
                            ? 'bg-surface-hover/80'
                            : 'hover:bg-surface-hover/60'
                      } ${isIncognito ? 'border border-dashed border-border-subtle/80' : ''}`}
                    >
                      {/* Little tab connector into the vertical workspace rail */}
                      <span
                        aria-hidden
                        className="pointer-events-none absolute -left-[calc(0.5rem+1px)] top-1/2 h-px w-2 -translate-y-1/2 bg-border-muted"
                      />
                      <div className="flex min-w-0 flex-nowrap items-center gap-1">
                        {isSelectMode && (
                          <div
                            className={`w-4 h-4 rounded flex items-center justify-center flex-shrink-0 transition-colors ${
                              isSelected
                                ? 'bg-accent text-white'
                                : 'border border-border-muted bg-background'
                            }`}
                          >
                            {isSelected && <Check className="w-2.5 h-2.5" />}
                          </div>
                        )}
                        {isIncognito && !isSelectMode && (
                          <Ghost className="w-3.5 h-3.5 text-text-muted flex-shrink-0" />
                        )}
                        {Boolean(session.collabRoomId) && !isSelectMode && (
                          <Tooltip label={t('chat.collabSharedBadge')}>
                            <span className="flex-shrink-0">
                              <Users className="w-3.5 h-3.5 text-text-muted" aria-hidden />
                            </span>
                          </Tooltip>
                        )}
                        {isActiveLoop && !isSelectMode && (
                          <Tooltip
                            label={
                              loopStatus?.kind === 'goal' ? t('loop.modeGoal') : t('loop.modeLoop')
                            }
                          >
                            <span className="flex-shrink-0 text-accent">
                              {loopStatus?.kind === 'goal' ? (
                                <Target className="w-3.5 h-3.5" />
                              ) : (
                                <RefreshCw
                                  className="w-3.5 h-3.5 animate-spin"
                                  style={{ animationDuration: '3s' }}
                                />
                              )}
                            </span>
                          </Tooltip>
                        )}
                        {!isSelectMode && renderSessionActivityIndicators(session, isRenaming)}
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 items-center gap-2">
                            {isRenaming ? (
                              <input
                                autoFocus
                                value={renameDraft}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                onClick={(e) => e.stopPropagation()}
                                onBlur={() => handleCommitRename(session)}
                                maxLength={MAX_RENAMED_SESSION_TITLE_LENGTH}
                                onKeyDown={(e) => {
                                  const action = renameKeyAction(e.nativeEvent);
                                  if (!action) return;
                                  e.preventDefault();
                                  if (action === 'save') handleCommitRename(session);
                                  else handleCancelRename();
                                }}
                                className="w-full min-w-0 rounded-md border border-border-muted bg-background px-1.5 py-0.5 text-[13px] font-medium leading-5 text-text-primary outline-none focus:border-accent"
                                aria-label={t('sidebar.rename')}
                              />
                            ) : (
                              <div
                                className="min-w-0 truncate text-[13px] font-medium leading-6 text-text-primary"
                                onDoubleClick={(e) => {
                                  if (!isSelectMode) handleStartRename(e, session);
                                }}
                              >
                                {session.title}
                              </div>
                            )}
                            {isSearching && !isRenaming && (
                              <span className="flex-shrink-0 rounded-md bg-background px-1.5 py-0.5 text-[10px] font-medium text-text-muted">
                                {divisionLabel(activeDivisionFromSession(session))}
                              </span>
                            )}
                          </div>
                          {isSearching &&
                            !isRenaming &&
                            snippetBySessionId.get(session.id)?.snippet &&
                            snippetBySessionId.get(session.id)?.snippet !== session.title && (
                              <div className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-text-muted">
                                {snippetBySessionId.get(session.id)?.snippet}
                              </div>
                            )}
                        </div>
                        {!isSelectMode &&
                          !isRenaming &&
                          renderSessionRowActions(session, isIncognito)}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {isSelectMode ? (
          <div className="px-2 py-2 border-t border-border-muted">
            {showDeleteConfirm ? (
              <div className="border border-error/30 bg-error/10 rounded-lg px-3 py-3">
                <p className="text-[13px] text-text-primary mb-3">
                  {t('sidebar.batchDeleteConfirm', { count: selectedIds.size })}
                </p>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setShowDeleteConfirm(false)}
                    className="flex-1 px-3 py-1.5 rounded-lg text-[13px] font-medium text-text-secondary hover:bg-surface-hover transition-colors"
                  >
                    {t('sidebar.cancel')}
                  </button>
                  <button
                    onClick={handleBatchDelete}
                    className="flex-1 px-3 py-1.5 rounded-lg text-[13px] font-medium bg-error text-white hover:bg-error/90 transition-colors"
                  >
                    {t('sidebar.confirmDelete')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <button
                    onClick={toggleSelectAll}
                    className="text-[12px] font-medium text-accent hover:text-accent/80 transition-colors"
                  >
                    {allVisibleSelected ? t('sidebar.deselectAll') : t('sidebar.selectAll')}
                  </button>
                  <span className="text-[12px] text-text-muted">
                    {t('sidebar.nSelected', { count: selectedIds.size })}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={exitSelectMode}
                    className="flex-1 px-3 py-2 rounded-xl text-[13px] font-medium text-text-secondary hover:bg-surface-hover transition-colors"
                  >
                    {t('sidebar.cancel')}
                  </button>
                  <button
                    onClick={() => setShowDeleteConfirm(true)}
                    disabled={selectedIds.size === 0}
                    className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-[13px] font-medium bg-error text-white hover:bg-error/90 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {t('common.delete')}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="border-t border-border-subtle px-2 py-2">
            <div className="flex items-center gap-1.5 rounded-md px-1.5 py-1">
              {user ? (
                <>
                  <SidebarUserAvatar
                    name={user.name}
                    image={user.image}
                    className="h-7 w-7 text-[10px]"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12.5px] font-medium leading-tight text-text-primary">
                      {user.name}
                    </div>
                    <div className="truncate text-[10.5px] leading-tight text-text-muted">
                      {user.email}
                    </div>
                  </div>
                </>
              ) : (
                <div className="min-w-0 flex-1" />
              )}
              <TooltipButton
                type="button"
                onClick={handleOpenSettings}
                className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary"
                tooltip={`${t('sidebar.settings')} (${MOD},)`}
                aria-label={t('sidebar.settings')}
              >
                <Settings className="h-3.5 w-3.5" />
              </TooltipButton>
              <TooltipButton
                type="button"
                onClick={toggleTheme}
                className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary"
                tooltip={t('sidebar.themeToggle')}
                aria-label={t('sidebar.themeToggle')}
              >
                {themeIcon}
              </TooltipButton>
              {user ? (
                <TooltipButton
                  type="button"
                  onClick={() => void logout()}
                  className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary"
                  tooltip={t('sidebar.signOut')}
                  aria-label={t('sidebar.signOut')}
                >
                  <LogOut className="h-3.5 w-3.5" />
                </TooltipButton>
              ) : null}
            </div>
            <SidebarUpdateButton />
          </div>
        )}
        {exportError && (
          <p role="alert" className="px-4 pb-2 text-xs text-error">
            {t(exportError)}
          </p>
        )}

        {pendingDeleteSession && (
          <div
            className="absolute inset-0 z-30 flex items-end bg-black/20"
            onClick={() => setPendingDeleteSession(null)}
          >
            <div
              role="dialog"
              aria-modal="true"
              className="w-full border-t border-border-muted bg-surface px-2 py-2"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="border border-error/30 bg-error/10 rounded-lg px-3 py-3">
                <p className="text-[13px] text-text-primary mb-3">
                  {t('sidebar.deleteConfirm', { title: pendingDeleteSession.title })}
                </p>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setPendingDeleteSession(null)}
                    className="flex-1 px-3 py-1.5 rounded-lg text-[13px] font-medium text-text-secondary hover:bg-surface-hover transition-colors"
                  >
                    {t('sidebar.cancel')}
                  </button>
                  <button
                    onClick={confirmPendingDelete}
                    className="flex-1 px-3 py-1.5 rounded-lg text-[13px] font-medium bg-error text-white hover:bg-error/90 transition-colors"
                  >
                    {t('sidebar.confirmDelete')}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </aside>
      {joinSharedModal}
      {moveChatDialog}
      <ContextMenu
        open={sessionContextMenu !== null}
        x={sessionContextMenu?.x ?? 0}
        y={sessionContextMenu?.y ?? 0}
        items={
          sessionContextMenu
            ? (() => {
                const session = sessions.find((s) => s.id === sessionContextMenu.sessionId);
                return session ? buildSessionContextMenuItems(session) : [];
              })()
            : []
        }
        onClose={() => setSessionContextMenu(null)}
      />
      {captureSessionTarget ? (
        <WorkflowSessionCaptureDialog
          open
          sessionId={captureSessionTarget.id}
          sessionTitle={captureSessionTarget.title}
          onClose={() => setCaptureSessionTarget(null)}
          onSaved={(workflowId) => {
            void window.electronAPI?.workflows?.focus(workflowId);
            nav.openAutomations('workflows');
          }}
        />
      ) : null}
    </>
  );
}
