import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Plug,
  AlertCircle,
  CheckCircle,
  Edit3,
  Trash2,
  Plus,
  Power,
  PowerOff,
  Loader2,
  ChevronRight,
  ChevronDown,
  RefreshCw,
  X,
} from 'lucide-react';
import type {
  ConnectorStatus,
  MCPServerConfig,
  MCPServerStatus,
  MCPToolInfo,
  MCPPreset,
} from './shared';
import {
  DEFAULT_ATLASSIAN_MCP_DISPLAY_NAME,
  DEFAULT_CONFLUENCE_MCP_NAME,
  DEFAULT_CONFLUENCE_MCP_SERVER_ID,
  DEFAULT_JIRA_MCP_NAME,
  DEFAULT_JIRA_MCP_SERVER_ID,
  isAtlassianCatalogServerId,
  sortMcpServersByDefaultOrder,
} from '../../../shared/mcp-defaults';
import { useAppStore } from '../../store';
import {
  formatMcpArgsInput,
  formatMcpCommandLine,
  formatMcpTypeLabel,
  normalizeMcpConfigInput,
  normalizeMcpPresetMap,
  normalizeMcpStatusList,
  normalizeMcpToolList,
} from '../../../shared/mcp-config';
import { Tooltip, TooltipButton } from '../ui/Tooltip';
import { IntegrationAppIcon } from '../integrations/IntegrationAppIcon';

const isElectron = typeof window !== 'undefined' && window.electronAPI !== undefined;

function isChromeMcpServer(server: MCPServerConfig): boolean {
  if (server.name.toLowerCase() === 'chrome') {
    return true;
  }
  return Boolean(server.args?.some((arg) => arg.includes('chrome-devtools-mcp')));
}

function isLaunchpadMcpServer(server: MCPServerConfig): boolean {
  const nameKey = server.name.toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (nameKey === 'launchpad' || nameKey === 'rdlaunchpad') {
    return true;
  }
  // Match only launchpad.yorkdevs.link — not gtm-launchpad.yorkdevs.link.
  if (server.url && /(?:^|\/\/)launchpad\.yorkdevs\.link/i.test(server.url)) {
    return true;
  }
  const args = server.args ?? [];
  const hasMcpRemote = args.some((arg) => arg.includes('mcp-remote'));
  const hasLaunchpadUrl = args.some((arg) => /(?:^|\/\/)launchpad\.yorkdevs\.link/i.test(arg));
  return hasMcpRemote && hasLaunchpadUrl;
}

/** Match only pulse.yorkdevs.link — not gtm-pulse.yorkdevs.link. */
function isRndPulseMcpServer(server: MCPServerConfig): boolean {
  const nameKey = server.name.toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (nameKey === 'rdpulse' || nameKey === 'rndpulse') {
    return true;
  }
  if (server.url && /(?:^|\/\/)pulse\.yorkdevs\.link/i.test(server.url)) {
    return true;
  }
  const args = server.args ?? [];
  const hasMcpRemote = args.some((arg) => arg.includes('mcp-remote'));
  const hasRndPulseUrl = args.some((arg) => /(?:^|\/\/)pulse\.yorkdevs\.link/i.test(arg));
  return hasMcpRemote && hasRndPulseUrl;
}

function isHubMcpServer(server: MCPServerConfig): boolean {
  const nameKey = server.name.toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (nameKey === 'hub' || nameKey === 'yorkiehub') {
    return true;
  }
  if (server.url && /hub\.yorkdevs\.link|hub\.york\.ie/i.test(server.url)) {
    return true;
  }
  const args = server.args ?? [];
  const hasMcpRemote = args.some((arg) => arg.includes('mcp-remote'));
  const hasHubUrl = args.some((arg) => /hub\.yorkdevs\.link|hub\.york\.ie/i.test(arg));
  return hasMcpRemote && hasHubUrl;
}

function isGtmPulseMcpServer(server: MCPServerConfig): boolean {
  const normalizedName = server.name.toLowerCase().replace(/\s+/g, '-');
  if (normalizedName === 'gtm-pulse' || normalizedName === 'gtm pulse') {
    return true;
  }
  if (server.url && /gtm-pulse\.yorkdevs\.link/i.test(server.url)) {
    return true;
  }
  const args = server.args ?? [];
  const hasMcpRemote = args.some((arg) => arg.includes('mcp-remote'));
  const hasGtmPulseUrl = args.some((arg) => /gtm-pulse\.yorkdevs\.link/i.test(arg));
  return hasMcpRemote && hasGtmPulseUrl;
}

function isGtmLaunchpadMcpServer(server: MCPServerConfig): boolean {
  const normalizedName = server.name.toLowerCase().replace(/\s+/g, '-');
  if (normalizedName === 'gtm-launchpad' || normalizedName === 'gtm launchpad') {
    return true;
  }
  if (server.url && /gtm-launchpad\.yorkdevs\.link/i.test(server.url)) {
    return true;
  }
  const args = server.args ?? [];
  const hasMcpRemote = args.some((arg) => arg.includes('mcp-remote'));
  const hasGtmLaunchpadUrl = args.some((arg) => /gtm-launchpad\.yorkdevs\.link/i.test(arg));
  return hasMcpRemote && hasGtmLaunchpadUrl;
}

function isBuiltinProtectedMcpServer(server: MCPServerConfig): boolean {
  return (
    isChromeMcpServer(server) ||
    isLaunchpadMcpServer(server) ||
    isGtmLaunchpadMcpServer(server) ||
    isRndPulseMcpServer(server) ||
    isHubMcpServer(server) ||
    isGtmPulseMcpServer(server) ||
    server.name === 'Slack' ||
    server.name === 'Gmail' ||
    server.name === 'Google Drive' ||
    server.name === 'Jira' ||
    server.name === 'Confluence' ||
    server.name === 'GitHub' ||
    server.name === 'Google Calendar'
  );
}

/** Built-in Hub / Launchpad / GTM Launchpad / R&D Pulse / GTM Pulse URLs are env-driven — no UI edit. */
function isNonEditableBuiltinMcpServer(server: MCPServerConfig): boolean {
  return (
    isLaunchpadMcpServer(server) ||
    isGtmLaunchpadMcpServer(server) ||
    isRndPulseMcpServer(server) ||
    isHubMcpServer(server) ||
    isGtmPulseMcpServer(server) ||
    server.name === 'Slack' ||
    server.name === 'Gmail' ||
    server.name === 'Google Drive' ||
    server.name === 'Jira' ||
    server.name === 'Confluence' ||
    server.name === 'GitHub' ||
    server.name === 'Google Calendar'
  );
}

