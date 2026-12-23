import { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../store';
import { resolveArtifactPath } from '../utils/artifact-path';
import {
  extractFilePathFromToolInput,
  extractFilePathFromToolOutput,
} from '../utils/tool-output-path';
import {
  getArtifactLabel,
  getArtifactIconComponent,
  getArtifactSteps,
} from '../utils/artifact-steps';
import { isPreviewablePath, previewKindFromPath } from '../utils/html-preview';
import { useIPC } from '../hooks/useIPC';
import { isYorkLlmSelection, yorkLlmDisplayName } from '../hooks/useYorkLlmModels';
import { appleLlmDisplayName, isAppleLlmSelection } from '../hooks/useAppleLlmModels';
import {
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  FileText,
  FileSpreadsheet,
  FilePieChart,
  FileCode2,
  FileArchive,
  FileAudio2,
  FileVideo,
  Image as ImageIcon,
  FolderOpen,
  FolderSync,
  File,
  Check,
  Loader2,
  Plug,
  Unplug,
  RefreshCw,
  Wrench,
  MessageSquare,
  Cpu,
  Copy,
  Layers,
  Eye,
  Shield,
} from 'lucide-react';
import type {
  TraceStep,
  MCPServerInfo,
  ContentBlock,
  ToolUseContent,
  PermissionRule,
} from '../types';
import type { SharedDocWithAccess } from '../../shared/shared-docs/types';
import type { ConnectorStatus } from './settings/shared';
import { getMcpToolDisplayName } from './message/toolHelpers';
import { SharedDocsPanelControls } from './SharedDocsPanelControls';
import { IconTooltipButton, Tooltip } from './ui/Tooltip';
import { InspectorTabs, resolveInspectorTab } from './inspector/InspectorTabs';
import { SessionSourcesPane } from './inspector/SessionSourcesPane';
import { KnowledgeSourcesSection, useKnowledgeSources } from './inspector/KnowledgeSourcesSection';
import type { KnowledgeScopeRef } from '../../shared/knowledge-base';
import { collectSessionSources } from '../utils/session-sources';
import {
  DEFAULT_CONFLUENCE_MCP_SERVER_ID,
  DEFAULT_GOOGLE_CALENDAR_MCP_SERVER_ID,
  DEFAULT_JIRA_MCP_SERVER_ID,
  isAtlassianCatalogServerId,
  isAtlassianCombinedDisplayName,
  mergeAtlassianMcpServerStatuses,
  mergeDefaultMcpServerStatuses,
} from '../../shared/mcp-defaults';

const EMPTY_STEPS: TraceStep[] = [];
const EMPTY_SESSION_ALWAYS_ALLOW: string[] = [];

const CONTEXT_PERMISSION_TOOLS = ['write', 'edit', 'bash'] as const;
type PermissionAction = PermissionRule['action'];

function normalizeMcpServers(servers: MCPServerInfo[] | null | undefined): MCPServerInfo[] {
  return mergeAtlassianMcpServerStatuses(mergeDefaultMcpServerStatuses(servers || []));
}

const ATLASSIAN_PAIR_SERVER_IDS = [
  DEFAULT_JIRA_MCP_SERVER_ID,
  DEFAULT_CONFLUENCE_MCP_SERVER_ID,
] as const;

function pickZoomConnectorStatus(
  statuses: ConnectorStatus[] | null | undefined
): ConnectorStatus | null {
  const zoom = (statuses || []).find((s) => s.connectorId === 'zoom');
  return zoom || { connectorId: 'zoom', connected: false };
}

export function ContextPanel() {
  const { t } = useTranslation();
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const sessions = useAppStore((s) => s.sessions);
  const sessionStates = useAppStore((s) => s.sessionStates);
  const appConfig = useAppStore((s) => s.appConfig);
  const contextPanelCollapsed = useAppStore((s) => s.contextPanelCollapsed);
  const toggleContextPanel = useAppStore((s) => s.toggleContextPanel);
  const openHtmlPreview = useAppStore((s) => s.openHtmlPreview);
  const workingDir = useAppStore((s) => s.workingDir);
  const setGlobalNotice = useAppStore((s) => s.setGlobalNotice);
  const permissionRules = useAppStore((s) => s.settings.permissionRules);
  const setSessionAlwaysAllow = useAppStore((s) => s.setSessionAlwaysAllow);
  const askedPermissionTools = useAppStore((s) => {
    if (!activeSessionId) return EMPTY_SESSION_ALWAYS_ALLOW;
    return s.askedPermissionToolsBySession[activeSessionId] ?? EMPTY_SESSION_ALWAYS_ALLOW;
  });
  const sessionAlwaysAllow = useAppStore((s) => {
    if (!activeSessionId) return EMPTY_SESSION_ALWAYS_ALLOW;
    return s.sessionAlwaysAllowBySession[activeSessionId] ?? EMPTY_SESSION_ALWAYS_ALLOW;
  });
  const { getMCPServers, changeWorkingDir, listSharedDocs, openSharedDoc } = useIPC();
  const [artifactsOpen, setArtifactsOpen] = useState(true);
  const [permissionsOpen, setPermissionsOpen] = useState(true);
  const [resettingAlwaysAllow, setResettingAlwaysAllow] = useState(false);
  const [permissionBusyTool, setPermissionBusyTool] = useState<string | null>(null);
  const [expandedConnector, setExpandedConnector] = useState<string | null>(null);
  const [mcpServers, setMcpServers] = useState<MCPServerInfo[]>(() => normalizeMcpServers([]));
  const [zoomStatus, setZoomStatus] = useState<ConnectorStatus | null>(() =>
    pickZoomConnectorStatus([])
  );
  const [copiedPath, setCopiedPath] = useState(false);
  const [isChangingDir, setIsChangingDir] = useState(false);
  const [sharedDocItems, setSharedDocItems] = useState<SharedDocWithAccess[]>([]);

  const handleCopyPath = async (path: string) => {
    try {
      // Escape spaces for shell usage so the path can be pasted into terminal
      let shellPath = path;
      if (path.includes(' ')) {
        const isWindows = window.electronAPI?.platform === 'win32';
        shellPath = isWindows ? `"${path}"` : path.replace(/ /g, '\\ ');
      }
      await navigator.clipboard.writeText(shellPath);
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 2000);
    } catch (err) {
      console.error('Failed to copy path:', err);
    }
  };

  const ss = activeSessionId ? sessionStates[activeSessionId] : undefined;
  const steps = ss?.traceSteps ?? EMPTY_STEPS;
  const activeSession = activeSessionId ? sessions.find((s) => s.id === activeSessionId) : null;
  const currentWorkingDir = activeSession?.cwd || workingDir;
  const { displayArtifactSteps } = getArtifactSteps(steps);

  useEffect(() => {
    if (!activeSessionId || !currentWorkingDir || !window.electronAPI?.sharedDocs) {
      setSharedDocItems([]);
      return;
    }
    let cancelled = false;
    const refresh = () => {
      void listSharedDocs(activeSessionId, currentWorkingDir).then((result) => {
        if (cancelled) return;
        setSharedDocItems(result.success && result.docs ? result.docs : []);
      });
    };
    refresh();
    const unsubscribe = window.electronAPI.sharedDocs.onSync?.((payload) => {
      if (payload.sessionId === activeSessionId && payload.synced) refresh();
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [activeSessionId, currentWorkingDir, listSharedDocs]);
  const canShowItemInFolder =
    typeof window !== 'undefined' && !!window.electronAPI?.showItemInFolder;

  // Session info computations
  const messages = useMemo(
    () => (activeSessionId ? sessionStates[activeSessionId]?.messages || [] : []),
    [activeSessionId, sessionStates]
  );
  const messageCount = messages.length;
  const toolCallCount = steps.filter((s) => s.type === 'tool_call').length;
  const rawModelName = activeSession?.model || appConfig?.model || '';
  const modelName = rawModelName
    ? isYorkLlmSelection(appConfig?.provider, appConfig?.baseUrl, rawModelName)
      ? yorkLlmDisplayName(rawModelName)
      : isAppleLlmSelection(appConfig?.provider, appConfig?.baseUrl, rawModelName)
        ? appleLlmDisplayName(rawModelName)
        : rawModelName
    : '—';

  const mcpToolDisplayNames = useMemo(() => {
    const displayNames = new Map<string, string>();

    for (const msg of messages) {
      if (!Array.isArray(msg.content)) {
        continue;
      }

      for (const block of msg.content as ContentBlock[]) {
        if (block.type !== 'tool_use') {
          continue;
        }

        const toolUse = block as ToolUseContent;
        if (!toolUse.name.startsWith('mcp__')) {
          continue;
        }

        displayNames.set(toolUse.name, getMcpToolDisplayName(toolUse.name, toolUse.displayName));
      }
    }

    for (const step of steps) {
      if (step.type !== 'tool_call' || !step.toolName?.startsWith('mcp__')) {
        continue;
      }

      if (!displayNames.has(step.toolName)) {
        displayNames.set(step.toolName, getMcpToolDisplayName(step.toolName, step.title));
      }
    }

    return displayNames;
  }, [messages, steps]);

  const displayArtifacts = useMemo(() => {
    const seenPaths = new Set<string>();
    const items: Array<{ label: string; path: string; doc?: SharedDocWithAccess }> = [];

    for (const step of displayArtifactSteps) {
      const fallbackPath =
        extractFilePathFromToolOutput(step.toolOutput) ||
        extractFilePathFromToolInput(step.toolInput);
      if (!fallbackPath) {
        continue;
      }

      const resolvedPath = resolveArtifactPath(fallbackPath, currentWorkingDir);
      const key = resolvedPath.trim();
      if (!key || seenPaths.has(key)) {
        continue;
      }

      seenPaths.add(key);
      items.push({
        label: getArtifactLabel(fallbackPath),
        path: resolvedPath,
      });
    }

    for (const doc of sharedDocItems) {
      if (!doc.localPath) continue;
      const resolvedPath = resolveArtifactPath(doc.localPath, currentWorkingDir);
      const key = resolvedPath.trim();
      if (!key) continue;
      const existing = items.find((item) => item.path === key);
      if (existing) {
        existing.doc = doc;
        if (!existing.label) existing.label = doc.title;
        continue;
      }
      seenPaths.add(key);
      items.push({
        label: doc.title || getArtifactLabel(doc.localPath),
        path: resolvedPath,
        doc,
      });
    }

    return items;
  }, [currentWorkingDir, displayArtifactSteps, sharedDocItems]);

  useEffect(() => {
    if (contextPanelCollapsed || !activeSessionId) {
      return;
    }
    if (typeof window === 'undefined' || !window.electronAPI?.permissions?.listSessionAlwaysAllow) {
      return;
    }
    let cancelled = false;
    void window.electronAPI.permissions.listSessionAlwaysAllow(activeSessionId).then((tools) => {
      if (cancelled) return;
      const next = tools || [];
      const prev =
        useAppStore.getState().sessionAlwaysAllowBySession[activeSessionId] ??
        EMPTY_SESSION_ALWAYS_ALLOW;
      if (prev.length === next.length && prev.every((tool, i) => tool === next[i])) {
        return;
      }
      setSessionAlwaysAllow(activeSessionId, next);
    });
    return () => {
      cancelled = true;
    };
  }, [activeSessionId, contextPanelCollapsed, setSessionAlwaysAllow]);

  const getToolPermissionAction = (tool: string): PermissionAction => {
    const match = permissionRules.find((r) => r.tool.toLowerCase() === tool.toLowerCase());
    return match?.action ?? 'ask';
  };

  const visiblePermissionTools = useMemo(() => {
    const names = new Set<string>();
    for (const tool of askedPermissionTools) {
      const lowered = tool.toLowerCase();
      if ((CONTEXT_PERMISSION_TOOLS as readonly string[]).includes(lowered)) {
        names.add(lowered);
      }
    }
    for (const tool of sessionAlwaysAllow) {
      const lowered = tool.toLowerCase();
      if ((CONTEXT_PERMISSION_TOOLS as readonly string[]).includes(lowered)) {
        names.add(lowered);
      }
    }
    for (const step of steps) {
      if (step.type !== 'tool_call' || !step.toolName) continue;
      const lowered = step.toolName.toLowerCase();
      if ((CONTEXT_PERMISSION_TOOLS as readonly string[]).includes(lowered)) {
        names.add(lowered);
      }
    }
    return CONTEXT_PERMISSION_TOOLS.filter((tool) => names.has(tool));
  }, [askedPermissionTools, sessionAlwaysAllow, steps]);

  const setToolPermissionAction = async (tool: string, action: PermissionAction) => {
    if (permissionBusyTool) return;
    if (typeof window === 'undefined' || !window.electronAPI?.permissions?.setToolRule) {
      return;
    }
    setPermissionBusyTool(tool);
    try {
      const result = await window.electronAPI.permissions.setToolRule({
        tool,
        action,
        sessionId: activeSessionId || undefined,
      });
      if (!result.success) {
        setGlobalNotice({
          id: `tool-permission-failed-${Date.now()}`,
          type: 'error',
          message: result.error || t('mcp.actionFailed'),
        });
      }
    } catch (error) {
      setGlobalNotice({
        id: `tool-permission-failed-${Date.now()}`,
        type: 'error',
        message: error instanceof Error ? error.message : t('mcp.actionFailed'),
      });
    } finally {
      setPermissionBusyTool(null);
    }
  };

  const resetSessionAlwaysAllow = async () => {
    if (!activeSessionId || resettingAlwaysAllow) return;
    if (
      typeof window === 'undefined' ||
      !window.electronAPI?.permissions?.clearSessionAlwaysAllow
    ) {
      return;
    }
    setResettingAlwaysAllow(true);
    try {
      const result = await window.electronAPI.permissions.clearSessionAlwaysAllow(activeSessionId);
      if (result.success) {
        setSessionAlwaysAllow(activeSessionId, []);
        setGlobalNotice({
          id: `session-always-allow-reset-${Date.now()}`,
          type: 'success',
          message: t('context.sessionAlwaysAllowResetDone'),
          messageKey: 'context.sessionAlwaysAllowResetDone',
        });
      } else {
        setGlobalNotice({
          id: `session-always-allow-reset-failed-${Date.now()}`,
          type: 'error',
          message: result.error || t('mcp.actionFailed'),
        });
      }
    } catch (error) {
      setGlobalNotice({
        id: `session-always-allow-reset-failed-${Date.now()}`,
        type: 'error',
        message: error instanceof Error ? error.message : t('mcp.actionFailed'),
      });
    } finally {
      setResettingAlwaysAllow(false);
    }
  };

  useEffect(() => {
    if (contextPanelCollapsed) {
      return;
    }
    const loadConnectors = async () => {
      try {
        const servers = await getMCPServers();
        setMcpServers(normalizeMcpServers(servers));
      } catch (error) {
        console.error('Failed to load MCP servers:', error);
      }
      try {
        const statuses = await window.electronAPI?.connectors?.getStatus();
        setZoomStatus(pickZoomConnectorStatus(statuses));
      } catch (error) {
        console.error('Failed to load Zoom connector status:', error);
      }
    };
    void loadConnectors();
    const interval = setInterval(() => void loadConnectors(), 30000);
    return () => clearInterval(interval);
  }, [contextPanelCollapsed, getMCPServers]);

  const refreshZoomStatus = async () => {
    try {
      const statuses = await window.electronAPI?.connectors?.getStatus();
      setZoomStatus(pickZoomConnectorStatus(statuses));
    } catch (error) {
      console.error('Failed to refresh Zoom connector status:', error);
    }
  };

  const hasPreview = useAppStore((s) => Boolean(s.activeHtmlPreview));
  const tab = resolveInspectorTab(
    useAppStore((s) => s.inspectorTab),
    hasPreview
  );
  const sessionSources = useMemo(() => collectSessionSources(messages), [messages]);
  const knowledgeFolderId =
    activeSession?.division === 'folder' ? activeSession.folderId || null : null;
  const knowledgeScopes = useMemo<KnowledgeScopeRef[]>(() => {
    if (!activeSessionId || activeSession?.incognito) return [];
    const scopes: KnowledgeScopeRef[] = [{ scope: 'chat', scopeId: activeSessionId }];
    if (knowledgeFolderId) scopes.push({ scope: 'folder', scopeId: knowledgeFolderId });
    return scopes;
  }, [activeSessionId, activeSession?.incognito, knowledgeFolderId]);
  const { sources: knowledgeSources } = useKnowledgeSources(knowledgeScopes);
  const sourceCount =
    sessionSources.reduce((sum, turn) => sum + turn.sources.length, 0) + knowledgeSources.length;

  if (contextPanelCollapsed) {
    return (
      <div className="flex w-10 shrink-0 items-start justify-center border-l border-border-muted bg-background pt-3">
        <IconTooltipButton
          type="button"
          onClick={toggleContextPanel}
          className="w-7 h-7 rounded-md flex items-center justify-center hover:bg-surface-hover text-text-muted hover:text-text-primary transition-colors"
          tooltip={t('context.expandPanel')}
        >
          <ChevronLeft className="w-4 h-4" />
        </IconTooltipButton>
      </div>
    );
  }

  return (
    <div className="flex w-72 shrink-0 flex-col overflow-hidden border-l border-border-muted bg-background text-sm">
      <InspectorTabs
        sourceCount={sourceCount}
        fileCount={displayArtifacts.length}
        leading={
          <IconTooltipButton
            type="button"
            onClick={toggleContextPanel}
            className="w-6 h-6 shrink-0 rounded-md flex items-center justify-center hover:bg-surface-hover text-text-muted hover:text-text-primary transition-colors"
            tooltip={t('context.collapsePanel')}
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </IconTooltipButton>
        }
      />

      {tab === 'context' && (
        <>
          {/* Session Stats */}
          {activeSession && (
            <div className="px-4 py-3 border-b border-border-muted space-y-1.5">
              <div className="flex items-center gap-1.5 text-text-primary font-medium">
                <Cpu className="w-3.5 h-3.5 text-text-muted shrink-0" />
                <span className="truncate">{modelName}</span>
              </div>
              <div className="flex items-center gap-3 text-xs text-text-muted pl-5">
                <span className="flex items-center gap-1">
                  <MessageSquare className="w-3 h-3" />
                  {messageCount}
                </span>
                <span className="flex items-center gap-1">
                  <Wrench className="w-3 h-3" />
                  {toolCallCount}
                </span>
              </div>
            </div>
          )}

          {/* Tool permissions */}
          <div className="border-b border-border-muted">
            <button
              type="button"
              onClick={() => setPermissionsOpen(!permissionsOpen)}
              className="w-full px-4 py-2.5 flex items-center justify-between hover:bg-surface-hover transition-colors"
            >
              <span className="text-xs font-medium text-text-muted uppercase tracking-wider">
                {t('context.toolPermissions')}
              </span>
              {permissionsOpen ? (
                <ChevronUp className="w-3.5 h-3.5 text-text-muted" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-text-muted" />
              )}
            </button>

            {permissionsOpen && (
              <div className="px-4 pb-3 space-y-3">
                <p className="text-[11px] text-text-muted leading-snug">
                  {t('context.toolPermissionsHint')}
                </p>
                {visiblePermissionTools.length === 0 ? (
                  <p className="text-[11px] text-text-muted">{t('context.toolPermissionsEmpty')}</p>
                ) : (
                  <div className="space-y-2">
                    {visiblePermissionTools.map((tool) => {
                      const action = getToolPermissionAction(tool);
                      const busy = permissionBusyTool === tool;
                      return (
                        <div key={tool} className="space-y-1">
                          <div className="flex items-center gap-1.5 text-xs text-text-primary">
                            <Shield className="w-3 h-3 text-text-muted shrink-0" />
                            <span className="font-mono">{tool}</span>
                          </div>
                          <div className="flex rounded-md border border-border overflow-hidden">
                            {(['ask', 'allow', 'deny'] as const).map((opt) => {
                              const selected = action === opt;
                              const label =
                                opt === 'ask'
                                  ? t('context.permissionAsk')
                                  : opt === 'allow'
                                    ? t('context.permissionAllow')
                                    : t('context.permissionDeny');
                              return (
                                <button
                                  key={opt}
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void setToolPermissionAction(tool, opt)}
                                  className={`flex-1 px-1.5 py-1 text-[11px] transition-colors disabled:opacity-50 ${
                                    selected
                                      ? opt === 'deny'
                                        ? 'bg-error/15 text-error font-medium'
                                        : opt === 'allow'
                                          ? 'bg-success/15 text-success font-medium'
                                          : 'bg-accent/15 text-accent font-medium'
                                      : 'text-text-muted hover:bg-surface-hover'
                                  }`}
                                >
                                  {label}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="pt-1 border-t border-border-muted space-y-1.5">
                  <p className="text-[11px] font-medium text-text-muted">
                    {t('context.sessionAlwaysAllow')}
                  </p>
                  {sessionAlwaysAllow.length === 0 ? (
                    <p className="text-[11px] text-text-muted">
                      {t('context.sessionAlwaysAllowEmpty')}
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1">
                      {sessionAlwaysAllow.map((tool) => (
                        <span
                          key={tool}
                          className="px-1.5 py-0.5 rounded bg-surface-muted text-[11px] font-mono text-text-primary"
                        >
                          {tool}
                        </span>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={
                      !activeSessionId || sessionAlwaysAllow.length === 0 || resettingAlwaysAllow
                    }
                    onClick={() => void resetSessionAlwaysAllow()}
                    className="text-[11px] text-text-muted hover:text-text-primary disabled:opacity-40 transition-colors"
                  >
                    {resettingAlwaysAllow ? (
                      <span className="inline-flex items-center gap-1">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        {t('context.sessionAlwaysAllowReset')}
                      </span>
                    ) : (
                      t('context.sessionAlwaysAllowReset')
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Connectors (MCP + Zoom OAuth for meeting capture) */}
          <div className="flex-1 overflow-y-auto">
            <div className="px-4 py-2.5">
              <p className="text-xs font-medium text-text-muted uppercase tracking-wider mb-2">
                {t('context.mcpConnectors')}
              </p>
              {mcpServers.length === 0 && !zoomStatus ? (
                <div className="flex items-center gap-2 text-xs text-text-muted py-1">
                  <Plug className="w-3.5 h-3.5 shrink-0" />
                  <span>{t('mcp.noConnectors')}</span>
                </div>
              ) : (
                <div className="space-y-0.5">
                  {mcpServers.map((server) => (
                    <div key={server.id} className="space-y-0.5">
                      <ConnectorItem
                        server={server}
                        steps={steps}
                        mcpToolDisplayNames={mcpToolDisplayNames}
                        expanded={expandedConnector === server.id}
                        onToggle={() =>
                          setExpandedConnector(expandedConnector === server.id ? null : server.id)
                        }
                        onStatusChange={async () => {
                          const servers = await getMCPServers();
                          setMcpServers(normalizeMcpServers(servers));
                        }}
                      />
                      {server.id === DEFAULT_GOOGLE_CALENDAR_MCP_SERVER_ID && zoomStatus && (
                        <ZoomConnectorItem status={zoomStatus} onStatusChange={refreshZoomStatus} />
                      )}
                    </div>
                  ))}
                  {zoomStatus &&
                    !mcpServers.some((s) => s.id === DEFAULT_GOOGLE_CALENDAR_MCP_SERVER_ID) && (
                      <ZoomConnectorItem status={zoomStatus} onStatusChange={refreshZoomStatus} />
                    )}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {tab === 'files' && (
        <div className="flex-1 min-h-0 overflow-y-auto">
          {/* Artifacts Section */}
          <div className="border-b border-border-muted">
            <button
              onClick={() => setArtifactsOpen(!artifactsOpen)}
              className="w-full px-4 py-2.5 flex items-center justify-between hover:bg-surface-hover transition-colors"
            >
              <span className="text-xs font-medium text-text-muted uppercase tracking-wider">
                {t('context.artifacts')}
              </span>
              {artifactsOpen ? (
                <ChevronUp className="w-3.5 h-3.5 text-text-muted" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-text-muted" />
              )}
            </button>

            {artifactsOpen && (
              <div className="pb-2">
                <SharedDocsPanelControls />
                {displayArtifacts.length === 0 ? (
                  <div className="flex items-center gap-2 px-4 py-2 text-xs text-text-muted">
                    <Layers className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('context.noArtifactsYet')}</span>
                  </div>
                ) : (
                  <div>
                    {displayArtifacts.map((artifact, index) => {
                      const label = artifact.label || t('context.fileCreated');
                      const artifactPath = artifact.path;
                      const canPreview = Boolean(artifactPath && isPreviewablePath(artifactPath));
                      const canReveal = Boolean(artifactPath && canShowItemInFolder);
                      const canClick = canPreview || canReveal;
                      const iconComponent = getArtifactIconComponent(label);
                      const IconComponent =
                        iconComponent === 'presentation'
                          ? FilePieChart
                          : iconComponent === 'table'
                            ? FileSpreadsheet
                            : iconComponent === 'document'
                              ? FileText
                              : iconComponent === 'code'
                                ? FileCode2
                                : iconComponent === 'image'
                                  ? ImageIcon
                                  : iconComponent === 'audio'
                                    ? FileAudio2
                                    : iconComponent === 'video'
                                      ? FileVideo
                                      : iconComponent === 'archive'
                                        ? FileArchive
                                        : iconComponent === 'text'
                                          ? File
                                          : File;

                      const artifactTip = canPreview
                        ? t('context.previewHtml')
                        : artifactPath || label;
                      return (
                        <Tooltip
                          key={artifact.path || artifact.label || `artifact-${index}`}
                          label={artifactTip}
                          disabled={!artifactTip}
                        >
                          <div
                            className={`flex items-center gap-2 px-4 py-1.5 transition-colors ${canClick ? 'cursor-pointer hover:bg-surface-hover' : ''}`}
                            onClick={async () => {
                              if (!canClick) return;
                              if (artifact.doc && activeSessionId && currentWorkingDir) {
                                const opened = await openSharedDoc({
                                  sessionId: activeSessionId,
                                  cwd: currentWorkingDir,
                                  docId: artifact.doc.id,
                                  doc: artifact.doc,
                                });
                                if (!opened.success && artifactPath && canPreview) {
                                  openHtmlPreview(
                                    artifactPath,
                                    label,
                                    previewKindFromPath(artifactPath) ?? undefined,
                                    {
                                      docId: artifact.doc.id,
                                      permission: artifact.doc.permission,
                                      s3UpdatedAt: artifact.doc.s3UpdatedAt,
                                    }
                                  );
                                }
                                return;
                              }
                              if (canPreview && artifactPath) {
                                openHtmlPreview(
                                  artifactPath,
                                  label,
                                  previewKindFromPath(artifactPath) ?? undefined
                                );
                                return;
                              }
                              const revealed = await window.electronAPI.showItemInFolder(
                                artifactPath,
                                currentWorkingDir ?? undefined
                              );
                              if (!revealed) {
                                setGlobalNotice({
                                  id: `artifact-reveal-failed-${Date.now()}`,
                                  type: 'warning',
                                  message: t('context.revealFailed'),
                                });
                              }
                            }}
                          >
                            <IconComponent className="w-3.5 h-3.5 text-text-muted shrink-0" />
                            <span className="text-xs text-text-primary truncate flex-1">
                              {label}
                            </span>
                            {canPreview && (
                              <Eye
                                className="w-3 h-3 text-text-muted shrink-0"
                                aria-hidden="true"
                              />
                            )}
                          </div>
                        </Tooltip>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Working Directory */}
          <div className="border-b border-border-muted">
            <div className="px-4 py-2.5">
              <p className="text-xs font-medium text-text-muted uppercase tracking-wider mb-2">
                {t('context.workingDirectory')}
              </p>
              <div className="flex items-center gap-1.5 min-w-0">
                <FolderOpen className="w-3.5 h-3.5 text-text-muted shrink-0" />
                <Tooltip label={t('context.openInFileManager')} disabled={!currentWorkingDir}>
                  <span
                    className={`text-xs truncate flex-1 ${currentWorkingDir ? 'text-text-primary cursor-pointer hover:text-accent-primary transition-colors' : 'text-text-muted'}`}
                    onClick={() =>
                      currentWorkingDir && window.electronAPI?.showItemInFolder(currentWorkingDir)
                    }
                  >
                    {currentWorkingDir
                      ? formatPath(currentWorkingDir)
                      : t('context.noFolderSelected')}
                  </span>
                </Tooltip>
                {currentWorkingDir && (
                  <IconTooltipButton
                    type="button"
                    onClick={() => handleCopyPath(currentWorkingDir)}
                    className="text-text-muted hover:text-text-primary transition-colors shrink-0 ml-1 p-0.5"
                    tooltip={t('context.copyPath')}
                  >
                    {copiedPath ? (
                      <Check className="w-3 h-3 text-success" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                  </IconTooltipButton>
                )}
                <IconTooltipButton
                  type="button"
                  onClick={async () => {
                    setIsChangingDir(true);
                    try {
                      const result = await changeWorkingDir(
                        activeSessionId || undefined,
                        currentWorkingDir || undefined
                      );
                      if (!result.success && result.error && result.error !== 'User cancelled') {
                        setGlobalNotice({
                          id: `change-dir-failed-${Date.now()}`,
                          type: 'warning',
                          message: `${t('context.changeDirFailed')}: ${result.error}`,
                        });
                      }
                    } catch (error) {
                      setGlobalNotice({
                        id: `change-dir-failed-${Date.now()}`,
                        type: 'error',
                        message:
                          error instanceof Error && error.message
                            ? `${t('context.changeDirFailed')}: ${error.message}`
                            : t('context.changeDirFailed'),
                      });
                    } finally {
                      setIsChangingDir(false);
                    }
                  }}
                  disabled={isChangingDir}
                  className="text-text-muted hover:text-text-primary disabled:opacity-50 transition-colors shrink-0 p-0.5"
                  tooltip={t('context.changeDir')}
                >
                  {isChangingDir ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <FolderSync className="w-3 h-3" />
                  )}
                </IconTooltipButton>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'sources' && (
        <SessionSourcesPane
          turns={sessionSources}
          knowledge={
            activeSessionId ? (
              <KnowledgeSourcesSection
                scopes={knowledgeScopes}
                sources={knowledgeSources}
                folderName={activeSession?.folderName}
                incognito={activeSession?.incognito}
              />
            ) : undefined
          }
        />
      )}
    </div>
  );
}

function ConnectorItem({
  server,
  steps,
  mcpToolDisplayNames,
  expanded,
  onToggle,
  onStatusChange,
}: {
  server: MCPServerInfo;
  steps: TraceStep[];
  mcpToolDisplayNames: Map<string, string>;
  expanded: boolean;
  onToggle: () => void;
  onStatusChange: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const setGlobalNotice = useAppStore((s) => s.setGlobalNotice);
  const [actionInFlight, setActionInFlight] = useState<
    'connect' | 'disconnect' | 'reconnect' | null
  >(null);

  const status = server.status ?? (server.connected ? 'connected' : 'disabled');
  const isConnected = status === 'connected' && server.connected;
  const isConnecting = status === 'connecting';
  const showConnect = (status === 'disabled' || status === 'failed') && !isConnecting;
  const showDisconnect = isConnected;
  const showReconnect = (isConnected || status === 'failed') && !isConnecting;

  // Get MCP tools used from this server
  // Tool names are in format: mcp__ServerName__toolname (with double underscores)
  // Server name preserves original case and spaces are replaced with underscores
  const serverNamePatterns = isAtlassianCombinedDisplayName(server.name)
    ? ['Jira', 'Confluence']
    : [server.name.replace(/\s+/g, '_')];

  const mcpToolsUsed = steps
    .filter((s) => s.toolName?.startsWith('mcp__'))
    .map((s) => s.toolName!)
    .filter((name, index, self) => self.indexOf(name) === index)
    .filter((name) => {
      // Check if this tool belongs to this server
      // Format: mcp__ServerName__toolname
      const match = name.match(/^mcp__(.+?)__(.+)$/);
      if (match) {
        const toolServerName = match[1];
        return serverNamePatterns.includes(toolServerName);
      }
      return false;
    });

  const usageCount = steps.filter(
    (s) => s.toolName?.startsWith('mcp__') && mcpToolsUsed.includes(s.toolName)
  ).length;

  const statusLabel = isConnecting
    ? t('mcp.connecting')
    : status === 'failed'
      ? t('mcp.failed')
      : isConnected
        ? t('mcp.connected')
        : t('mcp.disabled');

  const statusSubtitle = isConnected
    ? `${statusLabel} • ${t('mcp.toolCount', { count: server.toolCount })}${
        usageCount > 0 ? ` • ${t('mcp.callCount', { count: usageCount })}` : ''
      }`
    : statusLabel;

  const runAction = async (action: 'connect' | 'disconnect' | 'reconnect') => {
    if (actionInFlight) return;
    setActionInFlight(action);
    try {
      const isAtlassian = isAtlassianCombinedDisplayName(server.name);
      const targetIds = isAtlassian
        ? [...ATLASSIAN_PAIR_SERVER_IDS]
        : isAtlassianCatalogServerId(server.id)
          ? [...ATLASSIAN_PAIR_SERVER_IDS]
          : [server.id];

      let lastError: string | undefined;
      if (action === 'reconnect') {
        const result = await window.electronAPI.mcp.reconnectServer(targetIds[0]);
        if (!result.success) {
          lastError = result.error || t('mcp.actionFailed');
        }
      } else {
        for (const id of targetIds) {
          const result =
            action === 'connect'
              ? await window.electronAPI.mcp.connectServer(id)
              : await window.electronAPI.mcp.disconnectServer(id);
          if (!result.success) {
            lastError = result.error || t('mcp.actionFailed');
            break;
          }
        }
      }

      if (lastError) {
        setGlobalNotice({
          id: `mcp-action-failed-${Date.now()}`,
          type: 'error',
          message: lastError,
        });
      }
      await onStatusChange();
    } catch (err) {
      setGlobalNotice({
        id: `mcp-action-failed-${Date.now()}`,
        type: 'error',
        message: err instanceof Error ? err.message : t('mcp.actionFailed'),
      });
      await onStatusChange();
    } finally {
      setActionInFlight(null);
    }
  };

  const statusDotClass = isConnecting
    ? 'bg-warning'
    : status === 'failed'
      ? 'bg-error'
      : isConnected
        ? 'bg-success'
        : 'bg-text-muted';

  return (
    <div className="rounded-lg border border-border overflow-hidden">
      <div
        className={`w-full px-3 py-2 flex items-center gap-2 transition-colors ${
          isConnected ? 'bg-mcp/10' : 'bg-surface-muted'
        }`}
      >
        <button
          type="button"
          onClick={onToggle}
          disabled={!isConnected}
          className={`flex-1 min-w-0 flex items-center gap-2 text-left rounded-md transition-colors disabled:cursor-default ${
            isConnected ? 'hover:bg-mcp/10' : ''
          }`}
        >
          <div
            className={`w-6 h-6 rounded flex items-center justify-center shrink-0 ${
              isConnected ? 'bg-mcp/20' : 'bg-surface-muted'
            }`}
          >
            <Plug className={`w-3.5 h-3.5 ${isConnected ? 'text-mcp' : 'text-text-muted'}`} />
          </div>
          <div className="flex-1 text-left min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm font-medium text-text-primary truncate">{server.name}</span>
            </div>
            <p className="text-xs text-text-muted truncate">{statusSubtitle}</p>
          </div>
          {isConnected &&
            (expanded ? (
              <ChevronDown className="w-4 h-4 text-text-muted shrink-0" />
            ) : (
              <ChevronRight className="w-4 h-4 text-text-muted shrink-0" />
            ))}
        </button>
        <div className="flex items-center gap-1.5 shrink-0">
          <Tooltip label={statusLabel}>
            <span className={`w-2 h-2 rounded-full ${statusDotClass}`} aria-label={statusLabel} />
          </Tooltip>
          {(showConnect || showDisconnect || showReconnect || actionInFlight) && (
            <div className="flex items-center gap-0.5">
              {showConnect && (
                <IconTooltipButton
                  type="button"
                  disabled={actionInFlight !== null}
                  tooltip={t('mcp.connect')}
                  onClick={() => void runAction('connect')}
                  className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-hover disabled:opacity-50"
                >
                  {actionInFlight === 'connect' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Plug className="w-3.5 h-3.5" />
                  )}
                </IconTooltipButton>
              )}
              {showDisconnect && (
                <IconTooltipButton
                  type="button"
                  disabled={actionInFlight !== null}
                  tooltip={t('mcp.disconnect')}
                  onClick={() => void runAction('disconnect')}
                  className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-hover disabled:opacity-50"
                >
                  {actionInFlight === 'disconnect' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Unplug className="w-3.5 h-3.5" />
                  )}
                </IconTooltipButton>
              )}
              {showReconnect && (
                <IconTooltipButton
                  type="button"
                  disabled={actionInFlight !== null}
                  tooltip={
                    isAtlassianCombinedDisplayName(server.name)
                      ? t('mcp.reauthorize', { defaultValue: 'Re-authorize' })
                      : t('mcp.reconnect')
                  }
                  onClick={() => void runAction('reconnect')}
                  className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-hover disabled:opacity-50"
                >
                  {actionInFlight === 'reconnect' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                </IconTooltipButton>
              )}
            </div>
          )}
        </div>
      </div>

      {expanded && isConnected && (
        <div className="px-3 pb-2 space-y-1 bg-surface">
          {mcpToolsUsed.length > 0 ? (
            <>
              <p className="text-xs text-text-muted px-2 py-1">{t('context.toolsUsedLabel')}</p>
              {mcpToolsUsed.map((toolName, index) => {
                const count = steps.filter((s) => s.toolName === toolName).length;
                const readableName =
                  mcpToolDisplayNames.get(toolName) || getMcpToolDisplayName(toolName);

                return (
                  <div
                    key={index}
                    className="flex items-center gap-2 px-2 py-1.5 rounded bg-mcp/5 hover:bg-mcp/10 transition-colors"
                  >
                    <Wrench className="w-3.5 h-3.5 text-mcp" />
                    <span className="text-xs text-text-primary flex-1">{readableName}</span>
                    <span className="text-xs text-text-muted">{count}x</span>
                  </div>
                );
              })}
            </>
          ) : (
            <p className="text-xs text-text-muted px-2 py-1">{t('context.noToolsUsedYet')}</p>
          )}
        </div>
      )}
    </div>
  );
}

/** Zoom OAuth connector — meeting capture (not an MCP server). */
function ZoomConnectorItem({
  status,
  onStatusChange,
}: {
  status: ConnectorStatus;
  onStatusChange: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const setGlobalNotice = useAppStore((s) => s.setGlobalNotice);
  const [actionInFlight, setActionInFlight] = useState<'connect' | 'disconnect' | null>(null);

  const isConnected = status.connected;
  const accountLabel = status.accountEmail || status.accountName || t('context.zoomConnectedHint');
  const statusLabel = isConnected ? t('mcp.connected') : t('mcp.disabled');
  const statusSubtitle = isConnected
    ? `${statusLabel} • ${accountLabel}`
    : t('context.zoomConnectHint');

  const runAction = async (action: 'connect' | 'disconnect') => {
    if (actionInFlight) return;
    const api = window.electronAPI?.connectors;
    if (!api) {
      setGlobalNotice({
        id: `zoom-action-failed-${Date.now()}`,
        type: 'error',
        message: t('mcp.actionFailed'),
      });
      return;
    }
    setActionInFlight(action);
    try {
      const result =
        action === 'connect' ? await api.connect('zoom') : await api.disconnect('zoom');
      if (!result.success) {
        setGlobalNotice({
          id: `zoom-action-failed-${Date.now()}`,
          type: 'error',
          message: result.error || t('mcp.actionFailed'),
        });
      }
      await onStatusChange();
    } catch (err) {
      setGlobalNotice({
        id: `zoom-action-failed-${Date.now()}`,
        type: 'error',
        message: err instanceof Error ? err.message : t('mcp.actionFailed'),
      });
      await onStatusChange();
    } finally {
      setActionInFlight(null);
    }
  };

  return (
    <div className="rounded-lg border border-border overflow-hidden">
      <div
        className={`w-full px-3 py-2 flex items-center gap-2 ${
          isConnected ? 'bg-mcp/10' : 'bg-surface-muted'
        }`}
      >
        <div
          className={`w-6 h-6 rounded flex items-center justify-center ${
            isConnected ? 'bg-mcp/20' : 'bg-surface-muted'
          }`}
        >
          <Plug className={`w-3.5 h-3.5 ${isConnected ? 'text-mcp' : 'text-text-muted'}`} />
        </div>
        <div className="flex-1 text-left min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-medium text-text-primary truncate">
              {t('context.zoomConnector')}
            </span>
          </div>
          <p className="text-xs text-text-muted truncate">{statusSubtitle}</p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <Tooltip label={statusLabel}>
            <span
              className={`w-2 h-2 rounded-full ${isConnected ? 'bg-success' : 'bg-text-muted'}`}
              aria-label={statusLabel}
            />
          </Tooltip>
          <div className="flex items-center gap-0.5">
            {!isConnected && (
              <IconTooltipButton
                type="button"
                disabled={actionInFlight !== null}
                tooltip={t('mcp.connect')}
                onClick={() => void runAction('connect')}
                className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-hover disabled:opacity-50"
              >
                {actionInFlight === 'connect' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Plug className="w-3.5 h-3.5" />
                )}
              </IconTooltipButton>
            )}
            {isConnected && (
              <IconTooltipButton
                type="button"
                disabled={actionInFlight !== null}
                tooltip={t('mcp.disconnect')}
                onClick={() => void runAction('disconnect')}
                className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-hover disabled:opacity-50"
              >
                {actionInFlight === 'disconnect' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Unplug className="w-3.5 h-3.5" />
                )}
              </IconTooltipButton>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// Format long paths to show abbreviated version
function formatPath(path: string): string {
  if (!path) return '';

  // Windows: Replace C:\Users\username with ~
  const winHome = /^[A-Z]:\\Users\\[^\\]+/i;
  const winMatch = path.match(winHome);
  if (winMatch) {
    return '~' + path.slice(winMatch[0].length).replace(/\\/g, '/');
  }

  // macOS/Linux: Replace /Users/username or /home/username with ~
  const unixHome = /^\/(?:Users|home)\/[^/]+/;
  const unixMatch = path.match(unixHome);
  if (unixMatch) {
    return '~' + path.slice(unixMatch[0].length);
  }

  return path;
}
