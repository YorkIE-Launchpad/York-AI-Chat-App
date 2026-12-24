import { contextBridge, ipcRenderer } from 'electron';
import type {
  ClientEvent,
  ServerEvent,
  AppConfig,
  CreateSetPayload,
  ProviderPresets,
  Skill,
  ApiTestInput,
  ApiTestResult,
  PluginCatalogItemV2,
  InstalledPlugin,
  PluginInstallResultV2,
  PluginToggleResult,
  PluginComponentKind,
  HubSkillCatalogEntry,
  ScheduleTask,
  ScheduleCreateInput,
  ScheduleUpdateInput,
  ChatLoopStatus,
  ChatLoopStartInput,
  ProviderModelInfo,
  LocalOllamaDiscoveryResult,
  CoreMemoryListEntry,
  MemoryOverview,
  MemorySearchResult,
  MemoryReadResult,
  MemorySearchScope,
  MemoryDebugFileInfo,
  MemoryDebugFileContent,
  MemoryInspectSessionResult,
  MeetingOverview,
  MeetingSession,
  MeetingListItem,
  MeetingCaptureStatus,
  MeetingPermissionStatus,
  MeetingSegment,
  MeetingLiveAssistStatus,
  Session,
} from '../renderer/types';
import type { DiagnosticInput, DiagnosticResult } from '../renderer/types';
import type { ChatSearchHit, ChatSearchScope } from '../shared/chat-search';
import type { ActiveDivision, SessionDivisionFields } from '../shared/workspace-division';
import type {
  ExternalReferenceConnectorStatus,
  ExternalReferenceResolveResult,
  ExternalReferenceSearchItem,
  ExternalReferenceSearchResult,
  ExternalReferenceSource,
} from '../shared/external-reference';
import type {
  KnowledgeAddFilesPayload,
  KnowledgeAddReferencePayload,
  KnowledgeScopeRef,
  KnowledgeSource,
  KnowledgeSourcesChangedEvent,
} from '../shared/knowledge-base';
import type { ManualUpdateDownloadResult, UpdaterStatus } from '../shared/updater-types';
import type { WhatsNewPayload } from '../shared/whats-new-types';
import type {
  ScreenSnapChatResult,
  ScreenSnapStartChatOptions,
  ScreenSnapComposerState,
  ScreenSnapGenerateRequest,
  ScreenSnapGenerateResult,
  ScreenSnapInsertResult,
  ScreenSnapLayout,
  ScreenSnapMode,
  ScreenSnapSessionEvent,
  ScreenSnapShortcutResult,
  ScreenSnapSubmitPayload,
} from '../shared/screen-snap';
import type {
  VoiceActionResult,
  VoiceControlConfig,
  VoiceDraftUpdate,
  VoiceOverlayInit,
  VoiceSessionCredentials,
} from '../shared/voice-control';
import type {
  VoiceButton,
  VoiceButtonDraft,
  VoiceButtonsConfig,
  VoiceDictionaryEntry,
  VoiceHistoryEntry,
  VoiceProcessResult,
  VoiceSnippet,
} from '../shared/voice-buttons';
import type {
  McpServerConfig,
  McpTool,
  McpServerStatus,
  McpToolsReadyState,
  McpPresetsMap,
  ConnectorStatus,
  ConnectorId,
  RemoteConfig,
  GatewayConfig,
  FeishuChannelConfig,
  PairedUser,
  PairingRequest,
  RemoteSessionMapping,
  SlackRelayStatus,
  SlackRelayConnectionEvent,
} from '../shared/ipc-types';
import type { AuthStatusResponse, AuthUser, AuthOAuthDebugInfo } from '../shared/auth-types';
import type { AllocatedHubProject, PersonalFolder } from '../shared/workspace-division';
import type { UnifiedCompanyProject } from '../shared/unified-company-projects';
import type {
  MatterItemActionInput,
  MatterRuntimeConfig,
  MatterSnapshot,
  OpportunityActionInput,
  OpportunityReportInput,
  OpportunityReportPreview,
} from '../shared/matter';
import type { MatterOpenDeepLink } from '../shared/matter-deeplink';
import type {
  LoopCreateInput,
  LoopUpdateInput,
  LoopsRuntimeConfig,
  LoopsSnapshot,
} from '../shared/loops';

// Track registered callbacks to prevent duplicate listeners
let registeredCallback: ((event: ServerEvent) => void) | null = null;
let ipcListener: ((event: Electron.IpcRendererEvent, data: ServerEvent) => void) | null = null;

// Allowlist of valid ClientEvent types to prevent spoofing arbitrary IPC channels
const ALLOWED_CLIENT_EVENTS: ReadonlySet<string> = new Set<ClientEvent['type']>([
  'session.start',
  'session.create',
  'session.continue',
  'session.editLast',
  'session.imageTurn',
  'session.stop',
  'session.dequeue',
  'session.steer-queued',
  'session.delete',
  'session.rename',
  'session.batchDelete',
  'session.setPinned',
  'session.setSkillsDisabled',
  'session.setTitle',
  'session.list',
  'session.getMessages',
  'session.getTraceSteps',
  'session.compact',
  'session.getContextUsage',
  'session.searchChats',
  'permission.response',
  'permission.hold',
  'question.response',
  'sleep.skip',
  'app.foregroundSession',
  'sudo.password.response',
  'settings.update',
  'folder.select',
  'skill.selectFile',
  'workdir.get',
  'workdir.set',
  'workdir.select',
  'brainstorm.list',
  'brainstorm.profile',
  'brainstorm.get',
  'brainstorm.getBySession',
  'brainstorm.create',
  'brainstorm.updateIdea',
  'brainstorm.addIdea',
  'brainstorm.delete',
  'brainstorm.exportBrief',
  'brainstorm.setModel',
  'brainstorm.addThought',
  'brainstorm.addFiles',
  'brainstorm.share',
  'brainstorm.join',
  'window.openSession',
  'window.focusSession',
  'window.claimSession',
  'window.getChatReplayState',
]);