function isAtlassianPairServer(server: MCPServerConfig): boolean {
  return (
    isAtlassianCatalogServerId(server.id) ||
    server.name === DEFAULT_JIRA_MCP_NAME ||
    server.name === DEFAULT_CONFLUENCE_MCP_NAME
  );
}

export function SettingsConnectors({ isActive }: { isActive: boolean }) {
  const { t } = useTranslation();
  const setSettingsTab = useAppStore((s) => s.setSettingsTab);
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const [servers, setServers] = useState<MCPServerConfig[]>([]);
  const [statuses, setStatuses] = useState<MCPServerStatus[]>([]);
  const [tools, setTools] = useState<MCPToolInfo[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [busyServerIds, setBusyServerIds] = useState<Set<string>>(() => new Set());
  const [busyConnectorId, setBusyConnectorId] = useState<ConnectorStatus['connectorId'] | null>(
    null
  );
  const [error, setError] = useState('');
  const [configNeedsRepair, setConfigNeedsRepair] = useState(false);
  const [editingServer, setEditingServer] = useState<MCPServerConfig | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [presets, setPresets] = useState<Record<string, MCPPreset>>({});
  const [showPresets, setShowPresets] = useState(true);
  const [configuringPreset, setConfiguringPreset] = useState<{
    key: string;
    preset: MCPPreset;
  } | null>(null);
  const [presetEnvValues, setPresetEnvValues] = useState<Record<string, string>>({});
  const [connectorStatuses, setConnectorStatuses] = useState<ConnectorStatus[]>([]);
  const [mcpWriteAccessEnabled, setMcpWriteAccessEnabled] = useState(true);

  const markServerBusy = useCallback((serverId: string) => {
    setBusyServerIds((prev) => {
      if (prev.has(serverId)) return prev;
      const next = new Set(prev);
      next.add(serverId);
      return next;
    });
  }, []);

  const clearServerBusy = useCallback((serverId: string) => {
    setBusyServerIds((prev) => {
      if (!prev.has(serverId)) return prev;
      const next = new Set(prev);
      next.delete(serverId);
      return next;
    });
  }, []);

  const serverList = Array.isArray(servers) ? servers : [];
  const statusList = Array.isArray(statuses) ? statuses : [];
  const toolList = Array.isArray(tools) ? tools : [];
  const presetMap =
    presets && typeof presets === 'object' && !Array.isArray(presets) ? presets : {};

  // Auto-refresh
  const loadPresets = useCallback(async () => {
    try {
      const loaded = await window.electronAPI.mcp.getPresets();
      setPresets(normalizeMcpPresetMap<MCPPreset>(loaded));
    } catch (err) {
      console.error('Failed to load presets:', err);
      setPresets({});
    }
  }, []);

  const loadServers = useCallback(async () => {
    try {
      const loaded = await window.electronAPI.mcp.getServersForSettings();
      const normalized = normalizeMcpConfigInput(loaded);
      setServers(sortMcpServersByDefaultOrder(normalized.servers || []));
      setConfigNeedsRepair(Boolean(normalized.error));
      setError('');
    } catch (err) {
      console.error('Failed to load servers:', err);
      setServers([]);
      const message = err instanceof Error ? err.message : String(err);
      const needsRepair = message.includes('MCP_CONFIG_NEEDS_REPAIR');
      setConfigNeedsRepair(needsRepair);
      setError(needsRepair ? '' : tRef.current('mcp.loadServersFailed'));
    }
  }, []);

  const loadStatuses = useCallback(async () => {
    try {
      const loaded = await window.electronAPI.mcp.getServerStatus();
      setStatuses(normalizeMcpStatusList(loaded) as MCPServerStatus[]);
    } catch (err) {
      console.error('Failed to load statuses:', err);
      setStatuses([]);
    }
  }, []);

  const loadTools = useCallback(async () => {
    try {
      const loaded = await window.electronAPI.mcp.getTools();
      setTools(normalizeMcpToolList(loaded) as MCPToolInfo[]);
    } catch (err) {
      console.error('Failed to load tools:', err);
      setTools([]);
    }
  }, []);

  const loadConnectorStatuses = useCallback(async () => {
    try {
      const loaded = await window.electronAPI.connectors.getStatus();
      setConnectorStatuses(loaded || []);
    } catch (err) {
      console.error('Failed to load connector statuses:', err);
    }
  }, []);

  const loadWriteAccess = useCallback(async () => {
    try {
      const config = await window.electronAPI.config.get();
      setMcpWriteAccessEnabled(config?.mcpWriteAccessEnabled !== false);
    } catch (err) {
      console.error('Failed to load MCP write access setting:', err);
    }
  }, []);

  const loadAll = useCallback(async () => {
    await Promise.all([
      loadServers(),
      loadStatuses(),
      loadTools(),
      loadPresets(),
      loadConnectorStatuses(),
      loadWriteAccess(),
    ]);
  }, [loadConnectorStatuses, loadPresets, loadServers, loadStatuses, loadTools, loadWriteAccess]);

  useEffect(() => {
    if (!isElectron || !isActive) {
      return;
    }
    void loadAll();
    const interval = setInterval(() => {
      void loadTools();
      void loadStatuses();
      void loadConnectorStatuses();
    }, 3000);
    return () => clearInterval(interval);
  }, [isActive, loadAll, loadStatuses, loadTools, loadConnectorStatuses]);

  async function handleConnect(connectorId: ConnectorStatus['connectorId']) {
    setBusyConnectorId(connectorId);
    setError('');
    try {
      const result = await window.electronAPI.connectors.connect(connectorId);
      if (!result.success) {
        setError(result.error || 'Failed to connect');
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect');
    } finally {
      setBusyConnectorId(null);
    }
  }

  async function handleDisconnect(connectorId: ConnectorStatus['connectorId']) {
    setBusyConnectorId(connectorId);
    setError('');
    try {
      const result = await window.electronAPI.connectors.disconnect(connectorId);
      if (!result.success) {
        setError(result.error || 'Failed to disconnect');
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect');
    } finally {
      setBusyConnectorId(null);
    }
  }

  async function handleAddPreset(presetKey: string) {
    if (configNeedsRepair) return;
    const preset = presetMap[presetKey];
    if (!preset) return;

    const existing = serverList.find((s) => s.name === preset.name && s.command === preset.command);
    if (existing) {
      setError(t('mcp.presetAlreadyConfigured', { name: preset.name }));
      return;
    }

    // Check if preset requires environment variables
    if (preset.requiresEnv && preset.requiresEnv.length > 0) {
      // Initialize env values from preset defaults
      const initialEnv: Record<string, string> = {};
      preset.requiresEnv.forEach((key: string) => {
        initialEnv[key] = preset.env?.[key] || '';
      });
      setPresetEnvValues(initialEnv);
      setConfiguringPreset({ key: presetKey, preset });
      return;
    }

    // No env required, add directly
    await addPresetServer(presetKey, preset, {});
  }

  async function addPresetServer(
    presetKey: string,
    preset: MCPPreset,
    envOverrides: Record<string, string>
  ) {
    const serverConfig: MCPServerConfig = {
      id: `mcp-${presetKey}-${Date.now()}`,
      name: preset.name,
      type: preset.type,
      // STDIO fields
      command: preset.command,
      args: preset.args,
      env: { ...preset.env, ...envOverrides },
      // SSE fields
      url: preset.url,
      headers: preset.headers,
      enabled: false,
    };

    await handleSaveServer(serverConfig);
    setShowPresets(false);
    setConfiguringPreset(null);
    setPresetEnvValues({});
  }

  async function handleSaveServer(server: MCPServerConfig, options?: { busyServerId?: string }) {
    if (configNeedsRepair) return;
    const busyServerId = options?.busyServerId;
    if (busyServerId) {
      markServerBusy(busyServerId);
    } else {
      setIsLoading(true);
    }
    setError('');
    try {
      const result = await window.electronAPI.mcp.saveServer(server);
      if (result && !result.success && result.error) {
        setError(result.error);
        // Keep form open so the user can see and act on the error
        return;
      }
      await loadAll();
      setEditingServer(null);
      setShowAddForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('mcp.saveServerFailed'));
    } finally {
      if (busyServerId) {
        clearServerBusy(busyServerId);
      } else {
        setIsLoading(false);
      }
    }
  }

  async function handleDeleteServer(serverId: string) {
    if (configNeedsRepair) return;
    const server = servers.find((s) => s.id === serverId);
    if (server && isChromeMcpServer(server)) {
      setError(
        t('mcp.chromeCannotDelete', {
          defaultValue: 'The built-in Chrome connector cannot be deleted',
        })
      );
      return;
    }
    if (server && isLaunchpadMcpServer(server)) {
      setError(
        t('mcp.launchpadCannotDelete', {
          defaultValue: 'The built-in R&D Launchpad connector cannot be deleted',
        })
      );
      return;
    }
    if (server && isRndPulseMcpServer(server)) {
      setError(
        t('mcp.rndPulseCannotDelete', {
          defaultValue: 'The built-in R&D Pulse connector cannot be deleted',
        })
      );
      return;
    }
    if (server && isHubMcpServer(server)) {
      setError(
        t('mcp.hubCannotDelete', {
          defaultValue: 'The built-in York IE HUB connector cannot be deleted',
        })
      );
      return;
    }
    if (
      server &&
      (server.name === 'Slack' ||
        server.name === 'Gmail' ||
        server.name === 'Google Drive' ||
        server.name === 'Jira' ||
        server.name === 'Confluence' ||
        server.name === 'GitHub' ||
        server.name === 'Google Calendar')
    ) {
      setError('This built-in connector cannot be deleted');
      return;
    }
    if (!confirm(t('mcp.deleteConnectorConfirm'))) return;
    markServerBusy(serverId);
    try {
      const result = await window.electronAPI.mcp.deleteServer(serverId);
      if (result && typeof result === 'object' && 'success' in result && !result.success) {
        setError((result as { error?: string }).error || t('mcp.deleteServerFailed'));
        return;
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('mcp.deleteServerFailed'));
    } finally {
      clearServerBusy(serverId);
    }
  }

  async function handleToggleEnabled(server: MCPServerConfig) {
    await handleSaveServer({ ...server, enabled: !server.enabled }, { busyServerId: server.id });
  }

  async function handleReconnectServer(server: MCPServerConfig) {
    markServerBusy(server.id);
    if (isAtlassianPairServer(server)) {
      const pair = servers.filter(isAtlassianPairServer);
      for (const sibling of pair) {
        if (sibling.id !== server.id) markServerBusy(sibling.id);
      }
    }
    setError('');
    try {
      const result = await window.electronAPI.mcp.reconnectServer(server.id);
      if (result && !result.success) {
        setError(result.error || t('mcp.reconnectFailed', { defaultValue: 'Failed to reconnect' }));
      }
      await loadAll();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('mcp.reconnectFailed', { defaultValue: 'Failed to reconnect' })
      );
    } finally {
      clearServerBusy(server.id);
      if (isAtlassianPairServer(server)) {
        for (const sibling of servers.filter(isAtlassianPairServer)) {
          clearServerBusy(sibling.id);
        }
      }
    }
  }

  async function handleToggleAtlassianPair(enabled: boolean) {
    const pair = servers.filter(isAtlassianPairServer);
    if (pair.length === 0) return;
    for (const server of pair) {
      markServerBusy(server.id);
    }
    setError('');
    try {
      for (const server of pair) {
        if (server.enabled === enabled) continue;
        const result = await window.electronAPI.mcp.saveServer({ ...server, enabled });
        if (result && !result.success && result.error) {
          setError(result.error);
          return;
        }
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('mcp.saveServerFailed'));
    } finally {
      for (const server of pair) {
        clearServerBusy(server.id);
      }
    }
  }

  async function handleToggleAtlassianWriteEnabled(nextWriteEnabled: boolean) {
    const pair = servers.filter(isAtlassianPairServer);
    if (pair.length === 0) return;
    for (const server of pair) {
      markServerBusy(server.id);
    }
    setError('');
    try {
      for (const server of pair) {
        const result = await window.electronAPI.mcp.saveServer({
          ...server,
          writeEnabled: nextWriteEnabled,
        });
        if (result && !result.success && result.error) {
          setError(result.error);
          return;
        }
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('mcp.saveServerFailed'));
    } finally {
      for (const server of pair) {
        clearServerBusy(server.id);
      }
    }
  }

  async function handleToggleWriteEnabled(server: MCPServerConfig) {
    const nextWriteEnabled = server.writeEnabled === false;
    await handleSaveServer(
      { ...server, writeEnabled: nextWriteEnabled },
      { busyServerId: server.id }
    );
  }

  async function handleToggleGlobalWriteAccess() {
    setIsLoading(true);
    setError('');
    try {
      const next = !mcpWriteAccessEnabled;
      const result = await window.electronAPI.config.save({ mcpWriteAccessEnabled: next });
      if (result?.config) {
        setMcpWriteAccessEnabled(result.config.mcpWriteAccessEnabled !== false);
      } else {
        setMcpWriteAccessEnabled(next);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('mcp.writeAccessSaveFailed'));
    } finally {
      setIsLoading(false);
    }
  }

  function getServerStatus(serverId: string) {
    return statusList.find((s) => s.id === serverId);
  }

  function getServerTools(serverId: string) {
    return toolList.filter((item) => item.serverId === serverId);
  }

  return (
    <div className="space-y-4">
      {configNeedsRepair && (
        <div className="flex items-center gap-2 px-4 py-3 rounded-lg bg-error/10 text-error text-sm">
          <AlertCircle className="w-4 h-4" />
          {t('mcp.configNeedsRepair')}
        </div>
      )}
      {error && (
        <div className="flex items-center gap-2 px-4 py-3 rounded-lg bg-error/10 text-error text-sm">
          <AlertCircle className="w-4 h-4" />
          {error}
        </div>
      )}

      {/* Add/Edit Form */}
      {(showAddForm || editingServer) && (
        <ServerForm
          server={editingServer || undefined}
          onSave={handleSaveServer}
          onCancel={() => {
            setShowAddForm(false);
            setEditingServer(null);
          }}
          isLoading={isLoading || configNeedsRepair}
        />
      )}

      {/* Server List */}
      {!showAddForm && !editingServer && (
        <div className="space-y-3">
          <div className="rounded-lg border border-border bg-surface p-4">
            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={mcpWriteAccessEnabled}
                onChange={() => void handleToggleGlobalWriteAccess()}
                disabled={isLoading}
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-border accent-accent disabled:opacity-50"
              />
              <div className="min-w-0">
                <h3 className="text-sm font-medium text-text-primary">
                  {t('mcp.globalWriteAccessTitle')}
                </h3>
                <p className="mt-1 text-xs text-text-muted">{t('mcp.globalWriteAccessDesc')}</p>
              </div>
            </label>
          </div>

          {error && (
            <div className="rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-sm text-error">
              {error}
            </div>
          )}
          <div className="grid items-stretch gap-3 md:grid-cols-2 xl:grid-cols-3">
            {connectorStatuses.map((connector) => (
              <div
                key={connector.connectorId}
                className="flex h-full flex-col rounded-xl border border-border-subtle bg-background px-4 py-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-start gap-3">
                    <IntegrationAppIcon source={{ connectorId: connector.connectorId }} size={36} />
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-text-primary">
                        {connector.connectorId === 'google'
                          ? 'Google'
                          : connector.connectorId === 'zoom'
                            ? 'Zoom'
                            : 'Slack'}
                      </h3>
                      <p className="mt-1 min-h-8 text-xs leading-4 text-text-muted break-all">
                        {connector.connected
                          ? connector.accountEmail || connector.accountName || 'Connected'
                          : connector.connectorId === 'zoom'
                            ? 'Connect Zoom to auto-capture meetings with speaker names'
                            : connector.connectorId === 'google'
                              ? 'Gmail, Drive, and Calendar (create/update events with approval)'
                              : 'Read-only OAuth connector'}
                      </p>
                    </div>
                  </div>
                  {connector.connected ? (
                    <CheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                  ) : (
                    <Plug className="mt-0.5 h-4 w-4 shrink-0 text-text-muted" />
                  )}
                </div>
                {isElectron && connector.connectorId === 'slack' && connector.connected && (
                  <div className="mt-3 border-t border-border-subtle pt-3">
                    <button
                      type="button"
                      onClick={() => setSettingsTab('remote')}
                      className="text-left text-xs font-medium text-accent hover:underline"
                    >
                      {t('remote.slackRelayManageLink')}
                    </button>
                    <p className="mt-1 text-[11px] leading-4 text-text-muted">
                      {t('remote.slackRelayManageHint')}
                    </p>
                  </div>
                )}
                <div className="mt-auto flex flex-wrap gap-2 pt-4">
                  {connector.connected ? (
                    <button
                      type="button"
                      onClick={() => void handleDisconnect(connector.connectorId)}
                      disabled={busyConnectorId === connector.connectorId}
                      className="rounded-md border border-border-subtle px-3 py-1.5 text-xs text-text-primary transition-colors hover:bg-surface-hover disabled:opacity-50"
                    >
                      Disconnect
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleConnect(connector.connectorId)}
                      disabled={busyConnectorId === connector.connectorId}
                      className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-accent/90 disabled:opacity-50"
                    >
                      Connect
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {servers.length === 0 && !configNeedsRepair ? (
            <div className="rounded-lg border border-border-subtle bg-background text-center py-8 text-text-muted">
              <Plug className="w-10 h-10 mx-auto mb-3 opacity-50" />
              <p>{t('mcp.noConnectors')}</p>
              <p className="text-sm mt-1">{t('mcp.addConnector')}</p>
            </div>
          ) : (
            (() => {
              const atlassianPair = servers.filter(isAtlassianPairServer);
              const jira = atlassianPair.find(
                (s) => s.id === DEFAULT_JIRA_MCP_SERVER_ID || s.name === DEFAULT_JIRA_MCP_NAME
              );
              const confluence = atlassianPair.find(
                (s) =>
                  s.id === DEFAULT_CONFLUENCE_MCP_SERVER_ID ||
                  s.name === DEFAULT_CONFLUENCE_MCP_NAME
              );
              const primaryAtlassian = jira ?? confluence;
              const atlassianTools = atlassianPair.flatMap((s) => getServerTools(s.id));
              const atlassianBusy = atlassianPair.some((s) => busyServerIds.has(s.id));
              const atlassianEnabled = atlassianPair.some((s) => s.enabled);
              const atlassianWriteEnabled = atlassianPair.every((s) => s.writeEnabled !== false);
              const atlassianStatus = (() => {
                const statuses = atlassianPair.map((s) => getServerStatus(s.id)?.status);
                if (statuses.includes('connecting')) return { status: 'connecting' as const };
                if (
                  statuses.includes('connected') ||
                  atlassianPair.some((s) => getServerStatus(s.id)?.connected)
                ) {
                  return { status: 'connected' as const, connected: true };
                }
                if (statuses.includes('failed')) return { status: 'failed' as const };
                return { status: 'disabled' as const };
              })();

              const atlassianCard = primaryAtlassian ? (
                <ServerCard
                  key="atlassian-jira-confluence"
                  server={{
                    ...primaryAtlassian,
                    name: DEFAULT_ATLASSIAN_MCP_DISPLAY_NAME,
                    enabled: atlassianEnabled,
                    writeEnabled: atlassianWriteEnabled,
                  }}
                  status={{
                    id: primaryAtlassian.id,
                    name: DEFAULT_ATLASSIAN_MCP_DISPLAY_NAME,
                    connected: Boolean(atlassianStatus.connected),
                    status: atlassianStatus.status,
                    toolCount: atlassianTools.length,
                  }}
                  toolCount={atlassianTools.length}
                  tools={atlassianTools}
                  onEdit={() => setEditingServer(primaryAtlassian)}
                  onDelete={() => undefined}
                  onToggleEnabled={() => void handleToggleAtlassianPair(!atlassianEnabled)}
                  onToggleWriteEnabled={() =>
                    void handleToggleAtlassianWriteEnabled(!atlassianWriteEnabled)
                  }
                  onReconnect={() => void handleReconnectServer(primaryAtlassian)}
                  globalWriteAccessEnabled={mcpWriteAccessEnabled}
                  isLoading={atlassianBusy}
                  canDelete={false}
                  canEdit={false}
                  reconnectLabel={t('mcp.reauthorize', { defaultValue: 'Re-authorize' })}
                />
              ) : null;

              let atlassianInserted = false;
              return (
                <>
                  {servers.map((server) => {
                    if (isAtlassianPairServer(server)) {
                      if (atlassianInserted || server !== (jira ?? confluence)) {
                        return null;
                      }
                      atlassianInserted = true;
                      return atlassianCard;
                    }

                    const status = getServerStatus(server.id);
                    const serverTools = getServerTools(server.id);

                    return (
                      <ServerCard
                        key={server.id}
                        server={server}
                        status={status}
                        toolCount={serverTools.length}
                        tools={serverTools}
                        onEdit={() => setEditingServer(server)}
                        onDelete={() => handleDeleteServer(server.id)}
                        onToggleEnabled={() => handleToggleEnabled(server)}
                        onToggleWriteEnabled={() => handleToggleWriteEnabled(server)}
                        onReconnect={undefined}
                        globalWriteAccessEnabled={mcpWriteAccessEnabled}
                        isLoading={busyServerIds.has(server.id)}
                        canDelete={!isBuiltinProtectedMcpServer(server)}
                        canEdit={!isNonEditableBuiltinMcpServer(server)}
                      />
                    );
                  })}
                </>
              );
            })()
          )}
        </div>
      )}

      {/* Preset Environment Configuration Modal */}
      {configuringPreset && (
        <div className="p-4 rounded-lg border border-accent/30 bg-accent/5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium text-text-primary">
              {t('mcp.configure')} {configuringPreset.preset.name}
            </h3>
            <TooltipButton
              onClick={() => {
                setConfiguringPreset(null);
                setPresetEnvValues({});
              }}
              className="text-text-muted hover:text-text-primary"
              tooltip={t('common.close')}
              aria-label={t('common.close')}
            >
              <X className="w-4 h-4" />
            </TooltipButton>
          </div>
          <p className="text-xs text-text-muted">
            This connector requires configuration before it can be added.
          </p>
          <div className="space-y-3">
            {configuringPreset.preset.requiresEnv?.map((envKey: string) => (
              <div key={envKey}>
                <label className="block text-xs font-medium text-text-secondary mb-1">
                  {configuringPreset.preset.envDescription?.[envKey] || envKey}
                </label>
                <input
                  type="password"
                  value={presetEnvValues[envKey] || ''}
                  onChange={(e) =>
                    setPresetEnvValues((prev) => ({ ...prev, [envKey]: e.target.value }))
                  }
                  placeholder={`Enter ${envKey}`}
                  className="w-full px-3 py-2 rounded-lg bg-surface border border-border text-sm text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent/50"
                />
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <button
              onClick={() => {
                setConfiguringPreset(null);
                setPresetEnvValues({});
              }}
              className="px-3 py-1.5 rounded-md text-sm text-text-secondary hover:text-text-primary transition-colors"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={() =>
                void addPresetServer(
                  configuringPreset.key,
                  configuringPreset.preset,
                  presetEnvValues
                )
              }
              disabled={
                isLoading ||
                configNeedsRepair ||
                configuringPreset.preset.requiresEnv?.some(
                  (key: string) => !presetEnvValues[key]?.trim()
                )
              }
              className="px-4 py-1.5 rounded-md bg-accent text-white text-sm font-medium hover:bg-accent/90 transition-colors disabled:opacity-50"
            >
              {t('common.add')}
            </button>
          </div>
        </div>
      )}

      {/* Preset Servers */}
      {!showAddForm &&
        !editingServer &&
        !configuringPreset &&
        Object.keys(presetMap).length > 0 && (
          <div className="space-y-3">
            <button
              onClick={() => setShowPresets(!showPresets)}
              className="w-full flex items-center justify-between px-3 py-2 rounded-lg bg-surface-muted hover:bg-surface transition-colors"
            >
              <h3 className="text-sm font-medium text-text-primary">{t('mcp.quickAddPresets')}</h3>
              <div className="flex items-center gap-1.5 text-text-muted">
                <span className="text-xs">{showPresets ? t('mcp.hide') : t('mcp.show')}</span>
                <ChevronDown
                  className={`w-4 h-4 transition-transform ${showPresets ? 'rotate-180' : ''}`}
                />
              </div>
            </button>
            {showPresets && (
              <div className="grid grid-cols-1 gap-2">
                {Object.entries(presetMap).map(([key, preset]) => {
                  const isAdded = serverList.some(
                    (s) => s.name === preset.name && s.command === preset.command
                  );
                  const requiresConfig = preset.requiresEnv && preset.requiresEnv.length > 0;
                  return (
                    <div
                      key={key}
                      className={`p-3 rounded-lg border flex items-center gap-3 ${
                        isAdded
                          ? 'border-border bg-surface-muted opacity-60'
                          : 'border-border bg-surface'
                      }`}
                    >
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-sm text-text-primary">
                            {preset.name}
                          </span>
                          {requiresConfig && !isAdded && (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-warning/10 text-warning border border-warning/20">
                              {t('mcp.requiresToken')}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-text-muted mt-0.5 truncate">
                          {preset.type === 'stdio'
                            ? formatMcpCommandLine(preset.command, preset.args)
                            : preset.url || 'Remote server'}
                        </div>
                      </div>
                      {isAdded ? (
                        <div className="flex items-center gap-1 text-success text-xs whitespace-nowrap">
                          <CheckCircle className="w-4 h-4" />
                          <span>{t('mcp.added')}</span>
                        </div>
                      ) : (
                        <button
                          onClick={() => handleAddPreset(key)}
                          disabled={isLoading || configNeedsRepair}
                          className="px-3 py-1.5 rounded-md bg-accent text-white text-xs font-medium hover:bg-accent/90 transition-colors disabled:opacity-50 whitespace-nowrap flex items-center gap-1"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          {requiresConfig ? t('mcp.configure') : t('common.add')}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

      {/* Add Custom Button */}
      {!showAddForm && !editingServer && (
        <button
          onClick={() => setShowAddForm(true)}
          disabled={configNeedsRepair}
          className="w-full py-3 px-4 rounded-lg border-2 border-dashed border-border enabled:hover:border-accent enabled:hover:bg-accent/5 transition-all flex items-center justify-center gap-2 text-text-secondary enabled:hover:text-accent disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Plus className="w-5 h-5" />
          {t('mcp.addCustomConnector')}
        </button>
      )}

      {/* Footer info */}
      <div className="text-sm text-text-muted text-center pt-2">
        {t('mcp.toolsAvailable', { count: toolList.length })}
      </div>
    </div>
  );
}

function ServerCard({
  server,
  status,
  toolCount,
  tools,
  onEdit,
  onDelete,
  onToggleEnabled,
  onToggleWriteEnabled,
  onReconnect,
  globalWriteAccessEnabled,
  isLoading,
  canDelete = true,
  canEdit = true,
  reconnectLabel,
}: {
  server: MCPServerConfig;
  status?: MCPServerStatus;
  toolCount: number;
  tools: MCPToolInfo[];
  onEdit: () => void;
  onDelete: () => void;
  onToggleEnabled: () => void;
  onToggleWriteEnabled: () => void;
  onReconnect?: () => void;
  globalWriteAccessEnabled: boolean;
  isLoading: boolean;
  canDelete?: boolean;
  canEdit?: boolean;
  reconnectLabel?: string;
}) {
  const { t } = useTranslation();
  // Fall back to 'connecting' for enabled servers when status poll hasn't returned yet
  const serverStatus = status?.status ?? (server.enabled ? 'connecting' : 'disabled');
  const statusLabel =
    serverStatus === 'connected'
      ? t('mcp.connected')
      : serverStatus === 'failed'
        ? t('mcp.failed', { defaultValue: 'Connection failed' })
        : serverStatus === 'connecting'
          ? t('mcp.connecting')
          : t('mcp.disabled', { defaultValue: 'Disabled' });
  const statusTextClass =
    serverStatus === 'connected'
      ? 'text-success'
      : serverStatus === 'failed'
        ? 'text-error'
        : serverStatus === 'connecting'
          ? 'text-warning'
          : 'text-text-muted';
  const statusDotClass =
    serverStatus === 'connected'
      ? 'bg-success'
      : serverStatus === 'failed'
        ? 'bg-error'
        : serverStatus === 'connecting'
          ? 'bg-warning'
          : 'bg-text-muted';
  const [showTools, setShowTools] = useState(false);
  const serverWritesEnabled = server.writeEnabled !== false;
  const writeToggleDisabled = isLoading || !globalWriteAccessEnabled;
  const showReconnect =
    Boolean(onReconnect) &&
    server.enabled &&
    (serverStatus === 'connected' || serverStatus === 'failed');

  return (
    <div className="rounded-lg border border-border bg-surface overflow-hidden">
      <div className="p-4">
        <div className="flex items-start justify-between">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-2 flex-wrap">
              <IntegrationAppIcon
                source={{
                  id: server.id,
                  name: server.name,
                  url: server.url,
                  args: server.args,
                }}
                size={28}
              />
              <h3 className="font-medium text-text-primary">{server.name}</h3>
              <span className="px-2 py-0.5 text-xs rounded bg-surface-muted text-text-muted">
                {formatMcpTypeLabel(server.type)}
              </span>
            </div>
            <Tooltip
              label={
                !globalWriteAccessEnabled
                  ? t('mcp.serverWriteOverriddenByGlobal')
                  : t('mcp.serverWriteAccessDesc')
              }
            >
              <label
                className={`mb-2 inline-flex items-center gap-2 text-xs ${
                  writeToggleDisabled
                    ? 'cursor-not-allowed text-text-muted'
                    : 'cursor-pointer text-text-secondary'
                }`}
              >
                <input
                  type="checkbox"
                  checked={serverWritesEnabled}
                  onChange={onToggleWriteEnabled}
                  disabled={writeToggleDisabled}
                  className="h-3.5 w-3.5 shrink-0 rounded border-border accent-accent disabled:opacity-50"
                />
                <span>{t('mcp.allowWrites')}</span>
              </label>
            </Tooltip>
            <div className="text-sm text-text-muted space-y-1 min-w-0">
              {server.type === 'stdio' && (
                <div
                  className="font-mono text-xs truncate"
                  title={formatMcpCommandLine(server.command, server.args)}
                >
                  {formatMcpCommandLine(server.command, server.args)}
                </div>
              )}
              {server.type === 'sse' && (
                <div className="font-mono text-xs truncate" title={server.url}>
                  {server.url}
                </div>
              )}
              {server.type === 'streamable-http' && (
                <div className="font-mono text-xs truncate" title={server.url}>
                  {server.url}
                </div>
              )}
              <div className="flex items-center gap-4 mt-2">
                <button
                  onClick={() => setShowTools(!showTools)}
                  className="flex items-center gap-1 hover:text-accent transition-colors"
                >
                  <Plug className="w-3 h-3" />
                  <span>{t('mcp.toolsAvailable', { count: toolCount })}</span>
                  {showTools ? (
                    <ChevronDown className="w-3 h-3" />
                  ) : (
                    <ChevronRight className="w-3 h-3" />
                  )}
                </button>
              </div>

              {/* Tools List */}
              {showTools && tools.length > 0 && (
                <div className="mt-3 p-3 rounded-lg bg-surface-muted border border-border">
                  <div className="text-xs font-medium text-text-primary mb-2">
                    {t('mcp.toolsAvailable', { count: tools.length }).split(' ').slice(1).join(' ')}
                    :
                  </div>
                  <div className="grid grid-cols-1 gap-2 max-h-48 overflow-y-auto">
                    {tools.map((tool, idx) => {
                      // Extract only the part after the last double underscore
                      const toolName = typeof tool.name === 'string' ? tool.name : '';
                      const parts = toolName.split('__');
                      const displayName = parts.length > 1 ? parts[parts.length - 1] : toolName;
                      return (
                        <div
                          key={idx}
                          className="px-2 py-1.5 rounded bg-background border border-border text-xs text-text-secondary"
                          title={tool.description || tool.name}
                        >
                          <div className="font-mono text-accent break-words whitespace-normal">
                            {displayName}
                          </div>
                          {tool.description && (
                            <div className="text-text-muted mt-0.5 break-words whitespace-normal">
                              {tool.description}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              {showTools && tools.length === 0 && (
                <div className="mt-3 p-3 rounded-lg bg-surface-muted text-xs text-text-muted">
                  {t('mcp.notConnected')}
                </div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Tooltip label={statusLabel}>
              <div className="flex items-center gap-1.5 shrink-0" aria-label={statusLabel}>
                <div className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass}`} />
                <span className={`text-xs font-medium ${statusTextClass}`}>{statusLabel}</span>
              </div>
            </Tooltip>
            {showReconnect && (
              <TooltipButton
                onClick={onReconnect}
                disabled={isLoading}
                className="p-2 rounded-lg bg-surface-muted text-text-secondary hover:bg-surface-active transition-colors"
                tooltip={reconnectLabel || t('mcp.reconnect')}
                aria-label={reconnectLabel || t('mcp.reconnect')}
              >
                <RefreshCw className="w-4 h-4" />
              </TooltipButton>
            )}
            <TooltipButton
              onClick={onToggleEnabled}
              disabled={isLoading}
              className={`p-2 rounded-lg transition-colors ${
                server.enabled
                  ? 'bg-success/10 text-success hover:bg-success/20'
                  : 'bg-surface-muted text-text-muted hover:bg-surface-active'
              }`}
              tooltip={
                server.enabled ? t('common.disable') || 'Disable' : t('common.enable') || 'Enable'
              }
            >
              {server.enabled ? <Power className="w-4 h-4" /> : <PowerOff className="w-4 h-4" />}
            </TooltipButton>
            {canEdit && (
              <TooltipButton
                onClick={onEdit}
                disabled={isLoading}
                className="p-2 rounded-lg bg-surface-muted text-text-secondary hover:bg-surface-active transition-colors"
                tooltip={t('common.edit')}
              >
                <Edit3 className="w-4 h-4" />
              </TooltipButton>
            )}
            {canDelete && (
              <TooltipButton
                onClick={onDelete}
                disabled={isLoading}
                className="p-2 rounded-lg bg-error/10 text-error hover:bg-error/20 transition-colors"
                tooltip={t('common.delete')}
              >
                <Trash2 className="w-4 h-4" />
              </TooltipButton>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function ServerForm({
  server,
  onSave,
  onCancel,
  isLoading,
}: {
  server?: MCPServerConfig;
  onSave: (server: MCPServerConfig) => void;
  onCancel: () => void;
  isLoading: boolean;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(server?.name || '');
  const [type, setType] = useState<'stdio' | 'sse' | 'streamable-http'>(server?.type || 'stdio');
  const [command, setCommand] = useState(server?.command || '');
  const [args, setArgs] = useState(formatMcpArgsInput(server?.args));
  const [url, setUrl] = useState(server?.url || '');
  const [enabled, setEnabled] = useState(server?.enabled ?? false);
  // Environment variables (for tokens, etc.)
  const [envVars, setEnvVars] = useState<Record<string, string>>(
    server?.env && typeof server.env === 'object' && !Array.isArray(server.env) ? server.env : {}
  );
  const [showEnvSection, setShowEnvSection] = useState(
    Object.keys(
      server?.env && typeof server.env === 'object' && !Array.isArray(server.env) ? server.env : {}
    ).length > 0
  );

  function handleEnvChange(key: string, value: string) {
    setEnvVars((prev) => ({ ...prev, [key]: value }));
  }

  const [isAddingEnvVar, setIsAddingEnvVar] = useState(false);
  const [newEnvKey, setNewEnvKey] = useState('');
  const [newEnvValue, setNewEnvValue] = useState('');

  const handleAddEnvVar = () => {
    setIsAddingEnvVar(true);
    setShowEnvSection(true);
  };

  const handleSaveNewEnvVar = () => {
    if (newEnvKey.trim()) {
      setEnvVars((prev) => ({ ...prev, [newEnvKey.trim()]: newEnvValue.trim() }));
      setNewEnvKey('');
      setNewEnvValue('');
      setIsAddingEnvVar(false);
    }
  };

  const handleCancelNewEnvVar = () => {
    setNewEnvKey('');
    setNewEnvValue('');
    setIsAddingEnvVar(false);
  };

  function handleRemoveEnvVar(key: string) {
    setEnvVars((prev) => {
      const newVars = { ...prev };
      delete newVars[key];
      return newVars;
    });
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    const config: MCPServerConfig = {
      id: server?.id || `mcp-${Date.now()}`,
      name: name.trim(),
      type,
      enabled,
    };

    if (type === 'stdio') {
      if (!command.trim()) {
        alert(t('mcp.commandRequired'));
        return;
      }
      config.command = command.trim();
      config.args = args.trim() ? args.trim().split(/\s+/) : [];
      // Include environment variables
      if (Object.keys(envVars).length > 0) {
        config.env = envVars;
      }
    } else {
      if (!url.trim()) {
        alert(t('mcp.urlRequired'));
        return;
      }
      config.url = url.trim();
    }

    onSave(config);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-lg border border-border bg-surface p-4 space-y-4"
    >
      <h3 className="font-medium text-text-primary">
        {server ? t('mcp.editConnector') : t('mcp.addConnectorTitle')}
      </h3>

      <div>
        <label className="block text-sm font-medium text-text-primary mb-2">{t('mcp.name')}</label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('mcp.namePlaceholder')}
          className="w-full px-4 py-2 rounded-lg bg-background border border-border text-text-primary focus:outline-none focus:ring-2 focus:ring-accent/30"
          required
        />
      </div>

      <div>
        <label className="block text-sm font-medium text-text-primary mb-2">{t('mcp.type')}</label>
        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => setType('stdio')}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              type === 'stdio'
                ? 'bg-accent text-white'
                : 'bg-surface-muted text-text-secondary hover:bg-surface-active'
            }`}
          >
            {t('mcp.typeStdioLocal')}
          </button>
          <button
            type="button"
            onClick={() => setType('sse')}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              type === 'sse'
                ? 'bg-accent text-white'
                : 'bg-surface-muted text-text-secondary hover:bg-surface-active'
            }`}
          >
            {t('mcp.typeSseRemote')}
          </button>
          <button
            type="button"
            onClick={() => setType('streamable-http')}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              type === 'streamable-http'
                ? 'bg-accent text-white'
                : 'bg-surface-muted text-text-secondary hover:bg-surface-active'
            }`}
          >
            {t('mcp.typeStreamableHttp')}
          </button>
        </div>
      </div>

      {type === 'stdio' ? (
        <>
          <div>
            <label className="block text-sm font-medium text-text-primary mb-2">
              {t('mcp.command')}
            </label>
            <input
              type="text"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder={t('mcp.commandPlaceholder')}
              className="w-full px-4 py-2 rounded-lg bg-background border border-border text-text-primary focus:outline-none focus:ring-2 focus:ring-accent/30 font-mono text-sm"
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-text-primary mb-2">
              {t('mcp.arguments')}
            </label>
            <input
              type="text"
              value={args}
              onChange={(e) => setArgs(e.target.value)}
              placeholder={t('mcp.argumentsPlaceholder')}
              className="w-full px-4 py-2 rounded-lg bg-background border border-border text-text-primary focus:outline-none focus:ring-2 focus:ring-accent/30 font-mono text-sm"
            />
            <p className="text-xs text-text-muted mt-1">{t('mcp.spaceSeparated')}</p>
          </div>

          {/* Environment Variables Section */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-sm font-medium text-text-primary">
                {t('credentials.envVars')}
              </label>
              <button
                type="button"
                onClick={() => setShowEnvSection(!showEnvSection)}
                className="text-xs text-accent hover:text-accent-hover"
              >
                {showEnvSection ? t('mcp.hide') : t('mcp.show')}
              </button>
            </div>
            {showEnvSection && (
              <div className="space-y-2 p-3 rounded-lg bg-surface-muted border border-border">
                {Object.entries(envVars).map(([key, value]) => (
                  <div key={key} className="flex items-center gap-2">
                    <span
                      className="text-xs font-mono text-text-secondary w-32 truncate"
                      title={key}
                    >
                      {key}
                    </span>
                    <input
                      type="password"
                      value={value}
                      onChange={(e) => handleEnvChange(key, e.target.value)}
                      placeholder={`${t('mcp.envValuePlaceholder')}: ${key}`}
                      className="flex-1 px-3 py-1.5 rounded bg-background border border-border text-text-primary text-sm font-mono focus:outline-none focus:ring-2 focus:ring-accent/30"
                    />
                    <TooltipButton
                      type="button"
                      onClick={() => handleRemoveEnvVar(key)}
                      className="p-1.5 rounded hover:bg-error/10 text-text-muted hover:text-error transition-colors"
                      tooltip={t('mcp.removeVar')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </TooltipButton>
                  </div>
                ))}
                {Object.keys(envVars).length === 0 && !isAddingEnvVar && (
                  <p className="text-xs text-text-muted text-center py-2">
                    {t('credentials.noEnvVars')}
                  </p>
                )}
                {isAddingEnvVar && (
                  <div className="space-y-2 p-2 rounded bg-background border border-accent/30">
                    <input
                      type="text"
                      value={newEnvKey}
                      onChange={(e) => setNewEnvKey(e.target.value)}
                      placeholder="NOTION_TOKEN"
                      className="w-full px-3 py-1.5 rounded bg-surface border border-border text-text-primary text-sm font-mono focus:outline-none focus:ring-2 focus:ring-accent/30"
                      autoFocus
                    />
                    <input
                      type="password"
                      value={newEnvValue}
                      onChange={(e) => setNewEnvValue(e.target.value)}
                      placeholder={t('mcp.envValuePlaceholder')}
                      className="w-full px-3 py-1.5 rounded bg-surface border border-border text-text-primary text-sm font-mono focus:outline-none focus:ring-2 focus:ring-accent/30"
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={handleSaveNewEnvVar}
                        disabled={!newEnvKey.trim()}
                        className="flex-1 py-1 px-3 rounded bg-accent text-white text-xs hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        {t('common.save')}
                      </button>
                      <button
                        type="button"
                        onClick={handleCancelNewEnvVar}
                        className="flex-1 py-1 px-3 rounded bg-surface-muted text-text-secondary text-xs hover:bg-surface-active transition-colors"
                      >
                        {t('common.cancel')}
                      </button>
                    </div>
                  </div>
                )}
                {!isAddingEnvVar && (
                  <button
                    type="button"
                    onClick={handleAddEnvVar}
                    className="w-full mt-2 py-1.5 px-3 rounded border border-dashed border-border hover:border-accent hover:bg-accent/5 text-xs text-text-secondary hover:text-accent transition-colors flex items-center justify-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {t('credentials.envVars')}
                  </button>
                )}
              </div>
            )}
            <p className="text-xs text-text-muted">{t('credentials.usedForTokens')}</p>
          </div>
        </>
      ) : (
        <div>
          <label className="block text-sm font-medium text-text-primary mb-2">{t('mcp.url')}</label>
          <input
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/mcp"
            className="w-full px-4 py-2 rounded-lg bg-background border border-border text-text-primary focus:outline-none focus:ring-2 focus:ring-accent/30 font-mono text-sm"
            required
          />
        </div>
      )}

      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          id="enabled"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          className="w-4 h-4 rounded border-border text-accent focus:ring-accent"
        />
        <label htmlFor="enabled" className="text-sm text-text-primary">
          {t('mcp.enableConnector')}
        </label>
      </div>

      <div className="flex gap-2">
        <button
          type="submit"
          disabled={isLoading}
          className="flex-1 py-2 px-4 rounded-lg bg-accent text-white hover:bg-accent-hover disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
        >
          {isLoading ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              {t('common.saving')}
            </>
          ) : (
            t('common.save')
          )}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={isLoading}
          className="px-4 py-2 rounded-lg bg-surface-muted text-text-secondary hover:bg-surface-active transition-colors"
        >
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}