// Invoke a whitelisted ClientEvent and wait for the response. Defined once at
// module scope so both the generic `invoke()` API and the typed `session.*`
// helpers below share the same ALLOWED_CLIENT_EVENTS check instead of one of
// them bypassing it via a raw ipcRenderer.invoke('client-invoke', ...) call.
const invoke = async <T>(event: ClientEvent): Promise<T> => {
  if (!ALLOWED_CLIENT_EVENTS.has(event.type)) {
    console.warn('[Preload] Blocked unauthorized invoke type:', event.type);
    throw new Error(`Unauthorized event type: ${event.type}`);
  }
  console.log('[Preload] Invoking:', event.type);
  return ipcRenderer.invoke('client-invoke', event);
};

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
contextBridge.exposeInMainWorld('electronAPI', {
  // Send events to main process
  send: (event: ClientEvent) => {
    if (!ALLOWED_CLIENT_EVENTS.has(event.type)) {
      console.warn('[Preload] Blocked unauthorized event type:', event.type);
      return;
    }
    console.log('[Preload] Sending event:', event.type);
    ipcRenderer.send('client-event', event);
  },

  // Receive events from main process - ensures only ONE listener
  on: (callback: (event: ServerEvent) => void) => {
    // Remove previous listener if exists
    if (ipcListener) {
      console.log('[Preload] Removing previous listener');
      ipcRenderer.removeListener('server-event', ipcListener);
    }

    registeredCallback = callback;
    ipcListener = (_: Electron.IpcRendererEvent, data: ServerEvent) => {
      console.log('[Preload] Received event:', data.type);
      if (registeredCallback) {
        registeredCallback(data);
      }
    };

    console.log('[Preload] Registering new listener');
    ipcRenderer.on('server-event', ipcListener);

    // Return cleanup function
    return () => {
      console.log('[Preload] Cleanup called');
      if (ipcListener) {
        ipcRenderer.removeListener('server-event', ipcListener);
        ipcListener = null;
        registeredCallback = null;
      }
    };
  },

  // Invoke and wait for response
  invoke,

  // Session compaction and context usage
  session: {
    compact: (
      sessionId: string,
      customInstructions?: string
    ): Promise<{
      summary: string;
      firstKeptEntryId: string;
      tokensBefore: number;
      details?: unknown;
    } | null> =>
      invoke({
        type: 'session.compact',
        payload: { sessionId, customInstructions },
      }),
    getContextUsage: (
      sessionId: string
    ): Promise<{
      tokens: number | null;
      contextWindow: number;
      percent: number | null;
    } | null> =>
      invoke({
        type: 'session.getContextUsage',
        payload: { sessionId },
      }),
    searchChats: (
      query: string,
      limit?: number,
      options?: { scope?: ChatSearchScope; activeDivision?: ActiveDivision | null }
    ): Promise<ChatSearchHit[]> =>
      invoke({
        type: 'session.searchChats',
        payload: { query, limit, ...options },
      }),
    export: (
      sessionId: string
    ): Promise<{ success: boolean; path?: string; error?: string; cancelled?: boolean }> =>
      ipcRenderer.invoke('session.export', sessionId),
    import: (
      destination?: SessionDivisionFields
    ): Promise<{
      success: boolean;
      session?: Session;
      sessions?: Session[];
      importedCount?: number;
      skippedCount?: number;
      memoryMerged?: boolean;
      memoryPresent?: boolean;
      memoryChanged?: boolean;
      source?: string;
      error?: string;
      cancelled?: boolean;
    }> => ipcRenderer.invoke('session.import', destination),
    move: (
      sessionId: string,
      destination: SessionDivisionFields
    ): Promise<{ success: boolean; session?: Session; error?: string }> =>
      ipcRenderer.invoke('session.move', sessionId, destination),
    exportAll: (options?: {
      includeMemory?: boolean;
    }): Promise<{
      success: boolean;
      path?: string;
      chatCount?: number;
      includesMemory?: boolean;
      error?: string;
      cancelled?: boolean;
    }> => ipcRenderer.invoke('session.exportAll', options),
    importAll: (options?: {
      includeMemory?: boolean;
    }): Promise<{
      success: boolean;
      sessions?: Session[];
      importedCount?: number;
      skippedCount?: number;
      memoryPresent?: boolean;
      memoryMerged?: boolean;
      memoryChanged?: boolean;
      source?: string;
      error?: string;
      cancelled?: boolean;
    }> => ipcRenderer.invoke('session.importAll', options),
  },

  collab: {
    shareSession: (
      sessionId: string
    ): Promise<{ success: boolean; roomId?: string; inviteToken?: string; error?: string }> =>
      ipcRenderer.invoke('collab.shareSession', sessionId),
    joinSession: (
      inviteToken: string
    ): Promise<{ success: boolean; sessionId?: string; roomId?: string; error?: string }> =>
      ipcRenderer.invoke('collab.joinSession', inviteToken),
    leaveSession: (sessionId: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('collab.leaveSession', sessionId),
    getState: (
      sessionId: string
    ): Promise<import('../shared/collab/types').CollabRoomState | null> =>
      ipcRenderer.invoke('collab.getState', sessionId),
    acquireTurn: (
      sessionId: string
    ): Promise<{
      success: boolean;
      state?: import('../shared/collab/types').CollabRoomState | null;
      error?: string;
    }> => ipcRenderer.invoke('collab.acquireTurn', sessionId),
    releaseTurn: (
      sessionId: string
    ): Promise<{
      success: boolean;
      state?: import('../shared/collab/types').CollabRoomState | null;
      error?: string;
    }> => ipcRenderer.invoke('collab.releaseTurn', sessionId),
    onState: (
      callback: (state: import('../shared/collab/types').CollabRoomState) => void
    ): (() => void) => {
      const listener = (
        _: Electron.IpcRendererEvent,
        state: import('../shared/collab/types').CollabRoomState
      ) => callback(state);
      ipcRenderer.on('collab:state', listener);
      return () => ipcRenderer.removeListener('collab:state', listener);
    },
    onAwareness: (
      callback: (payload: import('../shared/collab/types').CollabAwarenessEvent) => void
    ): (() => void) => {
      const listener = (
        _: Electron.IpcRendererEvent,
        payload: import('../shared/collab/types').CollabAwarenessEvent
      ) => callback(payload);
      ipcRenderer.on('collab:awareness', listener);
      return () => ipcRenderer.removeListener('collab:awareness', listener);
    },
  },

  sharedDocs: {
    shareArtifact: (input: {
      sessionId: string;
      cwd: string;
      localPath: string;
      title?: string;
      permission?: 'view' | 'edit';
    }) => ipcRenderer.invoke('sharedDocs.shareArtifact', input),
    list: (sessionId: string, cwd?: string) =>
      ipcRenderer.invoke('sharedDocs.list', { sessionId, cwd }),
    open: (input: {
      sessionId: string;
      cwd: string;
      docId: string;
      doc?: import('../shared/shared-docs/types').SharedDocWithAccess;
    }) => ipcRenderer.invoke('sharedDocs.open', input),
    refresh: (input: { sessionId: string; cwd: string; docId: string }) =>
      ipcRenderer.invoke('sharedDocs.refresh', input),
    restoreFromS3: (input: { sessionId: string; cwd: string; docId: string }) =>
      ipcRenderer.invoke('sharedDocs.restoreFromS3', input),
    push: (input: { sessionId: string; cwd: string; localPath: string }) =>
      ipcRenderer.invoke('sharedDocs.push', input),
    join: (inviteToken: string) => ipcRenderer.invoke('sharedDocs.join', inviteToken),
    createInvite: (input: { docId: string; permission: 'view' | 'edit'; sessionId: string }) =>
      ipcRenderer.invoke('sharedDocs.createInvite', input),
    createS3Link: (input: {
      sessionId: string;
      cwd: string;
      localPath: string;
      docId?: string;
      title?: string;
      expiresInSec?: number;
    }) => ipcRenderer.invoke('sharedDocs.createS3Link', input),
    getLink: (input: { sessionId: string; localPath: string }) =>
      ipcRenderer.invoke('sharedDocs.getLink', input),
    onSync: (
      callback: (payload: import('../shared/shared-docs/types').SharedDocsSyncEvent) => void
    ): (() => void) => {
      const listener = (
        _: Electron.IpcRendererEvent,
        payload: import('../shared/shared-docs/types').SharedDocsSyncEvent
      ) => callback(payload);
      ipcRenderer.on('sharedDocs:sync', listener);
      return () => ipcRenderer.removeListener('sharedDocs:sync', listener);
    },
    lock: {
      watch: (input: { docId: string; canEdit: boolean; sessionId?: string }) =>
        ipcRenderer.invoke('sharedDocs.lock.watch', input),
      unwatch: (input: { docId: string; canEdit: boolean }) =>
        ipcRenderer.invoke('sharedDocs.lock.unwatch', input),
      getState: (docId: string) => ipcRenderer.invoke('sharedDocs.lock.getState', docId),
      acquire: (docId: string) => ipcRenderer.invoke('sharedDocs.lock.acquire', docId),
      release: (docId: string) => ipcRenderer.invoke('sharedDocs.lock.release', docId),
      onState: (
        callback: (state: import('../shared/shared-docs/lock-types').SharedDocLockState) => void
      ): (() => void) => {
        const listener = (
          _: Electron.IpcRendererEvent,
          state: import('../shared/shared-docs/lock-types').SharedDocLockState
        ) => callback(state);
        ipcRenderer.on('sharedDocLock:state', listener);
        return () => ipcRenderer.removeListener('sharedDocLock:state', listener);
      },
    },
  },

  // Platform info
  platform: process.platform,

  // System theme
  getSystemTheme: () => ipcRenderer.invoke('system.getTheme'),

  // App info
  getVersion: () => ipcRenderer.invoke('get-version'),

  updater: {
    getStatus: (): Promise<UpdaterStatus> => ipcRenderer.invoke('updater.getStatus'),
    check: (): Promise<UpdaterStatus> => ipcRenderer.invoke('updater.check'),
    quitAndInstall: (): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('updater.quitAndInstall'),
    downloadInstaller: (): Promise<ManualUpdateDownloadResult> =>
      ipcRenderer.invoke('updater.downloadInstaller'),
    onStatus: (callback: (status: UpdaterStatus) => void): (() => void) => {
      const listener = (_: Electron.IpcRendererEvent, status: UpdaterStatus) => {
        callback(status);
      };
      ipcRenderer.on('updater:status', listener);
      return () => ipcRenderer.removeListener('updater:status', listener);
    },
  },

  whatsNew: {
    getPending: (): Promise<WhatsNewPayload | null> => ipcRenderer.invoke('whatsNew.getPending'),
    markSeen: (): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('whatsNew.markSeen'),
  },

  auth: {
    getStatus: (): Promise<AuthStatusResponse> => ipcRenderer.invoke('auth.getStatus'),
    getHubOAuthRedirectUrl: (): Promise<string> =>
      ipcRenderer.invoke('auth.getHubOAuthRedirectUrl'),
    getOAuthDebug: (rendererRedirectUrl?: string): Promise<AuthOAuthDebugInfo> =>
      ipcRenderer.invoke('auth.getOAuthDebug', rendererRedirectUrl),
    startGoogleLogin: (): Promise<AuthStatusResponse & { success: boolean; error?: string }> =>
      ipcRenderer.invoke('auth.startGoogleLogin'),
    me: (): Promise<{ success: boolean; user?: AuthUser; error?: string; code?: string }> =>
      ipcRenderer.invoke('auth.me'),
    getAvatarDataUrl: (
      imageUrl?: string
    ): Promise<{ success: boolean; dataUrl: string | null; code?: string }> =>
      ipcRenderer.invoke('auth.getAvatarDataUrl', imageUrl),
    logout: (): Promise<{ success: boolean }> => ipcRenderer.invoke('auth.logout'),
    refresh: (): Promise<
      AuthStatusResponse & { success: boolean; error?: string; code?: string }
    > => ipcRenderer.invoke('auth.refresh'),
    submitOAuthCode: (
      code: string,
      redirectUri: string
    ): Promise<{ success: boolean; error?: string; pending?: boolean }> =>
      ipcRenderer.invoke('auth.submitOAuthCode', code, redirectUri),
    onChanged: (callback: (status: AuthStatusResponse) => void): (() => void) => {
      const listener = (_: Electron.IpcRendererEvent, status: AuthStatusResponse) => {
        callback(status);
      };
      ipcRenderer.on('auth:changed', listener);
      return () => ipcRenderer.removeListener('auth:changed', listener);
    },
  },

  hub: {
    listAllocatedProjects: (
      forceRefresh?: boolean
    ): Promise<{
      success: boolean;
      projects: AllocatedHubProject[];
      error?: string;
      code?: string;
    }> => ipcRenderer.invoke('hub.listAllocatedProjects', forceRefresh),
    getUserAiBudget: (
      forceRefresh?: boolean
    ): Promise<{
      success: boolean;
      budget?: import('../shared/fe-budget-gate').HubUserAiBudgetSnapshot;
      error?: string;
      code?: string;
    }> => ipcRenderer.invoke('hub.getUserAiBudget', forceRefresh),
    getProjectAiBudget: (
      projectId: string,
      forceRefresh?: boolean
    ): Promise<{
      success: boolean;
      budget?: import('../shared/fe-budget-gate').HubUserAiBudgetSnapshot;
      error?: string;
      code?: string;
    }> => ipcRenderer.invoke('hub.getProjectAiBudget', projectId, forceRefresh),
    onUsage: (
      callback: (snapshot: import('../shared/fe-budget-gate').HubUsageMeterSnapshot) => void
    ): (() => void) => {
      const listener = (
        _: Electron.IpcRendererEvent,
        snapshot: import('../shared/fe-budget-gate').HubUsageMeterSnapshot
      ) => callback(snapshot);
      ipcRenderer.on('hub:usage', listener);
      return () => ipcRenderer.removeListener('hub:usage', listener);
    },
  },

  launchpad: {
    getProjectBudget: (
      projectId: number,
      forceRefresh?: boolean
    ): Promise<{
      success: boolean;
      budget?: import('../shared/fe-budget-gate').LaunchPadProjectBudget;
      error?: string;
      code?: string;
    }> => ipcRenderer.invoke('launchpad.getProjectBudget', projectId, forceRefresh),
  },

  projects: {
    listUnified: (
      forceRefresh?: boolean
    ): Promise<{
      success: boolean;
      projects: UnifiedCompanyProject[];
      hubError?: string;
      launchpadError?: string;
      error?: string;
      code?: string;
    }> => ipcRenderer.invoke('projects.listUnified', forceRefresh),
  },

  folders: {
    list: (): Promise<{
      success: boolean;
      folders: PersonalFolder[];
      error?: string;
    }> => ipcRenderer.invoke('folders.list'),
    create: (
      name: string,
      instructions?: string | null
    ): Promise<{ success: boolean; folder?: PersonalFolder; error?: string }> =>
      ipcRenderer.invoke('folders.create', name, instructions),
    rename: (
      id: string,
      name: string
    ): Promise<{ success: boolean; folder?: PersonalFolder; error?: string }> =>
      ipcRenderer.invoke('folders.rename', id, name),
    delete: (id: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('folders.delete', id),
  },

  // Open links in default browser
  openExternal: (url: string) => {
    // Sanitize mailto: URLs to strip dangerous query params that could attach files
    let safeUrl = url;
    if (/^mailto:/i.test(url)) {
      try {
        const parsed = new URL(url);
        parsed.searchParams.delete('attach');
        parsed.searchParams.delete('attachment');
        safeUrl = parsed.toString();
      } catch {
        // If URL parsing fails, block the call
        return Promise.resolve(false);
      }
    }
    return ipcRenderer.invoke('shell.openExternal', safeUrl);
  },
  showItemInFolder: (filePath: string, cwd?: string) =>
    ipcRenderer.invoke('shell.showItemInFolder', filePath, cwd),

  openPath: (filePath: string, cwd?: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('shell.openPath', filePath, cwd),

  // Select files using native dialog
  selectFiles: (): Promise<
    Array<{
      path: string;
      name: string;
      size: number;
      mimeType: string;
      dataUrl?: string;
    }>
  > => ipcRenderer.invoke('dialog.selectFiles'),

  files: {
    readAsDataUrl: (
      filePath: string
    ): Promise<{ success: boolean; dataUrl?: string; size?: number; error?: string }> =>
      ipcRenderer.invoke('files.readAsDataUrl', filePath),
  },

  image: {
    saveToDisk: (payload: {
      base64: string;
      mediaType: string;
      defaultFileName?: string;
    }): Promise<{ success: boolean; cancelled?: boolean; error?: string; path?: string }> =>
      ipcRenderer.invoke('image.saveToDisk', payload),
  },

  artifacts: {
    listRecentFiles: (
      cwd: string,
      sinceMs: number,
      limit = 50
    ): Promise<Array<{ path: string; modifiedAt: number; size: number }>> =>
      ipcRenderer.invoke('artifacts.listRecentFiles', cwd, sinceMs, Math.min(limit, 500)),
    readTextFile: (
      filePath: string,
      cwd?: string
    ): Promise<{ success: boolean; content?: string; error?: string }> =>
      ipcRenderer.invoke('artifacts.readTextFile', filePath, cwd),
  },

  // Config methods
  config: {
    get: (): Promise<AppConfig> => ipcRenderer.invoke('config.get'),
    getPresets: (): Promise<ProviderPresets> => ipcRenderer.invoke('config.getPresets'),
    save: (config: Partial<AppConfig>): Promise<{ success: boolean; config: AppConfig }> =>
      ipcRenderer.invoke('config.save', config),
    createSet: (payload: CreateSetPayload): Promise<{ success: boolean; config: AppConfig }> =>
      ipcRenderer.invoke('config.createSet', payload),
    renameSet: (payload: {
      id: string;
      name: string;
    }): Promise<{ success: boolean; config: AppConfig }> =>
      ipcRenderer.invoke('config.renameSet', payload),
    deleteSet: (payload: { id: string }): Promise<{ success: boolean; config: AppConfig }> =>
      ipcRenderer.invoke('config.deleteSet', payload),
    switchSet: (payload: { id: string }): Promise<{ success: boolean; config: AppConfig }> =>
      ipcRenderer.invoke('config.switchSet', payload),
    isConfigured: (): Promise<boolean> => ipcRenderer.invoke('config.isConfigured'),
    test: (config: ApiTestInput): Promise<ApiTestResult> =>
      ipcRenderer.invoke('config.test', config),
    listModels: (payload: {
      provider: AppConfig['provider'];
      apiKey: string;
      baseUrl?: string;
    }): Promise<ProviderModelInfo[]> => ipcRenderer.invoke('config.listModels', payload),
    listBackendModels: (options?: {
      usable?: boolean;
      forceRefresh?: boolean;
    }): Promise<import('../shared/backend-config').BackendModelInfo[]> =>
      ipcRenderer.invoke('config.listBackendModels', options),
    listYorkLlmModels: (): Promise<ProviderModelInfo[]> =>
      ipcRenderer.invoke('config.listYorkLlmModels'),
    listAppleLlmModels: (): Promise<ProviderModelInfo[]> =>
      ipcRenderer.invoke('config.listAppleLlmModels'),
    getAppleLlmStatus: (): Promise<import('../shared/apple-llm-config').AppleLlmStatus> =>
      ipcRenderer.invoke('config.getAppleLlmStatus'),
    ensureAppleLlmServer: (): Promise<import('../shared/apple-llm-config').AppleLlmStatus> =>
      ipcRenderer.invoke('config.ensureAppleLlmServer'),
    diagnose: (input: DiagnosticInput): Promise<DiagnosticResult> =>
      ipcRenderer.invoke('config.diagnose', input),
    discoverLocal: (payload?: { baseUrl?: string }): Promise<LocalOllamaDiscoveryResult> =>
      ipcRenderer.invoke('config.discover-local', payload),
  },

  yorkLlm: {
    getQueueSnapshot: (): Promise<import('../shared/york-llm-config').YorkLlmGateSnapshot> =>
      ipcRenderer.invoke('yorkLlm.getQueueSnapshot'),
  },

  // Window control methods
  window: {
    minimize: () => ipcRenderer.send('window.minimize'),
    maximize: () => ipcRenderer.send('window.maximize'),
    close: () => ipcRenderer.send('window.close'),
  },

  // MCP methods
  mcp: {
    getServers: (): Promise<McpServerConfig[]> => ipcRenderer.invoke('mcp.getServers'),
    getServersForSettings: (): Promise<McpServerConfig[]> =>
      ipcRenderer.invoke('mcp.getServersForSettings'),
    getServer: (serverId: string): Promise<McpServerConfig | undefined> =>
      ipcRenderer.invoke('mcp.getServer', serverId),
    saveServer: (config: McpServerConfig): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('mcp.saveServer', config),
    deleteServer: (serverId: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('mcp.deleteServer', serverId),
    getTools: (): Promise<McpTool[]> => ipcRenderer.invoke('mcp.getTools'),
    getServerStatus: (): Promise<McpServerStatus[]> => ipcRenderer.invoke('mcp.getServerStatus'),
    getToolsReadyState: (): Promise<McpToolsReadyState> =>
      ipcRenderer.invoke('mcp.getToolsReadyState'),
    getPresets: (): Promise<McpPresetsMap> => ipcRenderer.invoke('mcp.getPresets'),
    connectServer: (serverId: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('mcp.connectServer', serverId),
    disconnectServer: (serverId: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('mcp.disconnectServer', serverId),
    reconnectServer: (serverId: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('mcp.reconnectServer', serverId),
  },

  connectors: {
    getStatus: (): Promise<ConnectorStatus[]> => ipcRenderer.invoke('connectors.getStatus'),
    connect: (
      connectorId: ConnectorId
    ): Promise<{ success: boolean; status?: ConnectorStatus; error?: string }> =>
      ipcRenderer.invoke('connectors.connect', connectorId),
    disconnect: (connectorId: ConnectorId): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('connectors.disconnect', connectorId),
  },

  // Skills methods
  skills: {
    getAll: (): Promise<Skill[]> => ipcRenderer.invoke('skills.getAll'),
    rankForQuery: (payload: {
      query: string;
      skills: Array<{ name: string; description?: string }>;
    }): Promise<{ names: string[]; source: 'jev' | 'lexical' }> =>
      ipcRenderer.invoke('skills.rankForQuery', payload),
    install: (skillPath: string): Promise<{ success: boolean; skill: Skill }> =>
      ipcRenderer.invoke('skills.install', skillPath),
    delete: (skillId: string): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('skills.delete', skillId),
    setEnabled: (skillId: string, enabled: boolean): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('skills.setEnabled', skillId, enabled),
    validate: (skillPath: string): Promise<{ valid: boolean; errors: string[] }> =>
      ipcRenderer.invoke('skills.validate', skillPath),
    getStoragePath: (): Promise<string> => ipcRenderer.invoke('skills.getStoragePath'),
    setStoragePath: (
      targetPath: string,
      migrate = true
    ): Promise<{
      success: boolean;
      path: string;
      migratedCount: number;
      skippedCount: number;
      error?: string;
    }> => ipcRenderer.invoke('skills.setStoragePath', targetPath, migrate),
    openStoragePath: (): Promise<{ success: boolean; path: string; error?: string }> =>
      ipcRenderer.invoke('skills.openStoragePath'),
  },

  plugins: {
    listCatalog: (options?: { installableOnly?: boolean }): Promise<PluginCatalogItemV2[]> =>
      ipcRenderer.invoke('plugins.listCatalog', options),
    listInstalled: (): Promise<InstalledPlugin[]> => ipcRenderer.invoke('plugins.listInstalled'),
    install: (pluginName: string): Promise<PluginInstallResultV2> =>
      ipcRenderer.invoke('plugins.install', pluginName),
    setEnabled: (pluginId: string, enabled: boolean): Promise<PluginToggleResult> =>
      ipcRenderer.invoke('plugins.setEnabled', pluginId, enabled),
    setComponentEnabled: (
      pluginId: string,
      component: PluginComponentKind,
      enabled: boolean
    ): Promise<PluginToggleResult> =>
      ipcRenderer.invoke('plugins.setComponentEnabled', pluginId, component, enabled),
    uninstall: (pluginId: string): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('plugins.uninstall', pluginId),
  },

  hubSkills: {
    list: (): Promise<HubSkillCatalogEntry[]> => ipcRenderer.invoke('hubSkills.list'),
    install: (skillId: string): Promise<{ success: boolean; skill: Skill }> =>
      ipcRenderer.invoke('hubSkills.install', skillId),
  },

  // Sandbox methods
  sandbox: {
    getStatus: (): Promise<{
      platform: string;
      mode: string;
      initialized: boolean;
      wsl?: {
        available: boolean;
        distro?: string;
        nodeAvailable?: boolean;
        version?: string;
        pythonAvailable?: boolean;
        pythonVersion?: string;
        pipAvailable?: boolean;
        claudeCodeAvailable?: boolean;
      };
      lima?: {
        available: boolean;
        instanceExists?: boolean;
        instanceRunning?: boolean;
        instanceName?: string;
        nodeAvailable?: boolean;
        version?: string;
        pythonAvailable?: boolean;
        pythonVersion?: string;
        pipAvailable?: boolean;
        claudeCodeAvailable?: boolean;
      };
      error?: string;
    }> => ipcRenderer.invoke('sandbox.getStatus'),
    checkWSL: (): Promise<{
      available: boolean;
      distro?: string;
      nodeAvailable?: boolean;
      version?: string;
      pythonAvailable?: boolean;
      pythonVersion?: string;
      pipAvailable?: boolean;
      claudeCodeAvailable?: boolean;
    }> => ipcRenderer.invoke('sandbox.checkWSL'),
    checkLima: (): Promise<{
      available: boolean;
      instanceExists?: boolean;
      instanceRunning?: boolean;
      instanceName?: string;
      nodeAvailable?: boolean;
      version?: string;
      pythonAvailable?: boolean;
      pythonVersion?: string;
      pipAvailable?: boolean;
      claudeCodeAvailable?: boolean;
    }> => ipcRenderer.invoke('sandbox.checkLima'),
    installNodeInWSL: (distro: string): Promise<boolean> =>
      ipcRenderer.invoke('sandbox.installNodeInWSL', distro),
    installPythonInWSL: (distro: string): Promise<boolean> =>
      ipcRenderer.invoke('sandbox.installPythonInWSL', distro),
    installNodeInLima: (): Promise<boolean> => ipcRenderer.invoke('sandbox.installNodeInLima'),
    installPythonInLima: (): Promise<boolean> => ipcRenderer.invoke('sandbox.installPythonInLima'),
    startLimaInstance: (): Promise<boolean> => ipcRenderer.invoke('sandbox.startLimaInstance'),
    stopLimaInstance: (): Promise<boolean> => ipcRenderer.invoke('sandbox.stopLimaInstance'),
    retrySetup: (): Promise<{ success: boolean; error?: string; result?: unknown }> =>
      ipcRenderer.invoke('sandbox.retrySetup'),
    retryLimaSetup: (): Promise<{ success: boolean; error?: string; result?: unknown }> =>
      ipcRenderer.invoke('sandbox.retryLimaSetup'),
  },

  // Logs methods
  logs: {
    getPath: (): Promise<string | null> => ipcRenderer.invoke('logs.getPath'),
    getDirectory: (): Promise<string> => ipcRenderer.invoke('logs.getDirectory'),
    getAll: (): Promise<Array<{ name: string; path: string; size: number; mtime: Date }>> =>
      ipcRenderer.invoke('logs.getAll'),
    export: (): Promise<{ success: boolean; path?: string; size?: number; error?: string }> =>
      ipcRenderer.invoke('logs.export'),
    open: (): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('logs.open'),
    clear: (): Promise<{ success: boolean; deletedCount?: number; error?: string }> =>
      ipcRenderer.invoke('logs.clear'),
    setEnabled: (
      enabled: boolean
    ): Promise<{ success: boolean; enabled?: boolean; error?: string }> =>
      ipcRenderer.invoke('logs.setEnabled', enabled),
    isEnabled: (): Promise<{ success: boolean; enabled?: boolean; error?: string }> =>
      ipcRenderer.invoke('logs.isEnabled'),
    write: (
      level: 'info' | 'warn' | 'error',
      ...args: unknown[]
    ): Promise<{ success: boolean; error?: string }> =>
      // Pass args as a single array — main expects `args: unknown[]` then spreads.
      // Spreading here would make the first string arg get character-spread in main.
      ipcRenderer.invoke('logs.write', level, args),
  },

  // Remote control methods
  remote: {
    getConfig: (): Promise<RemoteConfig> => ipcRenderer.invoke('remote.getConfig'),
    getStatus: (): Promise<{
      running: boolean;
      port?: number;
      publicUrl?: string;
      channels: Array<{ type: string; connected: boolean; error?: string }>;
      activeSessions: number;
      pendingPairings: number;
    }> => ipcRenderer.invoke('remote.getStatus'),
    setEnabled: (enabled: boolean): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('remote.setEnabled', enabled),
    updateGatewayConfig: (
      config: Partial<GatewayConfig>
    ): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('remote.updateGatewayConfig', config),
    updateFeishuConfig: (
      config: FeishuChannelConfig
    ): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('remote.updateFeishuConfig', config),
    getPairedUsers: (): Promise<PairedUser[]> => ipcRenderer.invoke('remote.getPairedUsers'),
    getPendingPairings: (): Promise<PairingRequest[]> =>
      ipcRenderer.invoke('remote.getPendingPairings'),
    approvePairing: (
      channelType: string,
      userId: string
    ): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('remote.approvePairing', channelType, userId),
    revokePairing: (
      channelType: string,
      userId: string
    ): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('remote.revokePairing', channelType, userId),
    rejectPairing: (
      channelType: string,
      userId: string
    ): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('remote.rejectPairing', channelType, userId),
    getRemoteSessions: (): Promise<RemoteSessionMapping[]> =>
      ipcRenderer.invoke('remote.getRemoteSessions'),
    clearRemoteSession: (sessionId: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('remote.clearRemoteSession', sessionId),
    getTunnelStatus: (): Promise<{
      connected: boolean;
      url: string | null;
      provider: string;
      error?: string;
    }> => ipcRenderer.invoke('remote.getTunnelStatus'),
    getWebhookUrl: (): Promise<string | null> => ipcRenderer.invoke('remote.getWebhookUrl'),
    restart: (): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('remote.restart'),
    getSlackRelayStatus: (): Promise<SlackRelayStatus | null> =>
      ipcRenderer.invoke('remote.getSlackRelayStatus'),
    setSlackRelayEnabled: (
      enabled: boolean
    ): Promise<{ success: boolean; error?: string; status: SlackRelayStatus }> =>
      ipcRenderer.invoke('remote.setSlackRelayEnabled', enabled),
    getSlackRelayConnectionLog: (): Promise<SlackRelayConnectionEvent[]> =>
      ipcRenderer.invoke('remote.getSlackRelayConnectionLog'),
    clearSlackRelayConnectionLog: (): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('remote.clearSlackRelayConnectionLog'),
  },

  schedule: {
    list: (): Promise<ScheduleTask[]> => ipcRenderer.invoke('schedule.list'),
    create: (payload: ScheduleCreateInput): Promise<ScheduleTask> =>
      ipcRenderer.invoke('schedule.create', payload),
    update: (id: string, updates: ScheduleUpdateInput): Promise<ScheduleTask | null> =>
      ipcRenderer.invoke('schedule.update', id, updates),
    delete: (id: string): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('schedule.delete', id),
    toggle: (id: string, enabled: boolean): Promise<ScheduleTask | null> =>
      ipcRenderer.invoke('schedule.toggle', id, enabled),
    runNow: (id: string): Promise<ScheduleTask | null> => ipcRenderer.invoke('schedule.runNow', id),
  },

  matter: {
    getSnapshot: (): Promise<MatterSnapshot> => ipcRenderer.invoke('matter.getSnapshot'),
    scanNow: (): Promise<MatterSnapshot> => ipcRenderer.invoke('matter.scanNow'),
    applyAction: (input: MatterItemActionInput): Promise<MatterSnapshot> =>
      ipcRenderer.invoke('matter.applyAction', input),
    prepMeeting: (meetingId: string): Promise<MatterSnapshot> =>
      ipcRenderer.invoke('matter.prepMeeting', meetingId),
    refreshMeetings: (): Promise<MatterSnapshot> => ipcRenderer.invoke('matter.refreshMeetings'),
    clearNowOrbit: (): Promise<MatterSnapshot> => ipcRenderer.invoke('matter.clearNowOrbit'),
    updateSettings: (partial: Partial<MatterRuntimeConfig>): Promise<MatterRuntimeConfig> =>
      ipcRenderer.invoke('matter.updateSettings', partial),
    clearMute: (key: string): Promise<MatterSnapshot> =>
      ipcRenderer.invoke('matter.clearMute', key),
    buildChatPrompt: (prompt: string, itemIds?: string[]): Promise<{ prompt: string }> =>
      ipcRenderer.invoke('matter.buildChatPrompt', prompt, itemIds),
    previewOpportunityReport: (opportunityId: string): Promise<OpportunityReportPreview> =>
      ipcRenderer.invoke('matter.previewOpportunityReport', opportunityId),
    reportOpportunity: (input: OpportunityReportInput): Promise<MatterSnapshot> =>
      ipcRenderer.invoke('matter.reportOpportunity', input),
    opportunityAction: (input: OpportunityActionInput): Promise<MatterSnapshot> =>
      ipcRenderer.invoke('matter.opportunityAction', input),
    buildOpportunityChatPrompt: (
      prompt: string,
      opportunityId: string
    ): Promise<{ prompt: string }> =>
      ipcRenderer.invoke('matter.buildOpportunityChatPrompt', prompt, opportunityId),
    onUpdated: (callback: (snapshot: MatterSnapshot) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, snapshot: MatterSnapshot) =>
        callback(snapshot);
      ipcRenderer.on('matter:updated', listener);
      return () => ipcRenderer.removeListener('matter:updated', listener);
    },
    onOpenDeepLink: (callback: (link: MatterOpenDeepLink) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, link: MatterOpenDeepLink) =>
        callback(link);
      ipcRenderer.on('matter:openDeepLink', listener);
      return () => ipcRenderer.removeListener('matter:openDeepLink', listener);
    },
  },

  loops: {
    list: (): Promise<LoopsSnapshot> => ipcRenderer.invoke('loops.list'),
    create: (input: LoopCreateInput): Promise<LoopsSnapshot> =>
      ipcRenderer.invoke('loops.create', input),
    update: (id: string, updates: LoopUpdateInput): Promise<LoopsSnapshot> =>
      ipcRenderer.invoke('loops.update', id, updates),
    close: (id: string): Promise<LoopsSnapshot> => ipcRenderer.invoke('loops.close', id),
    drop: (id: string): Promise<LoopsSnapshot> => ipcRenderer.invoke('loops.drop', id),
    promoteFromMatter: (matterItemId: string): Promise<LoopsSnapshot> =>
      ipcRenderer.invoke('loops.promoteFromMatter', matterItemId),
    research: (id: string): Promise<LoopsSnapshot> => ipcRenderer.invoke('loops.research', id),
    updateSettings: (partial: Partial<LoopsRuntimeConfig>): Promise<LoopsRuntimeConfig> =>
      ipcRenderer.invoke('loops.updateSettings', partial),
    onChanged: (callback: (snapshot: LoopsSnapshot) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, snapshot: LoopsSnapshot) =>
        callback(snapshot);
      ipcRenderer.on('loops:changed', listener);
      return () => ipcRenderer.removeListener('loops:changed', listener);
    },
  },

  loop: {
    start: (payload: ChatLoopStartInput): Promise<ChatLoopStatus> =>
      ipcRenderer.invoke('loop.start', payload),
    stop: (sessionId: string): Promise<ChatLoopStatus | null> =>
      ipcRenderer.invoke('loop.stop', sessionId),
    status: (sessionId: string): Promise<ChatLoopStatus | null> =>
      ipcRenderer.invoke('loop.status', sessionId),
    list: (): Promise<ChatLoopStatus[]> => ipcRenderer.invoke('loop.list'),
  },

  memory: {
    getOverview: (cwd?: string): Promise<MemoryOverview> =>
      ipcRenderer.invoke('memory.getOverview', cwd),
    search: (payload: {
      query: string;
      cwd?: string;
      sourceWorkspace?: string | null;
      scope?: MemorySearchScope;
      limit?: number;
    }): Promise<MemorySearchResult[]> => ipcRenderer.invoke('memory.search', payload),
    read: (id: string): Promise<MemoryReadResult | null> => ipcRenderer.invoke('memory.read', id),
    rebuildWorkspace: (cwd: string): Promise<{ success: boolean; workspaceKey: string }> =>
      ipcRenderer.invoke('memory.rebuildWorkspace', cwd),
    clearWorkspace: (cwd: string): Promise<{ success: boolean; workspaceKey: string }> =>
      ipcRenderer.invoke('memory.clearWorkspace', cwd),
    clearCoreMemory: (workspaceKey?: string): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('memory.clearCoreMemory', workspaceKey),
    getCoreEntries: (workspaceKey?: string): Promise<CoreMemoryListEntry[]> =>
      ipcRenderer.invoke('memory.getCoreEntries', workspaceKey),
    writeCoreEntry: (
      combinedKey: string,
      value: string,
      workspaceKey?: string
    ): Promise<CoreMemoryListEntry[]> =>
      ipcRenderer.invoke('memory.writeCoreEntry', combinedKey, value, workspaceKey),
    forgetCoreEntry: (combinedKey: string, workspaceKey?: string): Promise<CoreMemoryListEntry[]> =>
      ipcRenderer.invoke('memory.forgetCoreEntry', combinedKey, workspaceKey),
    forgetSession: (sessionId: string): Promise<void> =>
      ipcRenderer.invoke('memory.forgetSession', sessionId),
    rebuildAll: (): Promise<{ success: boolean; workspaceCount: number; sessionCount: number }> =>
      ipcRenderer.invoke('memory.rebuildAll'),
    listFiles: (): Promise<MemoryDebugFileInfo[]> => ipcRenderer.invoke('memory.listFiles'),
    readFile: (filePath: string): Promise<MemoryDebugFileContent> =>
      ipcRenderer.invoke('memory.readFile', filePath),
    inspectSession: (
      sessionId: string,
      workspaceKey?: string
    ): Promise<MemoryInspectSessionResult | null> =>
      ipcRenderer.invoke('memory.inspectSession', sessionId, workspaceKey),
    setEnabled: (enabled: boolean): Promise<{ success: boolean; enabled: boolean }> =>
      ipcRenderer.invoke('memory.setEnabled', enabled),
  },

  wiki: {
    list: () => ipcRenderer.invoke('wiki.list'),
    listTree: () => ipcRenderer.invoke('wiki.listTree'),
    search: (query: string, limit?: number) => ipcRenderer.invoke('wiki.search', query, limit),
    get: (id: string) => ipcRenderer.invoke('wiki.get', id),
    getByPath: (pagePath: string) => ipcRenderer.invoke('wiki.getByPath', pagePath),
    update: (payload: { id: string; body: string; title?: string }) =>
      ipcRenderer.invoke('wiki.update', payload),
    count: () => ipcRenderer.invoke('wiki.count'),
  },

  summaryTree: {
    getGraph: (options?: { includeSourceLeaves?: boolean }) =>
      ipcRenderer.invoke('summaryTree.getGraph', options),
    stats: () => ipcRenderer.invoke('summaryTree.stats'),
    build: () => ipcRenderer.invoke('summaryTree.build'),
    reset: () => ipcRenderer.invoke('summaryTree.reset'),
    getNode: (id: string) => ipcRenderer.invoke('summaryTree.getNode', id),
    getVaultPath: () => ipcRenderer.invoke('summaryTree.getVaultPath'),
  },

  checkpoints: {
    list: (limit?: number) => ipcRenderer.invoke('checkpoints.list', limit),
    get: (id: string) => ipcRenderer.invoke('checkpoints.get', id),
    resume: (id: string) => ipcRenderer.invoke('checkpoints.resume', id),
    cancel: (id: string) => ipcRenderer.invoke('checkpoints.cancel', id),
  },

  workflows: {
    list: () => ipcRenderer.invoke('workflows.list'),
    get: (id: string) => ipcRenderer.invoke('workflows.get', id),
    create: (payload: unknown) => ipcRenderer.invoke('workflows.create', payload),
    update: (id: string, updates: unknown) => ipcRenderer.invoke('workflows.update', id, updates),
    delete: (id: string) => ipcRenderer.invoke('workflows.delete', id),
    propose: (description: string, binding?: unknown) =>
      ipcRenderer.invoke('workflows.propose', description, binding),
    focus: (id: string | null) => ipcRenderer.invoke('workflows.focus', id),
    revise: (id: string, instruction: string) =>
      ipcRenderer.invoke('workflows.revise', id, instruction),
    run: (id: string, options?: { confirmDraft?: boolean }) =>
      ipcRenderer.invoke('workflows.run', id, options),
    listRuns: (workflowId: string, limit?: number) =>
      ipcRenderer.invoke('workflows.listRuns', workflowId, limit),
    listAllRuns: (limit?: number) => ipcRenderer.invoke('workflows.listAllRuns', limit),
    getRun: (runId: string) => ipcRenderer.invoke('workflows.getRun', runId),
    retryFromStep: (payload: { runId: string; nodeId: string }) =>
      ipcRenderer.invoke('workflows.retryFromStep', payload),
    previewCapture: (sessionId: string) =>
      ipcRenderer.invoke('workflows.previewCapture', sessionId),
    captureFromSession: (sessionId: string) =>
      ipcRenderer.invoke('workflows.captureFromSession', sessionId),
    submitInput: (payload: { runId: string; nodeId: string; answers: Record<string, string> }) =>
      ipcRenderer.invoke('workflows.submitInput', payload),
    cancelInput: (payload: { runId: string; nodeId: string }) =>
      ipcRenderer.invoke('workflows.cancelInput', payload),
    onRunProgress: (
      callback: (event: import('../shared/workflows').WorkflowRunProgressEvent) => void
    ): (() => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: import('../shared/workflows').WorkflowRunProgressEvent
      ) => callback(payload);
      ipcRenderer.on('workflows:run-progress', listener);
      return () => ipcRenderer.removeListener('workflows:run-progress', listener);
    },
    onInputRequest: (
      callback: (event: import('../shared/workflows').WorkflowInputRequestEvent) => void
    ): (() => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: import('../shared/workflows').WorkflowInputRequestEvent
      ) => callback(payload);
      ipcRenderer.on('workflows:input-request', listener);
      return () => ipcRenderer.removeListener('workflows:input-request', listener);
    },
    onChanged: (callback: (event: { id: string; deleted?: boolean }) => void): (() => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: { id: string; deleted?: boolean }
      ) => callback(payload);
      ipcRenderer.on('workflows:changed', listener);
      return () => ipcRenderer.removeListener('workflows:changed', listener);
    },
  },

  meetings: {
    getOverview: (): Promise<MeetingOverview> => ipcRenderer.invoke('meetings.getOverview'),
    setEnabled: (enabled: boolean): Promise<{ success: boolean; enabled: boolean }> =>
      ipcRenderer.invoke('meetings.setEnabled', enabled),
    start: (
      title?: string,
      options?: {
        liveAssist?: boolean;
        liveAssistInstructions?: string;
        memoryWorkspaceKey?: string;
      }
    ): Promise<MeetingSession> => ipcRenderer.invoke('meetings.start', title, options),
    setLiveAssist: (payload: {
      enabled: boolean;
      instructions?: string;
      focusChat?: boolean;
    }): Promise<MeetingLiveAssistStatus> => ipcRenderer.invoke('meetings.setLiveAssist', payload),
    getLiveAssist: (): Promise<MeetingLiveAssistStatus> =>
      ipcRenderer.invoke('meetings.getLiveAssist'),
    stop: (): Promise<MeetingSession | null> => ipcRenderer.invoke('meetings.stop'),
    getStatus: (): Promise<MeetingCaptureStatus> => ipcRenderer.invoke('meetings.getStatus'),
    reportCaptureError: (error: string): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('meetings.reportCaptureError', error),
    createRealtimeTranscriptionSession: (): Promise<{ clientSecret: string }> =>
      ipcRenderer.invoke('meetings.createRealtimeTranscriptionSession'),
    getSttProviderConfig: (): Promise<{
      requested: 'openai' | 'apple';
      platform: string;
      appleSupported: boolean;
    }> => ipcRenderer.invoke('meetings.getSttProviderConfig'),
    requestAppleSpeechAccess: (): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('meetings.requestAppleSpeechAccess'),
    appleTranscription: {
      start: (meetingId: string): Promise<{ success: boolean }> =>
        ipcRenderer.invoke('meetings.appleTranscription.start', meetingId),
      stop: (): Promise<{ success: boolean }> =>
        ipcRenderer.invoke('meetings.appleTranscription.stop'),
      pushPcm: (chunk: ArrayBuffer): void =>
        ipcRenderer.send('meetings.appleTranscription.pcm', new Uint8Array(chunk)),
    },
    appendRealtimeSegment: (payload: {
      meetingId: string;
      text: string;
      itemId?: string;
      startedAt?: number;
      endedAt?: number;
    }): Promise<{ accepted: boolean; text?: string }> =>
      ipcRenderer.invoke('meetings.appendRealtimeSegment', payload),
    appendRealtimeTranscriptPreview: (payload: {
      meetingId: string;
      itemId?: string;
      partialText: string;
    }): Promise<{ accepted: boolean }> =>
      ipcRenderer.invoke('meetings.appendRealtimeTranscriptPreview', payload),
    list: (): Promise<MeetingListItem[]> => ipcRenderer.invoke('meetings.list'),
    get: (id: string): Promise<MeetingSession | null> => ipcRenderer.invoke('meetings.get', id),
    search: (query: string, limit?: number): Promise<MeetingListItem[]> =>
      ipcRenderer.invoke('meetings.search', query, limit),
    delete: (id: string): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('meetings.delete', id),
    clearAll: (): Promise<{ success: boolean; deleted: number }> =>
      ipcRenderer.invoke('meetings.clearAll'),
    requestMicrophoneAccess: (): Promise<{
      permissions: MeetingPermissionStatus;
      requestedMicrophone: boolean;
      requestedScreen: boolean;
    }> => ipcRenderer.invoke('meetings.requestMicrophoneAccess'),
    requestCapturePermissions: (): Promise<{
      permissions: MeetingPermissionStatus;
      requestedMicrophone: boolean;
      requestedScreen: boolean;
    }> => ipcRenderer.invoke('meetings.requestCapturePermissions'),
    getPermissions: (): Promise<MeetingPermissionStatus> =>
      ipcRenderer.invoke('meetings.getPermissions'),
    onStatus: (callback: (status: MeetingCaptureStatus) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, status: MeetingCaptureStatus) =>
        callback(status);
      ipcRenderer.on('meetings:status', listener);
      return () => ipcRenderer.removeListener('meetings:status', listener);
    },
    onSegment: (
      callback: (payload: {
        meetingId: string;
        segment: MeetingSegment;
        liveTranscript: string;
      }) => void
    ): (() => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: { meetingId: string; segment: MeetingSegment; liveTranscript: string }
      ) => callback(payload);
      ipcRenderer.on('meetings:segment', listener);
      return () => ipcRenderer.removeListener('meetings:segment', listener);
    },
    onNotesReady: (callback: (meeting: MeetingSession) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, meeting: MeetingSession) =>
        callback(meeting);
      ipcRenderer.on('meetings:notesReady', listener);
      return () => ipcRenderer.removeListener('meetings:notesReady', listener);
    },
    onDetected: (
      callback: (payload: { apps: string[]; newlyDetected: string[] }) => void
    ): (() => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: { apps: string[]; newlyDetected: string[] }
      ) => callback(payload);
      ipcRenderer.on('meetings:detected', listener);
      return () => ipcRenderer.removeListener('meetings:detected', listener);
    },
    onRequestAutoStart: (callback: () => void): (() => void) => {
      const listener = () => callback();
      ipcRenderer.on('meetings:requestAutoStart', listener);
      return () => ipcRenderer.removeListener('meetings:requestAutoStart', listener);
    },
    onRequestAutoStop: (callback: () => void): (() => void) => {
      const listener = () => callback();
      ipcRenderer.on('meetings:requestAutoStop', listener);
      return () => ipcRenderer.removeListener('meetings:requestAutoStop', listener);
    },
    onLocalSttActivated: (callback: () => void): (() => void) => {
      const listener = () => callback();
      ipcRenderer.on('meetings:localSttActivated', listener);
      return () => ipcRenderer.removeListener('meetings:localSttActivated', listener);
    },
    onLocalSttDeactivated: (callback: () => void): (() => void) => {
      const listener = () => callback();
      ipcRenderer.on('meetings:localSttDeactivated', listener);
      return () => ipcRenderer.removeListener('meetings:localSttDeactivated', listener);
    },
    onOpenSettings: (callback: () => void): (() => void) => {
      const listener = () => callback();
      ipcRenderer.on('meetings:openSettings', listener);
      return () => ipcRenderer.removeListener('meetings:openSettings', listener);
    },
    reportAutoStartResult: (result: {
      ok: boolean;
      error?: string;
    }): Promise<{ success: boolean }> => ipcRenderer.invoke('meetings.autoStartResult', result),
  },

  references: {
    getStatus: (): Promise<ExternalReferenceConnectorStatus> =>
      ipcRenderer.invoke('references.getStatus'),
    search: (payload: {
      source: ExternalReferenceSource;
      query: string;
    }): Promise<ExternalReferenceSearchResult> => ipcRenderer.invoke('references.search', payload),
    resolve: (payload: {
      source: ExternalReferenceSource;
      externalId: string;
      title?: string;
      url?: string;
      meta?: Record<string, string>;
    }): Promise<ExternalReferenceResolveResult> =>
      ipcRenderer.invoke('references.resolve', payload),
    lookupUrl: (url: string): Promise<ExternalReferenceSearchItem | null> =>
      ipcRenderer.invoke('references.lookupUrl', url),
  },

  knowledge: {
    list: (refs: KnowledgeScopeRef[]): Promise<KnowledgeSource[]> =>
      ipcRenderer.invoke('knowledge.list', refs),
    addFiles: (payload: KnowledgeAddFilesPayload): Promise<KnowledgeSource[]> =>
      ipcRenderer.invoke('knowledge.addFiles', payload),
    addReference: (payload: KnowledgeAddReferencePayload): Promise<KnowledgeSource> =>
      ipcRenderer.invoke('knowledge.addReference', payload),
    refresh: (id: string): Promise<KnowledgeSource | null> =>
      ipcRenderer.invoke('knowledge.refresh', id),
    remove: (id: string): Promise<boolean> => ipcRenderer.invoke('knowledge.remove', id),
    onChanged: (callback: (event: KnowledgeSourcesChangedEvent) => void): (() => void) => {
      const listener = (_: Electron.IpcRendererEvent, event: KnowledgeSourcesChangedEvent) =>
        callback(event);
      ipcRenderer.on('knowledge:changed', listener);
      return () => ipcRenderer.removeListener('knowledge:changed', listener);
    },
  },

  dictation: {
    createRealtimeSession: (payload?: {
      targetLanguage?: string;
    }): Promise<{ clientSecret: string }> =>
      ipcRenderer.invoke('dictation.createRealtimeSession', payload),
    appleTranscription: {
      start: (): Promise<{ success: boolean }> =>
        ipcRenderer.invoke('dictation.appleTranscription.start'),
      stop: (): Promise<{ success: boolean }> =>
        ipcRenderer.invoke('dictation.appleTranscription.stop'),
      pushPcm: (chunk: ArrayBuffer): void =>
        ipcRenderer.send('meetings.appleTranscription.pcm', new Uint8Array(chunk)),
    },
    onApplePartial: (callback: (payload: { text: string }) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: { text: string }) =>
        callback(payload);
      ipcRenderer.on('dictation:applePartial', listener);
      return () => ipcRenderer.removeListener('dictation:applePartial', listener);
    },
    onAppleFinal: (callback: (payload: { text: string }) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: { text: string }) =>
        callback(payload);
      ipcRenderer.on('dictation:appleFinal', listener);
      return () => ipcRenderer.removeListener('dictation:appleFinal', listener);
    },
    onAppleError: (callback: (payload: { message: string }) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: { message: string }) =>
        callback(payload);
      ipcRenderer.on('dictation:appleError', listener);
      return () => ipcRenderer.removeListener('dictation:appleError', listener);
    },
  },

  voiceButtons: {
    getConfig: (): Promise<VoiceButtonsConfig> => ipcRenderer.invoke('voiceButtons.getConfig'),
    updateConfig: (partial: Partial<VoiceButtonsConfig>): Promise<VoiceButtonsConfig> =>
      ipcRenderer.invoke('voiceButtons.updateConfig', partial),
    list: (): Promise<VoiceButton[]> => ipcRenderer.invoke('voiceButtons.list'),
    save: (draft: VoiceButtonDraft): Promise<VoiceButton> =>
      ipcRenderer.invoke('voiceButtons.save', draft),
    delete: (id: string): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('voiceButtons.delete', id),
    reorder: (ids: string[]): Promise<VoiceButton[]> =>
      ipcRenderer.invoke('voiceButtons.reorder', ids),
    duplicate: (id: string): Promise<VoiceButton> =>
      ipcRenderer.invoke('voiceButtons.duplicate', id),
    listDictionary: (): Promise<VoiceDictionaryEntry[]> =>
      ipcRenderer.invoke('voiceButtons.dictionary.list'),
    replaceDictionary: (
      entries: Array<Pick<VoiceDictionaryEntry, 'term' | 'replacement'>>
    ): Promise<VoiceDictionaryEntry[]> =>
      ipcRenderer.invoke('voiceButtons.dictionary.replace', entries),
    listSnippets: (): Promise<VoiceSnippet[]> => ipcRenderer.invoke('voiceButtons.snippets.list'),
    replaceSnippets: (
      entries: Array<Pick<VoiceSnippet, 'trigger' | 'expansion'>>
    ): Promise<VoiceSnippet[]> => ipcRenderer.invoke('voiceButtons.snippets.replace', entries),
    listHistory: (): Promise<VoiceHistoryEntry[]> =>
      ipcRenderer.invoke('voiceButtons.history.list'),
    clearHistory: (): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('voiceButtons.history.clear'),
    process: (payload: {
      buttonId: string;
      rawText: string;
      audioMs: number;
    }): Promise<VoiceProcessResult> => ipcRenderer.invoke('voiceButtons.process', payload),
    appleStart: (): Promise<{ success: boolean }> => ipcRenderer.invoke('voiceButtons.appleStart'),
    appleStop: (): Promise<{ success: boolean }> => ipcRenderer.invoke('voiceButtons.appleStop'),
    systemPaste: (
      text: string
    ): Promise<{ success: true } | { success: false; reason: 'accessibility' | 'failed' }> =>
      ipcRenderer.invoke('voiceButtons.system.paste', text),
    systemSessionEnded: (): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('voiceButtons.system.sessionEnded'),
    getSystemStatus: (): Promise<{
      supported: boolean;
      holdToTalk: boolean;
      active: boolean;
      helperRunning: boolean;
    }> => ipcRenderer.invoke('voiceButtons.system.getStatus'),
    onSystemStart: (callback: (payload: { mode: 'hold' | 'toggle' }) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: { mode: 'hold' | 'toggle' }) =>
        callback(payload);
      ipcRenderer.on('voiceButtons:systemStart', listener);
      return () => ipcRenderer.removeListener('voiceButtons:systemStart', listener);
    },
    onSystemStop: (callback: () => void): (() => void) => {
      const listener = () => callback();
      ipcRenderer.on('voiceButtons:systemStop', listener);
      return () => ipcRenderer.removeListener('voiceButtons:systemStop', listener);
    },
  },

  snap: {
    getPendingState: (): Promise<ScreenSnapComposerState | null> =>
      ipcRenderer.invoke('snap.getPendingState'),
    onImage: (callback: (state: ScreenSnapComposerState) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: ScreenSnapComposerState) =>
        callback(state);
      ipcRenderer.on('snap:image', listener);
      return () => ipcRenderer.removeListener('snap:image', listener);
    },
    setMode: (mode: ScreenSnapMode): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('snap.setMode', mode),
    generate: (request: ScreenSnapGenerateRequest): Promise<ScreenSnapGenerateResult> =>
      ipcRenderer.invoke('snap.generate', request),
    cancelGenerate: (): Promise<{ success: boolean }> => ipcRenderer.invoke('snap.cancelGenerate'),
    onGenerateDelta: (callback: (text: string) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, text: string) => callback(text);
      ipcRenderer.on('snap:generateDelta', listener);
      return () => ipcRenderer.removeListener('snap:generateDelta', listener);
    },
    insert: (text: string): Promise<ScreenSnapInsertResult> =>
      ipcRenderer.invoke('snap.insert', text),
    openAccessibilitySettings: (): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('snap.openAccessibilitySettings'),
    requestKeyboard: (): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('snap.requestKeyboard'),
    startChat: (
      payload: ScreenSnapSubmitPayload,
      options?: ScreenSnapStartChatOptions
    ): Promise<ScreenSnapChatResult> => ipcRenderer.invoke('snap.startChat', payload, options),
    continueChat: (text: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('snap.continueChat', text),
    openInGrowthOS: (): Promise<{ success: boolean }> => ipcRenderer.invoke('snap.openInGrowthOS'),
    takePendingOpen: (): Promise<string | null> => ipcRenderer.invoke('snap.takePendingOpen'),
    setLayout: (layout: ScreenSnapLayout): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('snap.setLayout', layout),
    onSessionEvent: (callback: (event: ScreenSnapSessionEvent) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, event: ScreenSnapSessionEvent) =>
        callback(event);
      ipcRenderer.on('snap:sessionEvent', listener);
      return () => ipcRenderer.removeListener('snap:sessionEvent', listener);
    },
    cancel: (): Promise<{ success: boolean }> => ipcRenderer.invoke('snap.cancel'),
    getShortcut: (): Promise<{ shortcut: string | null; supported: boolean }> =>
      ipcRenderer.invoke('snap.getShortcut'),
    setShortcut: (shortcut: string | null): Promise<ScreenSnapShortcutResult> =>
      ipcRenderer.invoke('snap.setShortcut', shortcut),
    getWiggle: (): Promise<{ enabled: boolean }> => ipcRenderer.invoke('snap.getWiggle'),
    setWiggle: (enabled: boolean): Promise<{ enabled: boolean }> =>
      ipcRenderer.invoke('snap.setWiggle', enabled),
    trigger: (): Promise<{ success: boolean }> => ipcRenderer.invoke('snap.trigger'),
  },

  voice: {
    getOverlayInit: (): Promise<VoiceOverlayInit> => ipcRenderer.invoke('voice.getOverlayInit'),
    createSession: (): Promise<VoiceSessionCredentials> =>
      ipcRenderer.invoke('voice.createSession'),
    runAction: (name: string, args: unknown): Promise<VoiceActionResult> =>
      ipcRenderer.invoke('voice.runAction', name, args),
    sessionEnded: (): Promise<{ success: boolean }> => ipcRenderer.invoke('voice.sessionEnded'),
    onStop: (callback: () => void): (() => void) => {
      const listener = () => callback();
      ipcRenderer.on('voice:stop', listener);
      return () => ipcRenderer.removeListener('voice:stop', listener);
    },
    trigger: (): Promise<{ success: boolean }> => ipcRenderer.invoke('voice.trigger', 'settings'),
    stop: (): Promise<{ success: boolean }> => ipcRenderer.invoke('voice.stop'),
    getHotkey: (): Promise<{ hotkey: string | null; supported: boolean }> =>
      ipcRenderer.invoke('voice.getHotkey'),
    setHotkey: (hotkey: string | null): Promise<ScreenSnapShortcutResult> =>
      ipcRenderer.invoke('voice.setHotkey', hotkey),
    openMicrophoneSettings: (): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('voice.openMicrophoneSettings'),
    addSiriShortcut: (): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('voice.addSiriShortcut'),
    getConfig: (): Promise<VoiceControlConfig> => ipcRenderer.invoke('voice.getConfig'),
    updateConfig: (partial: Partial<VoiceControlConfig>): Promise<VoiceControlConfig> =>
      ipcRenderer.invoke('voice.updateConfig', partial),
    onDraft: (callback: (update: VoiceDraftUpdate) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, update: VoiceDraftUpdate) =>
        callback(update);
      ipcRenderer.on('voice:draft', listener);
      return () => ipcRenderer.removeListener('voice:draft', listener);
    },
    copyDraft: (text: string): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('voice.copyDraft', text),
    dismissDraft: (): Promise<{ success: boolean }> => ipcRenderer.invoke('voice.dismissDraft'),
    noteTurn: (role: 'user' | 'assistant', text: string): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('voice.noteTurn', role, text),
    onProgress: (callback: (text: string) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, text: string) => callback(text);
      ipcRenderer.on('voice:progress', listener);
      return () => ipcRenderer.removeListener('voice:progress', listener);
    },
  },

  permissions: {
    listSessionAlwaysAllow: (sessionId: string): Promise<string[]> =>
      ipcRenderer.invoke('permissions.listSessionAlwaysAllow', sessionId),
    clearSessionAlwaysAllow: (sessionId: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('permissions.clearSessionAlwaysAllow', sessionId),
    setToolRule: (payload: {
      tool: string;
      action: 'allow' | 'deny' | 'ask';
      sessionId?: string;
    }): Promise<{
      success: boolean;
      error?: string;
      permissionRules?: import('../renderer/types').PermissionRule[];
    }> => ipcRenderer.invoke('permissions.setToolRule', payload),
  },
});

// Type declaration for the renderer process
declare global {
  interface Window {
    electronAPI: {
      send: (event: ClientEvent) => void;
      on: (callback: (event: ServerEvent) => void) => () => void;
      invoke: <T>(event: ClientEvent) => Promise<T>;
      session: {
        compact: (
          sessionId: string,
          customInstructions?: string
        ) => Promise<{
          summary: string;
          firstKeptEntryId: string;
          tokensBefore: number;
          details?: unknown;
        } | null>;
        getContextUsage: (sessionId: string) => Promise<{
          tokens: number | null;
          contextWindow: number;
          percent: number | null;
        } | null>;
        searchChats: (
          query: string,
          limit?: number,
          options?: { scope?: ChatSearchScope; activeDivision?: ActiveDivision | null }
        ) => Promise<ChatSearchHit[]>;
        export: (
          sessionId: string
        ) => Promise<{ success: boolean; path?: string; error?: string; cancelled?: boolean }>;
        import: (destination?: SessionDivisionFields) => Promise<{
          success: boolean;
          session?: Session;
          sessions?: Session[];
          importedCount?: number;
          skippedCount?: number;
          memoryMerged?: boolean;
          memoryPresent?: boolean;
          memoryChanged?: boolean;
          source?: string;
          error?: string;
          cancelled?: boolean;
        }>;
        move: (
          sessionId: string,
          destination: SessionDivisionFields
        ) => Promise<{ success: boolean; session?: Session; error?: string }>;
        exportAll: (options?: { includeMemory?: boolean }) => Promise<{
          success: boolean;
          path?: string;
          chatCount?: number;
          includesMemory?: boolean;
          error?: string;
          cancelled?: boolean;
        }>;
        importAll: (options?: { includeMemory?: boolean }) => Promise<{
          success: boolean;
          sessions?: Session[];
          importedCount?: number;
          skippedCount?: number;
          memoryPresent?: boolean;
          memoryMerged?: boolean;
          memoryChanged?: boolean;
          source?: string;
          error?: string;
          cancelled?: boolean;
        }>;
      };
      collab: {
        shareSession: (
          sessionId: string
        ) => Promise<{ success: boolean; roomId?: string; inviteToken?: string; error?: string }>;
        joinSession: (
          inviteToken: string
        ) => Promise<{ success: boolean; sessionId?: string; roomId?: string; error?: string }>;
        leaveSession: (sessionId: string) => Promise<{ success: boolean; error?: string }>;
        getState: (
          sessionId: string
        ) => Promise<import('../shared/collab/types').CollabRoomState | null>;
        acquireTurn: (sessionId: string) => Promise<{
          success: boolean;
          state?: import('../shared/collab/types').CollabRoomState | null;
          error?: string;
        }>;
        releaseTurn: (sessionId: string) => Promise<{
          success: boolean;
          state?: import('../shared/collab/types').CollabRoomState | null;
          error?: string;
        }>;
        onState: (
          callback: (state: import('../shared/collab/types').CollabRoomState) => void
        ) => () => void;
        onAwareness: (
          callback: (payload: import('../shared/collab/types').CollabAwarenessEvent) => void
        ) => () => void;
      };
      sharedDocs: {
        shareArtifact: (input: {
          sessionId: string;
          cwd: string;
          localPath: string;
          title?: string;
          permission?: 'view' | 'edit';
        }) => Promise<{
          success: boolean;
          doc?: import('../shared/shared-docs/types').SharedDocWithAccess;
          inviteToken?: string;
          error?: string;
        }>;
        list: (
          sessionId: string,
          cwd?: string
        ) => Promise<{
          success: boolean;
          docs?: import('../shared/shared-docs/types').SharedDocWithAccess[];
          error?: string;
        }>;
        open: (input: {
          sessionId: string;
          cwd: string;
          docId: string;
          doc?: import('../shared/shared-docs/types').SharedDocWithAccess;
        }) => Promise<{
          success: boolean;
          doc?: import('../shared/shared-docs/types').SharedDocWithAccess;
          localPath?: string;
          error?: string;
        }>;
        refresh: (input: { sessionId: string; cwd: string; docId: string }) => Promise<{
          success: boolean;
          refreshed?: boolean;
          s3UpdatedAt?: string;
          localPath?: string;
          error?: string;
        }>;
        restoreFromS3: (input: { sessionId: string; cwd: string; docId: string }) => Promise<{
          success: boolean;
          s3UpdatedAt?: string;
          localPath?: string;
          backupPath?: string;
          error?: string;
        }>;
        push: (input: { sessionId: string; cwd: string; localPath: string }) => Promise<{
          success: boolean;
          doc?: import('../shared/shared-docs/types').SharedDocWithAccess;
          error?: string;
        }>;
        join: (inviteToken: string) => Promise<{
          success: boolean;
          doc?: import('../shared/shared-docs/types').SharedDocWithAccess;
          error?: string;
        }>;
        createInvite: (input: {
          docId: string;
          permission: 'view' | 'edit';
          sessionId: string;
        }) => Promise<{
          success: boolean;
          docId?: string;
          permission?: import('../shared/shared-docs/types').SharedDocPermission;
          inviteToken?: string;
          error?: string;
        }>;
        createS3Link: (input: {
          sessionId: string;
          cwd: string;
          localPath: string;
          docId?: string;
          title?: string;
          expiresInSec?: number;
        }) => Promise<{
          success: boolean;
          url?: string;
          expiresAt?: string;
          doc?: import('../shared/shared-docs/types').SharedDocWithAccess;
          error?: string;
        }>;
        getLink: (input: { sessionId: string; localPath: string }) => Promise<{
          success: boolean;
          link?: {
            doc_id: string;
            local_path: string;
            s3_key: string;
            s3_updated_at: string;
            permission: string;
            session_id: string;
            title: string;
            kind: string;
            updated_at: number;
          };
          error?: string;
        }>;
        onSync: (
          callback: (payload: import('../shared/shared-docs/types').SharedDocsSyncEvent) => void
        ) => () => void;
        lock: {
          watch: (input: { docId: string; canEdit: boolean; sessionId?: string }) => Promise<{
            success: boolean;
            state?: import('../shared/shared-docs/lock-types').SharedDocLockState;
            error?: string;
          }>;
          unwatch: (input: { docId: string; canEdit: boolean }) => Promise<{
            success: boolean;
            error?: string;
          }>;
          getState: (docId: string) => Promise<{
            success: boolean;
            state?: import('../shared/shared-docs/lock-types').SharedDocLockState | null;
            error?: string;
          }>;
          acquire: (docId: string) => Promise<{
            success: boolean;
            state?: import('../shared/shared-docs/lock-types').SharedDocLockState;
            error?: string;
          }>;
          release: (docId: string) => Promise<{
            success: boolean;
            state?: import('../shared/shared-docs/lock-types').SharedDocLockState | null;
            error?: string;
          }>;
          onState: (
            callback: (state: import('../shared/shared-docs/lock-types').SharedDocLockState) => void
          ) => () => void;
        };
      };
      platform: NodeJS.Platform;
      getSystemTheme: () => Promise<{ shouldUseDarkColors: boolean }>;
      getVersion: () => Promise<string>;
      updater: {
        getStatus: () => Promise<UpdaterStatus>;
        check: () => Promise<UpdaterStatus>;
        quitAndInstall: () => Promise<{ success: boolean; error?: string }>;
        downloadInstaller: () => Promise<ManualUpdateDownloadResult>;
        onStatus: (callback: (status: UpdaterStatus) => void) => () => void;
      };
      whatsNew: {
        getPending: () => Promise<WhatsNewPayload | null>;
        markSeen: () => Promise<{ success: boolean; error?: string }>;
      };
      auth: {
        getStatus: () => Promise<AuthStatusResponse>;
        getHubOAuthRedirectUrl: () => Promise<string>;
        getOAuthDebug: (rendererRedirectUrl?: string) => Promise<AuthOAuthDebugInfo>;
        startGoogleLogin: () => Promise<AuthStatusResponse & { success: boolean; error?: string }>;
        me: () => Promise<{ success: boolean; user?: AuthUser; error?: string; code?: string }>;
        getAvatarDataUrl: (
          imageUrl?: string
        ) => Promise<{ success: boolean; dataUrl: string | null; code?: string }>;
        logout: () => Promise<{ success: boolean }>;
        refresh: () => Promise<
          AuthStatusResponse & { success: boolean; error?: string; code?: string }
        >;
        submitOAuthCode: (
          code: string,
          redirectUri: string
        ) => Promise<{ success: boolean; error?: string; pending?: boolean }>;
        onChanged: (callback: (status: AuthStatusResponse) => void) => () => void;
      };
      hub: {
        listAllocatedProjects: (forceRefresh?: boolean) => Promise<{
          success: boolean;
          projects: AllocatedHubProject[];
          error?: string;
          code?: string;
        }>;
        getUserAiBudget: (forceRefresh?: boolean) => Promise<{
          success: boolean;
          budget?: import('../shared/fe-budget-gate').HubUserAiBudgetSnapshot;
          error?: string;
          code?: string;
        }>;
        getProjectAiBudget: (
          projectId: string,
          forceRefresh?: boolean
        ) => Promise<{
          success: boolean;
          budget?: import('../shared/fe-budget-gate').HubUserAiBudgetSnapshot;
          error?: string;
          code?: string;
        }>;
        onUsage: (
          callback: (snapshot: import('../shared/fe-budget-gate').HubUsageMeterSnapshot) => void
        ) => () => void;
      };
      launchpad: {
        getProjectBudget: (
          projectId: number,
          forceRefresh?: boolean
        ) => Promise<{
          success: boolean;
          budget?: import('../shared/fe-budget-gate').LaunchPadProjectBudget;
          error?: string;
          code?: string;
        }>;
      };
      projects: {
        listUnified: (forceRefresh?: boolean) => Promise<{
          success: boolean;
          projects: UnifiedCompanyProject[];
          hubError?: string;
          launchpadError?: string;
          error?: string;
          code?: string;
        }>;
      };
      folders: {
        list: () => Promise<{ success: boolean; folders: PersonalFolder[]; error?: string }>;
        create: (
          name: string,
          instructions?: string | null
        ) => Promise<{ success: boolean; folder?: PersonalFolder; error?: string }>;
        rename: (
          id: string,
          name: string
        ) => Promise<{ success: boolean; folder?: PersonalFolder; error?: string }>;
        delete: (id: string) => Promise<{ success: boolean; error?: string }>;
      };
      openExternal: (url: string) => Promise<boolean>;
      showItemInFolder: (filePath: string, cwd?: string) => Promise<boolean>;
      openPath: (filePath: string, cwd?: string) => Promise<{ success: boolean; error?: string }>;
      selectFiles: () => Promise<
        Array<{
          path: string;
          name: string;
          size: number;
          mimeType: string;
          dataUrl?: string;
        }>
      >;
      files: {
        readAsDataUrl: (
          filePath: string
        ) => Promise<{ success: boolean; dataUrl?: string; size?: number; error?: string }>;
      };
      image: {
        saveToDisk: (payload: {
          base64: string;
          mediaType: string;
          defaultFileName?: string;
        }) => Promise<{ success: boolean; cancelled?: boolean; error?: string; path?: string }>;
      };
      artifacts: {
        listRecentFiles: (
          cwd: string,
          sinceMs: number,
          limit?: number
        ) => Promise<Array<{ path: string; modifiedAt: number; size: number }>>;
        readTextFile: (
          filePath: string,
          cwd?: string
        ) => Promise<{ success: boolean; content?: string; error?: string }>;
      };
      config: {
        get: () => Promise<AppConfig>;
        getPresets: () => Promise<ProviderPresets>;
        save: (config: Partial<AppConfig>) => Promise<{ success: boolean; config: AppConfig }>;
        createSet: (payload: CreateSetPayload) => Promise<{ success: boolean; config: AppConfig }>;
        renameSet: (payload: {
          id: string;
          name: string;
        }) => Promise<{ success: boolean; config: AppConfig }>;
        deleteSet: (payload: { id: string }) => Promise<{ success: boolean; config: AppConfig }>;
        switchSet: (payload: { id: string }) => Promise<{ success: boolean; config: AppConfig }>;
        isConfigured: () => Promise<boolean>;
        test: (config: ApiTestInput) => Promise<ApiTestResult>;
        listModels: (payload: {
          provider: AppConfig['provider'];
          apiKey: string;
          baseUrl?: string;
        }) => Promise<ProviderModelInfo[]>;
        listBackendModels: (options?: {
          usable?: boolean;
          forceRefresh?: boolean;
        }) => Promise<import('../shared/backend-config').BackendModelInfo[]>;
        listYorkLlmModels: () => Promise<ProviderModelInfo[]>;
        listAppleLlmModels: () => Promise<ProviderModelInfo[]>;
        getAppleLlmStatus: () => Promise<import('../shared/apple-llm-config').AppleLlmStatus>;
        ensureAppleLlmServer: () => Promise<import('../shared/apple-llm-config').AppleLlmStatus>;
        diagnose: (input: DiagnosticInput) => Promise<DiagnosticResult>;
        discoverLocal: (payload?: { baseUrl?: string }) => Promise<LocalOllamaDiscoveryResult>;
      };
      yorkLlm: {
        getQueueSnapshot: () => Promise<import('../shared/york-llm-config').YorkLlmGateSnapshot>;
      };
      window: {
        minimize: () => void;
        maximize: () => void;
        close: () => void;
      };
      mcp: {
        getServers: () => Promise<McpServerConfig[]>;
        getServersForSettings: () => Promise<McpServerConfig[]>;
        getServer: (serverId: string) => Promise<McpServerConfig | undefined>;
        saveServer: (config: McpServerConfig) => Promise<{ success: boolean; error?: string }>;
        deleteServer: (serverId: string) => Promise<{ success: boolean; error?: string }>;
        getTools: () => Promise<McpTool[]>;
        getServerStatus: () => Promise<McpServerStatus[]>;
        getToolsReadyState: () => Promise<McpToolsReadyState>;
        getPresets: () => Promise<McpPresetsMap>;
        connectServer: (serverId: string) => Promise<{ success: boolean; error?: string }>;
        disconnectServer: (serverId: string) => Promise<{ success: boolean; error?: string }>;
        reconnectServer: (serverId: string) => Promise<{ success: boolean; error?: string }>;
      };
      connectors: {
        getStatus: () => Promise<ConnectorStatus[]>;
        connect: (
          connectorId: ConnectorId
        ) => Promise<{ success: boolean; status?: ConnectorStatus; error?: string }>;
        disconnect: (connectorId: ConnectorId) => Promise<{ success: boolean; error?: string }>;
      };
      skills: {
        getAll: () => Promise<Skill[]>;
        rankForQuery: (payload: {
          query: string;
          skills: Array<{ name: string; description?: string }>;
        }) => Promise<{ names: string[]; source: 'jev' | 'lexical' }>;
        install: (skillPath: string) => Promise<{ success: boolean; skill: Skill }>;
        delete: (skillId: string) => Promise<{ success: boolean }>;
        setEnabled: (skillId: string, enabled: boolean) => Promise<{ success: boolean }>;
        validate: (skillPath: string) => Promise<{ valid: boolean; errors: string[] }>;
        getStoragePath: () => Promise<string>;
        setStoragePath: (
          targetPath: string,
          migrate?: boolean
        ) => Promise<{
          success: boolean;
          path: string;
          migratedCount: number;
          skippedCount: number;
          error?: string;
        }>;
        openStoragePath: () => Promise<{ success: boolean; path: string; error?: string }>;
      };
      plugins: {
        listCatalog: (options?: { installableOnly?: boolean }) => Promise<PluginCatalogItemV2[]>;
        listInstalled: () => Promise<InstalledPlugin[]>;
        install: (pluginName: string) => Promise<PluginInstallResultV2>;
        setEnabled: (pluginId: string, enabled: boolean) => Promise<PluginToggleResult>;
        setComponentEnabled: (
          pluginId: string,
          component: PluginComponentKind,
          enabled: boolean
        ) => Promise<PluginToggleResult>;
        uninstall: (pluginId: string) => Promise<{ success: boolean }>;
      };
      hubSkills: {
        list: () => Promise<HubSkillCatalogEntry[]>;
        install: (skillId: string) => Promise<{ success: boolean; skill: Skill }>;
      };
      sandbox: {
        getStatus: () => Promise<{
          platform: string;
          mode: string;
          initialized: boolean;
          wsl?: {
            available: boolean;
            distro?: string;
            nodeAvailable?: boolean;
            version?: string;
            pythonAvailable?: boolean;
            pythonVersion?: string;
            pipAvailable?: boolean;
            claudeCodeAvailable?: boolean;
          };
          lima?: {
            available: boolean;
            instanceExists?: boolean;
            instanceRunning?: boolean;
            instanceName?: string;
            nodeAvailable?: boolean;
            version?: string;
            pythonAvailable?: boolean;
            pythonVersion?: string;
            pipAvailable?: boolean;
            claudeCodeAvailable?: boolean;
          };
          error?: string;
        }>;
        checkWSL: () => Promise<{
          available: boolean;
          distro?: string;
          nodeAvailable?: boolean;
          version?: string;
          pythonAvailable?: boolean;
          pythonVersion?: string;
          pipAvailable?: boolean;
          claudeCodeAvailable?: boolean;
        }>;
        checkLima: () => Promise<{
          available: boolean;
          instanceExists?: boolean;
          instanceRunning?: boolean;
          instanceName?: string;
          nodeAvailable?: boolean;
          version?: string;
          pythonAvailable?: boolean;
          pythonVersion?: string;
          pipAvailable?: boolean;
          claudeCodeAvailable?: boolean;
        }>;
        installNodeInWSL: (distro: string) => Promise<boolean>;
        installPythonInWSL: (distro: string) => Promise<boolean>;
        installNodeInLima: () => Promise<boolean>;
        installPythonInLima: () => Promise<boolean>;
        startLimaInstance: () => Promise<boolean>;
        stopLimaInstance: () => Promise<boolean>;
        retrySetup: () => Promise<{ success: boolean; error?: string; result?: unknown }>;
        retryLimaSetup: () => Promise<{ success: boolean; error?: string; result?: unknown }>;
      };
      logs: {
        getPath: () => Promise<string | null>;
        getDirectory: () => Promise<string>;
        getAll: () => Promise<Array<{ name: string; path: string; size: number; mtime: Date }>>;
        export: () => Promise<{ success: boolean; path?: string; size?: number; error?: string }>;
        open: () => Promise<{ success: boolean; error?: string }>;
        clear: () => Promise<{ success: boolean; deletedCount?: number; error?: string }>;
        setEnabled: (
          enabled: boolean
        ) => Promise<{ success: boolean; enabled?: boolean; error?: string }>;
        isEnabled: () => Promise<{ success: boolean; enabled?: boolean; error?: string }>;
        write: (
          level: 'info' | 'warn' | 'error',
          ...args: unknown[]
        ) => Promise<{ success: boolean; error?: string }>;
      };
      remote: {
        getConfig: () => Promise<RemoteConfig>;
        getStatus: () => Promise<{
          running: boolean;
          port?: number;
          publicUrl?: string;
          channels: Array<{ type: string; connected: boolean; error?: string }>;
          activeSessions: number;
          pendingPairings: number;
        }>;
        setEnabled: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;
        updateGatewayConfig: (
          config: Partial<GatewayConfig>
        ) => Promise<{ success: boolean; error?: string }>;
        updateFeishuConfig: (
          config: FeishuChannelConfig
        ) => Promise<{ success: boolean; error?: string }>;
        getPairedUsers: () => Promise<PairedUser[]>;
        getPendingPairings: () => Promise<PairingRequest[]>;
        approvePairing: (
          channelType: string,
          userId: string
        ) => Promise<{ success: boolean; error?: string }>;
        revokePairing: (
          channelType: string,
          userId: string
        ) => Promise<{ success: boolean; error?: string }>;
        rejectPairing: (
          channelType: string,
          userId: string
        ) => Promise<{ success: boolean; error?: string }>;
        getRemoteSessions: () => Promise<RemoteSessionMapping[]>;
        clearRemoteSession: (sessionId: string) => Promise<{ success: boolean; error?: string }>;
        getTunnelStatus: () => Promise<{
          connected: boolean;
          url: string | null;
          provider: string;
          error?: string;
        }>;
        getWebhookUrl: () => Promise<string | null>;
        restart: () => Promise<{ success: boolean; error?: string }>;
        getSlackRelayStatus: () => Promise<SlackRelayStatus | null>;
        setSlackRelayEnabled: (
          enabled: boolean
        ) => Promise<{ success: boolean; error?: string; status: SlackRelayStatus }>;
        getSlackRelayConnectionLog: () => Promise<SlackRelayConnectionEvent[]>;
        clearSlackRelayConnectionLog: () => Promise<{ success: boolean; error?: string }>;
      };
      schedule: {
        list: () => Promise<ScheduleTask[]>;
        create: (payload: ScheduleCreateInput) => Promise<ScheduleTask>;
        update: (id: string, updates: ScheduleUpdateInput) => Promise<ScheduleTask | null>;
        delete: (id: string) => Promise<{ success: boolean }>;
        toggle: (id: string, enabled: boolean) => Promise<ScheduleTask | null>;
        runNow: (id: string) => Promise<ScheduleTask | null>;
      };
      matter: {
        getSnapshot: () => Promise<MatterSnapshot>;
        scanNow: () => Promise<MatterSnapshot>;
        applyAction: (input: MatterItemActionInput) => Promise<MatterSnapshot>;
        prepMeeting: (meetingId: string) => Promise<MatterSnapshot>;
        refreshMeetings: () => Promise<MatterSnapshot>;
        clearNowOrbit: () => Promise<MatterSnapshot>;
        updateSettings: (partial: Partial<MatterRuntimeConfig>) => Promise<MatterRuntimeConfig>;
        clearMute: (key: string) => Promise<MatterSnapshot>;
        buildChatPrompt: (prompt: string, itemIds?: string[]) => Promise<{ prompt: string }>;
        previewOpportunityReport: (opportunityId: string) => Promise<OpportunityReportPreview>;
        reportOpportunity: (input: OpportunityReportInput) => Promise<MatterSnapshot>;
        opportunityAction: (input: OpportunityActionInput) => Promise<MatterSnapshot>;
        buildOpportunityChatPrompt: (
          prompt: string,
          opportunityId: string
        ) => Promise<{ prompt: string }>;
        onUpdated: (callback: (snapshot: MatterSnapshot) => void) => () => void;
        onOpenDeepLink: (callback: (link: MatterOpenDeepLink) => void) => () => void;
      };
      loops: {
        list: () => Promise<LoopsSnapshot>;
        create: (input: LoopCreateInput) => Promise<LoopsSnapshot>;
        update: (id: string, updates: LoopUpdateInput) => Promise<LoopsSnapshot>;
        close: (id: string) => Promise<LoopsSnapshot>;
        drop: (id: string) => Promise<LoopsSnapshot>;
        promoteFromMatter: (matterItemId: string) => Promise<LoopsSnapshot>;
        research: (id: string) => Promise<LoopsSnapshot>;
        updateSettings: (partial: Partial<LoopsRuntimeConfig>) => Promise<LoopsRuntimeConfig>;
        onChanged: (callback: (snapshot: LoopsSnapshot) => void) => () => void;
      };
      loop: {
        start: (payload: ChatLoopStartInput) => Promise<ChatLoopStatus>;
        stop: (sessionId: string) => Promise<ChatLoopStatus | null>;
        status: (sessionId: string) => Promise<ChatLoopStatus | null>;
        list: () => Promise<ChatLoopStatus[]>;
      };
      memory: {
        getOverview: (cwd?: string) => Promise<MemoryOverview>;
        search: (payload: {
          query: string;
          cwd?: string;
          sourceWorkspace?: string | null;
          scope?: MemorySearchScope;
          limit?: number;
        }) => Promise<MemorySearchResult[]>;
        read: (id: string) => Promise<MemoryReadResult | null>;
        rebuildWorkspace: (cwd: string) => Promise<{ success: boolean; workspaceKey: string }>;
        clearWorkspace: (cwd: string) => Promise<{ success: boolean; workspaceKey: string }>;
        clearCoreMemory: (workspaceKey?: string) => Promise<{ success: boolean }>;
        getCoreEntries: (workspaceKey?: string) => Promise<CoreMemoryListEntry[]>;
        writeCoreEntry: (
          combinedKey: string,
          value: string,
          workspaceKey?: string
        ) => Promise<CoreMemoryListEntry[]>;
        forgetCoreEntry: (
          combinedKey: string,
          workspaceKey?: string
        ) => Promise<CoreMemoryListEntry[]>;
        forgetSession: (sessionId: string) => Promise<void>;
        rebuildAll: () => Promise<{
          success: boolean;
          workspaceCount: number;
          sessionCount: number;
        }>;
        listFiles: () => Promise<MemoryDebugFileInfo[]>;
        readFile: (filePath: string) => Promise<MemoryDebugFileContent>;
        inspectSession: (
          sessionId: string,
          workspaceKey?: string
        ) => Promise<MemoryInspectSessionResult | null>;
        setEnabled: (enabled: boolean) => Promise<{ success: boolean; enabled: boolean }>;
      };
      wiki: {
        list: () => Promise<import('../shared/wiki').WikiPage[]>;
        listTree: () => Promise<import('../shared/wiki').WikiTreeNode[]>;
        search: (
          query: string,
          limit?: number
        ) => Promise<import('../shared/wiki').WikiSearchResult[]>;
        get: (id: string) => Promise<import('../shared/wiki').WikiPage | null>;
        getByPath: (pagePath: string) => Promise<import('../shared/wiki').WikiPage | null>;
        update: (payload: {
          id: string;
          body: string;
          title?: string;
        }) => Promise<import('../shared/wiki').WikiPage | null>;
        count: () => Promise<{ count: number }>;
      };
      summaryTree: {
        getGraph: (options?: {
          includeSourceLeaves?: boolean;
        }) => Promise<import('../shared/summary-tree').SummaryTreeGraph>;
        stats: () => Promise<import('../shared/summary-tree').SummaryTreeStats>;
        build: () => Promise<import('../shared/summary-tree').SummaryTreeBuildResult>;
        reset: () => Promise<import('../shared/summary-tree').SummaryTreeStats>;
        getNode: (id: string) => Promise<import('../shared/summary-tree').SummaryTreeNode | null>;
        getVaultPath: () => Promise<{ path: string }>;
      };
      checkpoints: {
        list: (limit?: number) => Promise<import('../shared/orchestration').CheckpointRun[]>;
        get: (id: string) => Promise<import('../shared/orchestration').CheckpointRun | null>;
        resume: (id: string) => Promise<unknown>;
        cancel: (id: string) => Promise<import('../shared/orchestration').CheckpointRun | null>;
      };
      workflows: {
        list: () => Promise<import('../shared/workflows').WorkflowDefinition[]>;
        get: (id: string) => Promise<import('../shared/workflows').WorkflowDefinition | null>;
        create: (payload: unknown) => Promise<import('../shared/workflows').WorkflowDefinition>;
        update: (
          id: string,
          updates: unknown
        ) => Promise<import('../shared/workflows').WorkflowDefinition | null>;
        delete: (id: string) => Promise<{ success: boolean }>;
        propose: (
          description: string,
          binding?: unknown
        ) => Promise<import('../shared/workflows').WorkflowDefinition>;
        focus: (id: string | null) => Promise<{ id: string | null }>;
        revise: (
          id: string,
          instruction: string
        ) => Promise<import('../shared/workflows').WorkflowDefinition>;
        run: (
          id: string,
          options?: { confirmDraft?: boolean }
        ) => Promise<{ runId: string; status: string; alreadyRunning?: boolean }>;
        listRuns: (
          workflowId: string,
          limit?: number
        ) => Promise<import('../shared/orchestration').CheckpointRun[]>;
        listAllRuns: (
          limit?: number
        ) => Promise<import('../shared/workflows').WorkflowRunSummary[]>;
        getRun: (runId: string) => Promise<import('../shared/orchestration').CheckpointRun | null>;
        retryFromStep: (payload: {
          runId: string;
          nodeId: string;
        }) => Promise<{ runId: string; status: string }>;
        previewCapture: (
          sessionId: string
        ) => Promise<import('../shared/workflow-session-capture').SessionCapturePreview>;
        captureFromSession: (
          sessionId: string
        ) => Promise<{ workflow: import('../shared/workflows').WorkflowDefinition }>;
        submitInput: (payload: {
          runId: string;
          nodeId: string;
          answers: Record<string, string>;
        }) => Promise<{ success: boolean }>;
        cancelInput: (payload: { runId: string; nodeId: string }) => Promise<{ success: boolean }>;
        onRunProgress: (
          callback: (event: import('../shared/workflows').WorkflowRunProgressEvent) => void
        ) => () => void;
        onInputRequest: (
          callback: (event: import('../shared/workflows').WorkflowInputRequestEvent) => void
        ) => () => void;
        onChanged: (callback: (event: { id: string; deleted?: boolean }) => void) => () => void;
      };
      meetings: {
        getOverview: () => Promise<MeetingOverview>;
        setEnabled: (enabled: boolean) => Promise<{ success: boolean; enabled: boolean }>;
        start: (
          title?: string,
          options?: {
            liveAssist?: boolean;
            liveAssistInstructions?: string;
            memoryWorkspaceKey?: string;
          }
        ) => Promise<MeetingSession>;
        setLiveAssist: (payload: {
          enabled: boolean;
          instructions?: string;
          focusChat?: boolean;
        }) => Promise<MeetingLiveAssistStatus>;
        getLiveAssist: () => Promise<MeetingLiveAssistStatus>;
        stop: () => Promise<MeetingSession | null>;
        getStatus: () => Promise<MeetingCaptureStatus>;
        reportCaptureError: (error: string) => Promise<{ success: boolean }>;
        createRealtimeTranscriptionSession: () => Promise<{ clientSecret: string }>;
        getSttProviderConfig: () => Promise<{
          requested: 'openai' | 'apple';
          platform: string;
          appleSupported: boolean;
        }>;
        requestAppleSpeechAccess: () => Promise<{ success: boolean }>;
        appleTranscription: {
          start: (meetingId: string) => Promise<{ success: boolean }>;
          stop: () => Promise<{ success: boolean }>;
          pushPcm: (chunk: ArrayBuffer) => void;
        };
        appendRealtimeSegment: (payload: {
          meetingId: string;
          text: string;
          itemId?: string;
          startedAt?: number;
          endedAt?: number;
        }) => Promise<{ accepted: boolean; text?: string }>;
        appendRealtimeTranscriptPreview: (payload: {
          meetingId: string;
          itemId?: string;
          partialText: string;
        }) => Promise<{ accepted: boolean }>;
        list: () => Promise<MeetingListItem[]>;
        get: (id: string) => Promise<MeetingSession | null>;
        search: (query: string, limit?: number) => Promise<MeetingListItem[]>;
        delete: (id: string) => Promise<{ success: boolean }>;
        clearAll: () => Promise<{ success: boolean; deleted: number }>;
        requestMicrophoneAccess: () => Promise<{
          permissions: MeetingPermissionStatus;
          requestedMicrophone: boolean;
          requestedScreen: boolean;
        }>;
        requestCapturePermissions: () => Promise<{
          permissions: MeetingPermissionStatus;
          requestedMicrophone: boolean;
          requestedScreen: boolean;
        }>;
        getPermissions: () => Promise<MeetingPermissionStatus>;
        onStatus: (callback: (status: MeetingCaptureStatus) => void) => () => void;
        onSegment: (
          callback: (payload: {
            meetingId: string;
            segment: MeetingSegment;
            liveTranscript: string;
          }) => void
        ) => () => void;
        onNotesReady: (callback: (meeting: MeetingSession) => void) => () => void;
        onDetected: (
          callback: (payload: { apps: string[]; newlyDetected: string[] }) => void
        ) => () => void;
        onRequestAutoStart: (callback: () => void) => () => void;
        onRequestAutoStop: (callback: () => void) => () => void;
        onLocalSttActivated: (callback: () => void) => () => void;
        onLocalSttDeactivated: (callback: () => void) => () => void;
        onOpenSettings: (callback: () => void) => () => void;
        reportAutoStartResult: (result: {
          ok: boolean;
          error?: string;
        }) => Promise<{ success: boolean }>;
      };
      references: {
        getStatus: () => Promise<ExternalReferenceConnectorStatus>;
        search: (payload: {
          source: ExternalReferenceSource;
          query: string;
        }) => Promise<ExternalReferenceSearchResult>;
        resolve: (payload: {
          source: ExternalReferenceSource;
          externalId: string;
          title?: string;
          url?: string;
          meta?: Record<string, string>;
        }) => Promise<ExternalReferenceResolveResult>;
        lookupUrl: (url: string) => Promise<ExternalReferenceSearchItem | null>;
      };
      knowledge: {
        list: (refs: KnowledgeScopeRef[]) => Promise<KnowledgeSource[]>;
        addFiles: (payload: KnowledgeAddFilesPayload) => Promise<KnowledgeSource[]>;
        addReference: (payload: KnowledgeAddReferencePayload) => Promise<KnowledgeSource>;
        refresh: (id: string) => Promise<KnowledgeSource | null>;
        remove: (id: string) => Promise<boolean>;
        onChanged: (callback: (event: KnowledgeSourcesChangedEvent) => void) => () => void;
      };
      dictation: {
        createRealtimeSession: (payload?: {
          targetLanguage?: string;
        }) => Promise<{ clientSecret: string }>;
        appleTranscription: {
          start: () => Promise<{ success: boolean }>;
          stop: () => Promise<{ success: boolean }>;
          pushPcm: (chunk: ArrayBuffer) => void;
        };
        onApplePartial: (callback: (payload: { text: string }) => void) => () => void;
        onAppleFinal: (callback: (payload: { text: string }) => void) => () => void;
        onAppleError: (callback: (payload: { message: string }) => void) => () => void;
      };
      voiceButtons: {
        getConfig: () => Promise<VoiceButtonsConfig>;
        updateConfig: (partial: Partial<VoiceButtonsConfig>) => Promise<VoiceButtonsConfig>;
        list: () => Promise<VoiceButton[]>;
        save: (draft: VoiceButtonDraft) => Promise<VoiceButton>;
        delete: (id: string) => Promise<{ success: boolean }>;
        reorder: (ids: string[]) => Promise<VoiceButton[]>;
        duplicate: (id: string) => Promise<VoiceButton>;
        listDictionary: () => Promise<VoiceDictionaryEntry[]>;
        replaceDictionary: (
          entries: Array<Pick<VoiceDictionaryEntry, 'term' | 'replacement'>>
        ) => Promise<VoiceDictionaryEntry[]>;
        listSnippets: () => Promise<VoiceSnippet[]>;
        replaceSnippets: (
          entries: Array<Pick<VoiceSnippet, 'trigger' | 'expansion'>>
        ) => Promise<VoiceSnippet[]>;
        listHistory: () => Promise<VoiceHistoryEntry[]>;
        clearHistory: () => Promise<{ success: boolean }>;
        process: (payload: {
          buttonId: string;
          rawText: string;
          audioMs: number;
        }) => Promise<VoiceProcessResult>;
        appleStart: () => Promise<{ success: boolean }>;
        appleStop: () => Promise<{ success: boolean }>;
        systemPaste: (
          text: string
        ) => Promise<{ success: true } | { success: false; reason: 'accessibility' | 'failed' }>;
        systemSessionEnded: () => Promise<{ success: boolean }>;
        getSystemStatus: () => Promise<{
          supported: boolean;
          holdToTalk: boolean;
          active: boolean;
          helperRunning: boolean;
        }>;
        onSystemStart: (callback: (payload: { mode: 'hold' | 'toggle' }) => void) => () => void;
        onSystemStop: (callback: () => void) => () => void;
      };
      snap: {
        getPendingState: () => Promise<ScreenSnapComposerState | null>;
        onImage: (callback: (state: ScreenSnapComposerState) => void) => () => void;
        setMode: (mode: ScreenSnapMode) => Promise<{ success: boolean }>;
        generate: (request: ScreenSnapGenerateRequest) => Promise<ScreenSnapGenerateResult>;
        cancelGenerate: () => Promise<{ success: boolean }>;
        onGenerateDelta: (callback: (text: string) => void) => () => void;
        insert: (text: string) => Promise<ScreenSnapInsertResult>;
        openAccessibilitySettings: () => Promise<{ success: boolean }>;
        requestKeyboard: () => Promise<{ success: boolean }>;
        startChat: (
          payload: ScreenSnapSubmitPayload,
          options?: ScreenSnapStartChatOptions
        ) => Promise<ScreenSnapChatResult>;
        continueChat: (text: string) => Promise<{ success: boolean; error?: string }>;
        openInGrowthOS: () => Promise<{ success: boolean }>;
        takePendingOpen: () => Promise<string | null>;
        setLayout: (layout: ScreenSnapLayout) => Promise<{ success: boolean }>;
        onSessionEvent: (callback: (event: ScreenSnapSessionEvent) => void) => () => void;
        cancel: () => Promise<{ success: boolean }>;
        getShortcut: () => Promise<{ shortcut: string | null; supported: boolean }>;
        setShortcut: (shortcut: string | null) => Promise<ScreenSnapShortcutResult>;
        getWiggle: () => Promise<{ enabled: boolean }>;
        setWiggle: (enabled: boolean) => Promise<{ enabled: boolean }>;
        trigger: () => Promise<{ success: boolean }>;
      };
      voice: {
        getOverlayInit: () => Promise<VoiceOverlayInit>;
        createSession: () => Promise<VoiceSessionCredentials>;
        runAction: (name: string, args: unknown) => Promise<VoiceActionResult>;
        sessionEnded: () => Promise<{ success: boolean }>;
        onStop: (callback: () => void) => () => void;
        trigger: () => Promise<{ success: boolean }>;
        stop: () => Promise<{ success: boolean }>;
        getHotkey: () => Promise<{ hotkey: string | null; supported: boolean }>;
        setHotkey: (hotkey: string | null) => Promise<ScreenSnapShortcutResult>;
        openMicrophoneSettings: () => Promise<{ success: boolean }>;
        addSiriShortcut: () => Promise<{ success: boolean; error?: string }>;
        getConfig: () => Promise<VoiceControlConfig>;
        updateConfig: (partial: Partial<VoiceControlConfig>) => Promise<VoiceControlConfig>;
        onDraft: (callback: (update: VoiceDraftUpdate) => void) => () => void;
        copyDraft: (text: string) => Promise<{ success: boolean }>;
        dismissDraft: () => Promise<{ success: boolean }>;
        noteTurn: (role: 'user' | 'assistant', text: string) => Promise<{ success: boolean }>;
        onProgress: (callback: (text: string) => void) => () => void;
      };
      permissions: {
        listSessionAlwaysAllow: (sessionId: string) => Promise<string[]>;
        clearSessionAlwaysAllow: (
          sessionId: string
        ) => Promise<{ success: boolean; error?: string }>;
        setToolRule: (payload: {
          tool: string;
          action: 'allow' | 'deny' | 'ask';
          sessionId?: string;
        }) => Promise<{
          success: boolean;
          error?: string;
          permissionRules?: import('../renderer/types').PermissionRule[];
        }>;
      };
    };
  }
}
