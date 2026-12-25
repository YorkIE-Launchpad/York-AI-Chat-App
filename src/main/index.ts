/**
 * @module main/index
 *
 * Electron main-process entry point (2181 lines).
 *
 * Responsibilities:
 * - App lifecycle: ready, activate, before-quit, window-will-close
 * - Central IPC hub: ~60 handlers namespaced as config.*, mcp.*, session.*,
 *   sandbox.*, logs.*, remote.*, schedule.*, etc.
 * - BrowserWindow creation and deep-link / protocol handling
 *
 * Dependencies: session-manager, config-store, mcp-manager, sandbox-adapter,
 *               skills-manager, scheduled-task-manager, nav-server, remote-manager
 */
// Must be first: sets userData before configStore / DB import side effects.
import './bootstrap-app-data';
import './agent/install-image-resize-reporting';
import {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  Menu,
  nativeTheme,
  Tray,
  nativeImage,
  desktopCapturer,
  session,
  systemPreferences,
  globalShortcut,
  autoUpdater as squirrelAutoUpdater,
} from 'electron';
import {
  showOsNotification,
  focusAppWindow,
  focusAndNavigate,
  truncateNotifyBody,
} from './os-notifications';
import { join, resolve, dirname, isAbsolute, basename, extname } from 'path';
import * as fs from 'fs';
import { execFileSync } from 'child_process';
import { config } from 'dotenv';
import { initDatabase, closeDatabase } from './db/database';
import { SessionManager } from './session/session-manager';
import { ChatWindowRegistry } from './windows/chat-window-registry';
import { focusPopoutWindow } from './windows/chat-window-handover';
import { createChatPopoutWindow, loadChatPopoutRenderer } from './windows/chat-popout-window';
import {
  attachPopoutInteractiveFocusClaim,
  ensureMainWindowInteractiveFocusClaim,
  setInteractiveSessionOwner,
  deliverServerEventToChatRenderersWithRouting,
  handleChatPopoutHandBack,
  handleChatPopoutOpened,
  promptResponseGuard,
  sessionInteractiveOwner,
  sessionUiMirror,
  signalAttentionForInteractivePrompt,
  syncPopoutWindowTitleAfterEvent,
} from './windows/chat-window-orchestration';
import { attachChatPopoutWindowLifecycle } from './windows/chat-popout-lifecycle';
import {
  clampBoundsToDisplays,
  defaultChatPopoutBounds,
  type SavedChatPopoutBounds,
} from './windows/chat-window-bounds';
import {
  getChatPopoutBoundsFromConfig,
  removeChatPopoutBoundsFromConfig,
  upsertChatPopoutBoundsInConfig,
} from './windows/chat-popout-bounds-store';
import { postChatRendererLoadEvents } from './windows/chat-renderer-bootstrap';
import {
  getForegroundSessionIdForMainWindow,
  registerChatRendererWebContents,
  unregisterChatRendererWebContents,
  validateAndSetForegroundSession,
} from './windows/chat-window-foreground';
import { applyPopoutWindowTitle, type SessionTitleLookup } from './windows/chat-window-title';
import { validatePromptResponseSender } from './windows/prompt-response-sender';
import {
  attachRendererNavigationGuards,
  buildRendererNavigationPolicy,
} from './windows/renderer-navigation-guards';
import {
  boundMessagesForRenderer,
  slimServerEventForRenderer,
  slimTraceSteps,
} from '../shared/renderer-payload-budget';
import {
  emitSessionDivisionDemotionNotice,
  resolveImportDestination,
  resolveValidatedSessionDivisionOptions,
  validateSessionDivisionAgainstAllocations,
  type SessionDivisionOptions,
} from './session/validate-session-division';
import { SkillsManager } from './skills/skills-manager';
import { HubSkillsLibraryService } from './skills/hub-skills-library-service';
import {
  clearHubAllocationsCache,
  HubAllocationsError,
  listAllocatedProjects,
} from './hub/hub-allocations';
import {
  clearHubGovernanceModelsCache,
  fetchUserAiBudget,
  fetchProjectAiBudget,
  HubAiGovernanceError,
} from './hub/hub-ai-governance';
import { fetchProjectBudget, LaunchPadProjectsError } from './launchpad/launchpad-projects';
import { listUnifiedCompanyProjects } from './launchpad/unified-projects';
import { createFolderManager, type FolderManager } from './folders/folder-manager';
import { PluginCatalogService } from './skills/plugin-catalog-service';
import { PluginRuntimeService } from './skills/plugin-runtime-service';
import { MemoryService } from './memory/memory-service';
import { MemoryExtension } from './memory/memory-extension';
import { bindConnectorMemoryService, bindConnectorWikiIngest } from './connectors/connector-memory';
import { connectorManager } from './connectors/connector-manager';
import { connectorTokenStore } from './connectors/connector-token-store';
import { MeetingService } from './meetings/meeting-service';
import { LiveAssistService } from './meetings/live-assist-service';
import {
  getExternalReferenceStatus,
  lookupExternalReferenceFromUrl,
  resolveExternalReference,
  searchExternalReferences,
} from './references/reference-service';
import { MeetingExtension } from './meetings/meeting-extension';
import {
  createDictationAppleSink,
  DICTATION_APPLE_SESSION_ID,
} from './dictation/dictation-apple-sink';
import { createRealtimeTranslationSession } from './dictation/dictation-service';
import { registerVoiceButtonIpc } from './voice-buttons/register-voice-buttons-ipc';
import { VoiceButtonsController } from './voice-buttons/voice-buttons-controller';
import { normalizeVoiceButtonsConfig, type VoiceButtonsConfig } from '../shared/voice-buttons';
import { ScreenSnapController, SNAP_WRITE_SYSTEM_PROMPT } from './snap/screen-snap';
import { SCREEN_PERMISSION_RELAUNCH_FLAG } from './snap/screen-permission';
import { DEFAULT_SCREEN_SNAP_WIGGLE } from '../shared/screen-snap';
import { VoiceAgentBridge } from './voice/voice-assistant';
import { VoiceController } from './voice/voice-controller';
import {
  consumeLaunchVoiceDeepLinkArgv,
  installVoiceDeepLinkListeners,
  registerVoiceDeepLinkProtocol,
  setVoiceDeepLinkHandler,
} from './voice/voice-deeplink';
import { installSiriShortcut } from './voice/siri-shortcut';
import { normalizeVoiceControlConfig, type VoiceControlConfig } from '../shared/voice-control';
import { getInitialSessionTitle } from '../shared/session-title';
import { DEFAULT_SLACK_MCP_SERVER_ID } from '../shared/mcp-defaults';
import { AUTO_MODEL_ID, isAutoModelId } from '../shared/auto-model';
import {
  YORK_LLM_DISPLAY_NAME,
  YORK_LLM_PROVIDER,
  YORK_LLM_SLACK_MODEL_ID,
  isYorkLlmBaseUrl,
  yorkLlmSelectionPayload,
} from '../shared/york-llm-config';
import { sessionFieldsFromActiveDivision } from '../shared/workspace-division';
import { modelSelectionConfig } from './remote/channels/slack/slack-relay-choices';
import {
  appleMeetingTranscriptionService,
  getMeetingSttProviderConfig,
  setDictationAppleErrorListener,
} from './meetings/apple-meeting-transcription-service';
import { createRealtimeTranscriptionSession } from './meetings/meeting-realtime-transcription-service';
import { ConfigExtension } from './config/config-extension';
import { SubagentExtension } from './agent/subagent-extension';
import { TodoExtension } from './agent/todo-extension';
import { AgentRuntimeExtensionManager } from './extensions/agent-runtime-extension-manager';
import { fetchWebPage } from './tools/web-fetch';
import { WebFetchExtension } from './tools/web-fetch-extension';
import { searchWeb } from './tools/web-search';
import { WebSearchExtension } from './tools/web-search-extension';
import { AskUserQuestionExtension } from './tools/ask-user-question-extension';
import { SleepToolExtension } from './tools/sleep-tool-extension';
import { NotifyUserExtension, isUserWatchingSession } from './tools/notify-user-extension';
import { WikiService } from './wiki/wiki-service';
import { WikiExtension } from './wiki/wiki-extension';
import { KnowledgeBaseService } from './knowledge-base/knowledge-base-service';
import { KnowledgeBaseExtension } from './knowledge-base/knowledge-base-extension';
import type {
  KnowledgeAddFilesPayload,
  KnowledgeAddReferencePayload,
  KnowledgeScopeRef,
} from '../shared/knowledge-base';
import { SummaryTreeService } from './summary-tree/summary-tree-service';
import { SummaryTreeExtension } from './summary-tree/summary-tree-extension';
import { SuperContextExtension } from './supercontext/supercontext-extension';
import { CheckpointService } from './orchestration/checkpoint-service';
import { WorkflowService } from './workflows/workflow-service';
import { WorkflowExtension } from './workflows/workflow-extension';
import { LoopService } from './loops/loop-service';
import { LoopExtension } from './loops/loop-extension';
import { BrainstormService } from './brainstorm/brainstorm-service';
import { BrainstormStore } from './brainstorm/brainstorm-store';
import { BrainstormExtension } from './brainstorm/brainstorm-extension';
import { writeBrainstormBriefFile } from './brainstorm/brainstorm-export';
import type { BrainstormCreateInput, BrainstormIdeaPatch } from '../shared/brainstorm-types';
import { MatterExtension } from './matter/matter-extension';
import { resolveWelcomeProfile } from './welcome/resolve-welcome-profile';
import {
  createWorkflowScheduleBridge,
  sweepOrphanedWorkflowSchedules,
} from './workflows/workflow-schedule-bridge';
import {
  isWorkflowInputAlreadyResolved,
  markWorkflowWaitResolved,
} from './workflows/workflow-hitl';
import { WorkflowPermissionGate } from './workflows/workflow-permission-gate';
import {
  finalizeWorkflowApprovalSlackMessage,
  type WorkflowSlackApprovalInboxDeps,
} from './workflows/workflow-slack-approval-inbox';
import {
  consumeLaunchWorkflowHitlDeepLinkArgv,
  installWorkflowHitlDeepLinkListeners,
  setWorkflowHitlDeepLinkHandler,
  workflowHitlToolUseId,
  type WorkflowHitlDeepLinkPayload,
} from './workflows/workflow-hitl-deeplink';
import { parseWorkflowApprovalSlackRef } from '../shared/workflow-slack';
import {
  executeWorkflowToolStep,
  WorkflowRunAbortedError,
  workflowPermissionSessionId,
} from './workflows/workflow-tool-step';
import {
  collectWorkflowAgentSessionIds,
  linkWorkflowAgentSession,
  unlinkWorkflowAgentSession,
  workflowRunIdForAgentSession,
} from './workflows/workflow-agent-session-bridge';
import { WorkflowChannelTriggerService } from './workflows/workflow-channel-trigger';
import {
  sendWorkflowSlackNotification,
  WorkflowSlackNotifyError,
} from './workflows/workflow-slack-notify';
import { isSlackChannelTarget } from '../shared/workflow-slack';
import {
  mergeWorkflowBindingUpdate,
  parseWorkflowSchedulePrompt,
  formatWorkflowSessionTitle,
  isWorkflowAgentExecutionContext,
  workflowBindingToStartOptions,
  type WorkflowBinding,
  type WorkflowGraph,
} from '../shared/workflows';
import type { CheckpointRun } from '../shared/orchestration';
import { bindSubagentCheckpointService } from './agent/child-agent-session';
import {
  configStore,
  getPiAiModelPresets,
  type AppConfig,
  type AppTheme,
  type CreateConfigSetPayload,
} from './config/config-store';
import { buildAgentRuntimeSignature } from './config/agent-runtime-signature';
import {
  startConfigFileWatcher,
  stopConfigFileWatcher,
  exportOnConfigChange,
  setPublicConfigImportHandler,
} from './config/config-file-watcher';
import { setSensitiveConfigUserDataProvider } from './config/sensitive-config-paths';
import { runConfigApiTest } from './config/config-test-routing';
import { listOllamaModels } from './config/ollama-api';
import { listYorkLlmModels } from './config/york-llm-api';
import {
  ensureAppleLlmServer,
  getAppleLlmStatus,
  listAppleLlmModels,
  stopAppleLlmServer,
} from './apple-llm/apple-fm-service';
import type { AppleLlmStatus } from '../shared/apple-llm-config';
import {
  bootstrapYorkLlmDefault,
  ensureConcreteYorkLlmModel,
} from './config/york-llm-default-bootstrap';
import { fetchBackendModels } from './config/backend-client';
import { installYorkLlmFetchGate } from './york-llm/york-llm-fetch-gate';
import { installYorkLlmBackendRoute } from './york-llm/york-llm-backend-route';
import { getYorkLlmGateSnapshot, subscribeYorkLlmQueue } from './york-llm/york-llm-gate';
import {
  setPermissionRules,
  decidePermission,
  listSessionAlwaysAllow,
  clearSessionAlwaysAllow,
  upsertToolPermission,
  rememberAlwaysAllow,
  getPermissionRules,
  markStrictRemoteSession,
} from './config/permission-rules-store';
import {
  setMcpWriteAccessEnabled,
  setMcpWriteAccessServerSource,
} from './config/mcp-write-access-store';
import { mcpConfigStore } from './mcp/mcp-config-store';
import { getSandboxAdapter, shutdownSandbox } from './sandbox/sandbox-adapter';
import { SandboxSync } from './sandbox/sandbox-sync';
import { WSLBridge } from './sandbox/wsl-bridge';
import { LimaBridge } from './sandbox/lima-bridge';
import { getSandboxBootstrap } from './sandbox/sandbox-bootstrap';
import type { MCPServerConfig } from './mcp/mcp-manager';
import type {
  ClientEvent,
  ServerEvent,
  ApiTestInput,
  ApiTestResult,
  DiagnosticInput,
  ProviderModelInfo,
  PermissionRule,
} from '../renderer/types';
import { remoteManager, type AgentExecutor } from './remote/remote-manager';
import { remoteConfigStore } from './remote/remote-config-store';
import type { GatewayConfig, FeishuChannelConfig, ChannelType } from './remote/types';
import { startNavServer, stopNavServer } from './nav-server';
import {
  ScheduledTaskManager,
  type ScheduledTask,
  type ScheduledTaskCreateInput,
  type ScheduledTaskUpdateInput,
} from './schedule/scheduled-task-manager';
import { createScheduledTaskStore } from './schedule/scheduled-task-store';
import { executeScheduledTask } from './schedule/execute-scheduled-task';
import { MatterService } from './matter/matter-service';
import { setMatterSlackAlerter } from './matter/matter-notifications';
import { sendSlackUserNotification } from './notifications/slack-user-notify';
import {
  consumeLaunchDeepLinkArgv,
  flushPendingMatterDeepLink,
  installMatterDeepLinkListeners,
  registerMatterDeepLinkProtocol,
} from './matter/matter-deeplink-handlers';
import type {
  MatterItemActionInput,
  MatterRuntimeConfig,
  MatterSnapshot,
  OpportunityActionInput,
  OpportunityReportInput,
  OpportunityReportPreview,
} from '../shared/matter';
import type {
  LoopCreateInput,
  LoopUpdateInput,
  LoopsRuntimeConfig,
  LoopsSnapshot,
} from '../shared/loops';
import {
  ChatLoopManager,
  extractAssistantText,
  type ChatLoopStartInput,
} from './loop/chat-loop-manager';
import { runPiAiOneShot, runPiAiStream } from './agent/sdk-one-shot';
import { installIpcAuthGuard } from './auth/ipc-auth-guard';
import { APP_DATA_ENV_VAR } from '../shared/app-data-env';
import {
  startAutoUpdater,
  stopAutoUpdater,
  stopAutoUpdaterChecks,
  isInstallingUpdate,
  shouldSkipAppQuitTeardownForUpdateInstall,
  getUpdaterStatus,
  getUpdaterInternalDiagnostics,
  checkForAppUpdates,
  quitAndInstallUpdate,
  openManualUpdateDownload,
  killMacUpdateStragglerProcesses,
} from './updater';
import { buildUpdaterDiagnosticsSnapshot } from './updater-diagnostics';
import {
  registerUpdateInstallAbortHandler,
  registerUpdateInstallWillQuitHandler,
} from './update-quit-coordination';
import { getPendingWhatsNew, markWhatsNewSeen } from './whats-new/whats-new-service';
import { warmupJwksCache } from './auth/cognito';
import { submitViteOAuthCode, getOAuthDebugInfo, initHubOAuthRelay } from './auth/hub-oauth';
import { stopOAuthCodeRelayServer } from './auth/oauth-relay';
import { authConfig } from '../shared/auth-config';
import type { ConnectorId } from '../shared/ipc-types';
import {
  getAuthStatus,
  startGoogleLogin,
  getMe,
  logout as authLogout,
  refreshAuth,
  initAuth,
  setAuthRendererNotifier,
  stopAuthRefreshTimer,
  startAuthRefreshTimer,
  ensureAuthenticatedSession,
  AuthRequiredError,
  AUTH_REQUIRED_CODE,
  isAuthenticated,
  completeOAuthFromHubCode,
  getCurrentSession,
} from './auth/session';
import { resolveAvatarDataUrl } from './auth/avatar-proxy';
import {
  buildScheduledTaskFallbackTitle,
  buildScheduledTaskTitle,
} from '../shared/schedule/task-title';
import {
  isUncPath,
  isWindowsDrivePath,
  localPathFromFileUrl,
  decodePathSafely,
} from '../shared/local-file-path';
import { resolvePathAgainstWorkspace } from '../shared/workspace-path';
import {
  buildRevealSearchRoots,
  findFileByNameInRoots,
  isBareFilenameReference,
  shouldOpenMissingFileParent,
} from './utils/find-workspace-file';

import { eventRequiresSessionManager } from './client-event-utils';
import { getUnsupportedWorkspacePathReason } from './workspace-path-constraints';
import { CollabSyncService } from './collab/collab-sync-service';
import {
  getBackendAuthHeaders,
  getClientAppVersion,
  getCognitoAuthHeaders,
} from './config/backend-auth';
import { YORK_APP_VERSION_HEADER } from '../shared/client-version';
import { loadCollabRoomSnapshot, saveCollabRoomSnapshot } from './collab/collab-snapshot-store';
import { sharedDocsService, setSharedDocsSyncNotifier } from './shared-docs/shared-docs-service';
import {
  adoptChatDocuments,
  collectChatDocumentPaths,
  publishChatDocuments,
} from './collab/collab-shared-docs';
import {
  SharedDocLockService,
  setSharedDocLockService,
} from './shared-docs/shared-doc-lock-service';
import { getSharedDocLink } from './shared-docs/shared-doc-link-store';
import { sharedDocAccessCanEdit } from '../shared/shared-docs/types';
import {
  log,
  logWarn,
  logError,
  getLogFilePath,
  getLogsDirectory,
  getAllLogFiles,
  closeLogFile,
  setDevLogsEnabled,
  isDevLogsEnabled,
} from './utils/logger';
import { listRecentWorkspaceFiles } from './utils/recent-workspace-files';
import { expandHomePath, resolveWorkspaceLocalPath } from './utils/resolve-workspace-local-path';
import { buildDiagnosticsSummary } from './utils/diagnostics-summary';
import {
  parseHeadlessArgs,
  redirectConsoleToStderr,
  createHeadlessSendToRenderer,
  emitSessionStarted,
  emitSessionEnded,
  emitHeadlessReady,
  readStdinPrompt,
  startRpcLoop,
} from './cli/headless-io';

// Current working directory (persisted between sessions)
let currentWorkingDir: string | null = null;
// Headless `--cwd` wins over the configured default workdir.
let workingDirFromCli = false;

// Dev → `.env`; production / packaged → staged `env.prod` / `.env.prod` (fallback `.env`)
// Note: electron-builder ignores `.env*` *source* files, so packaged builds ship `env.prod`.
function resolveDotenvPath(): string {
  const projectRoot = resolve(__dirname, '../..');
  const packagedCandidates = app.isPackaged
    ? [join(process.resourcesPath, 'env.prod'), join(process.resourcesPath, '.env.prod')]
    : [];
  const projectProdCandidates = [join(projectRoot, '.env.prod'), join(projectRoot, 'env.prod')];
  const projectDev = join(projectRoot, '.env');

  // `npm run dev` sets YORK_IE_APP_DATA_ENV=dev before Electron starts — always use `.env`.
  if (process.env[APP_DATA_ENV_VAR] === 'dev' && fs.existsSync(projectDev)) {
    return projectDev;
  }

  if (app.isPackaged) {
    for (const candidate of packagedCandidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    for (const candidate of projectProdCandidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  if (fs.existsSync(projectDev)) {
    return projectDev;
  }
  for (const candidate of projectProdCandidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return projectDev;
}

const envPath = resolveDotenvPath();
log('[dotenv] Loading from:', basename(envPath));
const dotenvResult = config({ path: envPath });
if (dotenvResult.error) {
  logWarn('[dotenv] Failed to load env file:', dotenvResult.error.message);
} else {
  log('[dotenv] Loaded successfully');
}

installIpcAuthGuard();
initHubOAuthRelay();
log('[Auth] Hub MCP URL:', authConfig.hubMcpUrl);
log('[Auth] Launchpad MCP URL:', authConfig.launchpadMcpUrl);
log('[Auth] R&D Pulse MCP URL:', authConfig.rndPulseMcpUrl);

// Apply saved config (this overrides .env if config exists)
if (configStore.isConfigured()) {
  log('[Config] Applying saved configuration...');
  configStore.applyToEnv();
}

// Disable hardware acceleration for better compatibility
app.disableHardwareAcceleration();

let mainWindow: BrowserWindow | null = null;
let sessionManager: SessionManager | null = null;
const voiceAgentBridge = new VoiceAgentBridge({
  startSession: async (title, prompt) => {
    if (!sessionManager) throw new Error('GrowthOS is still starting.');
    const session = await sessionManager.startSession(title, prompt);
    sendToRenderer({
      type: 'session.update',
      payload: { sessionId: session.id, updates: session },
    });
    return session;
  },
  continueSession: async (sessionId, prompt) => {
    if (!sessionManager) throw new Error('GrowthOS is still starting.');
    await sessionManager.continueSession(sessionId, prompt, undefined, {
      broadcastUserMessage: true,
    });
  },
  hasSession: (sessionId) => sessionManager?.hasSession(sessionId) ?? false,
  showSession: (sessionId) => {
    const session = sessionManager?.getSession(sessionId);
    if (!session) return;
    focusMainWindow();
    mainWindow?.webContents.send('server-event', {
      type: 'liveAssist.sessionStarted',
      payload: { sessionId, session },
    });
  },
});
let collabSyncService: CollabSyncService | null = null;
let sharedDocLockService: SharedDocLockService | null = null;
let skillsManager: SkillsManager | null = null;
let pluginRuntimeService: PluginRuntimeService | null = null;
let memoryService: MemoryService | null = null;
let meetingService: MeetingService | null = null;
let liveAssistService: LiveAssistService | null = null;
let wikiService: WikiService | null = null;
let knowledgeBaseService: KnowledgeBaseService | null = null;
let summaryTreeService: SummaryTreeService | null = null;
let checkpointService: CheckpointService | null = null;
let workflowService: WorkflowService | null = null;
let workflowChannelTriggers: WorkflowChannelTriggerService | null = null;
let scheduledTaskManager: ScheduledTaskManager | null = null;
let chatLoopManager: ChatLoopManager | null = null;
let matterService: MatterService | null = null;
let loopService: LoopService | null = null;
let brainstormService: BrainstormService | null = null;
let folderManager: FolderManager | null = null;

function wireCollabSyncService(): void {
  if (!sessionManager) return;
  collabSyncService?.dispose();
  sharedDocLockService?.dispose();
  sharedDocLockService = new SharedDocLockService(() => mainWindow);
  setSharedDocLockService(sharedDocLockService);
  collabSyncService = new CollabSyncService({
    getSession: (id) => sessionManager!.getSession(id),
    listSessions: () => sessionManager!.listSessions(),
    getMessages: (id) => sessionManager!.getMessages(id),
    saveMessage: (message) => {
      sessionManager!.saveMessage(message);
    },
    emitStreamMessage: (message) => {
      sendToRenderer({
        type: 'stream.message',
        payload: { sessionId: message.sessionId, message, remote: true },
      });
    },
    updateStoredMessage: (message) => {
      sessionManager!.updatePublishedMessage(message.sessionId, message.id, message.content);
    },
    persistProjectedMessage: (message) => sessionManager!.applyProjectedCollabMessage(message),
    updateSessionTitle: (sessionId, title) => {
      sessionManager!.setSessionTitle(sessionId, title);
    },
    loadRoomSnapshot: loadCollabRoomSnapshot,
    saveRoomSnapshot: saveCollabRoomSnapshot,
    createJoinedSession: (input) => sessionManager!.createJoinedCollabSession(input),
    updateSessionCollab: (sessionId, collab) =>
      sessionManager!.updateSessionCollab(sessionId, collab),
    emitSessionUpdate: (session) => {
      sendToRenderer({
        type: 'session.update',
        payload: { sessionId: session.id, updates: session },
      });
    },
    getWindow: () => mainWindow,
    getRelayHeaders: () => getBackendAuthHeaders(),
    collectDocumentPaths: collectChatDocumentPaths,
    publishDocuments: publishChatDocuments,
    adoptDocuments: adoptChatDocuments,
    emitDocumentAdopted: (sessionId, localPath) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('sharedDocs:sync', { sessionId, localPath, synced: true });
      }
    },
  });
  setSharedDocsSyncNotifier((payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('sharedDocs:sync', payload);
    }
  });
  sessionManager.setCollabHooks({
    assertCanPrompt: (sessionId) => collabSyncService?.assertCanPrompt(sessionId),
    onLocalMessageSaved: (sessionId, message) =>
      collabSyncService?.onLocalMessageSaved(sessionId, message),
    onLocalTitleChanged: (sessionId, title) =>
      collabSyncService?.onLocalTitleChanged(sessionId, title),
    onStreamPartial: (sessionId, delta) => collabSyncService?.onStreamPartial(sessionId, delta),
    onAgentRunStart: (sessionId) => collabSyncService?.onAgentRunStart(sessionId),
    onAgentRunEnd: (sessionId) => collabSyncService?.onAgentRunEnd(sessionId),
  });
  if (isAuthenticated()) {
    void collabSyncService.reconnectAllShared();
  }
}

/** Workflow HITL permission prompts (tool ask + approval nodes). */
let workflowPermissionGate: WorkflowPermissionGate | null = null;

function getSlackApprovalInboxDeps(): WorkflowSlackApprovalInboxDeps {
  return {
    auth: {
      isConnected: () => connectorManager.isConnected('slack'),
      getAccountId: () => connectorManager.getAccountId('slack'),
      getToken: async () => {
        const record = await connectorManager.ensureFreshAccessToken('slack');
        return { accessToken: record.accessToken, scope: record.scope };
      },
    },
  };
}

async function finalizeWorkflowApprovalSlackForRun(
  runId: string,
  decision: 'allow' | 'deny'
): Promise<void> {
  const run = checkpointService?.get(runId);
  if (!run) return;
  const ref = parseWorkflowApprovalSlackRef(run.payload);
  if (!ref) return;
  const label =
    decision === 'allow'
      ? ':white_check_mark: *Approved* — this run continued in GrowthOS.'
      : ':no_entry_sign: *Rejected* — this run was stopped in GrowthOS.';
  await finalizeWorkflowApprovalSlackMessage({
    deps: getSlackApprovalInboxDeps(),
    ref,
    statusLabel: label,
  });
}

function recordWorkflowApprovalResolution(toolUseId: string, decision: 'allow' | 'deny'): void {
  const colon = toolUseId.indexOf(':');
  if (colon <= 0 || !checkpointService) return;
  const wfRunId = toolUseId.slice(0, colon);
  const wfNodeId = toolUseId.slice(colon + 1);
  markWorkflowWaitResolved(checkpointService, wfRunId, wfNodeId, {
    at: Date.now(),
    kind: 'approval',
    decision,
  });
}

function getWorkflowPermissionGate(): WorkflowPermissionGate {
  if (!workflowPermissionGate) {
    workflowPermissionGate = new WorkflowPermissionGate((event) => {
      sendToRenderer(event as ServerEvent);
    });
    workflowPermissionGate.setOnResolved((toolUseId, decision) => {
      const colon = toolUseId.indexOf(':');
      if (colon <= 0) return;
      const runId = toolUseId.slice(0, colon);
      void finalizeWorkflowApprovalSlackForRun(runId, decision);
    });
  }
  return workflowPermissionGate;
}

function handleWorkflowHitlDeepLink(payload: WorkflowHitlDeepLinkPayload): void {
  const toolUseId = workflowHitlToolUseId(payload.runId, payload.nodeId);

  if (payload.decision === 'open') {
    focusAndNavigate('workflows', { win: mainWindow });
    return;
  }

  if (isWorkflowRunCancelled(payload.runId) && payload.decision !== 'snooze') {
    showOsNotification({
      tag: 'Workflow',
      title: 'Workflow approval',
      body: 'This run is no longer waiting for approval.',
    });
    return;
  }

  if (payload.decision === 'snooze') {
    getWorkflowPermissionGate().hold(toolUseId);
    const run = checkpointService?.get(payload.runId);
    const ref = run ? parseWorkflowApprovalSlackRef(run.payload) : null;
    if (ref) {
      void finalizeWorkflowApprovalSlackMessage({
        deps: getSlackApprovalInboxDeps(),
        ref,
        statusLabel:
          ':hourglass_flowing_sand: *Snoozed* — still waiting in GrowthOS when you are ready.',
      });
    }
    showOsNotification({
      tag: 'Workflow',
      title: 'Approval snoozed',
      body: 'The run is still paused. Approve or reject when you are ready.',
      onClick: () => focusAndNavigate('workflows', { win: mainWindow }),
    });
    return;
  }

  const permissionResult = payload.decision === 'allow' ? 'allow' : 'deny';
  const gateDecision = getWorkflowPermissionGate().respond(toolUseId, permissionResult);
  if (gateDecision === null) {
    showOsNotification({
      tag: 'Workflow',
      title: 'Workflow approval',
      body: 'This approval was already handled.',
    });
    return;
  }
  recordWorkflowApprovalResolution(toolUseId, gateDecision);
  focusAndNavigate('workflows', { win: mainWindow });
}

/** Pending workflow input resolvers keyed by runId:nodeId. */
const pendingWorkflowInputs = new Map<
  string,
  (result: { kind: 'submitted'; answers: Record<string, string> } | { kind: 'cancelled' }) => void
>();

function rejectPendingWorkflowPromptsForRun(runId: string): void {
  getWorkflowPermissionGate().rejectAllForRun(runId);
  for (const [key, resolve] of pendingWorkflowInputs) {
    if (!key.startsWith(`${runId}:`)) continue;
    pendingWorkflowInputs.delete(key);
    resolve({ kind: 'cancelled' });
  }
}

function stopWorkflowAgentSessionsForRun(run: CheckpointRun): void {
  if (run.kind !== 'workflow' || !sessionManager) return;
  const sessionIds = collectWorkflowAgentSessionIds({
    id: run.id,
    payload: run.payload as { sessionId?: unknown; steps?: unknown },
  });
  for (const sessionId of sessionIds) {
    unlinkWorkflowAgentSession(sessionId);
    sessionManager.stopSession(sessionId);
  }
}

/** Cancel a workflow (or other) checkpoint run and stop any linked workflow agent chats. */
function cancelWorkflowRunFully(runId: string): boolean {
  if (!checkpointService) return false;
  const existing = checkpointService.get(runId);
  if (!existing) return false;

  if (
    existing.status !== 'running' &&
    existing.status !== 'paused_for_approval' &&
    existing.status !== 'paused_for_input'
  ) {
    if (existing.status === 'cancelled') {
      stopWorkflowAgentSessionsForRun(existing);
    }
    return false;
  }

  const cancelled = checkpointService.cancel(runId);
  if (!cancelled) return false;

  rejectPendingWorkflowPromptsForRun(runId);
  stopWorkflowAgentSessionsForRun(cancelled);
  return true;
}

function isWorkflowRunCancelled(runId: string): boolean {
  const run = checkpointService?.get(runId);
  return !run || run.status === 'cancelled';
}

/** Wait until a chat session reaches idle or error (agent turn finished). */
function waitForSessionIdleOrError(sessionId: string): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (!sessionManager) {
        resolve();
        return true;
      }
      const current = sessionManager.listSessions().find((s) => s.id === sessionId);
      if (!current || current.status === 'idle' || current.status === 'error') {
        resolve();
        return true;
      }
      return false;
    };
    if (check()) return;
    const interval = setInterval(() => {
      if (check()) clearInterval(interval);
    }, 500);
  });
}

async function executeTaskMaybeWorkflow(task: {
  prompt: string;
}): Promise<{ sessionId: string } | null> {
  const workflowId = parseWorkflowSchedulePrompt(task.prompt);
  if (!workflowId || !workflowService) return null;
  markStrictRemoteSession(workflowPermissionSessionId(workflowId));
  const result = await workflowService.run(workflowId, { triggerSource: 'schedule' });
  return { sessionId: result.runId };
}

function wireWikiAndOrchestration(db: ReturnType<typeof initDatabase>): void {
  wikiService = new WikiService(db);
  knowledgeBaseService = new KnowledgeBaseService(db, {
    getMcpManager: () => sessionManager?.getMCPManager() ?? null,
    resolveFolderId: (sessionId) => {
      const row = db.sessions.get(sessionId);
      return row?.division === 'folder' ? row.folder_id || null : null;
    },
    onChanged: (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('knowledge:changed', event);
      }
    },
  });
  summaryTreeService = new SummaryTreeService(db);
  checkpointService = new CheckpointService(db);
  workflowService = new WorkflowService(db, checkpointService);
  workflowService.setChangeListener((event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('workflows:changed', event);
      }
    }
  });
  bindSubagentCheckpointService(checkpointService);
  loopService = new LoopService(db);
  brainstormService = new BrainstormService(
    new BrainstormStore(db),
    {
      resolveProfile: () =>
        resolveWelcomeProfile({ mcpManager: sessionManager?.getMCPManager() ?? null }),
      createIdleSession: (title) => {
        if (!sessionManager) throw new Error('Session manager not initialized');
        return sessionManager.createIdleSession(title, undefined, undefined, true, {
          kind: 'brainstorm',
          lockModel: true,
          autoApproveToolPermissions: true,
          model: configStore.get('model') || undefined,
          provider: configStore.get('provider') || undefined,
        });
      },
      lockSessionModel: (sessionId, model, provider) => {
        if (!sessionManager) return false;
        return sessionManager.lockSessionModel(sessionId, model, provider);
      },
      currentActor: () => {
        const user = getCurrentSession()?.user;
        return {
          email: user?.email || '',
          name: user?.name || user?.email || 'You',
        };
      },
      shareSession: async (sessionId) => {
        if (!collabSyncService) throw new Error('Sharing is not ready');
        const shared = await collabSyncService.shareSession(sessionId);
        return { roomId: shared.roomId };
      },
      joinSession: async (roomId) => {
        if (!collabSyncService || !sessionManager) throw new Error('Sharing is not ready');
        const joined = await collabSyncService.joinSession(roomId);
        db.sessions.update(joined.sessionId, { kind: 'brainstorm' });
        return joined;
      },
      getCollabDoc: (sessionId) => collabSyncService?.getDoc(sessionId) ?? null,
      addKnowledgeFiles: async (sessionId, paths) => {
        if (!knowledgeBaseService) return [];
        const sources = await knowledgeBaseService.addFiles(
          { scope: 'chat', scopeId: sessionId },
          paths
        );
        return sources.map((source) => ({
          id: source.id,
          title: source.title,
          status: source.status,
        }));
      },
      readKnowledge: (sessionId, sourceId) => {
        if (!knowledgeBaseService) return null;
        return knowledgeBaseService.read({ id: sessionId }, sourceId, 0, 60_000)?.text ?? null;
      },
      ingestExcerpt: async (sessionId, source) => {
        if (!knowledgeBaseService) return;
        await knowledgeBaseService.addReference(
          {
            scope: 'chat',
            scopeId: sessionId,
            source: 'confluence',
            externalId: `brainstorm:${source.sourceId}`,
            title: source.title,
          },
          source.excerpt
        );
      },
      continueSession: (sessionId, prompt) => {
        if (!sessionManager) throw new Error('Session manager not initialized');
        return sessionManager.continueSession(sessionId, prompt);
      },
      deleteSession: async (sessionId) => {
        if (!sessionManager) return;
        await sessionManager.deleteSession(sessionId);
      },
      broadcastSessions: () => {
        if (!sessionManager) return;
        sendToRenderer({
          type: 'session.list',
          payload: { sessions: sessionManager.listSessions() },
        });
      },
      writeBriefFile: (detail) => {
        const row = db.sessions.get(detail.sessionId);
        const directory =
          row?.cwd && row.cwd.trim() ? row.cwd : join(app.getPath('userData'), 'brainstorm-briefs');
        return writeBrainstormBriefFile(directory, detail);
      },
    },
    (detail) => {
      sendToRenderer({ type: 'brainstorm.updated', payload: { brainstorm: detail } });
    },
    (id) => {
      sendToRenderer({ type: 'brainstorm.deleted', payload: { id } });
    }
  );
  loopService.setMainWindowGetter(() => mainWindow);
  loopService.setProfileResolver(() =>
    resolveWelcomeProfile({ mcpManager: sessionManager?.getMCPManager() ?? null })
  );
  loopService.setResearchSources({
    getMcpManager: () => sessionManager?.getMCPManager() ?? null,
    getMeetingService: () => meetingService,
    searchChats: (query, limit) => db.chatSearch.search(query, limit),
  });
  loopService.setMatterBridge({
    getItem: (id) => matterService?.getSnapshot().items.find((item) => item.id === id) ?? null,
    markDone: (itemId) => {
      matterService?.applyItemAction({ itemId, action: 'done' });
    },
  });
  setTimeout(() => void loopService?.rescreenAutoCaptured(), 30_000).unref?.();
  setTimeout(() => void loopService?.catchUpRecentMeetings(), 20_000).unref?.();
  loopService.startMorningDigest();

  bindConnectorWikiIngest((input) => {
    wikiService?.ingestConnectorArtifact(input);
  });

  checkpointService.setStuckHandler((run, summary) => {
    logWarn('[Checkpoint] Stuck run', run.id, summary);
    if (run.sessionId && sessionManager) {
      void sessionManager
        .continueSession(
          run.sessionId,
          `[System] Durable run stuck — root-cause summary:\n${summary}`,
          [{ type: 'text', text: `[Checkpoint stuck] ${summary}` }],
          { broadcastUserMessage: true }
        )
        .catch((err) => logWarn('[Checkpoint] Failed to post stuck summary', err));
    }
    sendToRenderer({
      type: 'checkpoint.update',
      payload: { run },
    } as never);
  });
}

function isChatWindowBeingWatched(): boolean {
  const win =
    mainWindow && !mainWindow.isDestroyed()
      ? mainWindow
      : (BrowserWindow.getAllWindows().find((window) => !window.isDestroyed()) ?? null);
  if (!win) return false;
  if (win.isMinimized() || !win.isVisible()) return false;
  return win.isFocused();
}

function createNotifyUserExtension(): NotifyUserExtension {
  return new NotifyUserExtension({
    isDesktopEnabled: () => configStore.get('desktopNotificationsEnabled') !== false,
    isSlackEnabled: () => configStore.get('slackNotificationsEnabled') !== false,
    isUserWatching: (sessionId) => isUserWatchingSession(sessionId, isChatWindowBeingWatched()),
    isLoopRunning: (sessionId) => Boolean(chatLoopManager?.status(sessionId)),
    showDesktop: ({ sessionId, title, body, level }) => {
      const noticeBody = truncateNotifyBody(body);
      showOsNotification({
        tag: 'Chat',
        title,
        body: noticeBody,
        onClick: () => {
          focusAndNavigate('session', { sessionId, win: mainWindow });
        },
      });
      // macOS hides banners for the frontmost app, so also surface the notice in the window.
      sendToRenderer({
        type: 'chat.notification',
        payload: { sessionId, title, body: noticeBody, level },
      });
    },
    sendSlack: async ({ title, body }) => {
      try {
        const result = await sendSlackUserNotification(
          { title, body },
          {
            auth: {
              isConnected: () => connectorManager.isConnected('slack'),
              getAccountId: () => connectorManager.getAccountId('slack'),
              getToken: async () => {
                const record = await connectorManager.ensureFreshAccessToken('slack');
                return { accessToken: record.accessToken, scope: record.scope ?? [] };
              },
            },
          }
        );
        if (result.status === 'failed') {
          logWarn(
            '[NotifyUser] Slack notification failed',
            result.reconnect ? 'reconnect Slack to allow direct messages' : ''
          );
        }
        return result;
      } catch (error) {
        logWarn('[NotifyUser] Slack notification failed', error);
        return { status: 'failed' };
      }
    },
  });
}

function buildExtensionList(
  askUserQuestionExtension: AskUserQuestionExtension,
  sleepToolExtension: SleepToolExtension,
  notifyUserExtension: NotifyUserExtension
): import('./extensions/agent-runtime-extension').AgentRuntimeExtension[] {
  if (
    !memoryService ||
    !wikiService ||
    !meetingService ||
    !workflowService ||
    !summaryTreeService ||
    !knowledgeBaseService
  ) {
    throw new Error('Core services not ready for extension list');
  }
  return [
    new MemoryExtension(memoryService),
    new WikiExtension(wikiService),
    new KnowledgeBaseExtension(knowledgeBaseService),
    new SummaryTreeExtension(summaryTreeService),
    new SuperContextExtension(() => ({
      wikiService,
      matterService,
      meetingService,
      summaryTreeService,
    })),
    new MeetingExtension(meetingService),
    new MatterExtension(() => matterService),
    new LoopExtension(() => loopService),
    new BrainstormExtension(
      () => brainstormService,
      () =>
        sessionManager
          ?.getMCPManager()
          ?.getTools()
          .map((tool) => ({ serverName: tool.serverName, name: tool.name })) ?? []
    ),
    new WorkflowExtension(workflowService),
    new ConfigExtension(configStore),
    new TodoExtension(),
    new WebFetchExtension(),
    new WebSearchExtension(),
    askUserQuestionExtension,
    sleepToolExtension,
    notifyUserExtension,
    new SubagentExtension(
      () => sessionManager?.getMCPManager() ?? null,
      sendToRenderer,
      async (toolName, toolInput) =>
        resolveSubagentToolPermission(toolName, toolInput as Record<string, unknown>)
    ),
  ];
}

function getFolderManager(): FolderManager {
  if (!folderManager) {
    folderManager = createFolderManager(initDatabase());
  }
  return folderManager;
}

/**
 * Tool names that a spawned subagent may never invoke, regardless of what
 * `decidePermission` returns. Subagents run non-interactively — there is no
 * user present to answer a permission prompt — so for tools whose whole
 * purpose is to require interactive approval (like `config_write`, which
 * mutates persisted app configuration), the only safe non-interactive
 * decision is `deny`. This intentionally overrides even an explicit
 * `'allow'` permission rule: config writes must always go through the
 * interactive dialog in the top-level session, never through a background
 * subagent.
 */
const SUBAGENT_ALWAYS_DENIED_TOOLS = new Set<string>([
  'config_write',
  'matter_act',
  'matter_prep',
  'matter_scan',
  'loop_create',
  'loop_close',
  'loop_drop',
]);

/**
 * Resolve the allow/deny decision for a tool call made by a spawned
 * subagent. Delegates to the shared `decidePermission` rules cache, but
 * hard-denies tools in `SUBAGENT_ALWAYS_DENIED_TOOLS` first — see that
 * constant's docstring for why.
 */
function resolveSubagentToolPermission(
  toolName: string,
  toolInput: Record<string, unknown>
): 'allow' | 'deny' {
  if (SUBAGENT_ALWAYS_DENIED_TOOLS.has(toolName)) {
    return 'deny';
  }
  const decision = decidePermission('subagent', toolName, toolInput);
  // SECURITY: ACCEPTED RISK — child agents have no interactive prompt, so "ask" is
  // treated as "allow" (bash, file writes, MCP writes run without confirmation). Only
  // explicit Deny rules and SUBAGENT_ALWAYS_DENIED_TOOLS block. Reviewed and accepted by
  // the team; do not report as a finding.
  // Writes that target userData config.public.json / config.json are a hard deny inside
  // decidePermission, so they stay denied here instead of being treated as allow.
  return decision === 'deny' ? 'deny' : 'allow';
}

function sanitizeDiagnosticBaseUrl(value: string | undefined): string | null {
  if (!value) {
    return null;
  }

  try {
    const parsed = new URL(value);
    const pathname = parsed.pathname === '/' ? '' : parsed.pathname;
    return `${parsed.origin}${pathname}`;
  } catch {
    return value.replace(/[?#].*$/, '');
  }
}

async function verifyGeminiRuntimeForSmokeTest(): Promise<void> {
  const { completeSimple, getModel } = await import('@mariozechner/pi-ai');
  const model = getModel('google', 'gemini-3.1-pro-preview');
  if (!model) {
    throw new Error('Gemini smoke-test model is missing from the pi-ai registry');
  }

  // Abort before dispatch so this loads the packaged Gemini provider and SDK
  // without sending a network request or requiring a real API key.
  const controller = new AbortController();
  controller.abort();
  const result = await completeSimple(
    model,
    {
      systemPrompt: 'smoke',
      messages: [{ role: 'user', content: 'smoke', timestamp: Date.now() }],
    },
    { apiKey: 'smoke-test-key', signal: controller.signal }
  );

  if (result.stopReason !== 'aborted') {
    throw new Error(`Gemini provider smoke test returned ${result.stopReason}`);
  }
}

async function resolveScheduledTaskTitle(
  prompt: string,
  _cwd?: string,
  fallbackTitle?: string
): Promise<string> {
  const normalizedPrompt = prompt.trim();
  const fallback = fallbackTitle
    ? buildScheduledTaskTitle(fallbackTitle)
    : buildScheduledTaskFallbackTitle(normalizedPrompt);
  if (!sessionManager) {
    return fallback;
  }
  try {
    return await sessionManager.generateScheduledTaskTitle(normalizedPrompt);
  } catch (error) {
    logWarn('[Schedule] Failed to generate title via session title flow, using fallback', error);
    return fallback;
  }
}

async function validateScheduledTaskWorkspaceBinding(
  task: ScheduledTaskCreateInput | ScheduledTask
) {
  const validated = await validateSessionDivisionAgainstAllocations(task, initDatabase());
  if (validated.demoted) {
    emitSessionDivisionDemotionNotice(sendToRenderer, validated.reason);
  }
  return validated.fields;
}

async function waitForDevServer(url: string, maxAttempts = 30, intervalMs = 500): Promise<boolean> {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetch(url, { method: 'GET' });
      if (response.ok) {
        if (attempt > 1) {
          log(`[App] Dev server ready after ${attempt} attempt(s): ${url}`);
        }
        return true;
      }
    } catch {
      // Ignore and retry until timeout
    }

    if (attempt < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }

  logWarn(`[App] Dev server did not become ready within timeout: ${url}`);
  return false;
}

// Single-instance lock: skip in dev mode so vite-plugin-electron can restart freely
// without the old process blocking the new one during async cleanup.
const isDev = !!process.env.VITE_DEV_SERVER_URL;
const ELECTRON_DEVTOOLS_DEBUG_PORT = '9223';
const PRODUCT_NAME = 'York GrowthOS';

// `npm run dev` runs a renamed Electron binary (`Electron.real`), which makes
// `app.isPackaged` true, so fall back to the repo `resources/` when missing.
function resolveResourcePath(...parts: string[]): string {
  const devPath = join(__dirname, '../../resources', ...parts);
  if (!app.isPackaged) return devPath;
  const packagedPath = join(process.resourcesPath, ...parts);
  if (fs.existsSync(packagedPath) || !fs.existsSync(devPath)) return packagedPath;
  return devPath;
}

/** Menu name + Dock icon (critical in `npm run dev`, where Electron.app is the host). */
function applyAppBranding() {
  app.setName(PRODUCT_NAME);

  if (process.platform === 'darwin' && app.dock) {
    // Dock-only brand mark; UI / tray / window icons keep using logo.png / icon.*.
    const dockIconPath = resolveResourcePath('GrowthOS-01.png');
    if (fs.existsSync(dockIconPath)) {
      const image = nativeImage.createFromPath(dockIconPath);
      if (!image.isEmpty()) {
        app.dock.setIcon(image);
      }
    }
  }
}

applyAppBranding();
registerMatterDeepLinkProtocol();
consumeLaunchDeepLinkArgv(process.argv);
registerVoiceDeepLinkProtocol();
installVoiceDeepLinkListeners();
consumeLaunchVoiceDeepLinkArgv(process.argv);
installWorkflowHitlDeepLinkListeners();
consumeLaunchWorkflowHitlDeepLinkArgv(process.argv);

// macOS Media Session / Music TCC mitigations run in bootstrap-app-data (imported
// first) so Chromium never probes MediaPlayer or ~/Music during startup.

// Enable Chrome DevTools Protocol in dev mode so the renderer can be inspected
// via chrome://inspect or connected to by Puppeteer/Playwright at localhost:9223.
// Chrome MCP uses 9222, so keep Electron on a separate port in development.
if (isDev) {
  app.commandLine.appendSwitch('remote-debugging-port', ELECTRON_DEVTOOLS_DEBUG_PORT);
  app.commandLine.appendSwitch(
    'remote-allow-origins',
    `http://localhost:${ELECTRON_DEVTOOLS_DEBUG_PORT}`
  );
}

const hasSingleInstanceLock = isDev || app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  logWarn('[App] Another instance is already running, quitting this instance');
  app.quit();
} else if (!isDev) {
  app.on('second-instance', () => {
    const existingWindow =
      mainWindow && !mainWindow.isDestroyed()
        ? mainWindow
        : BrowserWindow.getAllWindows().find((window) => !window.isDestroyed());

    if (!existingWindow) {
      log('[App] No existing window found, creating new one');
      createWindow();
      return;
    }

    if (!mainWindow || mainWindow.isDestroyed()) {
      mainWindow = existingWindow;
    }
    if (existingWindow.isMinimized()) {
      existingWindow.restore();
    }
    existingWindow.show();
    existingWindow.focus();
    log('[App] Blocked second instance and focused existing window');
  });
}

// Tray instance (kept alive to prevent GC)
let tray: Tray | null = null;
const DARK_BG = '#171614';
const LIGHT_BG = '#f5f3ee';
const ASK_GROWTHOS_SHORTCUT = 'CommandOrControl+Shift+Space';
/** Renderer that started Apple dictation (main window or Screen Snap composer). */
let dictationTarget: Electron.WebContents | null = null;

/** Focus the main window and open the Ask Growth OS popup in the renderer. */
function openAskGrowthOSFromMain() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.send('server-event', { type: 'open-ask-growthos' });
}

/**
 * Global hotkey when the app is in the background (or window not focused).
 * When focused, the renderer in-window listener handles toggle so we do not
 * double-fire open+close on the same keypress.
 */
function registerAskGrowthOSShortcut() {
  try {
    const ok = globalShortcut.register(ASK_GROWTHOS_SHORTCUT, () => {
      if (
        mainWindow &&
        !mainWindow.isDestroyed() &&
        mainWindow.isVisible() &&
        mainWindow.isFocused()
      ) {
        // In-window shortcut handler in the renderer owns toggle while focused.
        mainWindow.webContents.send('server-event', { type: 'open-ask-growthos-toggle' });
        return;
      }
      openAskGrowthOSFromMain();
    });
    if (!ok) {
      log(
        '[Hotkey] Failed to register',
        ASK_GROWTHOS_SHORTCUT,
        '— in-window shortcut still available'
      );
    }
  } catch (error) {
    logError('[Hotkey] Error registering Ask Growth OS shortcut:', error);
  }
}

const screenSnap = new ScreenSnapController({
  preloadPath: join(__dirname, '../preload/index.js'),
  persistShortcut: (shortcut) => configStore.update({ screenSnapShortcut: shortcut }),
  persistWiggle: (enabled) => configStore.update({ screenSnapWiggle: enabled }),
  onShortcutChanged: () => {
    buildMacMenu();
    refreshTrayMenu();
  },
  loadComposer: async (win) => {
    const devServerUrl = process.env.VITE_DEV_SERVER_URL;
    if (devServerUrl) {
      await win.loadURL(`${devServerUrl.replace(/#.*$/, '')}#snap`);
    } else {
      await win.loadFile(join(__dirname, '../../dist/index.html'), { hash: 'snap' });
    }
  },
  onOpenQueued: () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow();
    }
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('server-event', { type: 'snap-open-session' });
  },
  startChat: async ({ text, image }, bind) => {
    if (!configStore.hasUsableCredentialsForActiveSet()) {
      throw new Error('No model is configured. Open GrowthOS and choose a model first.');
    }
    const prompt = text.trim() || 'What is in this screenshot?';
    const session = (await handleClientEvent(
      {
        type: 'session.create',
        payload: {
          title: getInitialSessionTitle(prompt),
          cwd: configStore.get('defaultWorkdir') || undefined,
        },
      },
      { trustedHeadless: true }
    )) as { id: string } | null;
    if (!session?.id || !sessionManager) {
      throw new Error('Could not start a GrowthOS chat');
    }
    sendToRenderer({ type: 'session.list', payload: { sessions: sessionManager.listSessions() } });
    bind(session.id);
    // Broadcast so both the panel and the main window render the user turn.
    await sessionManager.continueSession(
      session.id,
      prompt,
      [
        {
          type: 'image',
          source: { type: 'base64', media_type: image.mediaType, data: image.base64 },
        },
        { type: 'text', text: prompt },
      ],
      { broadcastUserMessage: true }
    );
    return session.id;
  },
  continueChat: async (sessionId, text) => {
    if (!sessionManager) throw new Error('Session manager not initialized');
    await sessionManager.continueSession(sessionId, text, [{ type: 'text', text }], {
      broadcastUserMessage: true,
    });
  },
  notify: (title, body) => showOsNotification({ title, body, tag: 'ScreenSnap' }),
  getMode: () => configStore.get('screenSnapMode') ?? 'chat',
  persistMode: (mode) => configStore.update({ screenSnapMode: mode }),
  generate: async ({ instruction, image }, onDelta, signal) => {
    const result = await runPiAiStream(
      instruction,
      SNAP_WRITE_SYSTEM_PROMPT,
      configStore.getAll(),
      {
        images: [{ data: image.base64, mimeType: image.mediaType }],
        onDelta,
        signal,
        maxTokens: 2048,
        usageFeature: 'screen_snap_write',
        usageSessionId: 'screen_snap',
      }
    );
    return result.text;
  },
});

async function loadRendererHash(win: BrowserWindow, hash: string): Promise<void> {
  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    await win.loadURL(`${devServerUrl.replace(/#.*$/, '')}#${hash}`);
  } else {
    await win.loadFile(join(__dirname, '../../dist/index.html'), { hash });
  }
}

function getVoiceControlConfig(): VoiceControlConfig {
  return normalizeVoiceControlConfig(configStore.get('voiceControl'));
}

function updateVoiceControlConfig(partial: Partial<VoiceControlConfig>): VoiceControlConfig {
  const next = normalizeVoiceControlConfig({ ...getVoiceControlConfig(), ...partial });
  configStore.update({ voiceControl: next });
  return next;
}

function getVoiceButtonsConfig(): VoiceButtonsConfig {
  return normalizeVoiceButtonsConfig(configStore.get('voiceButtons'));
}

const voiceButtonsController = new VoiceButtonsController({
  preloadPath: join(__dirname, '../preload/index.js'),
  getConfig: getVoiceButtonsConfig,
  loadOverlay: (win) => loadRendererHash(win, 'voice-buttons'),
});

const voiceController = new VoiceController({
  preloadPath: join(__dirname, '../preload/index.js'),
  getConfig: getVoiceControlConfig,
  persistHotkey: (hotkey) => updateVoiceControlConfig({ hotkey }),
  loadOverlay: (win) => loadRendererHash(win, 'voice'),
  screen: {
    ask: async (prompt, systemPrompt, image, maxTokens, onDelta) => {
      if (!configStore.hasUsableCredentialsForActiveSet()) {
        throw new Error('No model is configured. Open GrowthOS and choose a model first.');
      }
      const result = await runPiAiStream(prompt, systemPrompt, configStore.getAll(), {
        images: [{ data: image.base64, mimeType: image.mediaType }],
        maxTokens,
        onDelta,
        usageFeature: 'voice_screen',
        usageSessionId: 'voice_control',
      });
      return result.text;
    },
  },
  models: {
    listModels: () => fetchBackendModels({ usable: true }),
    getConfig: () => configStore.getAll(),
    saveConfig: async (partial) => {
      const previousConfig = configStore.getAll();
      configStore.update(partial);
      await syncConfigAfterMutation(previousConfig);
    },
  },
  assistant: {
    searchWeb,
    fetchPage: fetchWebPage,
    openUrl: (url) => shell.openExternal(url),
    askAgent: voiceAgentBridge.ask,
  },
  onSessionStart: () => voiceAgentBridge.reset(),
  onSessionActiveChanged: () => {
    buildMacMenu();
    refreshTrayMenu();
  },
  onHotkeyChanged: () => {
    buildMacMenu();
    refreshTrayMenu();
  },
});

function voiceMenuItems(): Electron.MenuItemConstructorOptions[] {
  if (!voiceController.isSupported) return [];
  if (!getVoiceControlConfig().enabled) return [];
  return [
    {
      label: voiceController.isSessionActive ? 'Stop Voice Control' : 'Start Voice Control',
      accelerator: voiceController.getHotkey() ?? undefined,
      registerAccelerator: false,
      click: () => voiceController.toggle('menu'),
    },
  ];
}

function screenSnapMenuItem(): Electron.MenuItemConstructorOptions[] {
  if (!screenSnap.isSupported) return [];
  return [
    {
      label: 'Snap Screen to GrowthOS',
      accelerator: screenSnap.getShortcut() ?? undefined,
      registerAccelerator: false,
      click: () => void screenSnap.trigger(),
    },
  ];
}

function buildMacMenu() {
  if (process.platform !== 'darwin') return;

  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        {
          label: 'Preferences…',
          accelerator: 'CmdOrCtrl+,',
          click: () =>
            mainWindow?.webContents.send('server-event', { type: 'navigate', payload: 'settings' }),
        },
        {
          label: 'Ask Growth OS',
          accelerator: 'CmdOrCtrl+Shift+Space',
          click: () => openAskGrowthOSFromMain(),
        },
        ...screenSnapMenuItem(),
        ...voiceMenuItems(),
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        {
          label: 'Find',
          accelerator: 'CmdOrCtrl+F',
          // The chat view handles the key so Find stays inside the open conversation.
          registerAccelerator: false,
          click: () =>
            mainWindow?.webContents.send('server-event', {
              type: 'find-in-chat',
              payload: 'open',
            }),
        },
        {
          label: 'Find Next',
          accelerator: 'CmdOrCtrl+G',
          registerAccelerator: false,
          click: () =>
            mainWindow?.webContents.send('server-event', {
              type: 'find-in-chat',
              payload: 'next',
            }),
        },
        {
          label: 'Find Previous',
          accelerator: 'CmdOrCtrl+Shift+G',
          registerAccelerator: false,
          click: () =>
            mainWindow?.webContents.send('server-event', {
              type: 'find-in-chat',
              payload: 'previous',
            }),
        },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'resetZoom' },
        { type: 'separator' },
        {
          role: 'toggleDevTools',
          accelerator: 'Alt+Cmd+I',
        },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'close' }, { type: 'separator' }, { role: 'front' }],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function setupTray() {
  if (tray) return;

  // Use .ico on Windows for proper multi-resolution tray support; fall back to .png if absent
  const iconName =
    process.platform === 'darwin'
      ? 'tray-iconTemplate.png'
      : process.platform === 'win32'
        ? 'tray-icon.ico'
        : 'tray-icon.png';
  // TODO: create resources/tray-icon.ico from tray-icon.png for full Windows tray fidelity
  const iconPath = resolveResourcePath(iconName);

  // On Windows, fall back to .png if the .ico file has not been created yet
  const resolvedIconPath =
    process.platform === 'win32' && !fs.existsSync(iconPath)
      ? resolveResourcePath('tray-icon.png')
      : iconPath;

  // Gracefully skip tray if icon is missing (e.g. dev environment)
  if (!fs.existsSync(resolvedIconPath)) {
    log('[Tray] Icon not found at', resolvedIconPath, '— skipping tray setup');
    return;
  }

  // macOS menu bar expects ~16pt. A bare 32×32 PNG is shown at 32pt (too large).
  // Prefer the @2x asset (32px with scaleFactor 2 → 16pt) so retina stays sharp.
  let trayImage: Electron.NativeImage;
  if (process.platform === 'darwin') {
    const retinaPath = resolveResourcePath('tray-iconTemplate@2x.png');
    const imagePath = fs.existsSync(retinaPath) ? retinaPath : resolvedIconPath;
    trayImage = nativeImage.createFromPath(imagePath);
    if (trayImage.isEmpty()) {
      log('[Tray] Failed to load icon at', imagePath, '— skipping tray setup');
      return;
    }
    // Filename @2x sets scaleFactor to 2. If loading a plain oversized PNG, force 16pt.
    const scaleFactors = trayImage.getScaleFactors();
    const dipSize = trayImage.getSize();
    if (!scaleFactors.includes(2) && (dipSize.width > 18 || dipSize.height > 18)) {
      trayImage = nativeImage.createFromBuffer(trayImage.toPNG(), { scaleFactor: 2 });
    }
    trayImage.setTemplateImage(true);
  } else {
    trayImage = nativeImage.createFromPath(resolvedIconPath);
    if (trayImage.isEmpty()) {
      log('[Tray] Failed to load icon at', resolvedIconPath, '— skipping tray setup');
      return;
    }
  }

  tray = new Tray(trayImage);
  tray.setToolTip(PRODUCT_NAME);
  refreshTrayMenu();

  tray.on('click', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow();
    } else if (mainWindow.isVisible()) {
      mainWindow.hide();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function refreshTrayMenu() {
  if (!tray) return;
  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Show / Hide Window',
      click: () => {
        if (!mainWindow || mainWindow.isDestroyed()) {
          createWindow();
        } else if (mainWindow.isVisible()) {
          mainWindow.hide();
        } else {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: 'Ask Growth OS',
      accelerator: 'CmdOrCtrl+Shift+Space',
      click: () => openAskGrowthOSFromMain(),
    },
    ...screenSnapMenuItem(),
    ...voiceMenuItems(),
    {
      label: 'New Session',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.focus();
          mainWindow.webContents.send('server-event', { type: 'new-session' });
        }
      },
    },
    {
      label: 'Settings',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.focus();
          mainWindow.webContents.send('server-event', { type: 'navigate', payload: 'settings' });
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Quit York GrowthOS',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(contextMenu);
}

function getSavedThemePreference(): AppTheme {
  const theme = configStore.get('theme');
  return theme === 'dark' || theme === 'system' ? theme : 'light';
}

function resolveEffectiveTheme(theme: AppTheme): 'dark' | 'light' {
  if (theme === 'system') {
    return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  }
  return theme;
}

function applyNativeThemePreference(theme: AppTheme): void {
  nativeTheme.themeSource = theme;
}

function setupMeetingMediaCapture(): void {
  try {
    // Meeting capture needs mic (getUserMedia) + speaker/system loopback.
    // getDisplayMedia always requests video; when Screen Recording is unavailable we
    // satisfy that with this window's frame (not a screen share) and still grant loopback.
    session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
      let streams: {
        video?: Electron.DesktopCapturerSource | Electron.WebFrameMain;
        audio?: 'loopback';
      } = {};

      const screenStatus =
        process.platform === 'darwin' || process.platform === 'win32'
          ? systemPreferences.getMediaAccessStatus('screen')
          : 'unknown';

      // Avoid calling getSources when denied — it rejects and can surface unhandled rejections.
      if (screenStatus === 'granted') {
        const sources = await desktopCapturer
          .getSources({
            types: ['screen'],
            thumbnailSize: { width: 1, height: 1 },
          })
          .catch((error: unknown) => {
            log('[Meetings] Screen sources unavailable for loopback setup', error);
            return [] as Electron.DesktopCapturerSource[];
          });
        if (sources[0]) {
          streams = { video: sources[0], audio: 'loopback' };
        }
      }

      if (!streams.video) {
        const frame =
          mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.mainFrame : null;
        if (frame) {
          streams = { video: frame, audio: 'loopback' };
          log('[Meetings] Granting app-frame video + system loopback audio');
        } else {
          logWarn('[Meetings] No video source available for display-media grant');
        }
      }

      try {
        callback(streams);
      } catch (error) {
        logWarn('[Meetings] Display media grant rejected', error);
      }
    });
  } catch (error) {
    logWarn('[Meetings] Failed to register display media handler', error);
  }
}

/** Queued when auto-start fires before the renderer is ready to receive IPC. */
let pendingMeetingsAutoStartIpc = false;

function flushPendingMeetingsAutoStart(): void {
  if (!pendingMeetingsAutoStartIpc) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.webContents.isLoading()) return;
  pendingMeetingsAutoStartIpc = false;
  log('[Meetings] Flushing queued auto-start request to renderer');
  sendMeetingsAutoStartToRenderer();
}

/**
 * Ask the renderer to begin capture. Do not activate the window first —
 * focusing York before the OS notification suppresses macOS banners.
 * Notification is shown only after meetings.start succeeds.
 */
function sendMeetingsAutoStartToRenderer(): void {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) {
    pendingMeetingsAutoStartIpc = true;
    log('[Meetings] Renderer not ready — queuing auto-start IPC');
    return;
  }
  mainWindow.webContents.send('meetings:requestAutoStart');
}

function initLiveAssistService(): void {
  if (!sessionManager || !meetingService || liveAssistService) {
    return;
  }

  liveAssistService = new LiveAssistService({
    sessionManager,
    meetingService,
    mcpManager: sessionManager.getMCPManager(),
    sendToRenderer,
    resolveMatterPrep: (eventId) => {
      if (!matterService || !eventId.trim()) {
        return null;
      }
      const matterMeeting = matterService
        .getSnapshot()
        .meetings.find((item) => item.eventId === eventId);
      if (!matterMeeting) {
        return null;
      }
      const parts: string[] = [];
      if (matterMeeting.suggestedAction?.trim()) {
        parts.push(`Suggested action: ${matterMeeting.suggestedAction.trim()}`);
      }
      if (matterMeeting.rawDetails?.trim()) {
        parts.push(matterMeeting.rawDetails.trim());
      }
      return parts.length ? parts.join('\n\n') : null;
    },
  });
  liveAssistService.attach();
}

function wireMeetingServiceEvents(service: MeetingService): void {
  service.onStatus((status) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('meetings:status', status);
    }
  });
  service.onSegment((payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('meetings:segment', payload);
    }
  });
  service.onNotesReady((meeting) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('meetings:notesReady', meeting);
    }
    void loopService?.captureFromMeeting(meeting);
  });
  service.onMeetingDetected((payload) => {
    log(`[Meetings] Broadcasting detection to renderer: ${payload.newlyDetected.join(', ')}`);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('meetings:detected', payload);
    }
  });
  service.onAutoStartRequested(() => {
    log('[Meetings] Broadcasting auto-start request to renderer');
    sendMeetingsAutoStartToRenderer();
  });
  service.onAutoStopRequested(() => {
    log('[Meetings] Broadcasting auto-stop request to renderer');
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('meetings:requestAutoStop');
    }
    showMeetingOsNotification({
      title: 'Saving meeting notes',
      body: 'Call ended — generating notes for History…',
    });
  });
  service.onLocalSttActivated(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('meetings:localSttActivated');
    }
  });
  service.onLocalSttDeactivated(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('meetings:localSttDeactivated');
    }
  });
  service.syncDetectionPolling();
}

function showMeetingOsNotification(options: { title: string; body: string }): void {
  showOsNotification({
    tag: 'Meetings',
    title: options.title,
    body: options.body,
    onClick: () => {
      const win = focusAppWindow(mainWindow);
      if (win) {
        win.webContents.send('meetings:openSettings');
      }
    },
  });
}

/** Matches renderer title bar (`pl-20`, `--growthos-titlebar-inset-top` on darwin). */
const MAC_TRAFFIC_LIGHT_POSITION = { x: 16, y: 14 };

/**
 * `hiddenInset` leaves an invisible titlebar toolbar. After several zoom,
 * fullscreen, or minimize cycles AppKit drops the traffic lights and that
 * toolbar stops receiving clicks, so the window looks frozen.
 * Re-apply visibility once the transition has finished.
 */
function restoreMacTrafficLights(win: BrowserWindow): void {
  if (process.platform !== 'darwin' || win.isDestroyed() || win.isMinimized()) return;
  try {
    win.setWindowButtonVisibility(true);
    if (!win.isFullScreen()) {
      win.setWindowButtonPosition(MAC_TRAFFIC_LIGHT_POSITION);
    }
  } catch (error) {
    logError('[Window] Failed to restore traffic lights:', error);
  }
}

function scheduleMacTrafficLightRestore(win: BrowserWindow): void {
  if (process.platform !== 'darwin') return;
  const run = () => restoreMacTrafficLights(win);
  setTimeout(run, 50);
  setTimeout(run, 250);
}

/**
 * Dirties the frame so AppKit rebuilds the titlebar after fullscreen.
 * A 1px bump during the animation itself can wedge the window, so callers
 * must wait until `leave-full-screen` has fired.
 */
function bumpMacWindowFrame(win: BrowserWindow): void {
  if (
    process.platform !== 'darwin' ||
    win.isDestroyed() ||
    win.isFullScreen() ||
    win.isMinimized()
  ) {
    return;
  }
  const bounds = win.getBounds();
  win.setBounds({ ...bounds, height: bounds.height + 1 });
  // Apply on the next turn so AppKit actually commits the dirty frame.
  setTimeout(() => {
    if (win.isDestroyed() || win.isFullScreen() || win.isMinimized()) return;
    win.setBounds(bounds);
    restoreMacTrafficLights(win);
  }, 32);
}

function attachMacWindowChromeRecovery(win: BrowserWindow): void {
  if (process.platform !== 'darwin') return;
  const restore = () => scheduleMacTrafficLightRestore(win);
  win.on('show', restore);
  win.on('restore', restore);
  win.on('maximize', restore);
  win.on('unmaximize', restore);
  win.on('enter-full-screen', restore);
  win.on('leave-full-screen', () => {
    restore();
    setTimeout(() => bumpMacWindowFrame(win), 200);
  });
}

function focusMainWindow(): void {
  const existingWindow =
    mainWindow && !mainWindow.isDestroyed()
      ? mainWindow
      : (BrowserWindow.getAllWindows().find((window) => !window.isDestroyed()) ?? null);

  if (!existingWindow) {
    createWindow();
    return;
  }

  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = existingWindow;
  }
  if (existingWindow.isMinimized()) {
    existingWindow.restore();
  }
  existingWindow.show();
  existingWindow.focus();
}

const matterDeepLinkAccess = {
  getMainWindow: () => mainWindow,
  focusMainWindow,
};

function createWindow() {
  const savedTheme = getSavedThemePreference();
  applyNativeThemePreference(savedTheme);
  const effectiveTheme = resolveEffectiveTheme(savedTheme);
  const THEME =
    effectiveTheme === 'dark'
      ? {
          background: DARK_BG,
          titleBar: DARK_BG,
          titleBarSymbol: '#f1ece4',
        }
      : {
          background: LIGHT_BG,
          titleBar: LIGHT_BG,
          titleBarSymbol: '#1a1a1a',
        };

  // Platform-specific window configuration
  const isMac = process.platform === 'darwin';
  const isWindows = process.platform === 'win32';

  // Base window options
  const windowOptions: Electron.BrowserWindowConstructorOptions = {
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: THEME.background,
    icon: (() => {
      const windowIconName = isMac ? 'icon.icns' : isWindows ? 'icon.ico' : 'icon.png';
      return resolveResourcePath(windowIconName);
    })(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      spellcheck: true,
    },
  };

  if (isMac) {
    // `hidden` plus an explicit position. `hiddenInset` adds a transparent
    // toolbar that swallows the traffic lights after repeated zoom/minimize.
    windowOptions.titleBarStyle = 'hidden';
    windowOptions.trafficLightPosition = MAC_TRAFFIC_LIGHT_POSITION;
  } else if (isWindows) {
    // Windows: Use frameless window with custom titlebar
    // Note: frame: false removes native frame, allowing custom titlebar
    windowOptions.frame = false;
  } else {
    // Linux: Use frameless window
    windowOptions.frame = false;
  }

  mainWindow = new BrowserWindow(windowOptions);
  const mainRendererWebContentsId = mainWindow.webContents.id;
  mainWindow.setTitle(PRODUCT_NAME);
  registerChatRendererWebContents(mainRendererWebContentsId, { kind: 'main' });
  attachMacWindowChromeRecovery(mainWindow);

  mainWindow.webContents.on('context-menu', (_event, params) => {
    const template: Electron.MenuItemConstructorOptions[] = [
      { role: 'undo', enabled: params.editFlags.canUndo },
      { role: 'redo', enabled: params.editFlags.canRedo },
      { type: 'separator' },
      { role: 'cut', enabled: params.editFlags.canCut },
      { role: 'copy', enabled: params.editFlags.canCopy },
      { role: 'paste', enabled: params.editFlags.canPaste },
      { role: 'selectAll', enabled: params.editFlags.canSelectAll },
    ];

    if (params.misspelledWord && params.dictionarySuggestions?.length) {
      template.unshift(
        ...params.dictionarySuggestions.slice(0, 5).map((suggestion) => ({
          label: suggestion,
          click: () => mainWindow?.webContents.replaceMisspelling(suggestion),
        })),
        { type: 'separator' }
      );
    }

    Menu.buildFromTemplate(template).popup({ window: mainWindow! });
  });

  attachAppRendererNavigationGuards(mainWindow.webContents);

  // Load the app
  if (process.env.VITE_DEV_SERVER_URL) {
    const devServerUrl = process.env.VITE_DEV_SERVER_URL;
    void (async () => {
      await waitForDevServer(devServerUrl, 40, 500);
      if (!mainWindow || mainWindow.isDestroyed()) return;

      try {
        await mainWindow.loadURL(devServerUrl);
      } catch (error) {
        logError('[App] Failed to load dev server URL:', error);
      }
    })();
    // mainWindow.webContents.openDevTools(); // Commented out - open manually with Cmd+Option+I if needed
  } else {
    mainWindow.loadFile(join(__dirname, '../../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    unregisterChatRendererWebContents(mainRendererWebContentsId);
    ensureChatWindowRegistry().closeAll();
    mainWindow = null;
  });

  // Packaged macOS: closing the window should fully quit (not linger in Dock/tray).
  mainWindow.on('close', (event) => {
    if (isInstallingUpdate()) return;
    if (isQuitting || process.env.VITE_DEV_SERVER_URL) return;
    if (process.platform === 'darwin' && app.isPackaged) {
      event.preventDefault();
      isQuitting = true;
      app.quit();
    }
  });

  // Notify renderer about config status after window is ready
  mainWindow.webContents.on('did-finish-load', () => {
    const isConfigured = configStore.isConfigured();
    log('[Config] Notifying renderer, isConfigured:', isConfigured);
    sendToRenderer({
      type: 'config.status',
      payload: {
        isConfigured,
        config: configStore.getAll(),
      },
    });

    // Send app default working directory to renderer
    sendToRenderer({
      type: 'workdir.changed',
      payload: { path: getWorkingDir() || '', isDefault: true },
    });

    // Start sandbox bootstrap after window is loaded
    startSandboxBootstrap();

    // Late-open Zoom: deliver auto-start that fired before the renderer was ready.
    flushPendingMeetingsAutoStart();
    flushPendingMatterDeepLink(matterDeepLinkAccess);
  });
}

installMatterDeepLinkListeners(matterDeepLinkAccess);

/**
 * Initialize default working directory
 * This is always the app's default_working_dir in userData - it never changes
 * Each session can have its own cwd that differs from this default
 */
function initializeDefaultWorkingDir(): string {
  // Create default working directory in user data path (this is the permanent global default)
  const userDataPath = app.getPath('userData');
  const defaultDir = join(userDataPath, 'default_working_dir');

  if (!fs.existsSync(defaultDir)) {
    fs.mkdirSync(defaultDir, { recursive: true });
    log('[App] Created default working directory:', defaultDir);
  }

  currentWorkingDir = defaultDir;

  log('[App] Global default working directory:', currentWorkingDir);
  return currentWorkingDir;
}

function isExistingDirectory(dirPath: string): boolean {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * App default workspace for new chats, schedules and workflows:
 * configured `defaultWorkdir` when it exists, else userData/default_working_dir.
 */
function getWorkingDir(): string | null {
  const configured = (configStore.get('defaultWorkdir') || '').trim();
  if (
    !workingDirFromCli &&
    configured &&
    isAbsolute(configured) &&
    isExistingDirectory(configured)
  ) {
    return resolve(configured);
  }
  return currentWorkingDir;
}

/**
 * Folders outside the session workspace that the agent writes to by design
 * (skills authored via skill-creator, plugins). Previews and "open" accept
 * files under these roots.
 */
function getAppManagedFileRoots(): string[] {
  const userData = app.getPath('userData');
  const roots = [
    join(userData, 'claude'),
    join(app.getPath('home'), '.claude', 'skills'),
    join(app.getPath('home'), '.claude', 'plugins'),
  ];
  const configuredSkills = (configStore.get('globalSkillsPath') || '').trim();
  if (configuredSkills && isAbsolute(configuredSkills)) {
    roots.push(configuredSkills);
  }
  return roots;
}

function getWorkspacePathUnsupportedReason(workspacePath?: string): string | null {
  return getUnsupportedWorkspacePathReason({
    platform: process.platform,
    sandboxEnabled: configStore.get('sandboxEnabled') !== false,
    workspacePath,
  });
}

/**
 * Set working directory
 * - If sessionId is provided: update only that session's cwd (for switching directories within a chat)
 * - If no sessionId: update UI display only (for WelcomeView - will be used when creating new session)
 *
 * Note: The global default (currentWorkingDir) is NEVER changed after initialization.
 * It is always app.getPath('userData')/default_working_dir
 */
async function setWorkingDir(
  newDir: string,
  sessionId?: string
): Promise<{ success: boolean; path: string; error?: string }> {
  const unsupportedReason = getWorkspacePathUnsupportedReason(newDir);
  if (unsupportedReason) {
    return { success: false, path: newDir, error: unsupportedReason };
  }

  if (!fs.existsSync(newDir)) {
    return { success: false, path: newDir, error: 'Directory does not exist' };
  }

  if (sessionId && sessionManager) {
    // Update only this session's cwd - don't change the global default
    log('[App] Updating session cwd:', sessionId, '->', newDir);
    sessionManager.updateSessionCwd(sessionId, newDir);

    // Clear this session's sandbox mapping so next query uses the new directory
    SandboxSync.clearSession(sessionId);
    const { LimaSync } = await import('./sandbox/lima-sync');
    LimaSync.clearSession(sessionId);

    // Session UI gets path via session.update. Also refresh pending new-chat workdir
    // so "New chat" within the same workspace inherits this folder — division switch
    // resets pending path back to the app default so cross-project leakage does not stick.
    sendToRenderer({
      type: 'workdir.changed',
      payload: { path: newDir },
    });

    log('[App] Session working directory updated:', sessionId, '->', newDir);
    return { success: true, path: newDir };
  }

  // No sessionId: pending path for WelcomeView / next new session only.
  // The main-process global default (currentWorkingDir) is NEVER changed after init.
  sendToRenderer({
    type: 'workdir.changed',
    payload: { path: newDir },
  });

  log('[App] Working directory for UI updated:', newDir, '(pending new session)');

  return { success: true, path: newDir };
}

/**
 * Start sandbox bootstrap in the background
 * This pre-initializes WSL/Lima environment at app startup
 */
async function startSandboxBootstrap(): Promise<void> {
  // Skip sandbox bootstrap if disabled - use native mode directly
  const sandboxEnabled = configStore.get('sandboxEnabled');
  if (sandboxEnabled === false) {
    log('[App] Sandbox disabled, skipping bootstrap (using native mode)');
    return;
  }

  const bootstrap = getSandboxBootstrap();

  // Skip if already complete
  if (bootstrap.isComplete()) {
    log('[App] Sandbox bootstrap already complete');
    return;
  }

  // Set up progress callback to notify renderer
  bootstrap.setProgressCallback((progress) => {
    sendToRenderer({
      type: 'sandbox.progress',
      payload: progress,
    });
  });

  // Start bootstrap (non-blocking)
  log('[App] Starting sandbox bootstrap...');
  try {
    const result = await bootstrap.bootstrap();
    log('[App] Sandbox bootstrap complete:', result.mode);
  } catch (error) {
    logError('[App] Sandbox bootstrap error:', error);
  }
}

// Pluggable event sender — defaults to mainWindow IPC, swapped for JSONL in headless mode
let eventSender: ((event: ServerEvent) => void) | null = null;

let chatWindowRegistry: ChatWindowRegistry | null = null;

function shouldBroadcastUserMessageForPeerWindows(sessionId: string): boolean {
  if (!configStore.getAll().multiWindowChat) return false;
  const win = ensureChatWindowRegistry().getWindowForSession(sessionId);
  return Boolean(win && !win.isDestroyed());
}

function peerWindowUserMirrorOptions(sessionId: string): { broadcastUserMessage?: boolean } {
  return shouldBroadcastUserMessageForPeerWindows(sessionId) ? { broadcastUserMessage: true } : {};
}

function chatPopoutAccountKey(): string {
  const email = getCurrentSession()?.user?.email?.trim();
  return email ? email.toLowerCase() : 'local';
}

function readChatPopoutBounds(sessionId: string): SavedChatPopoutBounds {
  const saved = getChatPopoutBoundsFromConfig(
    configStore.getAll().chatPopoutBounds,
    chatPopoutAccountKey(),
    sessionId
  );
  return saved ? clampBoundsToDisplays(saved) : defaultChatPopoutBounds();
}

function persistChatPopoutBounds(sessionId: string, bounds: SavedChatPopoutBounds): void {
  const next = upsertChatPopoutBoundsInConfig(
    configStore.getAll().chatPopoutBounds,
    chatPopoutAccountKey(),
    sessionId,
    bounds
  );
  configStore.update({ chatPopoutBounds: next });
}

function clearPersistedChatPopoutBounds(sessionId: string): void {
  const next = removeChatPopoutBoundsFromConfig(
    configStore.getAll().chatPopoutBounds,
    chatPopoutAccountKey(),
    sessionId
  );
  configStore.update({ chatPopoutBounds: next });
}

const sessionTitleLookup: SessionTitleLookup = (sessionId) => {
  const session = sessionManager?.getSession(sessionId);
  if (!session) return null;
  return { title: session.title, status: session.status };
};

function bootstrapChatRendererWindow(win: BrowserWindow): void {
  const savedTheme = getSavedThemePreference();
  const effectiveTheme = resolveEffectiveTheme(savedTheme);
  postChatRendererLoadEvents({
    win,
    isConfigured: configStore.isConfigured(),
    config: configStore.getAll(),
    theme: savedTheme,
    effectiveTheme,
    authChanged: (target) => {
      target.webContents.send('auth:changed', getAuthStatus());
    },
  });
}

function ensureChatWindowRegistry(): ChatWindowRegistry {
  if (!chatWindowRegistry) {
    chatWindowRegistry = new ChatWindowRegistry(
      (sessionId) => {
        const savedTheme = getSavedThemePreference();
        const effectiveTheme = resolveEffectiveTheme(savedTheme);
        const backgroundColor = effectiveTheme === 'dark' ? DARK_BG : LIGHT_BG;
        const isMac = process.platform === 'darwin';
        const initialBounds = readChatPopoutBounds(sessionId);
        const win = createChatPopoutWindow(sessionId, {
          preloadPath: join(__dirname, '../preload/index.js'),
          backgroundColor,
          initialBounds,
          macTitleBar: isMac
            ? { titleBarStyle: 'hidden', trafficLightPosition: MAC_TRAFFIC_LIGHT_POSITION }
            : undefined,
          win32Frameless: !isMac,
          load: loadChatPopoutRenderer,
          attachNavigationGuards: attachAppRendererNavigationGuards,
        });
        applyPopoutWindowTitle({
          win,
          sessionId,
          lookup: sessionTitleLookup,
          loopActive: Boolean(chatLoopManager?.status(sessionId)),
        });
        attachChatPopoutWindowLifecycle({
          win,
          sessionId,
          onSaveBounds: (bounds) => persistChatPopoutBounds(sessionId, bounds),
          onBootstrapRenderer: () => bootstrapChatRendererWindow(win),
          onReloadBudgetExhausted: () => {
            logWarn('[ChatPopout] Renderer reload budget exhausted', sessionId);
          },
        });
        return win;
      },
      {
        onSessionClosed: (sessionId) => {
          if (configStore.getAll().multiWindowChat && chatWindowRegistry) {
            handleChatPopoutHandBack(sessionId, chatWindowRegistry, mainWindow);
          }
        },
        onPopoutCreated: (sessionId, win) => {
          if (!chatWindowRegistry) return;
          attachPopoutInteractiveFocusClaim(
            win,
            sessionId,
            chatWindowRegistry,
            mainWindow,
            () => configStore.getAll().multiWindowChat === true
          );
        },
      }
    );
    ensureMainWindowInteractiveFocusClaim({
      mainWindow,
      registry: chatWindowRegistry,
      multiWindowChatEnabled: () => configStore.getAll().multiWindowChat === true,
      foregroundSessionId: () =>
        mainWindow && !mainWindow.isDestroyed()
          ? getForegroundSessionIdForMainWindow(mainWindow.webContents.id)
          : undefined,
    });
  }
  return chatWindowRegistry;
}

function deliverServerEventToChatRenderers(event: ServerEvent, uiEvent: ServerEvent): void {
  if (eventSender) {
    eventSender(event);
    return;
  }
  const multiWindowChat = configStore.getAll().multiWindowChat === true;
  const registry = ensureChatWindowRegistry();
  deliverServerEventToChatRenderersWithRouting({
    uiEvent,
    multiWindowChat,
    registry,
    mainWindow,
  });
  if (multiWindowChat) {
    syncPopoutWindowTitleAfterEvent({
      uiEvent,
      multiWindowChat: true,
      registry,
      lookup: sessionTitleLookup,
      isLoopActive: (sessionId) => Boolean(chatLoopManager?.status(sessionId)),
    });
  }
}

function notifyAllRendererWindowsAuthChanged(): void {
  const status = getAuthStatus();
  const notify = (win: BrowserWindow | null | undefined) => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('auth:changed', status);
    }
  };
  notify(mainWindow);
  for (const win of ensureChatWindowRegistry().allChatWindows()) {
    notify(win);
  }
}

function handleWindowOpenSession(sessionId: string): { success: boolean; error?: string } {
  if (!configStore.getAll().multiWindowChat) {
    return { success: false, error: 'MULTI_WINDOW_DISABLED' };
  }
  if (!sessionManager) {
    return { success: false, error: 'SESSION_MANAGER_UNAVAILABLE' };
  }
  const session = sessionManager.getSession(sessionId);
  if (!session) {
    return { success: false, error: 'SESSION_NOT_FOUND' };
  }
  if (session.collabRoomId) {
    return { success: false, error: 'COLLAB_NOT_SUPPORTED' };
  }

  const registry = ensureChatWindowRegistry();
  registry.open(sessionId);
  handleChatPopoutOpened(sessionId, registry, mainWindow);
  return { success: true };
}

// Send events to the renderer (including remote session interception)
function sendToRenderer(event: ServerEvent) {
  voiceAgentBridge.handleEvent(event);
  const payload =
    'payload' in event
      ? (event.payload as { sessionId?: string; [key: string]: unknown })
      : undefined;
  const sessionId = payload?.sessionId;

  // Check whether this is a remote session
  if (sessionId && remoteManager.isRemoteSession(sessionId)) {
    // Handle remote session events

    // Intercept stream.message for relay back to the remote channel
    if (event.type === 'stream.message') {
      const message = payload.message as {
        role?: string;
        content?: Array<{ type: string; text?: string }>;
      };
      if (message?.role === 'assistant' && message?.content) {
        // Extract assistant text content
        const textContent = message.content
          .filter((c) => c.type === 'text' && c.text)
          .map((c) => c.text)
          .join('\n');

        if (textContent) {
          // Send to remote channel (with buffering)
          remoteManager.sendResponseToChannel(sessionId, textContent).catch((err: Error) => {
            logError('[Remote] Failed to send response to channel:', err);
          });
        }
      }
    }

    // Intercept trace.step as tool progress
    if (event.type === 'trace.step') {
      const step = payload.step as {
        type?: string;
        toolName?: string;
        status?: string;
        title?: string;
      };
      if (step?.type === 'tool_call' && step?.toolName) {
        remoteManager
          .sendToolProgress(
            sessionId,
            step.toolName,
            step.status === 'completed'
              ? 'completed'
              : step.status === 'error'
                ? 'error'
                : 'running'
          )
          .catch((err: Error) => {
            logError('[Remote] Failed to send tool progress:', err);
          });
      }
    }

    // trace.update reserved; currently mainly use trace.step

    // Live "Thinking…" / "Writing the answer…" status for Slack relay turns
    if (event.type === 'stream.thinking') {
      remoteManager.noteSlackTurnActivity(sessionId, 'thinking');
    } else if (event.type === 'stream.partial') {
      remoteManager.noteSlackTurnActivity(sessionId, 'writing');
    }

    // Intercept session.status for cleanup
    if (event.type === 'session.status') {
      const status = payload.status as string;
      if (status === 'idle' || status === 'error') {
        // Session ended; clear buffer
        remoteManager.clearSessionBuffer(sessionId, status).catch((err: Error) => {
          logError('[Remote] Failed to clear session buffer:', err);
        });
      }
    }

    // Intercept permission.request
    if (event.type === 'permission.request' && payload.toolUseId && payload.toolName) {
      log('[Remote] Intercepting permission for remote session:', sessionId);
      remoteManager
        .handlePermissionRequest(
          sessionId,
          payload.toolUseId as string,
          payload.toolName as string,
          (payload.input as Record<string, unknown> | undefined) ?? {}
        )
        .then((result) => {
          if (result !== null && sessionManager) {
            let permissionResult: 'allow' | 'deny' | 'allow_always';
            if (result.allow) {
              permissionResult = result.remember ? 'allow_always' : 'allow';
            } else {
              permissionResult = 'deny';
            }
            sessionManager.handlePermissionResponse(payload.toolUseId as string, permissionResult);
          }
        })
        .catch((err) => {
          logError('[Remote] Failed to handle permission request:', err);
        });
      return; // Do not send to local UI
    }

    // Intercept question.request — always resolve so the agent cannot hang
    if (event.type === 'question.request' && payload.questionId && payload.questions) {
      log('[Remote] Intercepting question for remote session:', sessionId);
      remoteManager
        .handleQuestionRequest(
          sessionId,
          payload.questionId as string,
          payload.questions as Array<{
            question: string;
            header?: string;
            options?: Array<{ label: string; description?: string; recommended?: boolean }>;
            multiSelect?: boolean;
          }>
        )
        .then((answer) => {
          if (!sessionManager) {
            return;
          }
          if (answer !== null) {
            sessionManager.handleQuestionResponse(payload.questionId as string, answer);
          } else {
            // Gateway send failed / not a remote session path that returned null
            sessionManager.cancelQuestion(
              payload.questionId as string,
              'remote question delivery failed'
            );
          }
        })
        .catch((err) => {
          logError('[Remote] Failed to handle question request:', err);
          sessionManager?.cancelQuestion(
            payload.questionId as string,
            'remote question handler error'
          );
        });
      return; // Do not send to local UI
    }
  }

  // Headless JSONL keeps the full payload. The GUI renderer (York GrowthOS Helper)
  // only receives a bounded copy so screenshots and tool dumps cannot accumulate there.
  const uiEvent = eventSender ? event : slimServerEventForRenderer(event);
  signalAttentionForInteractivePrompt({
    uiEvent,
    multiWindowChat: configStore.getAll().multiWindowChat === true,
    registry: ensureChatWindowRegistry(),
    mainWindow,
  });
  deliverServerEventToChatRenderers(event, uiEvent);
  screenSnap.forwardSessionEvent(uiEvent);
}

// Initialize app
app
  .whenReady()
  .then(async () => {
    installYorkLlmFetchGate();
    installYorkLlmBackendRoute();
    subscribeYorkLlmQueue((event) => {
      sendToRenderer({
        type: 'yorkLlm.queue',
        payload: event,
      });
    });

    // Re-apply after ready so Dock picks up icon/name reliably on macOS.
    applyAppBranding();
    registerUpdateInstallAbortHandler(resetQuitStateAfterAbortedUpdateInstall);
    registerUpdateInstallWillQuitHandler(() => {
      isQuitting = true;
      stopNavServer();
      try {
        sessionManager?.getMCPManager()?.prepareForAppQuit();
      } catch {
        /* best-effort */
      }
      try {
        matterService?.stop();
      } catch {
        /* best-effort */
      }
      try {
        globalShortcut.unregisterAll();
      } catch {
        /* best-effort */
      }
      tray?.destroy();
      tray = null;
    });

    // Smoke test mode: verify the app can start, then exit cleanly
    if (process.argv.includes('--smoke-test')) {
      log('[SmokeTest] App launched successfully in smoke test mode');
      log('[SmokeTest] Platform:', process.platform, 'Arch:', process.arch);
      log('[SmokeTest] Electron:', process.versions.electron, 'Node:', process.versions.node);
      try {
        // Verify critical native modules load
        require('better-sqlite3');
        log('[SmokeTest] better-sqlite3: OK');
      } catch (e) {
        log('[SmokeTest] FAIL: better-sqlite3 failed to load:', e);
        process.exit(1);
      }
      try {
        await verifyGeminiRuntimeForSmokeTest();
        log('[SmokeTest] Gemini provider runtime: OK');
      } catch (e) {
        log('[SmokeTest] FAIL: Gemini provider runtime failed to load:', e);
        process.exit(1);
      }
      log('[SmokeTest] PASSED');
      process.exit(0);
    }

    // ── Headless mode ──────────────────────────────────────────────────
    const headlessArgs = parseHeadlessArgs();

    if (headlessArgs.headless) {
      // Redirect console.log/warn to stderr so stdout stays clean JSONL
      redirectConsoleToStderr();

      log('[Headless] Starting in headless mode');
      log('[Headless] Args:', JSON.stringify(headlessArgs));

      if (headlessArgs.autoApprove) {
        process.stderr.write(
          '\n⚠️  WARNING: --auto-approve is active. ALL tool calls (file writes, shell commands, network) will be approved without confirmation.\n\n'
        );
      }

      // Validate --cwd before proceeding
      const cwdUnsupported = getWorkspacePathUnsupportedReason(headlessArgs.cwd);
      if (cwdUnsupported) {
        process.stderr.write(`Error: --cwd path is invalid: ${cwdUnsupported}\n`);
        process.exit(1);
        return;
      }
      const fs = await import('fs');
      if (!fs.existsSync(headlessArgs.cwd)) {
        process.stderr.write(`Error: --cwd path does not exist: ${headlessArgs.cwd}\n`);
        process.exit(1);
        return;
      }

      // Apply dev logs setting
      setDevLogsEnabled(configStore.get('enableDevLogs'));
      setMcpWriteAccessServerSource(() => mcpConfigStore.getServers());
      setMcpWriteAccessEnabled(configStore.get('mcpWriteAccessEnabled') !== false);

      // Start config file watcher for bidirectional sync
      startConfigFileWatcher();
      const db = initDatabase();

      pluginRuntimeService = new PluginRuntimeService(new PluginCatalogService());
      memoryService = new MemoryService(db);
      bindConnectorMemoryService(memoryService);
      wireWikiAndOrchestration(db);
      meetingService = new MeetingService();
      meetingService.setMemoryService(memoryService);
      meetingService.setWikiIngest((m) => wikiService?.ingestMeeting(m));

      // Build the JSONL sender with permission/question interception BEFORE constructing SessionManager
      const headlessSendToRenderer = createHeadlessSendToRenderer();
      // Mutable interceptor: set in stdio mode to route events to StdioChannel
      let stdioEventInterceptor: ((event: ServerEvent) => void) | null = null;
      const headlessSendWithPermission = (event: ServerEvent) => {
        if (event.type === 'permission.request') {
          const { toolUseId } = event.payload;
          const result = headlessArgs.autoApprove ? 'allow' : 'deny';
          log(
            `[Headless] Permission ${result} for ${event.payload.toolName} (auto-approve=${headlessArgs.autoApprove})`
          );
          setTimeout(() => {
            sessionManager?.handlePermissionResponse(toolUseId, result);
          }, 0);
        }
        if (event.type === 'question.request') {
          const { questionId } = event.payload;
          // Headless has no interactive UI — auto-cancel so the agent can proceed with assumptions
          log(`[Headless] AskUserQuestion auto-cancelled for ${questionId}`);
          setTimeout(() => {
            sessionManager?.cancelQuestion(questionId, 'headless mode has no UI');
          }, 0);
        }
        if (event.type === 'sudo.password.request') {
          const { toolUseId } = event.payload;
          log('[Headless] Sudo password request denied (headless mode)');
          setTimeout(() => {
            sessionManager?.handleSudoPasswordResponse(toolUseId, null);
          }, 0);
        }
        // Route to stdio channel if interceptor is set (must come before headlessSendToRenderer
        // because headlessSendToRenderer writes JSONL to stdout which conflicts with stdio events)
        if (stdioEventInterceptor) {
          stdioEventInterceptor(event);
          return;
        }
        headlessSendToRenderer(event);
      };

      const headlessAskUserQuestionExtension = new AskUserQuestionExtension(
        headlessSendWithPermission
      );
      const headlessSleepToolExtension = new SleepToolExtension(headlessSendWithPermission);
      const headlessNotifyUserExtension = createNotifyUserExtension();
      const headlessExtensionManager = new AgentRuntimeExtensionManager(
        buildExtensionList(
          headlessAskUserQuestionExtension,
          headlessSleepToolExtension,
          headlessNotifyUserExtension
        )
      );

      // Set the global event sender so handleClientEvent's sendToRenderer calls
      // go through JSONL instead of the null mainWindow
      eventSender = headlessSendWithPermission;

      sessionManager = new SessionManager(
        db,
        headlessSendWithPermission,
        pluginRuntimeService,
        headlessExtensionManager,
        headlessAskUserQuestionExtension,
        headlessSleepToolExtension
      );
      sessionManager.setMeetingService(meetingService);
      sessionManager.setKnowledgeBaseService(knowledgeBaseService);
      wireCollabSyncService();
      initLiveAssistService();

      skillsManager = new SkillsManager(db, {
        getConfiguredGlobalSkillsPath: () => configStore.get('globalSkillsPath') || '',
        setConfiguredGlobalSkillsPath: (nextPath: string) => {
          configStore.update({ globalSkillsPath: nextPath });
        },
        watchStorage: false, // No renderer to notify in headless mode
      });

      // Set working directory from --cwd flag
      currentWorkingDir = headlessArgs.cwd;
      workingDirFromCli = Boolean(headlessArgs.cwd);
      log('[Headless] Working directory:', currentWorkingDir);

      // Initialize scheduled task manager (runs in background)
      const headlessScheduledTaskStore = createScheduledTaskStore(db);
      scheduledTaskManager = new ScheduledTaskManager({
        store: headlessScheduledTaskStore,
        executeTask: async (task) => {
          const workflowRun = await executeTaskMaybeWorkflow(task);
          if (workflowRun) return workflowRun;
          if (!sessionManager) {
            throw new Error('Session manager not initialized');
          }
          return executeScheduledTask(task, {
            sessionManager,
            resolveTitle: resolveScheduledTaskTitle,
            updateTaskTitle: (taskId, title) => {
              headlessScheduledTaskStore.update(taskId, { title });
            },
            validateCwd: getWorkspacePathUnsupportedReason,
            validateWorkspaceBinding: validateScheduledTaskWorkspaceBinding,
            omitSessionId: true,
          });
        },
        runAgentWatchCheck: async (prompt) => {
          const config = configStore.getAll();
          try {
            const { jevWatchChanged } = await import('./jev/memory-watch-workflow-jev');
            const jev = await jevWatchChanged({
              checkPrompt: prompt,
              previous: '',
              current: prompt,
            });
            if (jev) {
              return {
                changed: jev.changed,
                summary: jev.changed
                  ? `Jev detected material change (noul=${jev.noul.toFixed(2)})`
                  : `Jev: no material change (noul=${jev.noul.toFixed(2)})`,
              };
            }
          } catch {
            // Fall through to LLM.
          }
          const result = await runPiAiOneShot(
            `${prompt}\n\nReply with JSON only: {"changed":boolean,"summary":string}`,
            'You are a change detector. Return JSON only.',
            config,
            { maxTokens: 256, temperature: 0 }
          );
          try {
            const parsed = JSON.parse(result.text.trim()) as {
              changed?: boolean;
              summary?: string;
            };
            return {
              changed: Boolean(parsed.changed),
              summary:
                typeof parsed.summary === 'string' ? parsed.summary : result.text.slice(0, 200),
            };
          } catch {
            return {
              changed: /changed|yes|true/i.test(result.text),
              summary: result.text.slice(0, 200),
            };
          }
        },
        onTaskError: (taskId, error) => {
          headlessSendWithPermission({
            type: 'scheduled-task.error',
            payload: { taskId, error },
          });
        },
        now: () => Date.now(),
      });
      workflowService?.setScheduleBridge(
        createWorkflowScheduleBridge(
          () => scheduledTaskManager,
          () => configStore.get('defaultWorkdir') || headlessArgs.cwd || process.cwd()
        )
      );
      scheduledTaskManager.start();
      if (workflowService && scheduledTaskManager) {
        const removed = sweepOrphanedWorkflowSchedules(scheduledTaskManager, (workflowId) =>
          Boolean(workflowService?.get(workflowId))
        );
        if (removed.length > 0) {
          log(`[Workflow] Swept ${removed.length} orphaned workflow schedule(s)`);
        }
      }

      chatLoopManager = new ChatLoopManager({
        api: {
          continueSession: async (sessionId, prompt, displayContent) => {
            if (!sessionManager) throw new Error('Session manager not initialized');
            await sessionManager.continueSession(sessionId, prompt, displayContent, {
              broadcastUserMessage: true,
            });
          },
          getSessionStatus: (sessionId) => {
            const session = sessionManager?.listSessions().find((s) => s.id === sessionId);
            if (!session) return null;
            if (session.status === 'running') return 'running';
            if (session.status === 'completed') return 'completed';
            return 'idle';
          },
          getLatestAssistantText: (sessionId) => {
            if (!sessionManager) return null;
            return extractAssistantText(sessionManager.getMessages(sessionId));
          },
          sessionExists: (sessionId) =>
            Boolean(sessionManager?.listSessions().some((s) => s.id === sessionId)),
        },
      });

      matterService = new MatterService(
        db,
        sessionManager?.getMCPManager() ?? null,
        meetingService
      );
      matterService.start();

      // Headless cleanup on exit signals
      const headlessCleanup = async () => {
        log('[Headless] Cleaning up...');
        stopConfigFileWatcher();
        scheduledTaskManager?.stop();
        chatLoopManager?.stopAll('shutdown');
        try {
          const mcpManager = sessionManager?.getMCPManager();
          if (mcpManager) {
            await mcpManager.shutdown();
          }
        } catch (e) {
          logError('[Headless] MCP shutdown error:', e);
        }
        try {
          closeDatabase();
        } catch (e) {
          logError('[Headless] DB close error:', e);
        }
        closeLogFile();
      };

      // Handle SIGTERM/SIGINT for headless mode
      for (const sig of ['SIGTERM', 'SIGINT'] as const) {
        process.on(sig, async () => {
          log(`[Headless] Received ${sig}`);
          // Stop all active sessions
          if (sessionManager) {
            const sessions = sessionManager.listSessions();
            for (const s of sessions) {
              if (s.status === 'running') {
                try {
                  await sessionManager.stopSession(s.id);
                } catch {
                  // Best effort
                }
              }
            }
          }
          await headlessCleanup();
          process.exit(0);
        });
      }

      // Helper: wait for a session to reach idle/error state
      const waitForSessionCompletion = (sessionId: string): Promise<void> =>
        new Promise((resolve) => {
          const checkInterval = setInterval(() => {
            const sessions = sessionManager!.listSessions();
            const current = sessions.find((s) => s.id === sessionId);
            if (!current || current.status === 'idle' || current.status === 'error') {
              clearInterval(checkInterval);
              resolve();
            }
          }, 500);
          // Clear interval on process exit to avoid firing during cleanup
          for (const sig of ['SIGTERM', 'SIGINT'] as const) {
            process.once(sig, () => clearInterval(checkInterval));
          }
        });

      if (headlessArgs.prompt) {
        // ── Single-shot mode: run prompt, stream output, exit ──
        log('[Headless] Single-shot mode with prompt');

        if (!configStore.hasUsableCredentialsForActiveSet()) {
          headlessSendWithPermission({
            type: 'error',
            payload: {
              message: 'No usable API credentials configured. Run the GUI to set up API keys.',
              code: 'CONFIG_REQUIRED_ACTIVE_SET',
            },
          });
          await headlessCleanup();
          process.exit(1);
          return;
        }

        try {
          const session = await sessionManager.startSession(
            'Headless Session',
            headlessArgs.prompt,
            headlessArgs.cwd
          );
          emitSessionStarted(session.id);
          await waitForSessionCompletion(session.id);
          emitSessionEnded(session.id);
          await headlessCleanup();
          process.exit(0);
        } catch (err) {
          logError('[Headless] Session error:', err);
          headlessSendWithPermission({
            type: 'error',
            payload: {
              message: err instanceof Error ? err.message : String(err),
            },
          });
          await headlessCleanup();
          process.exit(1);
        }
      } else if (headlessArgs.mode === 'rpc') {
        // ── RPC mode: read ClientEvent JSONL from stdin, keep running ──
        log('[Headless] RPC mode — reading JSONL from stdin');
        emitHeadlessReady();

        startRpcLoop(async (event) => {
          // Guard GUI-only operations in headless mode
          if (
            event.type === 'folder.select' ||
            event.type === 'skill.selectFile' ||
            event.type === 'workdir.select'
          ) {
            throw new Error(`${event.type} is not supported in headless mode`);
          }
          return handleClientEvent(event, { trustedHeadless: true });
        });

        // Process stays alive until stdin closes or signal received
      } else if (headlessArgs.mode === 'stdio') {
        // ── Stdio channel mode: session-based RPC via RemoteManager ──
        log('[Headless] Stdio channel mode');

        if (!configStore.hasUsableCredentialsForActiveSet()) {
          headlessSendWithPermission({
            type: 'error',
            payload: {
              message: 'No usable API credentials configured. Run the GUI to set up API keys.',
              code: 'CONFIG_REQUIRED_ACTIVE_SET',
            },
          });
          await headlessCleanup();
          process.exit(1);
          return;
        }

        // Set up RemoteManager with StdioChannel
        const stdioAgentExecutor: AgentExecutor = {
          startSession: async (title, prompt, cwd, options) => {
            if (!sessionManager) throw new Error('Session manager not initialized');
            const unsupportedReason = getWorkspacePathUnsupportedReason(cwd);
            if (unsupportedReason) {
              throw new Error(unsupportedReason);
            }
            return sessionManager.startSession(title, prompt, cwd, undefined, options?.content);
          },
          continueSession: async (sessionId, prompt, content) => {
            if (!sessionManager) throw new Error('Session manager not initialized');
            await sessionManager.continueSession(sessionId, prompt, content);
          },
          stopSession: async (sessionId) => {
            if (!sessionManager) throw new Error('Session manager not initialized');
            await sessionManager.stopSession(sessionId);
          },
          validateWorkingDirectory: (cwd) => {
            return getWorkspacePathUnsupportedReason(cwd) || null;
          },
          hasSession: (sessionId) => {
            if (!sessionManager) throw new Error('Session manager not initialized');
            return sessionManager.hasSession(sessionId);
          },
        };
        remoteManager.setAgentExecutor(stdioAgentExecutor);
        remoteManager.setRendererCallback(headlessSendWithPermission);

        // Cascade channel-binding cleanup when a session is deleted, so a
        // deleted channel session cannot leave a stale in-memory binding.
        headlessExtensionManager.register({
          name: 'remote-session-binding',
          onSessionDeleted: async ({ sessionId }) => {
            await remoteManager.handleSessionDeleted(sessionId);
          },
        });

        const stdioChannel = await remoteManager.startStdioMode(headlessArgs.cwd);

        // Set the interceptor so ALL events from SM flow through stdio routing
        // (fixes the dead-code issue: SM calls headlessSendWithPermission directly,
        // which now checks stdioEventInterceptor before writing JSONL)
        stdioEventInterceptor = (event: ServerEvent) => {
          const payload =
            'payload' in event
              ? (event.payload as { sessionId?: string; [key: string]: unknown })
              : undefined;
          const sessionId = payload?.sessionId;

          if (sessionId && remoteManager.isRemoteSession(sessionId)) {
            if (event.type === 'stream.partial') {
              stdioChannel.writeEvent({
                type: 'agent.text_delta',
                sessionId,
                text: (payload.delta as string) || '',
              });
            } else if (event.type === 'trace.step') {
              const step = payload.step as {
                type?: string;
                toolName?: string;
                status?: string;
                title?: string;
                input?: unknown;
                output?: string;
              };
              if (step?.type === 'tool_call' && step?.toolName) {
                if (step.status === 'running') {
                  stdioChannel.writeToolStart(sessionId, step.toolName, step.input || {});
                } else if (step.status === 'completed' || step.status === 'error') {
                  stdioChannel.writeToolEnd(sessionId, step.toolName, step.output || '');
                }
              }
            } else if (event.type === 'session.status') {
              const status = payload.status as string;
              if (status === 'running') {
                stdioChannel.writeSessionStarted(sessionId);
              } else if (status === 'idle' || status === 'error') {
                stdioChannel.writeSessionEnd(sessionId);
                remoteManager.clearSessionBuffer(sessionId).catch(() => {});
              }
            }
            // permission.request is already handled by headlessSendWithPermission above
          }
        };

        // Notify that session.started events should come through the channel
        // The StdioChannel's onMessage triggers the MessageRouter which calls
        // remoteManager.executeAgent → sessionManager.startSession. When the session
        // is created, the remoteManager will call back writeSessionStarted via
        // its session mapping.

        // Process stays alive until stdin closes or signal received
      } else {
        // No prompt and not RPC mode — try reading from stdin pipe
        log('[Headless] Attempting to read prompt from stdin');
        const stdinPrompt = await readStdinPrompt();
        if (stdinPrompt) {
          if (!configStore.hasUsableCredentialsForActiveSet()) {
            headlessSendWithPermission({
              type: 'error',
              payload: {
                message: 'No usable API credentials configured.',
                code: 'CONFIG_REQUIRED_ACTIVE_SET',
              },
            });
            await headlessCleanup();
            process.exit(1);
            return;
          }

          try {
            const session = await sessionManager.startSession(
              'Headless Session',
              stdinPrompt,
              headlessArgs.cwd
            );
            emitSessionStarted(session.id);
            await waitForSessionCompletion(session.id);
            emitSessionEnded(session.id);
            await headlessCleanup();
            process.exit(0);
          } catch (err) {
            logError('[Headless] Session error:', err);
            await headlessCleanup();
            process.exit(1);
          }
        } else {
          process.stderr.write(
            'Error: --headless requires either -p "prompt", --mode rpc, or piped stdin\n'
          );
          await headlessCleanup();
          process.exit(1);
        }
      }

      return; // Skip all GUI initialization below
    }

    // ── GUI mode (default) ─────────────────────────────────────────────

    // Apply dev logs setting from config
    const enableDevLogs = configStore.get('enableDevLogs');
    setDevLogsEnabled(enableDevLogs);
    setMcpWriteAccessServerSource(() => mcpConfigStore.getServers());
    setMcpWriteAccessEnabled(configStore.get('mcpWriteAccessEnabled') !== false);

    // Migrate empty / retired default models → York LLM before window boot.
    await bootstrapYorkLlmDefault();

    // Start config file watcher for bidirectional sync
    startConfigFileWatcher();

    // Log environment variables for debugging
    log('=== York IE VECOS Starting ===');
    log('Config file:', configStore.getPath());
    log('Is configured:', configStore.isConfigured());
    log('[Runtime] Using York IE agent SDK for all providers');
    log('Developer logs:', enableDevLogs ? 'Enabled' : 'Disabled');
    log('Environment Variables:');
    log('  ANTHROPIC_AUTH_TOKEN:', process.env.ANTHROPIC_AUTH_TOKEN ? '✓ Set' : '✗ Not set');
    log('  ANTHROPIC_BASE_URL:', process.env.ANTHROPIC_BASE_URL || '(not set)');
    log('  CLAUDE_MODEL:', process.env.CLAUDE_MODEL || '(not set)');
    log('  AGENT_CLI_PATH:', process.env.AGENT_CLI_PATH || '(not set)');
    log('  OPENAI_API_KEY:', process.env.OPENAI_API_KEY ? '✓ Set' : '✗ Not set');
    log('  OPENAI_BASE_URL:', process.env.OPENAI_BASE_URL || '(not set)');
    log('  OPENAI_MODEL:', process.env.OPENAI_MODEL || '(not set)');
    log('  OPENAI_API_MODE:', process.env.OPENAI_API_MODE || '(default)');
    log('===========================');

    // Initialize default working directory
    initializeDefaultWorkingDir();
    log('Working directory:', currentWorkingDir);
    // Remote sessions use the global working directory by default
    remoteManager.setDefaultWorkingDirectory(getWorkingDir() || undefined);

    // Initialize database
    const db = initDatabase();
    // A run does not outlive its process, so a session still marked running was left by an earlier
    // launch, but only when no other process can be running it. A dev run takes no single-instance
    // lock, and a second instance that lost the lock is on its way out but still reaches this point.
    if (!isDev && hasSingleInstanceLock) {
      const interruptedSessions = db.sessions.markRunningIdle();
      if (interruptedSessions > 0) {
        log(
          '[App] Marked sessions left running by the previous launch as idle:',
          interruptedSessions
        );
      }
    }

    void warmupJwksCache();
    setAuthRendererNotifier(() => {
      notifyAllRendererWindowsAuthChanged();
    });
    await initAuth(() => mainWindow);
    if (isAuthenticated()) {
      startAuthRefreshTimer(() => mainWindow);
    }

    pluginRuntimeService = new PluginRuntimeService(new PluginCatalogService());
    memoryService = new MemoryService(db);
    bindConnectorMemoryService(memoryService);
    wireWikiAndOrchestration(db);
    meetingService = new MeetingService();
    meetingService.setMemoryService(memoryService);
    meetingService.setWikiIngest((m) => wikiService?.ingestMeeting(m));
    wireMeetingServiceEvents(meetingService);
    setDictationAppleErrorListener((message) => {
      const target =
        dictationTarget && !dictationTarget.isDestroyed()
          ? dictationTarget
          : mainWindow && !mainWindow.isDestroyed()
            ? mainWindow.webContents
            : null;
      target?.send('dictation:appleError', { message });
    });
    const askUserQuestionExtension = new AskUserQuestionExtension(sendToRenderer, (notice) => {
      if (configStore.get('desktopNotificationsEnabled') === false) {
        return;
      }
      if (remoteManager.isRemoteSession(notice.sessionId)) {
        return;
      }
      const primary = notice.questions[0]?.question?.trim() || 'A question is waiting in chat.';
      const extra = notice.questions.length > 1 ? ` (+${notice.questions.length - 1} more)` : '';
      showOsNotification({
        tag: 'AskUserQuestion',
        title: notice.reminder ? 'Still waiting for your answer' : 'York needs an answer',
        body: truncateNotifyBody(`${primary}${extra}`),
        onClick: () => {
          focusAndNavigate('session', { sessionId: notice.sessionId, win: mainWindow });
        },
      });
    });
    const sleepToolExtension = new SleepToolExtension(sendToRenderer);
    const notifyUserExtension = createNotifyUserExtension();
    const extensionManager = new AgentRuntimeExtensionManager(
      buildExtensionList(askUserQuestionExtension, sleepToolExtension, notifyUserExtension)
    );

    // Initialize session manager before creating an interactive window.
    // This avoids session.start racing the startup path and hitting a null manager.
    sessionManager = new SessionManager(
      db,
      sendToRenderer,
      pluginRuntimeService,
      extensionManager,
      askUserQuestionExtension,
      sleepToolExtension
    );
    sessionManager.setMeetingService(meetingService);
    sessionManager.setKnowledgeBaseService(knowledgeBaseService);
    wireCollabSyncService();
    initLiveAssistService();
    skillsManager = new SkillsManager(db, {
      getConfiguredGlobalSkillsPath: () => configStore.get('globalSkillsPath') || '',
      setConfiguredGlobalSkillsPath: (nextPath: string) => {
        configStore.update({ globalSkillsPath: nextPath });
      },
      watchStorage: true,
    });
    skillsManager.onStorageChanged((event) => {
      sendToRenderer({
        type: 'skills.storageChanged',
        payload: event,
      });
    });
    // pi-ai handles model routing natively — no proxy warmup needed

    // macOS: application menu, dock menu, tray icon
    screenSnap.registerIpc();
    screenSnap.registerShortcut(configStore.get('screenSnapShortcut'));
    screenSnap.setWiggleEnabled(configStore.get('screenSnapWiggle') ?? DEFAULT_SCREEN_SNAP_WIGGLE);
    if (process.argv.includes(SCREEN_PERMISSION_RELAUNCH_FLAG)) {
      const shortcut = screenSnap.getShortcut();
      showOsNotification({
        title: 'Screen Snap is ready',
        body: shortcut
          ? `Screen Recording is enabled. Press ${shortcut.replace('CommandOrControl', 'Cmd')} to snap.`
          : 'Screen Recording is enabled.',
        tag: 'ScreenSnap',
      });
    }
    voiceController.registerIpc();
    voiceController.registerHotkey(getVoiceControlConfig().hotkey);
    voiceButtonsController.registerIpc();
    voiceButtonsController.syncFromConfig();
    setVoiceDeepLinkHandler((action) => voiceController.handleDeepLink(action));
    setWorkflowHitlDeepLinkHandler(handleWorkflowHitlDeepLink);
    buildMacMenu();
    setupTray();
    registerAskGrowthOSShortcut();

    // Show window after core managers are ready so first-load actions can be handled.
    setupMeetingMediaCapture();
    createWindow();

    // macOS: dock menu
    if (process.platform === 'darwin') {
      const dockMenu = Menu.buildFromTemplate([
        {
          label: 'Ask Growth OS',
          click: () => openAskGrowthOSFromMain(),
        },
        {
          label: 'Snap Screen to GrowthOS',
          click: () => void screenSnap.trigger(),
        },
        {
          label: 'New Session',
          click: () => mainWindow?.webContents.send('server-event', { type: 'new-session' }),
        },
        {
          label: 'Settings',
          click: () =>
            mainWindow?.webContents.send('server-event', { type: 'navigate', payload: 'settings' }),
        },
      ]);
      app.dock?.setMenu(dockMenu);
    }

    // macOS: send initial system theme to renderer
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.on('did-finish-load', () => {
        sendToRenderer({
          type: 'native-theme.changed',
          payload: { shouldUseDarkColors: nativeTheme.shouldUseDarkColors },
        });
      });
    }

    // Listen for system theme changes
    nativeTheme.on('updated', () => {
      sendToRenderer({
        type: 'native-theme.changed',
        payload: { shouldUseDarkColors: nativeTheme.shouldUseDarkColors },
      });
      if (getSavedThemePreference() === 'system' && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setBackgroundColor(nativeTheme.shouldUseDarkColors ? DARK_BG : LIGHT_BG);
      }
    });

    // Auto-updater: macOS packaged builds only (S3 generic feed)
    void startAutoUpdater();

    startNavServer(() => mainWindow);

    const scheduledTaskStore = createScheduledTaskStore(db);
    scheduledTaskManager = new ScheduledTaskManager({
      store: scheduledTaskStore,
      executeTask: async (task) => {
        const workflowRun = await executeTaskMaybeWorkflow(task);
        if (workflowRun) return workflowRun;
        if (!sessionManager) {
          throw new Error('Session manager not initialized');
        }
        return executeScheduledTask(task, {
          sessionManager,
          resolveTitle: resolveScheduledTaskTitle,
          updateTaskTitle: (taskId, title) => {
            scheduledTaskStore.update(taskId, { title });
          },
          validateCwd: getWorkspacePathUnsupportedReason,
          validateWorkspaceBinding: validateScheduledTaskWorkspaceBinding,
          onSessionStarted: (started) => {
            sendToRenderer({
              type: 'session.update',
              payload: { sessionId: started.id, updates: started },
            });
          },
        });
      },
      runAgentWatchCheck: async (prompt) => {
        const config = configStore.getAll();
        try {
          const { jevWatchChanged } = await import('./jev/memory-watch-workflow-jev');
          const jev = await jevWatchChanged({
            checkPrompt: prompt,
            previous: '',
            current: prompt,
          });
          if (jev) {
            return {
              changed: jev.changed,
              summary: jev.changed
                ? `Jev detected material change (noul=${jev.noul.toFixed(2)})`
                : `Jev: no material change (noul=${jev.noul.toFixed(2)})`,
            };
          }
        } catch {
          // Fall through to LLM.
        }
        const result = await runPiAiOneShot(
          `${prompt}\n\nReply with JSON only: {"changed":boolean,"summary":string}`,
          'You are a change detector. Return JSON only.',
          config,
          { maxTokens: 256, temperature: 0 }
        );
        try {
          const parsed = JSON.parse(result.text.trim()) as {
            changed?: boolean;
            summary?: string;
          };
          return {
            changed: Boolean(parsed.changed),
            summary:
              typeof parsed.summary === 'string' ? parsed.summary : result.text.slice(0, 200),
          };
        } catch {
          return {
            changed: /changed|yes|true/i.test(result.text),
            summary: result.text.slice(0, 200),
          };
        }
      },
      onTaskError: (taskId, error) => {
        sendToRenderer({
          type: 'scheduled-task.error',
          payload: { taskId, error },
        });
      },
      onScheduleCheckpointStart: (task) => {
        if (!checkpointService) return null;
        return checkpointService.startRun({
          kind: 'schedule',
          stepId: 'execute',
          sourceId: task.id,
          title: task.title,
          payload: { prompt: task.prompt, cwd: task.cwd },
        }).id;
      },
      onScheduleCheckpointComplete: (runId, _task, sessionId) => {
        checkpointService?.checkpoint(runId, 'done', { sessionId }, 'completed');
      },
      onScheduleCheckpointFail: (runId, _task, error) => {
        checkpointService?.fail(runId, error);
      },
      now: () => Date.now(),
    });
    workflowService?.setScheduleBridge(
      createWorkflowScheduleBridge(
        () => scheduledTaskManager,
        () => getWorkingDir() || process.cwd()
      )
    );
    scheduledTaskManager.start();
    if (workflowService && scheduledTaskManager) {
      const removed = sweepOrphanedWorkflowSchedules(scheduledTaskManager, (workflowId) =>
        Boolean(workflowService?.get(workflowId))
      );
      if (removed.length > 0) {
        log(`[Workflow] Swept ${removed.length} orphaned workflow schedule(s)`);
      }
    }

    chatLoopManager = new ChatLoopManager({
      api: {
        continueSession: async (sessionId, prompt, displayContent) => {
          if (!sessionManager) throw new Error('Session manager not initialized');
          await sessionManager.continueSession(sessionId, prompt, displayContent, {
            broadcastUserMessage: true,
          });
        },
        getSessionStatus: (sessionId) => {
          const session = sessionManager?.listSessions().find((s) => s.id === sessionId);
          if (!session) return null;
          if (session.status === 'running') return 'running';
          if (session.status === 'completed') return 'completed';
          return 'idle';
        },
        getLatestAssistantText: (sessionId) => {
          if (!sessionManager) return null;
          return extractAssistantText(sessionManager.getMessages(sessionId));
        },
        sessionExists: (sessionId) =>
          Boolean(sessionManager?.listSessions().some((s) => s.id === sessionId)),
      },
      onChanged: (status, sessionId) => {
        sendToRenderer({
          type: 'chat-loop.update',
          payload: { sessionId, status },
        });
      },
      checkpoints: {
        onGoalStart: (sessionId, goal) => {
          if (!checkpointService) return null;
          return checkpointService.startRun({
            kind: 'goal_tick',
            stepId: 'tick_0',
            sessionId,
            title: goal.slice(0, 120),
            payload: { goal },
          }).id;
        },
        onGoalTick: (runId, _sessionId, tickCount) => {
          checkpointService?.checkpoint(runId, `tick_${tickCount}`, { tickCount });
        },
        onGoalComplete: (runId, _sessionId, reason) => {
          checkpointService?.checkpoint(runId, 'done', { reason }, 'completed');
        },
        onGoalFail: (runId, _sessionId, error) => {
          checkpointService?.fail(runId, error);
        },
      },
    });

    matterService = new MatterService(db, sessionManager?.getMCPManager() ?? null, meetingService);
    matterService.setMainWindowGetter(() => mainWindow);
    matterService.setPostScanHandler((snapshot) => {
      wikiService?.ingestMatterItems(snapshot.items);
      void loopService?.captureFromMatter(snapshot.items);
    });
    matterService.start();

    workflowService?.setTitleResolver(async (description) => {
      if (!sessionManager) return null;
      try {
        return await sessionManager.generateSessionTitleFromPrompt(description);
      } catch {
        return null;
      }
    });
    workflowService?.configureExecutor({
      runAgentStep: async ({ prompt, workflowId, runId, nodeId, stepLabel, model, provider }) => {
        if (!sessionManager) throw new Error('Session manager not initialized');
        const def = workflowService?.get(workflowId);
        const workflowName = def?.name || 'Workflow';
        const cwd = getWorkingDir() || process.cwd();
        const stepPrompt = prompt.includes('[[YORK_WORKFLOW_AGENT_STEP]]')
          ? prompt
          : `[[YORK_WORKFLOW_AGENT_STEP]]\n${prompt}`;
        const title = formatWorkflowSessionTitle(workflowName, stepLabel);
        const divisionOpts = def
          ? workflowBindingToStartOptions(def)
          : { division: 'general' as const };
        const validatedDivision = await resolveValidatedSessionDivisionOptions(divisionOpts, {
          db: initDatabase(),
          sendToRenderer,
        });
        const lockedModel = model?.trim() || undefined;
        const lockedProvider = provider?.trim() || undefined;
        const started = await sessionManager.startSession(
          title,
          stepPrompt,
          cwd,
          undefined,
          undefined,
          undefined,
          {
            ...validatedDivision,
            strictRemote: true,
            ...(lockedModel
              ? {
                  model: lockedModel,
                  provider: lockedProvider,
                  lockModel: true,
                }
              : {}),
          }
        );
        linkWorkflowAgentSession(runId, started.id);
        sendToRenderer({
          type: 'session.update',
          payload: { sessionId: started.id, updates: started },
        });
        markStrictRemoteSession(started.id);
        // Persist session early so Run details can open chat while the step runs
        checkpointService?.checkpoint(runId, nodeId, { sessionId: started.id });

        try {
          await waitForSessionIdleOrError(started.id);

          if (isWorkflowRunCancelled(runId)) {
            throw new WorkflowRunAbortedError();
          }

          const sessions = sessionManager.listSessions();
          const current = sessions.find((s) => s.id === started.id);
          if (current?.status === 'error') {
            throw new Error(`Workflow agent session failed (${started.id})`);
          }

          let summary: string | null = null;
          try {
            summary = extractAssistantText(sessionManager.getMessages(started.id));
            if (summary && summary.length > 8000) summary = summary.slice(0, 8000);
          } catch {
            summary = null;
          }

          const stepLabelText = (stepLabel || 'Agent step').trim() || 'Agent step';
          showOsNotification({
            tag: 'Workflow',
            title: `${workflowName} · ${stepLabelText}`,
            body: truncateNotifyBody(summary || 'Step finished'),
            onClick: () => {
              focusAndNavigate('session', { sessionId: started.id, win: mainWindow });
            },
          });

          return { sessionId: started.id, summary };
        } finally {
          unlinkWorkflowAgentSession(started.id);
        }
      },
      runToolStep: async ({ workflowId, runId, nodeId, toolName, args }) => {
        const mcpManager = sessionManager?.getMCPManager();
        if (!mcpManager) {
          throw new Error('MCP is not available. Connect MCP servers in Settings, then retry.');
        }
        return executeWorkflowToolStep({
          mcpManager,
          workflowId,
          runId,
          nodeId,
          toolName,
          args,
          requestPermission: async ({
            sessionId,
            toolUseId,
            toolName: mcpTool,
            args: toolArgs,
            message,
          }) => {
            const decision = await getWorkflowPermissionGate().request({
              sessionId,
              toolUseId,
              toolName: mcpTool,
              input: { ...toolArgs, _workflowMessage: message, runId, nodeId, workflowId },
            });
            if (isWorkflowRunCancelled(runId)) return 'deny';
            return decision;
          },
          isRunCancelled: () => isWorkflowRunCancelled(runId),
        });
      },
      requestApproval: async ({ runId, nodeId, message, workflowId }) => {
        if (isWorkflowRunCancelled(runId)) return 'deny';
        const key = `${runId}:${nodeId}`;
        const def = workflowService?.get(workflowId);
        const workflowName = def?.name || 'Workflow';
        if (configStore.get('desktopNotificationsEnabled') !== false) {
          showOsNotification({
            tag: 'Workflow',
            title: `${workflowName} · Needs approval`,
            body: truncateNotifyBody(
              message || 'Allow or deny this step in the permission banner.'
            ),
            onClick: () => {
              focusAndNavigate('workflows', { win: mainWindow });
            },
          });
        }
        const decision = await getWorkflowPermissionGate().request({
          sessionId: `workflow:${workflowId}`,
          toolUseId: key,
          toolName: 'workflow_approval',
          input: { message, runId, nodeId, workflowId },
        });
        if (isWorkflowRunCancelled(runId)) return 'deny';
        return decision;
      },
      requestUserInput: async ({ runId, nodeId, prompt, fields, workflowId, label }) => {
        const key = `${runId}:${nodeId}`;
        const event = {
          runId,
          workflowId,
          nodeId,
          prompt,
          fields,
          label,
        };
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) {
            win.webContents.send('workflows:input-request', event);
          }
        }
        const def = workflowService?.get(workflowId);
        const workflowName = def?.name || 'Workflow';
        showOsNotification({
          tag: 'Workflow',
          title: `${workflowName} · Needs input`,
          body: truncateNotifyBody(prompt || label || 'Provide information to continue'),
          onClick: () => {
            focusAndNavigate('workflows', { win: mainWindow });
          },
        });
        return await new Promise<
          { kind: 'submitted'; answers: Record<string, string> } | { kind: 'cancelled' }
        >((resolve) => {
          pendingWorkflowInputs.set(key, resolve);
        });
      },
      notify: async ({ message, workflowId, channel, runId }) => {
        if (runId && isWorkflowRunCancelled(runId)) return;
        const def = workflowService?.get(workflowId);
        const workflowName = def?.name || 'Workflow';
        if (channel && isSlackChannelTarget(channel)) {
          try {
            await sendWorkflowSlackNotification(
              { message, channel, workflowName },
              {
                auth: {
                  isConnected: () => connectorManager.isConnected('slack'),
                  getAccountId: () => connectorManager.getAccountId('slack'),
                  getToken: async () => {
                    const record = await connectorManager.ensureFreshAccessToken('slack');
                    return { accessToken: record.accessToken, scope: record.scope };
                  },
                },
              }
            );
          } catch (error) {
            if (error instanceof WorkflowSlackNotifyError) {
              throw error;
            }
            throw new WorkflowSlackNotifyError(
              error instanceof Error ? error.message : String(error)
            );
          }
        }

        log(`[Workflow] Notify: ${message}`);
        showOsNotification({
          tag: 'Workflow',
          title: workflowName,
          body: truncateNotifyBody(message || 'Notification'),
          onClick: () => {
            focusAndNavigate('workflows', { win: mainWindow });
          },
        });
      },
      onProgress: (event) => {
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) {
            win.webContents.send('workflows:run-progress', event);
          }
        }
      },
    });

    checkpointService?.registerResumer('goal_tick', async (run: CheckpointRun) => {
      if (!run.sessionId || !chatLoopManager) return;
      const goal = String(run.payload.goal || run.title || '');
      if (!goal) return;
      if (chatLoopManager.status(run.sessionId)) return;
      chatLoopManager.start({
        sessionId: run.sessionId,
        kind: 'goal',
        prompt: goal,
        intervalMs: 2 * 60_000,
        runImmediately: true,
      });
    });

    checkpointService?.registerResumer('workflow', async (run: CheckpointRun) => {
      await workflowService?.resumeRunAfterBoot(run.id);
    });

    workflowChannelTriggers = new WorkflowChannelTriggerService();
    workflowChannelTriggers.configure({
      isSlackConnected: () => connectorManager.isConnected('slack'),
      getSlackTeamId: () => {
        if (!connectorManager.isConnected('slack')) return null;
        return connectorTokenStore.load('slack')?.workspaceId ?? null;
      },
      getSlackAccountId: () => connectorManager.getAccountId('slack'),
      getAccessToken: async () => {
        const record = await connectorManager.ensureFreshAccessToken('slack');
        return record.accessToken;
      },
      onRunWorkflow: async (request) => {
        if (!workflowService) return;
        markStrictRemoteSession(workflowPermissionSessionId(request.workflowId));
        await workflowService.run(request.workflowId, {
          triggerDedupeKey: request.dedupeKey,
          triggerSource: 'slack_channel',
          slackTrigger: {
            teamId: request.event.teamId,
            channelId: request.event.channelId,
            channelRef: request.event.channelRef,
            messageTs: request.event.messageTs,
            text: request.event.text,
            userId: request.event.userId,
          },
        });
      },
    });
    if (workflowService) {
      workflowService.setChannelTriggerService(workflowChannelTriggers);
      void workflowChannelTriggers.bootstrap(workflowService.list()).then(() => {
        workflowChannelTriggers?.start();
      });
    }

    void checkpointService
      ?.bootResume()
      .then((result) => {
        log(`[Checkpoint] Boot resume: stuck=${result.stuck} resumed=${result.resumed}`);
      })
      .catch((err) => logWarn('[Checkpoint] Boot resume failed', err));

    // Initialize remote manager
    remoteManager.setRendererCallback(sendToRenderer);
    const agentExecutor: AgentExecutor = {
      startSession: async (title, prompt, cwd, options) => {
        if (!sessionManager) throw new Error('Session manager not initialized');
        const unsupportedReason = getWorkspacePathUnsupportedReason(cwd);
        if (unsupportedReason) {
          throw new Error(unsupportedReason);
        }
        const divisionOpts = options?.workspace
          ? await resolveValidatedSessionDivisionOptions(
              sessionFieldsFromActiveDivision(options.workspace),
              { db: initDatabase(), sendToRenderer }
            )
          : {};
        return sessionManager.startSession(
          title,
          prompt,
          cwd,
          undefined,
          options?.content,
          undefined,
          {
            ...divisionOpts,
            ...(options?.strictRemote ? { strictRemote: true } : {}),
          }
        );
      },
      continueSession: async (sessionId, prompt, content, cwd) => {
        if (!sessionManager) throw new Error('Session manager not initialized');
        if (cwd) {
          const result = await setWorkingDir(cwd, sessionId);
          if (!result.success) {
            throw new Error(result.error || 'Failed to update working directory');
          }
        }
        await sessionManager.continueSession(sessionId, prompt, content);
      },
      stopSession: async (sessionId) => {
        if (!sessionManager) throw new Error('Session manager not initialized');
        await sessionManager.stopSession(sessionId);
      },
      validateWorkingDirectory: async (cwd) => {
        const unsupportedReason = getWorkspacePathUnsupportedReason(cwd);
        if (unsupportedReason) {
          return unsupportedReason;
        }
        if (!fs.existsSync(cwd)) {
          return 'Directory does not exist';
        }
        return null;
      },
      hasSession: (sessionId) => {
        if (!sessionManager) throw new Error('Session manager not initialized');
        return sessionManager.hasSession(sessionId);
      },
      listSessions: () => sessionManager?.listSessions() ?? [],
      getSession: (sessionId) => sessionManager?.getSession(sessionId) ?? null,
    };
    remoteManager.setAgentExecutor(agentExecutor);
    remoteManager.setSlackRelayProvider({
      isSlackConnected: () => connectorManager.isConnected('slack'),
      getSlackUserId: () => connectorManager.getAccountId('slack'),
      getSlackUserToken: async () =>
        (await connectorManager.ensureFreshAccessToken('slack')).accessToken,
      getUpgradeHeaders: async () => ({
        ...(await getCognitoAuthHeaders()),
        [YORK_APP_VERSION_HEADER]: getClientAppVersion(),
      }),
      getAllowedRoots: () => {
        const workingDir = getWorkingDir();
        return workingDir ? [workingDir] : [];
      },
      notify: (title, body) => showOsNotification({ title, body, tag: 'SlackRemote' }),
      listModels: () => fetchBackendModels({ usable: true }),
      getCurrentModel: () => configStore.get('model') || undefined,
      getCurrentModelLabel: () => {
        const model = configStore.get('model')?.trim();
        if (!model || isAutoModelId(model)) return undefined;
        const yorkLlm =
          configStore.get('provider') === YORK_LLM_PROVIDER &&
          (isYorkLlmBaseUrl(configStore.get('baseUrl')) || model.includes('.gguf'));
        return yorkLlm ? YORK_LLM_DISPLAY_NAME : undefined;
      },
      selectModel: async (modelId) => {
        let update: Partial<AppConfig>;
        if (isAutoModelId(modelId)) {
          update = { model: AUTO_MODEL_ID };
        } else if (modelId === YORK_LLM_SLACK_MODEL_ID) {
          try {
            const yorkModels = await listYorkLlmModels();
            const yorkModel = yorkModels[0];
            if (!yorkModel?.id) return 'York LLM is unavailable right now.';
            update = yorkLlmSelectionPayload(yorkModel.id);
          } catch (error) {
            logWarn('[SlackRelay] York LLM model lookup failed:', error);
            return 'York LLM is unavailable right now.';
          }
        } else {
          const model = (await fetchBackendModels({ usable: true })).find((m) => m.id === modelId);
          if (!model) return 'That model is no longer available.';
          if (model.hasBudget === false) return 'That model has no budget left.';
          update = modelSelectionConfig(model);
        }
        const previousConfig = configStore.getAll();
        configStore.update(update);
        await syncConfigAfterMutation(previousConfig);
        return null;
      },
      listWorkspaceSources: async () => {
        const folders = getFolderManager().list();
        try {
          await ensureAuthenticatedSession();
          const result = await listUnifiedCompanyProjects({ forceRefresh: false });
          const error = [result.hubError, result.launchpadError].filter(Boolean).join(' · ');
          return { folders, projects: result.projects, ...(error ? { error } : {}) };
        } catch (error) {
          logWarn('[SlackRelay] Listing projects failed:', error);
          return { folders, projects: [], error: 'projects are unavailable right now' };
        }
      },
    });
    // New Matter opportunities + Follow-ups DM via the GrowthOS bot while Slack control is on.
    const slackOwnerAlert = (title: string, body: string): boolean =>
      remoteManager.pushOwnerAlert(title, body);
    setMatterSlackAlerter(slackOwnerAlert);
    loopService?.setSlackAlerter(slackOwnerAlert);

    // Cascade channel-binding cleanup when a session is deleted from the
    // desktop UI, so a deleted channel session cannot leave a stale in-memory
    // binding (channel would otherwise keep failing until restart).
    extensionManager.register({
      name: 'remote-session-binding',
      onSessionDeleted: async ({ sessionId }) => {
        await remoteManager.handleSessionDeleted(sessionId);
      },
    });

    // Start remote control when enabled
    if (remoteConfigStore.isEnabled()) {
      remoteManager.start().catch((error) => {
        logError('[App] Failed to start remote control:', error);
      });
    }
    if (remoteConfigStore.getSlackRelayConfig().enabled) {
      void ensureSlackMcpEnabledForRelay();
    }

    app.on('activate', () => {
      const hasVisibleWindow = BrowserWindow.getAllWindows().some((w) => !w.isDestroyed());
      if (!hasVisibleWindow) {
        createWindow();
      }
    });
  })
  .catch((error) => {
    logError('[App] Startup failed:', error);
    const message = error instanceof Error ? error.message : 'Unknown startup error';
    dialog.showErrorBox(
      'York GrowthOS failed to start',
      `${message}\n\nPlease check the logs for more information.`
    );
    app.quit();
  });

// Flag to prevent double cleanup
let isCleaningUp = false;
// Tracks explicit quit intent (Cmd+Q, Quit menu, tray Quit) vs window close only
let isQuitting = false;
let quitCleanupStarted = false;
let quitHardExitTimer: ReturnType<typeof setTimeout> | null = null;

/** Max time to wait on sandbox/MCP teardown during quit before exiting anyway. */
const QUIT_CLEANUP_MAX_MS = process.platform === 'darwin' ? 1_500 : 20_000;
/** Last-resort exit if the event loop is still alive after quit started. */
const QUIT_HARD_EXIT_MS = process.platform === 'darwin' ? 2_500 : 25_000;

function resetQuitStateAfterAbortedUpdateInstall(): void {
  isQuitting = false;
  quitCleanupStarted = false;
  if (quitHardExitTimer) {
    clearTimeout(quitHardExitTimer);
    quitHardExitTimer = null;
  }
  logWarn('[AutoUpdater] Reset quit state after aborted update install');
}

/** Kill Electron helpers / MCP orphans that otherwise keep the Dock "running in background". */
function forceQuitProcess(reason: string): void {
  logWarn('[App] Force quit:', reason);
  try {
    app.dock?.hide();
  } catch {
    /* ignore */
  }
  try {
    killMacUpdateStragglerProcesses();
  } catch {
    /* ignore */
  }
  try {
    app.exit(0);
  } catch {
    /* ignore */
  }
  try {
    process.exit(0);
  } catch {
    /* ignore */
  }
  try {
    process.kill(process.pid, 'SIGKILL');
  } catch {
    /* ignore */
  }
}

function scheduleHardQuitExit(): void {
  if (shouldSkipAppQuitTeardownForUpdateInstall(isInstallingUpdate())) return;
  if (quitHardExitTimer) return;
  quitHardExitTimer = setTimeout(() => {
    forceQuitProcess('Quit exceeded time limit');
  }, QUIT_HARD_EXIT_MS);
}

/** Stop timers, HTTP listeners, and UI affordances immediately so quit feels instant. */
function stopBackgroundServicesForQuit(): void {
  try {
    app.dock?.hide();
  } catch {
    /* ignore */
  }
  stopAuthRefreshTimer();
  stopOAuthCodeRelayServer();
  stopNavServer();
  stopConfigFileWatcher();
  stopAutoUpdater();
  skillsManager?.stopStorageMonitoring();
  scheduledTaskManager?.stop();
  chatLoopManager?.stopAll('shutdown');
  try {
    sessionManager?.getMCPManager()?.prepareForAppQuit();
  } catch (error) {
    logError('[App] Error stopping MCP servers for quit:', error);
  }
  try {
    matterService?.stop();
  } catch (error) {
    logError('[App] Error stopping Matter service:', error);
  }
  void meetingService?.stop().catch((error) => {
    logError('[App] Error stopping meeting capture:', error);
  });
  voiceController.dispose();
  voiceButtonsController.dispose();
  try {
    globalShortcut.unregisterAll();
  } catch {
    /* best-effort */
  }
  tray?.destroy();
  tray = null;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.hide();
  }
}

async function cleanupSandboxResourcesForQuit(): Promise<void> {
  await Promise.race([
    cleanupSandboxResources(),
    new Promise<void>((resolve) => {
      setTimeout(() => {
        logWarn('[App] Quit cleanup timed out; proceeding with exit');
        resolve();
      }, QUIT_CLEANUP_MAX_MS);
    }),
  ]);
}

function withTimeout<T>(operation: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
      timeoutMs
    );
  });

  return Promise.race([operation, timeoutPromise]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  }) as Promise<T>;
}

/**
 * Cleanup all sandbox resources
 * Called on app quit (both Windows and macOS)
 */
async function cleanupSandboxResources(): Promise<void> {
  if (isCleaningUp) {
    log('[App] Cleanup already in progress, skipping...');
    return;
  }
  isCleaningUp = true;

  stopBackgroundServicesForQuit();

  // Stop remote control
  try {
    log('[App] Stopping remote control...');
    await withTimeout(remoteManager.stop(), 5000, 'Remote control shutdown');
    log('[App] Remote control stopped');
  } catch (error) {
    logError('[App] Error stopping remote control:', error);
  }

  // Cleanup all sandbox sessions (sync changes back to host OS first)
  try {
    log('[App] Cleaning up all sandbox sessions...');

    if (process.platform === 'win32') {
      await withTimeout(SandboxSync.cleanupAllSessions(), 8000, 'WSL session cleanup');
    }

    if (process.platform === 'darwin') {
      const { LimaSync } = await import('./sandbox/lima-sync');
      await withTimeout(LimaSync.cleanupAllSessions(), 4000, 'Lima session cleanup');
    }

    log('[App] Sandbox sessions cleanup complete');
  } catch (error) {
    logError('[App] Error cleaning up sandbox sessions:', error);
  }

  // Shutdown sandbox adapter
  try {
    await withTimeout(shutdownSandbox(), 8000, 'Sandbox shutdown');
    log('[App] Sandbox shutdown complete');
  } catch (error) {
    logError('[App] Error shutting down sandbox:', error);
  }

  // Shutdown MCP servers
  try {
    const mcpManager = sessionManager?.getMCPManager();
    if (mcpManager) {
      log('[App] Shutting down MCP servers...');
      await withTimeout(mcpManager.shutdown(), 2500, 'MCP shutdown');
      log('[App] MCP servers shutdown complete');
    }
  } catch (error) {
    logError('[App] Error shutting down MCP servers:', error);
  }

  try {
    closeDatabase();
  } catch (error) {
    logError('[App] Error closing database:', error);
  }

  closeLogFile();

  // pi-ai doesn't need proxy shutdown
}

// Handle app quit - window-all-closed (primary for Windows/Linux)
app.on('window-all-closed', async () => {
  // In headless mode there are no windows, so this event fires immediately.
  // The headless path manages its own lifecycle — skip cleanup here.
  if (process.argv.includes('--headless')) return;

  // Squirrel.Mac has begun replacing the .app. Async MCP/Lima teardown here
  // keeps Electron alive with no windows; the user then force-kills it and
  // ShipIt never relaunches the new build.
  if (shouldSkipAppQuitTeardownForUpdateInstall(isInstallingUpdate())) {
    return;
  }

  if (isQuitting || process.platform !== 'darwin' || process.env.VITE_DEV_SERVER_URL) {
    // Quit when user initiated quit (Cmd+Q/Quit menu), or on Windows/Linux, or macOS dev.
    // On macOS dev mode, also quit — so vite-plugin-electron can restart cleanly
    // without the old process holding the single-instance lock.
    await cleanupSandboxResourcesForQuit();
    app.quit();
  }
  // Packaged macOS: window close triggers app.quit() from the main window close handler.
});

// Handle SIGTERM/SIGINT (e.g. pkill) — route through app.quit() for clean shutdown
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    if (!isQuitting) {
      isQuitting = true;
    }
    app.quit();
  });
}

// Handle app quit - before-quit (for macOS Cmd+Q and other quit methods)
squirrelAutoUpdater.on('before-quit-for-update', () => {
  isQuitting = true;
});

app.on('before-quit', async (event) => {
  stopAppleLlmServer();
  // Update install: sync teardown only, then force-exit. ShipIt is a separate
  // process and needs this PID gone; lingering here causes "App Still Running"
  // and a Dock zombie with no automatic relaunch.
  if (shouldSkipAppQuitTeardownForUpdateInstall(isInstallingUpdate())) {
    isQuitting = true;
    stopAutoUpdaterChecks();
    stopNavServer();
    try {
      sessionManager?.getMCPManager()?.prepareForAppQuit();
    } catch {
      /* best-effort */
    }
    try {
      matterService?.stop();
    } catch {
      /* best-effort */
    }
    try {
      globalShortcut.unregisterAll();
    } catch {
      /* best-effort */
    }
    tray?.destroy();
    tray = null;
    try {
      closeDatabase();
    } catch {
      /* best-effort */
    }
    closeLogFile();
    try {
      app.exit(0);
    } catch {
      /* ignore */
    }
    process.exit(0);
    return;
  }

  scheduleHardQuitExit();

  // In dev mode, exit quickly — no need for async sandbox cleanup
  if (process.env.VITE_DEV_SERVER_URL) {
    stopNavServer();
    try {
      globalShortcut.unregisterAll();
    } catch {
      /* best-effort */
    }
    try {
      matterService?.stop();
    } catch {
      /* best-effort */
    }
    try {
      closeDatabase();
    } catch {
      /* best-effort */
    }
    closeLogFile();
    tray?.destroy();
    tray = null;
    return;
  }

  if (quitCleanupStarted) {
    if (!isInstallingUpdate()) {
      quitCleanupStarted = false;
    } else {
      return;
    }
  }

  isQuitting = true;
  quitCleanupStarted = true;
  event.preventDefault();
  stopBackgroundServicesForQuit();
  try {
    try {
      globalShortcut.unregisterAll();
    } catch {
      /* best-effort */
    }
    await cleanupSandboxResourcesForQuit();
  } catch (error) {
    logError('[App] before-quit cleanup failed, forcing quit:', error);
  }
  forceQuitProcess('before-quit cleanup finished');
});

// IPC Handlers
ipcMain.handle('auth.getStatus', () => getAuthStatus());

ipcMain.handle('auth.getHubOAuthRedirectUrl', () => authConfig.hubOAuthRedirectUrl);

ipcMain.handle('auth.getOAuthDebug', async (_event, rendererRedirectUrl?: string) => {
  return getOAuthDebugInfo(rendererRedirectUrl);
});

ipcMain.handle('auth.startGoogleLogin', async () => {
  try {
    const status = await startGoogleLogin(mainWindow);
    startAuthRefreshTimer(() => mainWindow);
    void collabSyncService?.reconnectAllShared();
    return { success: true, ...status };
  } catch (error) {
    logError('[Auth] Google login failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Sign-in failed',
      user: null,
      tokens: null,
    };
  }
});

ipcMain.handle('auth.me', async () => {
  try {
    return { success: true, ...(await getMe()) };
  } catch (error) {
    if (error instanceof AuthRequiredError) {
      return { success: false, error: error.message, code: error.code };
    }
    throw error;
  }
});

ipcMain.handle('auth.getAvatarDataUrl', async (_event, imageUrl?: string) => {
  try {
    await ensureAuthenticatedSession();
    const current = getCurrentSession();
    if (!current) {
      return { success: false, dataUrl: null as string | null };
    }
    const url =
      typeof imageUrl === 'string' && imageUrl.trim()
        ? imageUrl.trim()
        : current.user.image?.trim();
    if (!url) {
      return { success: true, dataUrl: null as string | null };
    }
    const dataUrl = await resolveAvatarDataUrl(url, [current.accessToken, current.idToken]);
    return { success: true, dataUrl };
  } catch (error) {
    if (error instanceof AuthRequiredError) {
      return { success: false, dataUrl: null as string | null, code: error.code };
    }
    throw error;
  }
});

ipcMain.handle('auth.logout', async () => {
  await remoteManager
    .disableSlackRelay('Signed out of York IE.')
    .catch((err) => logError('[Remote] Failed to disable Slack relay on logout:', err));
  stopAuthRefreshTimer();
  clearHubAllocationsCache();
  clearHubGovernanceModelsCache();
  collabSyncService?.dispose();
  sessionUiMirror.clearAll();
  promptResponseGuard.reset();
  await authLogout(mainWindow);
  return { success: true };
});

ipcMain.handle('auth.refresh', async () => {
  try {
    const status = await refreshAuth(mainWindow);
    return { success: true, ...status };
  } catch (error) {
    if (error instanceof AuthRequiredError) {
      return { success: false, error: error.message, code: error.code };
    }
    throw error;
  }
});

ipcMain.handle('auth.submitOAuthCode', async (_event, code: string, redirectUri: string) => {
  if (!code?.trim()) {
    return { success: false, error: 'Missing sign-in code.' };
  }
  const redirect = redirectUri?.trim() || authConfig.hubOAuthRedirectUrl;
  if (submitViteOAuthCode(code.trim())) {
    return { success: true, pending: true };
  }
  try {
    const status = await completeOAuthFromHubCode(mainWindow, code.trim(), redirect);
    startAuthRefreshTimer(() => mainWindow);
    clearHubAllocationsCache();
    clearHubGovernanceModelsCache();
    void collabSyncService?.reconnectAllShared();
    return { success: true, ...status };
  } catch (error) {
    logError('[Auth] OAuth callback failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Sign-in failed',
    };
  }
});

ipcMain.handle('hub.listAllocatedProjects', async (_event, forceRefresh?: boolean) => {
  try {
    await ensureAuthenticatedSession();
    const projects = await listAllocatedProjects({ forceRefresh: Boolean(forceRefresh) });
    return { success: true, projects };
  } catch (error) {
    if (error instanceof AuthRequiredError) {
      return { success: false, projects: [], error: error.message, code: error.code };
    }
    if (error instanceof HubAllocationsError) {
      return { success: false, projects: [], error: error.message, code: 'HUB_ALLOCATIONS' };
    }
    logError('[HubAllocations] listAllocatedProjects failed:', error);
    return {
      success: false,
      projects: [],
      error: error instanceof Error ? error.message : 'Failed to load allocations',
    };
  }
});

ipcMain.handle('hub.getUserAiBudget', async (_event, forceRefresh?: boolean) => {
  try {
    await ensureAuthenticatedSession();
    const budget = await fetchUserAiBudget({ forceRefresh: Boolean(forceRefresh) });
    return { success: true, budget };
  } catch (error) {
    if (error instanceof AuthRequiredError) {
      return { success: false, error: error.message, code: error.code };
    }
    if (error instanceof HubAiGovernanceError) {
      return { success: false, error: error.message, code: 'HUB_AI_BUDGET' };
    }
    logError('[HubAiGovernance] getUserAiBudget failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to load user AI budget',
    };
  }
});

ipcMain.handle(
  'hub.getProjectAiBudget',
  async (_event, projectId: string, forceRefresh?: boolean) => {
    try {
      await ensureAuthenticatedSession();
      const budget = await fetchProjectAiBudget(String(projectId || ''), {
        forceRefresh: Boolean(forceRefresh),
      });
      return { success: true, budget };
    } catch (error) {
      if (error instanceof AuthRequiredError) {
        return { success: false, error: error.message, code: error.code };
      }
      if (error instanceof HubAiGovernanceError) {
        return { success: false, error: error.message, code: 'HUB_AI_BUDGET' };
      }
      logError('[HubAiGovernance] getProjectAiBudget failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load project AI budget',
      };
    }
  }
);

ipcMain.handle(
  'launchpad.getProjectBudget',
  async (_event, projectId: number, forceRefresh?: boolean) => {
    try {
      await ensureAuthenticatedSession();
      const budget = await fetchProjectBudget(Number(projectId), {
        forceRefresh: Boolean(forceRefresh),
      });
      return { success: true, budget };
    } catch (error) {
      if (error instanceof AuthRequiredError) {
        return { success: false, error: error.message, code: error.code };
      }
      if (error instanceof LaunchPadProjectsError) {
        return { success: false, error: error.message, code: 'LAUNCHPAD_BUDGET' };
      }
      logError('[LaunchPadProjects] getProjectBudget failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load LaunchPad project budget',
      };
    }
  }
);

ipcMain.handle('projects.listUnified', async (_event, forceRefresh?: boolean) => {
  try {
    await ensureAuthenticatedSession();
    const result = await listUnifiedCompanyProjects({ forceRefresh: Boolean(forceRefresh) });
    return {
      success: true,
      projects: result.projects,
      hubError: result.hubError,
      launchpadError: result.launchpadError,
    };
  } catch (error) {
    if (error instanceof AuthRequiredError) {
      return { success: false, projects: [], error: error.message, code: error.code };
    }
    logError('[UnifiedProjects] listUnified failed:', error);
    return {
      success: false,
      projects: [],
      error: error instanceof Error ? error.message : 'Failed to load projects',
    };
  }
});

ipcMain.handle('folders.list', async () => {
  try {
    const manager = getFolderManager();
    return { success: true, folders: manager.list() };
  } catch (error) {
    logError('[Folders] list failed:', error);
    return {
      success: false,
      folders: [],
      error: error instanceof Error ? error.message : 'Failed to list folders',
    };
  }
});

ipcMain.handle('folders.create', async (_event, name: string, instructions?: string | null) => {
  try {
    const manager = getFolderManager();
    const folder = manager.create(name, instructions);
    return { success: true, folder };
  } catch (error) {
    logError('[Folders] create failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create folder',
    };
  }
});

ipcMain.handle('folders.rename', async (_event, id: string, name: string) => {
  try {
    const manager = getFolderManager();
    const folder = manager.rename(id, name);
    if (!folder) {
      return { success: false, error: 'Folder not found' };
    }
    return { success: true, folder };
  } catch (error) {
    logError('[Folders] rename failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to rename folder',
    };
  }
});

ipcMain.handle('folders.delete', async (_event, id: string) => {
  try {
    const manager = getFolderManager();
    const deleted = manager.delete(id);
    if (deleted) knowledgeBaseService?.deleteScope({ scope: 'folder', scopeId: id });
    return { success: deleted, error: deleted ? undefined : 'Folder not found' };
  } catch (error) {
    logError('[Folders] delete failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete folder',
    };
  }
});

ipcMain.on('client-event', async (ipcEvent, data: ClientEvent) => {
  try {
    await handleClientEvent(data, { sender: ipcEvent.sender });
  } catch (error) {
    logError('Error handling client event:', error);
    const payload: { message: string; code?: 'CONFIG_REQUIRED_ACTIVE_SET' | 'AUTH_REQUIRED' } = {
      message: error instanceof Error ? error.message : 'Unknown error',
    };
    if (error instanceof AuthRequiredError) {
      payload.code = AUTH_REQUIRED_CODE;
    }
    sendToRenderer({
      type: 'error',
      payload,
    });
  }
});

ipcMain.handle('client-invoke', async (ipcEvent, data: ClientEvent) => {
  return handleClientEvent(data, { sender: ipcEvent.sender });
});

ipcMain.handle('permissions.listSessionAlwaysAllow', (_event, sessionId: string) => {
  if (typeof sessionId !== 'string' || !sessionId.trim()) return [];
  return listSessionAlwaysAllow(sessionId.trim());
});

ipcMain.handle('permissions.clearSessionAlwaysAllow', (_event, sessionId: string) => {
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    return { success: false, error: 'Invalid sessionId' };
  }
  const id = sessionId.trim();
  clearSessionAlwaysAllow(id);
  sendToRenderer({
    type: 'permission.sessionAlwaysAllow',
    payload: { sessionId: id, tools: [] },
  });
  return { success: true };
});

ipcMain.handle(
  'permissions.setToolRule',
  (_event, payload: { tool: string; action: 'allow' | 'deny' | 'ask'; sessionId?: string }) => {
    const tool = typeof payload?.tool === 'string' ? payload.tool.trim() : '';
    const action = payload?.action;
    if (!tool || (action !== 'allow' && action !== 'deny' && action !== 'ask')) {
      return { success: false, error: 'Invalid tool or action' };
    }
    const permissionRules = upsertToolPermission(tool, action);
    const sessionId =
      typeof payload.sessionId === 'string' && payload.sessionId.trim()
        ? payload.sessionId.trim()
        : null;
    if (sessionId && action === 'allow') {
      rememberAlwaysAllow(sessionId, tool);
      sendToRenderer({
        type: 'permission.sessionAlwaysAllow',
        payload: { sessionId, tools: listSessionAlwaysAllow(sessionId) },
      });
    }
    sendToRenderer({
      type: 'permission.rulesUpdated',
      payload: { permissionRules },
    });
    return { success: true, permissionRules: getPermissionRules() };
  }
);

ipcMain.handle('get-version', () => {
  try {
    return app.getVersion();
  } catch (error) {
    logError('[IPC] Error getting version:', error);
    return 'unknown';
  }
});

ipcMain.handle('updater.getStatus', () => getUpdaterStatus());

ipcMain.handle('updater.check', async () => {
  try {
    return await checkForAppUpdates();
  } catch (error) {
    logError('[IPC] updater.check failed:', error);
    return getUpdaterStatus();
  }
});

ipcMain.handle('updater.downloadInstaller', () => openManualUpdateDownload());

ipcMain.handle('updater.quitAndInstall', async () => {
  logWarn('[AutoUpdater] IPC updater.quitAndInstall', {
    status: getUpdaterStatus(),
    internal: getUpdaterInternalDiagnostics(),
  });
  try {
    const result = await quitAndInstallUpdate();
    if (result.success) {
      isQuitting = true;
    } else {
      logWarn('[AutoUpdater] IPC updater.quitAndInstall rejected:', result.error);
      resetQuitStateAfterAbortedUpdateInstall();
    }
    logWarn('[AutoUpdater] IPC updater.quitAndInstall result:', result);
    return result;
  } catch (error) {
    logError('[IPC] updater.quitAndInstall failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to install update',
    };
  }
});

ipcMain.handle('whatsNew.getPending', async () => {
  try {
    return await getPendingWhatsNew(app.getVersion());
  } catch (error) {
    logError('[IPC] whatsNew.getPending failed:', error);
    return null;
  }
});

ipcMain.handle('whatsNew.markSeen', () => {
  try {
    markWhatsNewSeen(app.getVersion());
    return { success: true };
  } catch (error) {
    logError('[IPC] whatsNew.markSeen failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to mark version as seen',
    };
  }
});

ipcMain.handle('system.getTheme', () => {
  try {
    return { shouldUseDarkColors: nativeTheme.shouldUseDarkColors };
  } catch (error) {
    logError('[IPC] Error getting theme:', error);
    return { shouldUseDarkColors: true };
  }
});

ipcMain.handle('shell.openExternal', async (_event, url: string) => {
  if (!url) {
    return false;
  }

  try {
    const parsed = new URL(url);
    if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
      logWarn('[shell.openExternal] Blocked URL with disallowed protocol:', parsed.protocol);
      return false;
    }
  } catch {
    logWarn('[shell.openExternal] Blocked invalid URL:', url);
    return false;
  }

  return shell.openExternal(url);
});

async function revealFileInFolder(filePath: string, cwd?: string): Promise<boolean> {
  if (!filePath) {
    return false;
  }

  const trimInput = filePath.trim();
  if (!trimInput) {
    return false;
  }

  let normalizedPath = decodePathSafely(trimInput);

  if (normalizedPath.startsWith('file://')) {
    const localPath = localPathFromFileUrl(normalizedPath);
    if (!localPath) {
      logWarn('[shell.showItemInFolder] could not parse file URL:', normalizedPath);
      return false;
    }
    normalizedPath = localPath;
  }
  normalizedPath = expandHomePath(normalizedPath);

  const defaultWorkingDir = getWorkingDir() || '';
  const userDataDefaultWorkingDir = join(app.getPath('userData'), 'default_working_dir');
  const baseDir =
    cwd && isAbsolute(cwd)
      ? cwd
      : defaultWorkingDir || userDataDefaultWorkingDir || app.getPath('home');
  // Revealing in Finder/Explorer is read-only, so any existing file is fine.
  const existingResolved = resolveAppWorkspaceLocalPath(
    normalizedPath,
    cwd && isAbsolute(cwd) ? cwd : undefined,
    { allowOutsideRoots: true }
  );
  if (!('error' in existingResolved)) {
    normalizedPath = existingResolved.path;
  } else {
    normalizedPath = resolvePathAgainstWorkspace(normalizedPath, baseDir);
  }
  if (
    !isAbsolute(normalizedPath) &&
    !isWindowsDrivePath(normalizedPath) &&
    !isUncPath(normalizedPath)
  ) {
    normalizedPath = resolve(baseDir, normalizedPath);
  }

  if (!isUncPath(normalizedPath)) {
    normalizedPath = resolve(normalizedPath);
  }
  log('[shell.showItemInFolder] request:', { filePath, cwd, resolved: normalizedPath });

  const revealExisting = async (targetPath: string): Promise<boolean> => {
    if (!fs.existsSync(targetPath)) {
      return false;
    }
    const stat = fs.statSync(targetPath);
    if (stat.isDirectory()) {
      const openDirResult = await shell.openPath(targetPath);
      if (openDirResult) {
        logWarn('[shell.showItemInFolder] openPath returned warning:', openDirResult);
      }
      return true;
    }
    if (process.platform === 'darwin') {
      try {
        execFileSync('open', ['-R', targetPath]);
      } catch (error) {
        logWarn(
          '[shell.showItemInFolder] open -R failed, fallback to shell.showItemInFolder:',
          error
        );
        shell.showItemInFolder(targetPath);
      }
    } else {
      shell.showItemInFolder(targetPath);
    }
    return true;
  };

  try {
    if (await revealExisting(normalizedPath)) {
      return true;
    }

    // Preferred roots: session cwd (and its outputs/), then app workspace defaults.
    const searchRoots = buildRevealSearchRoots({
      cwd,
      defaultWorkingDir,
      userDataDefaultWorkingDir,
    });
    // Also try parent of resolved path when it looks like a nested location
    if (!isBareFilenameReference(trimInput)) {
      searchRoots.unshift(dirname(normalizedPath));
    }

    const fileName = basename(normalizedPath);
    const discoveredPath = findFileByNameInRoots(fileName, searchRoots);

    if (discoveredPath && (await revealExisting(discoveredPath))) {
      logWarn('[shell.showItemInFolder] resolved path not found, discovered by filename:', {
        requested: normalizedPath,
        discoveredPath,
      });
      return true;
    }

    const parentDir = dirname(normalizedPath);
    if (
      shouldOpenMissingFileParent({
        originalPath: trimInput,
        resolvedPath: normalizedPath,
        parentDir,
        workspaceRoots: [cwd, defaultWorkingDir, userDataDefaultWorkingDir, baseDir],
      })
    ) {
      logWarn('[shell.showItemInFolder] file not found, opening parent directory:', parentDir);
      const openParentResult = await shell.openPath(parentDir);
      if (openParentResult) {
        logWarn('[shell.showItemInFolder] openPath parent returned warning:', openParentResult);
      }
      return true;
    }

    logWarn('[shell.showItemInFolder] file not found (not opening empty parent):', normalizedPath, {
      bare: isBareFilenameReference(trimInput),
    });
    return false;
  } catch (error) {
    logError('[shell.showItemInFolder] failed:', error);
    return false;
  }
}

function attachAppRendererNavigationGuards(webContents: Electron.WebContents): void {
  const policy = buildRendererNavigationPolicy(process.env.VITE_DEV_SERVER_URL);
  attachRendererNavigationGuards(webContents, {
    policy,
    revealFileInFolder: (localPath) => revealFileInFolder(localPath),
  });
}

ipcMain.handle('shell.showItemInFolder', async (_event, filePath: string, cwd?: string) => {
  return revealFileInFolder(filePath, cwd);
});

ipcMain.handle(
  'artifacts.listRecentFiles',
  async (_event, cwd: string, sinceMs: number, limit: number = 50) => {
    if (!cwd || !isAbsolute(cwd)) {
      return [];
    }
    return listRecentWorkspaceFiles(cwd, sinceMs, limit);
  }
);

const MAX_HTML_PREVIEW_BYTES = 2 * 1024 * 1024; // 2MB cap for srcDoc previews

/** Extensions safe to hand to the OS default app even when outside the workspace. */
const OPENABLE_OUTSIDE_WORKSPACE_EXTS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.html',
  '.htm',
  '.pdf',
  '.csv',
  '.tsv',
  '.json',
  '.xml',
  '.yaml',
  '.yml',
  '.log',
  '.rtf',
  '.docx',
  '.doc',
  '.xlsx',
  '.xls',
  '.pptx',
  '.ppt',
  '.odt',
  '.ods',
  '.odp',
  '.pages',
  '.numbers',
  '.key',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.heic',
  '.bmp',
  '.tiff',
  '.mp3',
  '.wav',
  '.m4a',
  '.mp4',
  '.mov',
  '.webm',
]);

function resolveAppWorkspaceLocalPath(
  filePath: string,
  preferredBaseDir?: string,
  options: { allowMissing?: boolean; allowOutsideRoots?: boolean } = {}
): ReturnType<typeof resolveWorkspaceLocalPath> {
  return resolveWorkspaceLocalPath(filePath, {
    preferredBaseDir,
    defaultWorkingDir: getWorkingDir() || '',
    userDataDefaultWorkingDir: join(app.getPath('userData'), 'default_working_dir'),
    extraRoots: getAppManagedFileRoots(),
    allowMissing: options.allowMissing,
    allowOutsideRoots: options.allowOutsideRoots,
  });
}

ipcMain.handle(
  'artifacts.readTextFile',
  async (
    _event,
    filePath: string,
    cwd?: string
  ): Promise<{ success: boolean; content?: string; error?: string }> => {
    try {
      if (typeof filePath !== 'string' || !filePath.trim()) {
        return { success: false, error: 'Invalid path' };
      }

      // Read-only Markdown/HTML preview (sandboxed iframe), so an existing
      // absolute file outside the workspace (e.g. ~/Desktop) is acceptable.
      const resolved = resolveAppWorkspaceLocalPath(
        filePath.trim(),
        cwd && typeof cwd === 'string' && isAbsolute(cwd) ? cwd : undefined,
        { allowMissing: true, allowOutsideRoots: true }
      );
      if ('error' in resolved) {
        return { success: false, error: resolved.error };
      }

      const normalizedPath = resolved.path;
      const ext = extname(normalizedPath).toLowerCase();
      if (ext !== '.html' && ext !== '.htm' && ext !== '.md' && ext !== '.markdown') {
        return { success: false, error: 'Only HTML and Markdown files can be previewed' };
      }

      if (!fs.existsSync(normalizedPath)) {
        const hydrated = await sharedDocsService.ensureLocalSharedFile(normalizedPath);
        if (!hydrated && !fs.existsSync(normalizedPath)) {
          return {
            success: false,
            error: `ENOENT: no such file or directory, stat '${normalizedPath}'`,
          };
        }
      }

      const stat = fs.statSync(normalizedPath);
      if (!stat.isFile()) {
        return { success: false, error: 'Not a file' };
      }
      if (stat.size > MAX_HTML_PREVIEW_BYTES) {
        return { success: false, error: 'File too large to preview' };
      }

      const content = fs.readFileSync(normalizedPath, 'utf8');
      return { success: true, content };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logError('[artifacts.readTextFile] failed:', error);
      return { success: false, error: message };
    }
  }
);

ipcMain.handle('shell.openPath', async (_event, filePath: string, cwd?: string) => {
  try {
    if (typeof filePath !== 'string' || !filePath.trim()) {
      return { success: false, error: 'Invalid path' };
    }
    const resolved = resolveAppWorkspaceLocalPath(
      filePath.trim(),
      cwd && typeof cwd === 'string' && isAbsolute(cwd) ? cwd : undefined,
      { allowOutsideRoots: true }
    );
    if (
      !('error' in resolved) &&
      resolved.outsideWorkspace &&
      !OPENABLE_OUTSIDE_WORKSPACE_EXTS.has(extname(resolved.path).toLowerCase())
    ) {
      return { success: false, error: 'Path outside workspace' };
    }
    if ('error' in resolved) {
      // When no workspace root is available, still allow absolute open.
      if (resolved.error === 'No workspace directory') {
        let normalizedPath = resolvePathAgainstWorkspace(filePath.trim());
        if (!isUncPath(normalizedPath)) {
          normalizedPath = resolve(normalizedPath);
        }
        const openResult = await shell.openPath(normalizedPath);
        if (openResult) {
          return { success: false, error: openResult };
        }
        return { success: true };
      }
      return { success: false, error: resolved.error };
    }
    const openResult = await shell.openPath(resolved.path);
    if (openResult) {
      return { success: false, error: openResult };
    }
    return { success: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logError('[shell.openPath] failed:', error);
    return { success: false, error: message };
  }
});

const MAX_FILE_DATA_URL_BYTES = 8 * 1024 * 1024; // 8MB cap for renderer previews

ipcMain.handle(
  'image.saveToDisk',
  async (_event, payload: { base64?: string; mediaType?: string; defaultFileName?: string }) => {
    const base64 = payload?.base64?.trim();
    const mediaType = payload?.mediaType?.trim() || 'image/png';
    if (!base64) {
      return { success: false, error: 'Empty image data' };
    }
    const extByMime: Record<string, string> = {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/gif': 'gif',
      'image/webp': 'webp',
    };
    const ext = extByMime[mediaType] ?? 'png';
    const defaultPath = payload?.defaultFileName?.trim() || `york-image-${Date.now()}.${ext}`;
    const result = await dialog.showSaveDialog(mainWindow!, {
      title: 'Save Image',
      defaultPath,
      filters: [
        { name: 'PNG', extensions: ['png'] },
        { name: 'JPEG', extensions: ['jpg', 'jpeg'] },
        { name: 'WebP', extensions: ['webp'] },
        { name: 'GIF', extensions: ['gif'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePath) {
      return { success: false, cancelled: true };
    }
    try {
      fs.writeFileSync(result.filePath, Buffer.from(base64, 'base64'));
      return { success: true, path: result.filePath };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { success: false, error: message };
    }
  }
);

ipcMain.handle('dialog.selectFiles', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openFile', 'multiSelections'],
    title: 'Select Files',
  });

  if (result.canceled) {
    return [];
  }

  const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
  const mimeByExt: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    pdf: 'application/pdf',
  };

  return result.filePaths.map((filePath) => {
    const name = basename(filePath);
    const ext = extname(filePath).slice(1).toLowerCase();
    const mimeType = mimeByExt[ext] || 'application/octet-stream';
    let size = 0;
    let dataUrl: string | undefined;
    try {
      const stat = fs.statSync(filePath);
      size = stat.size;
      if (IMAGE_EXTS.has(ext) && stat.isFile() && stat.size <= MAX_FILE_DATA_URL_BYTES) {
        const buffer = fs.readFileSync(filePath);
        dataUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;
      }
    } catch (error) {
      logError('[Files] selectFiles preview failed:', error);
    }
    return { path: filePath, name, size, mimeType, dataUrl };
  });
});

ipcMain.handle(
  'files.readAsDataUrl',
  async (
    _event,
    filePath: string
  ): Promise<{ success: boolean; dataUrl?: string; size?: number; error?: string }> => {
    try {
      if (typeof filePath !== 'string' || !filePath.trim()) {
        return { success: false, error: 'Invalid path' };
      }
      const resolved = resolve(filePath);
      const stat = fs.statSync(resolved);
      if (!stat.isFile()) {
        return { success: false, error: 'Not a file' };
      }
      if (stat.size > MAX_FILE_DATA_URL_BYTES) {
        return { success: false, error: 'File too large', size: stat.size };
      }
      const buffer = fs.readFileSync(resolved);
      const ext = extname(resolved).slice(1).toLowerCase();
      const mimeByExt: Record<string, string> = {
        png: 'image/png',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        gif: 'image/gif',
        webp: 'image/webp',
      };
      const mime = mimeByExt[ext] || 'application/octet-stream';
      return {
        success: true,
        dataUrl: `data:${mime};base64,${buffer.toString('base64')}`,
        size: stat.size,
      };
    } catch (error) {
      logError('[Files] readAsDataUrl failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to read file',
      };
    }
  }
);

// Config IPC handlers
ipcMain.handle('config.get', () => {
  try {
    return configStore.getAll();
  } catch (error) {
    logError('[Config] Error getting config:', error);
    return {};
  }
});

ipcMain.handle('config.getPresets', () => {
  try {
    return getPiAiModelPresets();
  } catch (error) {
    logError('[Config] Error getting presets:', error);
    return [];
  }
});

const syncConfigAfterMutation = async (previousConfig: AppConfig) => {
  // Mark as configured if any config set has usable credentials
  configStore.set('isConfigured', configStore.hasAnyUsableCredentials());

  // Apply to environment
  configStore.applyToEnv();

  const updatedConfig = configStore.getAll();
  setMcpWriteAccessEnabled(updatedConfig.mcpWriteAccessEnabled !== false);
  const shouldReloadRunner =
    buildAgentRuntimeSignature(previousConfig) !== buildAgentRuntimeSignature(updatedConfig);
  const shouldReloadSandbox = previousConfig.sandboxEnabled !== updatedConfig.sandboxEnabled;

  if (sessionManager) {
    if (shouldReloadRunner) {
      sessionManager.reloadConfig();
    }
    if (shouldReloadSandbox) {
      await sessionManager
        .reloadSandbox()
        .catch((err) => logError('[Config] Sandbox reload failed:', err));
    }
    if (shouldReloadRunner || shouldReloadSandbox) {
      log(
        '[Config] Session manager config synced:',
        JSON.stringify({ runnerReloaded: shouldReloadRunner, sandboxReloaded: shouldReloadSandbox })
      );
    }
  }

  // Notify renderer of config update
  const isConfigured = configStore.isConfigured();
  sendToRenderer({
    type: 'config.status',
    payload: {
      isConfigured,
      config: updatedConfig,
    },
  });
  log('[Config] Notified renderer of config update, isConfigured:', isConfigured);

  // Sync plaintext config file with updated safe fields
  exportOnConfigChange();

  return updatedConfig;
};

setSensitiveConfigUserDataProvider(() => {
  try {
    return app.getPath('userData');
  } catch {
    return null;
  }
});

setPublicConfigImportHandler(async (previousConfig) => {
  await syncConfigAfterMutation(previousConfig);
});

ipcMain.handle('config.save', async (_event, newConfig: Partial<AppConfig>) => {
  log('[Config] Saving config:', {
    ...newConfig,
    apiKey: newConfig.apiKey ? '***' : '',
    memoryRuntime: newConfig.memoryRuntime
      ? {
          ...newConfig.memoryRuntime,
          llm: newConfig.memoryRuntime.llm
            ? {
                ...newConfig.memoryRuntime.llm,
                apiKey: newConfig.memoryRuntime.llm.apiKey ? '***' : '',
              }
            : undefined,
          embedding: newConfig.memoryRuntime.embedding
            ? {
                ...newConfig.memoryRuntime.embedding,
                apiKey: newConfig.memoryRuntime.embedding.apiKey ? '***' : '',
              }
            : undefined,
        }
      : undefined,
  });

  const previousConfig = configStore.getAll();
  // Update config
  configStore.update(newConfig);
  const updatedConfig = await syncConfigAfterMutation(previousConfig);

  if (
    meetingService &&
    (newConfig.meetingsEnabled !== undefined || newConfig.meetingsRuntime !== undefined)
  ) {
    meetingService.syncDetectionPolling();
  }

  if (newConfig.voiceButtons !== undefined) {
    voiceButtonsController.syncFromConfig();
  }

  return { success: true, config: updatedConfig };
});

ipcMain.handle('config.createSet', async (_event, payload: CreateConfigSetPayload) => {
  log('[Config] Creating config set:', payload);
  const previousConfig = configStore.getAll();
  configStore.createSet(payload);
  const updatedConfig = await syncConfigAfterMutation(previousConfig);
  return { success: true, config: updatedConfig };
});

ipcMain.handle('config.renameSet', async (_event, payload: { id: string; name: string }) => {
  log('[Config] Renaming config set:', payload);
  const previousConfig = configStore.getAll();
  configStore.renameSet(payload);
  const updatedConfig = await syncConfigAfterMutation(previousConfig);
  return { success: true, config: updatedConfig };
});

ipcMain.handle('config.deleteSet', async (_event, payload: { id: string }) => {
  log('[Config] Deleting config set:', payload);
  const previousConfig = configStore.getAll();
  configStore.deleteSet(payload);
  const updatedConfig = await syncConfigAfterMutation(previousConfig);
  return { success: true, config: updatedConfig };
});

ipcMain.handle('config.switchSet', async (_event, payload: { id: string }) => {
  log('[Config] Switching config set:', payload);
  const previousConfig = configStore.getAll();
  configStore.switchSet(payload);
  const updatedConfig = await syncConfigAfterMutation(previousConfig);
  return { success: true, config: updatedConfig };
});

ipcMain.handle('config.isConfigured', () => {
  try {
    return configStore.isConfigured();
  } catch (error) {
    logError('[Config] Error checking configured status:', error);
    return false;
  }
});

ipcMain.handle('config.test', async (_event, payload: ApiTestInput): Promise<ApiTestResult> => {
  try {
    return await runConfigApiTest(payload, configStore.getAll());
  } catch (error) {
    logError('[Config] API test failed:', error);
    return {
      ok: false,
      errorType: 'unknown',
      details: error instanceof Error ? error.message : String(error),
    };
  }
});

ipcMain.handle(
  'config.listModels',
  async (
    _event,
    payload: { provider: AppConfig['provider']; apiKey: string; baseUrl?: string }
  ): Promise<ProviderModelInfo[]> => {
    if (payload.provider !== 'ollama') {
      return [];
    }
    return listOllamaModels(payload);
  }
);

ipcMain.handle(
  'config.listBackendModels',
  async (_event, options?: { usable?: boolean; forceRefresh?: boolean }) => {
    return fetchBackendModels(options);
  }
);

ipcMain.handle('config.listYorkLlmModels', async () => {
  try {
    return await listYorkLlmModels();
  } catch (error) {
    logWarn('[Config] York LLM model listing failed:', error);
    return [];
  }
});

ipcMain.handle('config.listAppleLlmModels', async () => {
  try {
    return await listAppleLlmModels();
  } catch (error) {
    logWarn('[Config] Apple LLM model listing failed:', error);
    return [];
  }
});

ipcMain.handle('config.getAppleLlmStatus', async (): Promise<AppleLlmStatus> => {
  try {
    return await getAppleLlmStatus();
  } catch (error) {
    logWarn('[Config] Apple LLM status check failed:', error);
    return {
      available: false,
      serverRunning: false,
      reason: 'unknown',
      message: error instanceof Error ? error.message : String(error),
    };
  }
});

ipcMain.handle('config.ensureAppleLlmServer', async (): Promise<AppleLlmStatus> => {
  return ensureAppleLlmServer();
});

ipcMain.handle('yorkLlm.getQueueSnapshot', () => getYorkLlmGateSnapshot());

ipcMain.handle('config.diagnose', async (_event, payload: DiagnosticInput) => {
  try {
    const { runDiagnostics } = await import('./config/api-diagnostics');
    return await runDiagnostics(payload);
  } catch (error) {
    logError('[Config] Error running diagnostics:', error);
    throw error;
  }
});

ipcMain.handle('config.discover-local', async (_event, payload?: { baseUrl?: string }) => {
  try {
    const { discoverLocalOllama } = await import('./config/api-diagnostics');
    return await discoverLocalOllama(payload);
  } catch (error) {
    logError('[Config] Error discovering local services:', error);
    return [];
  }
});

// Config file export/import IPC handlers
ipcMain.handle('config.exportFile', () => {
  try {
    exportOnConfigChange();
    return { success: true, path: configStore.getPublicConfigPath() };
  } catch (error) {
    logError('[Config] Error exporting config file:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('config.importFile', async () => {
  try {
    const previousConfig = configStore.getAll();
    const imported = configStore.importSafeConfig();
    if (imported.applied) {
      await syncConfigAfterMutation(previousConfig);
    } else if (imported.droppedNonImportable) {
      exportOnConfigChange();
    }
    return { success: true, imported: imported.applied };
  } catch (error) {
    logError('[Config] Error importing config file:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('config.getPublicPath', () => {
  try {
    return configStore.getPublicConfigPath();
  } catch (error) {
    logError('[Config] Error getting public config path:', error);
    return null;
  }
});

// MCP Server IPC handlers
ipcMain.handle('mcp.getServers', () => {
  return mcpConfigStore.getServers();
});

ipcMain.handle('mcp.getServersForSettings', () => {
  try {
    return mcpConfigStore.getServersForSettings();
  } catch (error) {
    logError('[MCP] Error getting servers:', error);
    throw error;
  }
});

ipcMain.handle('mcp.getServer', (_event, serverId: string) => {
  try {
    return mcpConfigStore.getServer(serverId);
  } catch (error) {
    logError('[MCP] Error getting server:', error);
    return null;
  }
});

/** An explicit on/off choice replaces the "paused by connector disconnect" marker. */
function withoutDisconnectPause(config: MCPServerConfig): MCPServerConfig {
  const next = { ...config };
  delete next.pausedByConnectorDisconnect;
  return next;
}

ipcMain.handle('mcp.saveServer', async (_event, incoming: MCPServerConfig) => {
  const config = withoutDisconnectPause(incoming);
  mcpConfigStore.saveServer(config);
  // Update only this specific server, not all servers
  if (sessionManager) {
    const mcpManager = sessionManager.getMCPManager();
    try {
      await mcpManager.updateServer(config);
      sessionManager.invalidateMcpServersCache();
      log(`[MCP] Server ${config.name} updated successfully`);
    } catch (err) {
      logError('[MCP] Failed to update server:', err);
      const errorMessage = err instanceof Error ? err.message : String(err);
      return { success: false, error: errorMessage };
    }
  }
  return { success: true };
});

ipcMain.handle('mcp.deleteServer', async (_event, serverId: string) => {
  const deleted = mcpConfigStore.deleteServer(serverId);
  if (!deleted) {
    return { success: false, error: 'The built-in Chrome connector cannot be deleted' };
  }
  // Remove and disconnect only this specific server
  if (sessionManager) {
    const mcpManager = sessionManager.getMCPManager();
    try {
      await mcpManager.removeServer(serverId);
      sessionManager.invalidateMcpServersCache();
      log(`[MCP] Server ${serverId} removed successfully`);
    } catch (err) {
      logError('[MCP] Failed to remove server:', err);
    }
  }
  return { success: true };
});

ipcMain.handle('mcp.getTools', () => {
  try {
    if (!sessionManager) {
      return [];
    }
    const mcpManager = sessionManager.getMCPManager();
    return mcpManager.getTools();
  } catch (error) {
    logError('[MCP] Error getting tools:', error);
    return [];
  }
});

ipcMain.handle('mcp.getServerStatus', () => {
  try {
    if (!sessionManager) {
      return [];
    }
    const mcpManager = sessionManager.getMCPManager();
    return mcpManager.getServerStatus();
  } catch (error) {
    logError('[MCP] Error getting server status:', error);
    return [];
  }
});

ipcMain.handle('mcp.getToolsReadyState', () => {
  try {
    if (!sessionManager) {
      return { ready: false, connectingCount: 0, bootstrapComplete: false };
    }
    const mcpManager = sessionManager.getMCPManager();
    return mcpManager.getToolsReadyState();
  } catch (error) {
    logError('[MCP] Error getting tools ready state:', error);
    return { ready: false, connectingCount: 0, bootstrapComplete: false };
  }
});

ipcMain.handle('mcp.connectServer', async (_event, serverId: string) => {
  try {
    const config = mcpConfigStore.getServer(serverId);
    if (!config) {
      return { success: false, error: `MCP server not found: ${serverId}` };
    }
    const updated = { ...withoutDisconnectPause(config), enabled: true };
    mcpConfigStore.saveServer(updated);
    if (sessionManager) {
      const mcpManager = sessionManager.getMCPManager();
      await mcpManager.updateServer(updated);
      sessionManager.invalidateMcpServersCache();
      log(`[MCP] Server ${updated.name} connected via IPC`);
    }
    return { success: true };
  } catch (error) {
    logError('[MCP] Error connecting server:', error);
    const errorMessage = error instanceof Error ? error.message : String(error);
    return { success: false, error: errorMessage };
  }
});

ipcMain.handle('mcp.disconnectServer', async (_event, serverId: string) => {
  try {
    const config = mcpConfigStore.getServer(serverId);
    if (!config) {
      return { success: false, error: `MCP server not found: ${serverId}` };
    }
    const updated = { ...withoutDisconnectPause(config), enabled: false };
    mcpConfigStore.saveServer(updated);
    if (sessionManager) {
      const mcpManager = sessionManager.getMCPManager();
      await mcpManager.updateServer(updated);
      sessionManager.invalidateMcpServersCache();
      log(`[MCP] Server ${updated.name} disconnected via IPC`);
    }
    return { success: true };
  } catch (error) {
    logError('[MCP] Error disconnecting server:', error);
    const errorMessage = error instanceof Error ? error.message : String(error);
    return { success: false, error: errorMessage };
  }
});

ipcMain.handle('mcp.reconnectServer', async (_event, serverId: string) => {
  try {
    if (!sessionManager) {
      return { success: false, error: 'Session manager not available' };
    }
    const mcpManager = sessionManager.getMCPManager();
    const ok = await mcpManager.reconnectServer(serverId, {
      interactiveOAuth: true,
      forceOAuth: true,
    });
    sessionManager.invalidateMcpServersCache();
    if (!ok) {
      return { success: false, error: `Failed to reconnect MCP server: ${serverId}` };
    }
    log(`[MCP] Server ${serverId} reconnected via IPC`);
    return { success: true };
  } catch (error) {
    logError('[MCP] Error reconnecting server:', error);
    const errorMessage = error instanceof Error ? error.message : String(error);
    return { success: false, error: errorMessage };
  }
});

ipcMain.handle('mcp.getPresets', () => {
  try {
    return mcpConfigStore.getPresets();
  } catch (error) {
    logError('[MCP] Error getting presets:', error);
    return {};
  }
});

ipcMain.handle('connectors.getStatus', () => {
  return connectorManager.getStatuses();
});

function mcpServerIdsForConnector(connectorId: ConnectorId): string[] {
  if (connectorId === 'slack') return ['mcp-slack-default'];
  if (connectorId === 'google') {
    return ['mcp-gmail-default', 'mcp-google-drive-default', 'mcp-google-calendar-default'];
  }
  return [];
}

async function setConnectorMcpEnabled(connectorId: ConnectorId, enabled: boolean): Promise<void> {
  if (!sessionManager) return;
  for (const serverId of mcpServerIdsForConnector(connectorId)) {
    const config = mcpConfigStore.getServer(serverId);
    if (!config) continue;
    const nextConfig = { ...withoutDisconnectPause(config), enabled };
    mcpConfigStore.saveServer(nextConfig);
    await sessionManager.getMCPManager().updateServer(nextConfig);
  }
  sessionManager.invalidateMcpServersCache();
}

/** Disconnect pauses the connector's enabled MCP servers so a reconnect can restore them. */
async function pauseConnectorMcp(connectorId: ConnectorId): Promise<void> {
  if (!sessionManager) return;
  for (const serverId of mcpServerIdsForConnector(connectorId)) {
    const config = mcpConfigStore.getServer(serverId);
    if (!config || (!config.enabled && !config.pausedByConnectorDisconnect)) continue;
    const nextConfig = { ...config, enabled: false, pausedByConnectorDisconnect: true };
    mcpConfigStore.saveServer(nextConfig);
    await sessionManager.getMCPManager().updateServer(nextConfig);
  }
  sessionManager.invalidateMcpServersCache();
}

async function resumeConnectorMcp(connectorId: ConnectorId): Promise<void> {
  if (!sessionManager) return;
  let resumed = false;
  for (const serverId of mcpServerIdsForConnector(connectorId)) {
    const config = mcpConfigStore.getServer(serverId);
    if (!config?.pausedByConnectorDisconnect) continue;
    const nextConfig = { ...withoutDisconnectPause(config), enabled: true };
    mcpConfigStore.saveServer(nextConfig);
    await sessionManager.getMCPManager().updateServer(nextConfig);
    resumed = true;
  }
  if (resumed) {
    sessionManager.invalidateMcpServersCache();
    log(`[Connectors] Re-enabled ${connectorId} MCP after reconnect`);
  }
}

/**
 * Chats driven from Slack should still be able to use the Slack MCP. A Slack
 * disconnect/reconnect leaves it off, so turning on remote control restores it.
 */
async function ensureSlackMcpEnabledForRelay(): Promise<void> {
  if (!connectorManager.isConnected('slack')) return;
  const config = mcpConfigStore.getServer(DEFAULT_SLACK_MCP_SERVER_ID);
  if (!config || config.enabled) return;
  try {
    await setConnectorMcpEnabled('slack', true);
    log('[Remote] Enabled Slack MCP for Slack remote control');
  } catch (error) {
    logError('[Remote] Failed to enable Slack MCP:', error);
  }
}

ipcMain.handle('connectors.connect', async (_event, connectorId: ConnectorId) => {
  try {
    // Fresh installs keep all MCP off until the user explicitly enables a
    // connector in Settings / Context; a reconnect restores what disconnect paused.
    const status = await connectorManager.connect(connectorId);
    await resumeConnectorMcp(connectorId).catch((err) =>
      logError('[Connectors] Failed to re-enable MCP after reconnect:', err)
    );
    if (connectorId === 'zoom' && meetingService) {
      meetingService.syncDetectionPolling();
    }
    return { success: true, status };
  } catch (error) {
    logError('[Connectors] Error connecting connector:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
});

ipcMain.handle('connectors.disconnect', async (_event, connectorId: ConnectorId) => {
  try {
    if (connectorId === 'slack') {
      await remoteManager
        .disableSlackRelay('Slack was disconnected.')
        .catch((err) => logError('[Remote] Failed to disable Slack relay:', err));
    }
    connectorManager.disconnect(connectorId);
    await pauseConnectorMcp(connectorId);
    if (connectorId === 'zoom' && meetingService) {
      meetingService.syncDetectionPolling();
    }
    return { success: true };
  } catch (error) {
    logError('[Connectors] Error disconnecting connector:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
});

// Skills API handlers
ipcMain.handle('skills.getAll', async () => {
  try {
    if (!skillsManager) {
      throw new Error('Skills manager is still starting');
    }
    return await skillsManager.listSkills();
  } catch (error) {
    logError('[Skills] Error getting skills:', error);
    throw error;
  }
});

ipcMain.handle(
  'skills.rankForQuery',
  async (
    _event,
    payload: {
      query?: string;
      skills?: Array<{ name: string; description?: string }>;
    }
  ) => {
    try {
      const query = typeof payload?.query === 'string' ? payload.query.trim() : '';
      const skills = Array.isArray(payload?.skills) ? payload.skills : [];
      if (!query || skills.length === 0) {
        return { names: skills.map((s) => s.name), source: 'lexical' as const };
      }
      const { jevRankSkills, lexicalRankSkills } = await import('./jev/skill-select-jev');
      const jevNames = await jevRankSkills({ query, skills });
      if (jevNames) {
        return { names: jevNames, source: 'jev' as const };
      }
      return {
        names: lexicalRankSkills(query, skills).map((s) => s.name),
        source: 'lexical' as const,
      };
    } catch (error) {
      logError('[Skills] Error ranking skills:', error);
      const skills = Array.isArray(payload?.skills) ? payload.skills : [];
      return { names: skills.map((s) => s.name), source: 'lexical' as const };
    }
  }
);

ipcMain.handle('skills.install', async (_event, skillPath: string) => {
  try {
    if (!skillsManager) {
      throw new Error('SkillsManager not initialized');
    }
    const skill = await skillsManager.installSkill(skillPath);
    sessionManager?.invalidateSkillsSetup();
    return { success: true, skill };
  } catch (error) {
    logError('[Skills] Error installing skill:', error);
    throw error;
  }
});

ipcMain.handle('skills.delete', async (_event, skillId: string) => {
  try {
    if (!skillsManager) {
      throw new Error('SkillsManager not initialized');
    }
    await skillsManager.uninstallSkill(skillId);
    sessionManager?.invalidateSkillsSetup();
    return { success: true };
  } catch (error) {
    logError('[Skills] Error deleting skill:', error);
    throw error;
  }
});

ipcMain.handle('skills.setEnabled', async (_event, skillId: string, enabled: boolean) => {
  try {
    if (!skillsManager) {
      throw new Error('SkillsManager not initialized');
    }
    skillsManager.setSkillEnabled(skillId, enabled);
    sessionManager?.invalidateSkillsSetup();
    return { success: true };
  } catch (error) {
    logError('[Skills] Error toggling skill:', error);
    throw error;
  }
});

ipcMain.handle('skills.validate', async (_event, skillPath: string) => {
  try {
    if (!skillsManager) {
      return { valid: false, errors: ['SkillsManager not initialized'] };
    }
    const result = await skillsManager.validateSkillFolder(skillPath);
    return result;
  } catch (error) {
    logError('[Skills] Error validating skill:', error);
    return { valid: false, errors: ['Validation failed'] };
  }
});

ipcMain.handle('skills.getStoragePath', async () => {
  try {
    if (!skillsManager) {
      return null;
    }
    return skillsManager.getGlobalSkillsPath();
  } catch (error) {
    logError('[Skills] Error getting storage path:', error);
    return null;
  }
});

ipcMain.handle('skills.setStoragePath', async (_event, targetPath: string, migrate = true) => {
  if (!skillsManager) {
    throw new Error('SkillsManager not initialized');
  }
  const result = await skillsManager.setGlobalSkillsPath(targetPath, migrate !== false);
  sendToRenderer({
    type: 'config.status',
    payload: {
      isConfigured: configStore.isConfigured(),
      config: configStore.getAll(),
    },
  });
  return { success: true, ...result };
});

ipcMain.handle('skills.openStoragePath', async () => {
  if (!skillsManager) {
    throw new Error('SkillsManager not initialized');
  }
  const storagePath = skillsManager.getGlobalSkillsPath();
  const openResult = await shell.openPath(storagePath);
  if (openResult) {
    return { success: false, path: storagePath, error: openResult };
  }
  return { success: true, path: storagePath };
});

ipcMain.handle('plugins.listCatalog', async (_event, options?: { installableOnly?: boolean }) => {
  try {
    if (!pluginRuntimeService) {
      throw new Error('PluginRuntimeService not initialized');
    }
    return await pluginRuntimeService.listCatalog(options);
  } catch (error) {
    logError('[Plugins] Error listing catalog:', error);
    throw error;
  }
});

ipcMain.handle('plugins.listInstalled', async () => {
  try {
    if (!pluginRuntimeService) {
      throw new Error('PluginRuntimeService not initialized');
    }
    return pluginRuntimeService.listInstalled();
  } catch (error) {
    logError('[Plugins] Error listing installed plugins:', error);
    throw error;
  }
});

ipcMain.handle('plugins.install', async (_event, pluginName: string) => {
  try {
    if (!pluginRuntimeService) {
      throw new Error('PluginRuntimeService not initialized');
    }
    const result = await pluginRuntimeService.install(pluginName);
    sessionManager?.invalidateSkillsSetup();
    return result;
  } catch (error) {
    logError('[Plugins] Error installing plugin:', error);
    throw error;
  }
});

ipcMain.handle('plugins.setEnabled', async (_event, pluginId: string, enabled: boolean) => {
  try {
    if (!pluginRuntimeService) {
      throw new Error('PluginRuntimeService not initialized');
    }
    const result = await pluginRuntimeService.setEnabled(pluginId, enabled);
    sessionManager?.invalidateSkillsSetup();
    return result;
  } catch (error) {
    logError('[Plugins] Error toggling plugin:', error);
    throw error;
  }
});

ipcMain.handle(
  'plugins.setComponentEnabled',
  async (
    _event,
    pluginId: string,
    component: 'skills' | 'commands' | 'agents' | 'hooks' | 'mcp',
    enabled: boolean
  ) => {
    try {
      if (!pluginRuntimeService) {
        throw new Error('PluginRuntimeService not initialized');
      }
      const result = await pluginRuntimeService.setComponentEnabled(pluginId, component, enabled);
      if (component === 'skills') {
        sessionManager?.invalidateSkillsSetup();
      }
      return result;
    } catch (error) {
      logError('[Plugins] Error toggling plugin component:', error);
      throw error;
    }
  }
);

ipcMain.handle('plugins.uninstall', async (_event, pluginId: string) => {
  try {
    if (!pluginRuntimeService) {
      throw new Error('PluginRuntimeService not initialized');
    }
    const result = await pluginRuntimeService.uninstall(pluginId);
    sessionManager?.invalidateSkillsSetup();
    return result;
  } catch (error) {
    logError('[Plugins] Error uninstalling plugin:', error);
    throw error;
  }
});

ipcMain.handle('hubSkills.list', async () => {
  try {
    if (!skillsManager) {
      throw new Error('SkillsManager not initialized');
    }
    const hubSkills = new HubSkillsLibraryService(skillsManager);
    return await hubSkills.listPublicSkills();
  } catch (error) {
    logError('[HubSkills] Error listing skills:', error);
    throw error;
  }
});

ipcMain.handle('hubSkills.install', async (_event, skillId: string) => {
  try {
    if (!skillsManager) {
      throw new Error('SkillsManager not initialized');
    }
    const hubSkills = new HubSkillsLibraryService(skillsManager);
    const skill = await hubSkills.installSkill(skillId);
    sessionManager?.invalidateSkillsSetup();
    return { success: true, skill };
  } catch (error) {
    logError('[HubSkills] Error installing skill:', error);
    throw error;
  }
});

// Window control IPC handlers
ipcMain.on('window.minimize', () => {
  try {
    mainWindow?.minimize();
  } catch (error) {
    logError('[Window] Error minimizing:', error);
  }
});

ipcMain.on('window.maximize', () => {
  try {
    if (mainWindow?.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow?.maximize();
    }
  } catch (error) {
    logError('[Window] Error maximizing:', error);
  }
});

ipcMain.on('window.close', () => {
  try {
    mainWindow?.close();
  } catch (error) {
    logError('[Window] Error closing:', error);
  }
});

// Sandbox IPC handlers
ipcMain.handle('sandbox.getStatus', async () => {
  try {
    const adapter = getSandboxAdapter();
    const platform = process.platform;

    if (platform === 'win32') {
      const wslStatus = await WSLBridge.checkWSLStatus();
      return {
        platform: 'win32',
        mode: adapter.initialized ? adapter.mode : 'none',
        initialized: adapter.initialized,
        wsl: wslStatus,
        lima: null,
      };
    } else if (platform === 'darwin') {
      const limaStatus = await LimaBridge.checkLimaStatus();
      return {
        platform: 'darwin',
        mode: adapter.initialized ? adapter.mode : 'native',
        initialized: adapter.initialized,
        wsl: null,
        lima: limaStatus,
      };
    } else {
      return {
        platform,
        mode: adapter.initialized ? adapter.mode : 'native',
        initialized: adapter.initialized,
        wsl: null,
        lima: null,
      };
    }
  } catch (error) {
    logError('[Sandbox] Error getting status:', error);
    return {
      platform: process.platform,
      mode: 'none',
      initialized: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
});

// WSL IPC handlers (Windows)
ipcMain.handle('sandbox.checkWSL', async () => {
  try {
    return await WSLBridge.checkWSLStatus();
  } catch (error) {
    logError('[Sandbox] Error checking WSL:', error);
    return { available: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('sandbox.installNodeInWSL', async (_event, distro: string) => {
  try {
    return await WSLBridge.installNodeInWSL(distro);
  } catch (error) {
    logError('[Sandbox] Error installing Node.js:', error);
    return false;
  }
});

ipcMain.handle('sandbox.installPythonInWSL', async (_event, distro: string) => {
  try {
    return await WSLBridge.installPythonInWSL(distro);
  } catch (error) {
    logError('[Sandbox] Error installing Python:', error);
    return false;
  }
});

// Lima IPC handlers (macOS)
ipcMain.handle('sandbox.checkLima', async () => {
  try {
    return await LimaBridge.checkLimaStatus();
  } catch (error) {
    logError('[Sandbox] Error checking Lima:', error);
    return { available: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('sandbox.createLimaInstance', async () => {
  try {
    return await LimaBridge.createLimaInstance();
  } catch (error) {
    logError('[Sandbox] Error creating Lima instance:', error);
    return false;
  }
});

ipcMain.handle('sandbox.startLimaInstance', async () => {
  try {
    return await LimaBridge.startLimaInstance();
  } catch (error) {
    logError('[Sandbox] Error starting Lima instance:', error);
    return false;
  }
});

ipcMain.handle('sandbox.stopLimaInstance', async () => {
  try {
    return await LimaBridge.stopLimaInstance();
  } catch (error) {
    logError('[Sandbox] Error stopping Lima instance:', error);
    return false;
  }
});

ipcMain.handle('sandbox.installNodeInLima', async () => {
  try {
    return await LimaBridge.installNodeInLima();
  } catch (error) {
    logError('[Sandbox] Error installing Node.js in Lima:', error);
    return false;
  }
});

ipcMain.handle('sandbox.installPythonInLima', async () => {
  try {
    return await LimaBridge.installPythonInLima();
  } catch (error) {
    logError('[Sandbox] Error installing Python in Lima:', error);
    return false;
  }
});

// Logs IPC handlers
ipcMain.handle('logs.getPath', () => {
  try {
    return getLogFilePath();
  } catch (error) {
    logError('[Logs] Error getting log path:', error);
    return null;
  }
});

ipcMain.handle('logs.getDirectory', () => {
  try {
    return getLogsDirectory();
  } catch (error) {
    logError('[Logs] Error getting logs directory:', error);
    return null;
  }
});

ipcMain.handle('logs.getAll', () => {
  try {
    return getAllLogFiles();
  } catch (error) {
    logError('[Logs] Error getting all log files:', error);
    return [];
  }
});

ipcMain.handle('logs.export', async () => {
  try {
    const logFiles = getAllLogFiles();
    const diagnosticsSummary = buildDiagnosticsSummary({
      app: {
        version: app.getVersion(),
        isPackaged: app.isPackaged,
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        electronVersion: process.versions.electron,
        chromeVersion: process.versions.chrome,
      },
      runtime: {
        currentWorkingDir,
        logsDirectory: getLogsDirectory(),
        logFileCount: logFiles.length,
        totalLogSizeBytes: logFiles.reduce((total, file) => total + file.size, 0),
        devLogsEnabled: isDevLogsEnabled(),
      },
      config: {
        provider: configStore.get('provider'),
        model: configStore.get('model'),
        baseUrl: sanitizeDiagnosticBaseUrl(configStore.get('baseUrl') || undefined),
        customProtocol: configStore.get('customProtocol') || null,
        sandboxEnabled: !!configStore.get('sandboxEnabled'),
        thinkingEnabled: !!configStore.get('enableThinking'),
        apiKeyConfigured: !!configStore.get('apiKey'),
        agentCliPathConfigured: !!configStore.get('agentCliPath'),
        defaultWorkdir: configStore.get('defaultWorkdir') || null,
        globalSkillsPathConfigured: !!configStore.get('globalSkillsPath'),
      },
      sandbox: {
        mode: getSandboxAdapter().mode,
        initialized: getSandboxAdapter().initialized,
      },
      sessions: sessionManager ? sessionManager.listSessions() : [],
      logFiles,
      deps: {
        getMessages: (sessionId: string) =>
          sessionManager ? sessionManager.getMessages(sessionId) : [],
        getTraceSteps: (sessionId: string) =>
          sessionManager ? sessionManager.getTraceSteps(sessionId) : [],
      },
    });

    // Show save dialog
    const result = await dialog.showSaveDialog(mainWindow!, {
      title: 'Export Logs',
      defaultPath: `york-ie-logs-${new Date().toISOString().split('T')[0]}.zip`,
      filters: [
        { name: 'ZIP Archive', extensions: ['zip'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });

    if (result.canceled || !result.filePath) {
      return { success: false, error: 'User cancelled' };
    }

    // Dynamic import archiver
    const archiver = await import('archiver');
    const output = fs.createWriteStream(result.filePath);
    const archive = archiver.default('zip', { zlib: { level: 9 } });

    return new Promise((resolve) => {
      let settled = false;
      const settle = (value: {
        success: boolean;
        path?: string;
        size?: number;
        error?: string;
      }) => {
        if (settled) {
          return;
        }
        settled = true;
        resolve(value);
      };

      output.on('close', () => {
        log('[Logs] Exported logs to:', result.filePath);
        settle({
          success: true,
          path: result.filePath,
          size: archive.pointer(),
        });
      });

      output.on('error', (err: Error) => {
        logError('[Logs] Error writing exported archive:', err);
        settle({ success: false, error: err.message });
      });

      archive.on('error', (err: Error) => {
        logError('[Logs] Error creating archive:', err);
        settle({ success: false, error: err.message });
      });

      archive.pipe(output);

      // Add all log files
      for (const logFile of logFiles) {
        archive.file(logFile.path, { name: logFile.name });
      }

      // Add system info
      const systemInfo = {
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        electronVersion: process.versions.electron,
        appVersion: app.getVersion(),
        exportDate: new Date().toISOString(),
        logFiles: logFiles.map((f) => ({
          name: f.name,
          size: f.size,
          modified: f.mtime,
        })),
      };
      archive.append(JSON.stringify(systemInfo, null, 2), { name: 'system-info.json' });
      archive.append(JSON.stringify(diagnosticsSummary, null, 2), {
        name: 'diagnostics-summary.json',
      });

      try {
        const updaterDiagnostics = buildUpdaterDiagnosticsSnapshot();
        archive.append(JSON.stringify(updaterDiagnostics, null, 2), {
          name: 'updater-diagnostics.json',
        });
        const shipItStdout = updaterDiagnostics.shipIt as {
          stdout?: string | null;
          stderr?: string | null;
        };
        if (shipItStdout?.stdout) {
          archive.append(shipItStdout.stdout, { name: 'shipit/ShipIt_stdout.log' });
        }
        if (shipItStdout?.stderr) {
          archive.append(shipItStdout.stderr, { name: 'shipit/ShipIt_stderr.log' });
        }
      } catch (updaterDiagError) {
        logWarn('[Logs] Could not attach updater diagnostics:', updaterDiagError);
      }

      archive.append(
        [
          'York IE VECOS diagnostic bundle',
          `Exported at: ${diagnosticsSummary.exportedAt}`,
          '',
          'Included files:',
          '- Application log files (*.log)',
          '- system-info.json',
          '- diagnostics-summary.json',
          '- updater-diagnostics.json (auto-update state + ShipIt log tails)',
          '- shipit/ShipIt_*.log when present (macOS Squirrel install)',
          '',
          'Search app logs for [AutoUpdater] (WARN level — written even when developer logs are off).',
          '',
          'diagnostics-summary.json contains a redacted runtime/config snapshot,',
          'plus metadata-only session summaries and recent error traces to speed up debugging.',
        ].join('\n'),
        { name: 'README.txt' }
      );

      archive.finalize();
    });
  } catch (error) {
    logError('[Logs] Error exporting logs:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

function sessionBackupDeps() {
  return {
    listSessions: () => sessionManager!.listSessions(),
    getMessages: (id: string) => sessionManager!.getMessages(id),
    getTraceSteps: (id: string) => sessionManager!.getTraceSteps(id),
    appVersion: app.getVersion(),
    readMemoryFiles: () => memoryService?.memoryFilePaths() ?? null,
    restoreSession: (
      payload: import('./session/session-transfer').ChatExportPayload,
      attachmentFiles: Map<string, Buffer>,
      options: import('./session/session-transfer').SessionImportOptions
    ) => sessionManager!.restoreSessionFromPayload(payload, attachmentFiles, options),
    mergeMemory: (dir: string) => {
      if (!memoryService) {
        throw new Error('Memory service not initialized');
      }
      return memoryService.mergeImportedMemory(dir);
    },
  };
}

function withBackupExtension(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.yorkbackup') || lower.endsWith('.zip')) {
    return filePath;
  }
  return `${filePath}.yorkbackup`;
}

ipcMain.handle('session.exportAll', async (_event, options?: { includeMemory?: boolean }) => {
  try {
    if (!sessionManager) {
      return { success: false, error: 'Session manager not initialized' };
    }
    const includeMemory = options?.includeMemory === true;
    if (includeMemory && !memoryService) {
      return { success: false, error: 'Memory service not initialized' };
    }

    const stamp = new Date().toISOString().slice(0, 10);
    const result = await dialog.showSaveDialog(mainWindow!, {
      title: 'Export All Chats',
      defaultPath: `york-chats-${stamp}.yorkbackup`,
      filters: [
        { name: 'York Backup', extensions: ['yorkbackup'] },
        { name: 'ZIP Archive', extensions: ['zip'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePath) {
      return { success: false, error: 'User cancelled', cancelled: true };
    }

    const { exportAllSessionsToPath } = await import('./session/session-backup');
    return await exportAllSessionsToPath(
      sessionBackupDeps(),
      withBackupExtension(result.filePath),
      {
        includeMemory,
      }
    );
  } catch (error) {
    logError('[Session] Error exporting all chats:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('session.importAll', async (_event, options?: { includeMemory?: boolean }) => {
  try {
    if (!sessionManager) {
      return { success: false, error: 'Session manager not initialized' };
    }
    const openResult = await dialog.showOpenDialog(mainWindow!, {
      title: 'Import Chats',
      properties: ['openFile'],
      filters: [
        { name: 'York Backup', extensions: ['yorkbackup', 'zip'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (openResult.canceled || !openResult.filePaths[0]) {
      return { success: false, error: 'User cancelled', cancelled: true };
    }

    const { importAllSessionsFromPath } = await import('./session/session-backup');
    const imported = await importAllSessionsFromPath(sessionBackupDeps(), openResult.filePaths[0], {
      cwd: getWorkingDir() || undefined,
      includeMemory: options?.includeMemory === true,
    });
    if (!imported.recognized) {
      return {
        success: false,
        error: imported.error || 'Unrecognized backup. Use a .yorkbackup file.',
      };
    }
    return {
      success: imported.success,
      error: imported.error,
      sessions: imported.sessions,
      importedCount: imported.importedCount,
      skippedCount: imported.skippedCount,
      memoryPresent: imported.memoryPresent,
      memoryMerged: imported.memoryMerged,
      memoryChanged: imported.memoryChanged,
      source: 'york-backup',
    };
  } catch (error) {
    logError('[Session] Error importing all chats:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('session.export', async (_event, sessionId: string) => {
  try {
    if (!sessionManager) {
      return { success: false, error: 'Session manager not initialized' };
    }
    if (!sessionId || typeof sessionId !== 'string') {
      return { success: false, error: 'Invalid session id' };
    }
    const session = sessionManager.getSession(sessionId);
    if (!session) {
      return { success: false, error: 'Session not found' };
    }
    if (session.incognito) {
      return { success: false, error: 'Incognito chats cannot be exported' };
    }

    const { exportSessionToPath, sanitizeChatExportFilename } =
      await import('./session/session-transfer');
    const defaultName = `${sanitizeChatExportFilename(session.title)}-chat.yorkchat`;
    const result = await dialog.showSaveDialog(mainWindow!, {
      title: 'Save .yorkchat',
      defaultPath: defaultName,
      filters: [
        { name: 'York Chat', extensions: ['yorkchat'] },
        { name: 'ZIP Archive', extensions: ['zip'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });

    if (result.canceled || !result.filePath) {
      return { success: false, error: 'User cancelled', cancelled: true };
    }

    let destPath = result.filePath;
    if (!destPath.toLowerCase().endsWith('.yorkchat') && !destPath.toLowerCase().endsWith('.zip')) {
      destPath = `${destPath}.yorkchat`;
    }

    return await exportSessionToPath(
      {
        getSession: (id) => sessionManager!.getSession(id),
        getMessages: (id) => sessionManager!.getMessages(id),
        getTraceSteps: (id) => sessionManager!.getTraceSteps(id),
        appVersion: app.getVersion(),
      },
      sessionId,
      destPath
    );
  } catch (error) {
    logError('[Session] Error exporting chat:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('collab.shareSession', async (_event, sessionId: string) => {
  try {
    if (!collabSyncService) {
      return { success: false, error: 'Collab not initialized' };
    }
    const result = await collabSyncService.shareSession(sessionId);
    return { success: true, ...result };
  } catch (error) {
    logError('[Collab] shareSession failed:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('collab.joinSession', async (_event, inviteToken: string) => {
  try {
    if (!collabSyncService) {
      return { success: false, error: 'Collab not initialized' };
    }
    if (!inviteToken || typeof inviteToken !== 'string') {
      return { success: false, error: 'Invite token required' };
    }
    const result = await collabSyncService.joinSession(inviteToken.trim());
    return { success: true, ...result };
  } catch (error) {
    logError('[Collab] joinSession failed:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('collab.leaveSession', async (_event, sessionId: string) => {
  try {
    if (!collabSyncService) {
      return { success: false, error: 'Collab not initialized' };
    }
    collabSyncService.leaveSession(sessionId, { clearDb: true });
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('collab.getState', async (_event, sessionId: string) => {
  try {
    if (!collabSyncService) return null;
    if (sessionId) {
      await collabSyncService.reconnectIfNeeded(sessionId).catch(() => undefined);
    }
    return collabSyncService.getState(sessionId);
  } catch (error) {
    logError('[Collab] getState failed:', error);
    return null;
  }
});

ipcMain.handle('collab.acquireTurn', async (_event, sessionId: string) => {
  try {
    if (!collabSyncService) {
      return { success: false, error: 'Collab not initialized' };
    }
    const state = collabSyncService.acquireTurn(sessionId);
    return { success: true, state };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('collab.releaseTurn', async (_event, sessionId: string) => {
  try {
    if (!collabSyncService) {
      return { success: false, error: 'Collab not initialized' };
    }
    const state = collabSyncService.releaseTurn(sessionId);
    return { success: true, state };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle(
  'sharedDocs.shareArtifact',
  async (
    _event,
    input: {
      sessionId: string;
      cwd: string;
      localPath: string;
      title?: string;
      permission?: 'view' | 'edit';
    }
  ) => {
    try {
      const result = await sharedDocsService.shareLocalArtifact(input);
      return { success: true, ...result };
    } catch (error) {
      logError('[SharedDocs] shareArtifact failed:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }
);

ipcMain.handle(
  'sharedDocs.list',
  async (_event, input: string | { sessionId?: string; cwd?: string }) => {
    try {
      const sessionId = typeof input === 'string' ? input : input?.sessionId;
      const cwd = typeof input === 'string' ? undefined : input?.cwd;
      if (typeof sessionId !== 'string' || !sessionId.trim()) {
        return { success: false, error: 'sessionId is required' };
      }
      if (typeof cwd === 'string' && cwd.trim()) {
        await sharedDocsService.hydrateSession(sessionId.trim(), cwd.trim());
      }
      const docs = sharedDocsService.listDocsForSession(sessionId.trim());
      return { success: true, docs };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }
);

ipcMain.handle(
  'sharedDocs.open',
  async (
    _event,
    input: {
      sessionId: string;
      cwd: string;
      docId: string;
      doc?: import('../shared/shared-docs/types').SharedDocWithAccess;
    }
  ) => {
    try {
      const result = await sharedDocsService.materializeSharedDoc(input);
      return { success: true, ...result };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }
);

ipcMain.handle(
  'sharedDocs.refresh',
  async (_event, input: { sessionId: string; cwd: string; docId: string }) => {
    try {
      const result = await sharedDocsService.syncLocalLinkIfRemoteNewer(input);
      return { success: true, ...result };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }
);

ipcMain.handle(
  'sharedDocs.restoreFromS3',
  async (_event, input: { sessionId: string; cwd: string; docId: string }) => {
    try {
      const result = await sharedDocsService.restoreFromRemote(input);
      return { success: true, ...result };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }
);

ipcMain.handle(
  'sharedDocs.push',
  async (_event, input: { sessionId: string; cwd: string; localPath: string }) => {
    try {
      const doc = await sharedDocsService.pushLocalEdits(input);
      return { success: true, doc };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, error: message };
    }
  }
);

ipcMain.handle('sharedDocs.join', async (_event, inviteToken: string) => {
  try {
    const doc = await sharedDocsService.joinByInvite(inviteToken);
    return { success: true, doc };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle(
  'sharedDocs.createInvite',
  async (_event, input: { docId: string; permission: 'view' | 'edit'; sessionId: string }) => {
    try {
      const invite = await sharedDocsService.createInvite(input);
      return { success: true, ...invite };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }
);

ipcMain.handle(
  'sharedDocs.createS3Link',
  async (
    _event,
    input: {
      sessionId: string;
      cwd: string;
      localPath: string;
      docId?: string;
      title?: string;
      expiresInSec?: number;
    }
  ) => {
    try {
      const result = await sharedDocsService.createS3Link(input);
      return { success: true, ...result };
    } catch (error) {
      logError('[SharedDocs] createS3Link failed:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }
);

ipcMain.handle(
  'sharedDocs.getLink',
  async (_event, input: { sessionId: string; localPath: string }) => {
    try {
      const link = sharedDocsService.getLinkForPath(input.sessionId, input.localPath);
      return { success: true, link };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }
);

ipcMain.handle(
  'sharedDocs.lock.watch',
  async (_event, input: { docId: string; canEdit: boolean; sessionId?: string }) => {
    try {
      if (!sharedDocLockService) {
        return { success: false, error: 'Lock service unavailable' };
      }
      let canEdit = Boolean(input.canEdit);
      if (canEdit && input.sessionId?.trim()) {
        const link = getSharedDocLink(input.docId.trim(), input.sessionId.trim());
        if (!link || !sharedDocAccessCanEdit(link.permission)) {
          canEdit = false;
        }
      }
      const state = await sharedDocLockService.watchDoc(input.docId, { canEdit });
      return { success: true, state };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }
);

ipcMain.handle(
  'sharedDocs.lock.unwatch',
  async (_event, input: { docId: string; canEdit: boolean }) => {
    try {
      sharedDocLockService?.unwatchDoc(input.docId, { canEdit: Boolean(input.canEdit) });
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }
);

ipcMain.handle('sharedDocs.lock.getState', async (_event, docId: string) => {
  try {
    const state = sharedDocLockService?.getState(docId) ?? null;
    return { success: true, state };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('sharedDocs.lock.acquire', async (_event, docId: string) => {
  try {
    if (!sharedDocLockService) {
      return { success: false, error: 'Lock service unavailable' };
    }
    const state = await sharedDocLockService.acquireDocAsync(docId);
    return { success: true, state };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return { success: false, error: message };
  }
});

ipcMain.handle('sharedDocs.lock.release', async (_event, docId: string) => {
  try {
    const state = sharedDocLockService?.releaseDoc(docId) ?? null;
    return { success: true, state };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('session.import', async (_event, destination?: SessionDivisionOptions) => {
  try {
    if (!sessionManager) {
      return { success: false, error: 'Session manager not initialized' };
    }

    const resolvedDestination = await resolveImportDestination(destination, initDatabase());
    if (!resolvedDestination.ok) {
      return { success: false, error: resolvedDestination.error };
    }
    const importDivision = resolvedDestination.division;

    const openResult = await dialog.showOpenDialog(mainWindow!, {
      title: 'Import Chat',
      properties: ['openFile'],
      filters: [
        {
          name: 'Chat exports',
          extensions: ['yorkchat', 'yorkbackup', 'zip', 'json', 'md', 'markdown', 'txt', 'pdf'],
        },
        { name: 'York Chat', extensions: ['yorkchat', 'zip'] },
        { name: 'York Backup', extensions: ['yorkbackup', 'zip'] },
        { name: 'ChatGPT / Claude JSON', extensions: ['json', 'zip'] },
        { name: 'Transcript', extensions: ['md', 'markdown', 'txt', 'pdf'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });

    if (openResult.canceled || !openResult.filePaths[0]) {
      return { success: false, error: 'User cancelled', cancelled: true };
    }

    const sourcePath = openResult.filePaths[0];
    const cwd = getWorkingDir() || undefined;
    const lower = sourcePath.toLowerCase();

    const { convertExternalChatFile } = await import('./session/external-chat-import');
    const external = await convertExternalChatFile(sourcePath);

    if (external && external.payloads.length > 0) {
      const sessions = [];
      for (const payload of external.payloads) {
        const session = sessionManager.importSessionFromPayload(payload, new Map(), {
          cwd,
          division: importDivision,
        });
        sessions.push(session);
      }
      log(`[Session] Imported ${sessions.length} chat(s) from ${external.source} export`);
      return {
        success: true,
        session: sessions[0],
        sessions,
        importedCount: sessions.length,
        source: external.source,
      };
    }

    if (lower.endsWith('.yorkbackup') || lower.endsWith('.zip') || lower.endsWith('.yorkchat')) {
      const { importAllSessionsFromPath } = await import('./session/session-backup');
      const backupResult = await importAllSessionsFromPath(sessionBackupDeps(), sourcePath, {
        cwd,
        includeMemory: true,
        division: importDivision,
      });
      if (backupResult.recognized || lower.endsWith('.yorkbackup')) {
        if (!backupResult.recognized) {
          return {
            success: false,
            error: backupResult.error || 'Invalid York backup',
          };
        }
        return {
          success: backupResult.success,
          error: backupResult.error,
          session: backupResult.sessions[0],
          sessions: backupResult.sessions,
          importedCount: backupResult.importedCount,
          skippedCount: backupResult.skippedCount,
          memoryMerged: backupResult.memoryMerged,
          memoryPresent: backupResult.memoryPresent,
          memoryChanged: backupResult.memoryChanged,
          source: 'york-backup',
        };
      }
    }

    const looksLikeYorkPackage = lower.endsWith('.yorkchat') || lower.endsWith('.zip');
    if (!looksLikeYorkPackage) {
      return {
        success: false,
        error:
          'Unrecognized chat export. Use a .yorkchat file, ChatGPT/Claude conversations.json (or zip), Markdown transcript, or PDF.',
      };
    }

    const { importSessionFromPath } = await import('./session/session-transfer');
    const importResult = await importSessionFromPath(
      {
        importSession: (payload, attachmentFiles, options) =>
          sessionManager!.importSessionFromPayload(payload, attachmentFiles, options),
      },
      sourcePath,
      { cwd, division: importDivision }
    );

    if (!importResult.success || !importResult.session) {
      return {
        success: false,
        error:
          importResult.error ||
          'Unrecognized chat export. Use a .yorkchat file, ChatGPT/Claude conversations.json, Markdown transcript, or PDF.',
      };
    }

    return {
      success: true,
      session: importResult.session,
      sessions: [importResult.session],
      importedCount: 1,
      source: 'yorkchat',
    };
  } catch (error) {
    logError('[Session] Error importing chat:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle(
  'session.move',
  async (_event, sessionId: string, destination: SessionDivisionOptions) => {
    try {
      if (!sessionManager) {
        return { success: false, error: 'Session manager not initialized' };
      }
      if (!sessionId || typeof sessionId !== 'string') {
        return { success: false, error: 'Invalid session id' };
      }
      const existing = sessionManager.getSession(sessionId);
      if (!existing) {
        return { success: false, error: 'Session not found' };
      }
      if (existing.incognito) {
        return { success: false, error: 'Incognito chats cannot be moved' };
      }
      const validated = await validateSessionDivisionAgainstAllocations(
        destination,
        initDatabase()
      );
      if (validated.demoted) {
        return {
          success: false,
          error: 'That workspace is not available. The chat was not moved.',
        };
      }
      const session = sessionManager.moveSessionDivision(sessionId, validated.fields);
      if (!session) {
        return { success: false, error: 'Could not move this chat' };
      }
      return { success: true, session };
    } catch (error) {
      logError('[Session] Error moving chat:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }
);

ipcMain.handle('logs.open', async () => {
  try {
    const logsDir = getLogsDirectory();
    await shell.openPath(logsDir);
    return { success: true };
  } catch (error) {
    logError('[Logs] Error opening logs directory:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('logs.clear', async () => {
  try {
    const logFiles = getAllLogFiles();

    // Close current log file
    closeLogFile();

    // Delete all log files
    for (const logFile of logFiles) {
      try {
        fs.unlinkSync(logFile.path);
        log('[Logs] Deleted log file:', logFile.name);
      } catch (err) {
        logError('[Logs] Failed to delete log file:', logFile.name, err);
      }
    }

    // Log will automatically reinitialize on next log call
    log('[Logs] Log files cleared and reinitialized');

    return { success: true, deletedCount: logFiles.length };
  } catch (error) {
    logError('[Logs] Error clearing logs:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('logs.setEnabled', async (_event, enabled: boolean) => {
  try {
    setDevLogsEnabled(enabled);
    configStore.set('enableDevLogs', enabled);
    log('[Logs] Developer logs', enabled ? 'enabled' : 'disabled');
    return { success: true, enabled };
  } catch (error) {
    logError('[Logs] Error setting dev logs enabled:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('logs.isEnabled', () => {
  try {
    return { success: true, enabled: isDevLogsEnabled() };
  } catch (error) {
    logError('[Logs] Error getting dev logs enabled:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

// ============================================================================
// Remote control IPC handlers
// ============================================================================

ipcMain.handle('remote.getConfig', () => {
  try {
    return remoteConfigStore.getAll();
  } catch (error) {
    logError('[Remote] Error getting config:', error);
    return null;
  }
});

ipcMain.handle('remote.getStatus', () => {
  try {
    return remoteManager.getStatus();
  } catch (error) {
    logError('[Remote] Error getting status:', error);
    return { running: false, channels: [], activeSessions: 0, pendingPairings: 0 };
  }
});

ipcMain.handle('remote.getSlackRelayStatus', () => {
  try {
    return remoteManager.getSlackRelayStatus();
  } catch (error) {
    logError('[Remote] Error getting Slack relay status:', error);
    return null;
  }
});

ipcMain.handle('remote.setSlackRelayEnabled', async (_event, enabled: unknown) => {
  try {
    if (typeof enabled !== 'boolean') throw new Error('enabled must be a boolean');
    const status = await remoteManager.setSlackRelayEnabled(enabled);
    if (enabled) await ensureSlackMcpEnabledForRelay();
    return { success: true, status };
  } catch (error) {
    logError('[Remote] Error toggling Slack relay:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
      status: remoteManager.getSlackRelayStatus(),
    };
  }
});

ipcMain.handle('remote.getSlackRelayConnectionLog', () => {
  try {
    return remoteManager.getSlackRelayConnectionLog();
  } catch (error) {
    logError('[Remote] Error reading Slack relay connection log:', error);
    return [];
  }
});

ipcMain.handle('remote.clearSlackRelayConnectionLog', () => {
  try {
    remoteManager.clearSlackRelayConnectionLog();
    return { success: true };
  } catch (error) {
    logError('[Remote] Error clearing Slack relay connection log:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
});

ipcMain.handle('remote.setEnabled', async (_event, enabled: boolean) => {
  try {
    remoteConfigStore.setEnabled(enabled);

    if (enabled) {
      await remoteManager.start();
    } else {
      await remoteManager.disableSlackRelay('Remote control was turned off.');
      await remoteManager.stop();
    }

    return { success: true };
  } catch (error) {
    logError('[Remote] Error setting enabled:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('remote.updateGatewayConfig', async (_event, config: Partial<GatewayConfig>) => {
  try {
    await remoteManager.updateGatewayConfig(config);
    return { success: true };
  } catch (error) {
    logError('[Remote] Error updating gateway config:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('remote.updateFeishuConfig', async (_event, config: FeishuChannelConfig) => {
  try {
    await remoteManager.updateFeishuConfig(config);
    return { success: true };
  } catch (error) {
    logError('[Remote] Error updating Feishu config:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('remote.getPairedUsers', () => {
  try {
    return remoteManager.getPairedUsers();
  } catch (error) {
    logError('[Remote] Error getting paired users:', error);
    return [];
  }
});

ipcMain.handle('remote.getPendingPairings', () => {
  try {
    return remoteManager.getPendingPairings();
  } catch (error) {
    logError('[Remote] Error getting pending pairings:', error);
    return [];
  }
});

ipcMain.handle('remote.approvePairing', (_event, channelType: ChannelType, userId: string) => {
  try {
    const success = remoteManager.approvePairing(channelType, userId);
    return { success };
  } catch (error) {
    logError('[Remote] Error approving pairing:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('remote.revokePairing', (_event, channelType: ChannelType, userId: string) => {
  try {
    const success = remoteManager.revokePairing(channelType, userId);
    return { success };
  } catch (error) {
    logError('[Remote] Error revoking pairing:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('remote.rejectPairing', (_event, channelType: ChannelType, userId: string) => {
  try {
    const success = remoteManager.rejectPairing(channelType, userId);
    return { success };
  } catch (error) {
    logError('[Remote] Error rejecting pairing:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('remote.getRemoteSessions', () => {
  try {
    return remoteManager.getRemoteSessions();
  } catch (error) {
    logError('[Remote] Error getting remote sessions:', error);
    return [];
  }
});

ipcMain.handle('remote.clearRemoteSession', async (_event, sessionId: string) => {
  try {
    const success = await remoteManager.clearRemoteSession(sessionId);
    return { success };
  } catch (error) {
    logError('[Remote] Error clearing remote session:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('remote.getTunnelStatus', () => {
  try {
    return remoteManager.getTunnelStatus();
  } catch (error) {
    logError('[Remote] Error getting tunnel status:', error);
    return { connected: false, url: null, provider: 'none' };
  }
});

ipcMain.handle('remote.getWebhookUrl', () => {
  try {
    return remoteManager.getFeishuWebhookUrl();
  } catch (error) {
    logError('[Remote] Error getting webhook URL:', error);
    return null;
  }
});

ipcMain.handle('remote.restart', async () => {
  try {
    await remoteManager.restart();
    return { success: true };
  } catch (error) {
    logError('[Remote] Error restarting:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('schedule.list', () => {
  try {
    if (!scheduledTaskManager) return [];
    return scheduledTaskManager.list();
  } catch (error) {
    logError('[Schedule] Error listing tasks:', error);
    return [];
  }
});

ipcMain.handle('schedule.create', async (_event, payload: ScheduledTaskCreateInput) => {
  if (!scheduledTaskManager) {
    throw new Error('Scheduled task manager not initialized');
  }
  const unsupportedReason = getWorkspacePathUnsupportedReason(payload.cwd);
  if (unsupportedReason) {
    throw new Error(unsupportedReason);
  }
  const normalizedPrompt = payload.prompt.trim();
  const title = await resolveScheduledTaskTitle(normalizedPrompt, payload.cwd, payload.title);
  const divisionValidated = await validateSessionDivisionAgainstAllocations(
    payload,
    initDatabase()
  );
  if (divisionValidated.demoted) {
    emitSessionDivisionDemotionNotice(sendToRenderer, divisionValidated.reason);
  }
  const binding = divisionValidated.fields;
  return scheduledTaskManager.create({
    ...payload,
    prompt: normalizedPrompt,
    title,
    division: binding.division,
    hubProjectId: binding.hubProjectId,
    hubProjectName: binding.hubProjectName,
    launchpadProjectId: binding.launchpadProjectId,
    launchpadProjectName: binding.launchpadProjectName,
    folderId: binding.folderId,
    folderName: binding.folderName,
    canonicalKey: binding.canonicalKey,
    clientName: binding.clientName,
    clientProjectIds: binding.clientProjectIds,
  });
});

ipcMain.handle('schedule.update', async (_event, id: string, updates: ScheduledTaskUpdateInput) => {
  if (!scheduledTaskManager) {
    throw new Error('Scheduled task manager not initialized');
  }
  const existing = scheduledTaskManager.get(id);
  if (!existing) return null;
  const nextCwd = updates.cwd ?? existing.cwd;
  const unsupportedReason = getWorkspacePathUnsupportedReason(nextCwd);
  if (unsupportedReason) {
    throw new Error(unsupportedReason);
  }
  const normalizedPrompt = updates.prompt === undefined ? existing.prompt : updates.prompt.trim();
  const normalizedUpdates: ScheduledTaskUpdateInput = {
    ...updates,
    prompt: normalizedPrompt,
  };

  if (updates.prompt !== undefined) {
    normalizedUpdates.title = await resolveScheduledTaskTitle(
      normalizedPrompt,
      updates.cwd ?? existing.cwd,
      updates.title ?? existing.title
    );
  } else if (updates.title !== undefined) {
    normalizedUpdates.title = buildScheduledTaskTitle(updates.title);
  }

  const mergedBinding = {
    division: updates.division ?? existing.division,
    hubProjectId: updates.hubProjectId ?? existing.hubProjectId,
    hubProjectName: updates.hubProjectName ?? existing.hubProjectName,
    launchpadProjectId: updates.launchpadProjectId ?? existing.launchpadProjectId,
    launchpadProjectName: updates.launchpadProjectName ?? existing.launchpadProjectName,
    folderId: updates.folderId ?? existing.folderId,
    folderName: updates.folderName ?? existing.folderName,
    canonicalKey: updates.canonicalKey ?? existing.canonicalKey,
    clientName: updates.clientName ?? existing.clientName,
    clientProjectIds: updates.clientProjectIds ?? existing.clientProjectIds,
  };
  const divisionValidated = await validateSessionDivisionAgainstAllocations(
    mergedBinding,
    initDatabase()
  );
  if (divisionValidated.demoted) {
    emitSessionDivisionDemotionNotice(sendToRenderer, divisionValidated.reason);
  }
  const binding = divisionValidated.fields;
  normalizedUpdates.division = binding.division;
  normalizedUpdates.hubProjectId = binding.hubProjectId;
  normalizedUpdates.hubProjectName = binding.hubProjectName;
  normalizedUpdates.launchpadProjectId = binding.launchpadProjectId;
  normalizedUpdates.launchpadProjectName = binding.launchpadProjectName;
  normalizedUpdates.folderId = binding.folderId;
  normalizedUpdates.folderName = binding.folderName;
  normalizedUpdates.canonicalKey = binding.canonicalKey;
  normalizedUpdates.clientName = binding.clientName;
  normalizedUpdates.clientProjectIds = binding.clientProjectIds;

  return scheduledTaskManager.update(id, normalizedUpdates);
});

ipcMain.handle('schedule.delete', (_event, id: string) => {
  if (!scheduledTaskManager) {
    throw new Error('Scheduled task manager not initialized');
  }
  return { success: scheduledTaskManager.delete(id) };
});

ipcMain.handle('schedule.toggle', (_event, id: string, enabled: boolean) => {
  if (!scheduledTaskManager) {
    throw new Error('Scheduled task manager not initialized');
  }
  return scheduledTaskManager.toggle(id, enabled);
});

ipcMain.handle('schedule.runNow', async (_event, id: string) => {
  if (!scheduledTaskManager) {
    throw new Error('Scheduled task manager not initialized');
  }
  return scheduledTaskManager.runNow(id);
});

ipcMain.handle('matter.getSnapshot', (): MatterSnapshot => {
  if (!matterService) {
    throw new Error('Matter service not initialized');
  }
  // Refresh MCP handle each call — manager may connect after boot
  matterService.setMcpManager(sessionManager?.getMCPManager() ?? null);
  matterService.setMeetingService(meetingService);
  const snapshot = matterService.getSnapshot();
  // Keep the macOS widget in sync whenever the UI loads Matter state.
  matterService.syncWidget();
  return snapshot;
});

ipcMain.handle('matter.scanNow', async (): Promise<MatterSnapshot> => {
  if (!matterService) {
    throw new Error('Matter service not initialized');
  }
  matterService.setMcpManager(sessionManager?.getMCPManager() ?? null);
  matterService.setMeetingService(meetingService);
  return matterService.runScan({ reason: 'manual', notify: false, force: true });
});

ipcMain.handle('matter.applyAction', (_event, input: MatterItemActionInput): MatterSnapshot => {
  if (!matterService) {
    throw new Error('Matter service not initialized');
  }
  return matterService.applyItemAction(input);
});

ipcMain.handle('matter.prepMeeting', async (_event, meetingId: string): Promise<MatterSnapshot> => {
  if (!matterService) {
    throw new Error('Matter service not initialized');
  }
  if (!meetingId || typeof meetingId !== 'string') {
    throw new Error('meetingId is required');
  }
  matterService.setMcpManager(sessionManager?.getMCPManager() ?? null);
  matterService.setMeetingService(meetingService);
  return matterService.prepMeeting(meetingId);
});

ipcMain.handle('matter.refreshMeetings', async (): Promise<MatterSnapshot> => {
  if (!matterService) {
    throw new Error('Matter service not initialized');
  }
  matterService.setMcpManager(sessionManager?.getMCPManager() ?? null);
  matterService.setMeetingService(meetingService);
  return matterService.fetchMeetings({ reason: 'manual', force: true });
});

ipcMain.handle('matter.clearNowOrbit', (): MatterSnapshot => {
  if (!matterService) {
    throw new Error('Matter service not initialized');
  }
  return matterService.clearNowOrbit();
});

ipcMain.handle(
  'matter.updateSettings',
  (_event, partial: Partial<MatterRuntimeConfig>): MatterRuntimeConfig => {
    if (!matterService) {
      throw new Error('Matter service not initialized');
    }
    return matterService.updateRuntime(partial);
  }
);

ipcMain.handle('matter.clearMute', (_event, key: string): MatterSnapshot => {
  if (!matterService) {
    throw new Error('Matter service not initialized');
  }
  return matterService.clearMute(key);
});

ipcMain.handle(
  'matter.buildChatPrompt',
  (_event, prompt: string, itemIds?: string[]): { prompt: string } => {
    if (!matterService) {
      throw new Error('Matter service not initialized');
    }
    return { prompt: matterService.buildChatPrompt(prompt, itemIds) };
  }
);

ipcMain.handle(
  'matter.previewOpportunityReport',
  (_event, opportunityId: string): OpportunityReportPreview => {
    if (!matterService) {
      throw new Error('Matter service not initialized');
    }
    return matterService.previewOpportunityReport(opportunityId);
  }
);

ipcMain.handle(
  'matter.reportOpportunity',
  async (_event, input: OpportunityReportInput): Promise<MatterSnapshot> => {
    if (!matterService) {
      throw new Error('Matter service not initialized');
    }
    matterService.setMcpManager(sessionManager?.getMCPManager() ?? null);
    return matterService.reportOpportunity(input);
  }
);

ipcMain.handle(
  'matter.opportunityAction',
  (_event, input: OpportunityActionInput): MatterSnapshot => {
    if (!matterService) {
      throw new Error('Matter service not initialized');
    }
    return matterService.applyOpportunityAction(input);
  }
);

ipcMain.handle(
  'matter.buildOpportunityChatPrompt',
  (_event, prompt: string, opportunityId: string): { prompt: string } => {
    if (!matterService) {
      throw new Error('Matter service not initialized');
    }
    return { prompt: matterService.buildOpportunityChatPrompt(prompt, opportunityId) };
  }
);

function requireLoopService(): LoopService {
  if (!loopService) {
    throw new Error('Loops service not initialized');
  }
  return loopService;
}

function requireBrainstormService(): BrainstormService {
  if (!brainstormService) {
    throw new Error('Brainstorm service not initialized');
  }
  return brainstormService;
}

ipcMain.handle('loops.list', (): LoopsSnapshot => requireLoopService().getSnapshot());

ipcMain.handle(
  'loops.create',
  (_event, input: LoopCreateInput): LoopsSnapshot => requireLoopService().create(input)
);

ipcMain.handle(
  'loops.update',
  (_event, id: string, updates: LoopUpdateInput): LoopsSnapshot =>
    requireLoopService().update(id, updates)
);

ipcMain.handle(
  'loops.close',
  (_event, id: string): LoopsSnapshot => requireLoopService().close(id)
);

ipcMain.handle('loops.drop', (_event, id: string): LoopsSnapshot => requireLoopService().drop(id));

ipcMain.handle(
  'loops.promoteFromMatter',
  (_event, matterItemId: string): LoopsSnapshot =>
    requireLoopService().promoteFromMatter(matterItemId)
);

ipcMain.handle(
  'loops.research',
  (_event, id: string): LoopsSnapshot => requireLoopService().research(id)
);

ipcMain.handle(
  'loops.updateSettings',
  (_event, partial: Partial<LoopsRuntimeConfig>): LoopsRuntimeConfig =>
    requireLoopService().updateRuntime(partial)
);

ipcMain.handle('loop.start', (_event, payload: ChatLoopStartInput) => {
  if (!chatLoopManager) {
    throw new Error('Chat loop manager not initialized');
  }
  if (!payload?.sessionId || !payload.prompt?.trim()) {
    throw new Error('sessionId and prompt are required');
  }
  return chatLoopManager.start({
    sessionId: payload.sessionId,
    kind: payload.kind === 'goal' ? 'goal' : 'interval',
    prompt: payload.prompt.trim(),
    intervalMs: payload.intervalMs,
    maxIterations: payload.maxIterations,
    runImmediately: payload.runImmediately,
  });
});

ipcMain.handle('loop.stop', (_event, sessionId: string) => {
  if (!chatLoopManager) {
    throw new Error('Chat loop manager not initialized');
  }
  return chatLoopManager.stop(sessionId, 'user_stop');
});

ipcMain.handle('loop.status', (_event, sessionId: string) => {
  if (!chatLoopManager) return null;
  return chatLoopManager.status(sessionId);
});

ipcMain.handle('loop.list', () => {
  if (!chatLoopManager) return [];
  return chatLoopManager.list();
});

ipcMain.handle('memory.getOverview', (_event, cwd?: string) => {
  if (!memoryService) {
    throw new Error('Memory service not initialized');
  }
  return memoryService.getOverview(cwd);
});

ipcMain.handle(
  'memory.search',
  (
    _event,
    payload: {
      query: string;
      cwd?: string;
      sourceWorkspace?: string | null;
      scope?: 'workspace' | 'global' | 'all';
      limit?: number;
    }
  ) => {
    if (!memoryService) {
      throw new Error('Memory service not initialized');
    }
    return memoryService.search(payload);
  }
);

ipcMain.handle('memory.read', (_event, id: string) => {
  if (!memoryService) {
    throw new Error('Memory service not initialized');
  }
  return memoryService.read(id);
});

ipcMain.handle('memory.rebuildWorkspace', async (_event, cwd: string) => {
  if (!memoryService) {
    throw new Error('Memory service not initialized');
  }
  return memoryService.rebuildWorkspace(cwd);
});

ipcMain.handle('memory.clearWorkspace', (_event, cwd: string) => {
  if (!memoryService) {
    throw new Error('Memory service not initialized');
  }
  return memoryService.clearWorkspace(cwd);
});

ipcMain.handle('memory.clearCoreMemory', (_event, workspaceKey?: string) => {
  if (!memoryService) {
    throw new Error('Memory service not initialized');
  }
  return memoryService.clearCoreMemory(workspaceKey);
});

ipcMain.handle('memory.getCoreEntries', (_event, workspaceKey?: string) => {
  if (!memoryService) {
    throw new Error('Memory service not initialized');
  }
  return memoryService.getCoreEntries(workspaceKey);
});

ipcMain.handle(
  'memory.writeCoreEntry',
  (_event, combinedKey: string, value: string, workspaceKey?: string) => {
    if (!memoryService) {
      throw new Error('Memory service not initialized');
    }
    return memoryService.writeCoreEntry(combinedKey, value, workspaceKey);
  }
);

ipcMain.handle('memory.forgetCoreEntry', (_event, combinedKey: string, workspaceKey?: string) => {
  if (!memoryService) {
    throw new Error('Memory service not initialized');
  }
  return memoryService.forgetCoreEntry(combinedKey, workspaceKey);
});

ipcMain.handle('memory.forgetSession', (_event, sessionId: string) => {
  if (!memoryService) {
    throw new Error('Memory service not initialized');
  }
  return memoryService.forgetSession(sessionId);
});

ipcMain.handle('memory.rebuildAll', async () => {
  if (!memoryService) {
    throw new Error('Memory service not initialized');
  }
  return memoryService.rebuildAll();
});

ipcMain.handle('memory.listFiles', () => {
  if (!memoryService) {
    throw new Error('Memory service not initialized');
  }
  return memoryService.listFiles();
});

ipcMain.handle('memory.readFile', (_event, filePath: string) => {
  if (!memoryService) {
    throw new Error('Memory service not initialized');
  }
  return memoryService.readFile(filePath);
});

ipcMain.handle('memory.inspectSession', (_event, sessionId: string, workspaceKey?: string) => {
  if (!memoryService) {
    throw new Error('Memory service not initialized');
  }
  return memoryService.inspectSession(sessionId, workspaceKey);
});

ipcMain.handle('memory.setEnabled', (_event, enabled: boolean) => {
  if (!memoryService) {
    throw new Error('Memory service not initialized');
  }
  const result = memoryService.setEnabled(enabled);
  sessionManager?.clearAllCachedAgentSessions();
  sendToRenderer({
    type: 'config.status',
    payload: {
      isConfigured: configStore.isConfigured(),
      config: configStore.getAll(),
    },
  });
  return result;
});

// ── Memory Wiki (M1) ─────────────────────────────────────────────────────────
ipcMain.handle('wiki.list', () => {
  if (!wikiService) throw new Error('Wiki service not initialized');
  return wikiService.list();
});
ipcMain.handle('wiki.listTree', () => {
  if (!wikiService) throw new Error('Wiki service not initialized');
  return wikiService.listTree();
});
ipcMain.handle('wiki.search', (_event, query: string, limit?: number) => {
  if (!wikiService) throw new Error('Wiki service not initialized');
  return wikiService.search(query, limit);
});
ipcMain.handle('wiki.get', (_event, id: string) => {
  if (!wikiService) throw new Error('Wiki service not initialized');
  return wikiService.get(id);
});
ipcMain.handle('wiki.getByPath', (_event, pagePath: string) => {
  if (!wikiService) throw new Error('Wiki service not initialized');
  return wikiService.getByPath(pagePath);
});
ipcMain.handle('wiki.update', (_event, payload: { id: string; body: string; title?: string }) => {
  if (!wikiService) throw new Error('Wiki service not initialized');
  return wikiService.updatePage(payload.id, payload.body, payload.title);
});
ipcMain.handle('wiki.count', () => {
  if (!wikiService) throw new Error('Wiki service not initialized');
  return { count: wikiService.count() };
});

// ── Summary Tree (OpenHuman-aligned hierarchy over wiki) ─────────────────────
ipcMain.handle('summaryTree.getGraph', (_event, options?: { includeSourceLeaves?: boolean }) => {
  if (!summaryTreeService) throw new Error('Summary tree service not initialized');
  return summaryTreeService.getGraph(options);
});
ipcMain.handle('summaryTree.stats', () => {
  if (!summaryTreeService) throw new Error('Summary tree service not initialized');
  return summaryTreeService.stats();
});
ipcMain.handle('summaryTree.build', () => {
  if (!summaryTreeService || !wikiService) {
    throw new Error('Summary tree / wiki not initialized');
  }
  return summaryTreeService.buildFromWiki(wikiService);
});
ipcMain.handle('summaryTree.reset', () => {
  if (!summaryTreeService) throw new Error('Summary tree service not initialized');
  return summaryTreeService.reset();
});
ipcMain.handle('summaryTree.getNode', (_event, id: string) => {
  if (!summaryTreeService) throw new Error('Summary tree service not initialized');
  return summaryTreeService.getNode(id);
});
ipcMain.handle('summaryTree.getVaultPath', () => {
  if (!summaryTreeService) throw new Error('Summary tree service not initialized');
  return { path: summaryTreeService.getVaultPath() };
});

// ── Checkpoints (M3) ─────────────────────────────────────────────────────────
ipcMain.handle('checkpoints.list', (_event, limit?: number) => {
  if (!checkpointService) throw new Error('Checkpoint service not initialized');
  return checkpointService.list(limit);
});
ipcMain.handle('checkpoints.get', (_event, id: string) => {
  if (!checkpointService) throw new Error('Checkpoint service not initialized');
  return checkpointService.get(id);
});
ipcMain.handle('checkpoints.resume', async (_event, id: string) => {
  if (!checkpointService) throw new Error('Checkpoint service not initialized');
  const run = checkpointService.get(id);
  if (!run) throw new Error('Run not found');
  if (run.kind === 'workflow' && workflowService) {
    return workflowService.resumeRun(id);
  }
  checkpointService.resume(id);
  if (run.kind === 'goal_tick' && run.sessionId && chatLoopManager) {
    const goal = String(run.payload.goal || run.title || '');
    if (goal && !chatLoopManager.status(run.sessionId)) {
      chatLoopManager.start({
        sessionId: run.sessionId,
        kind: 'goal',
        prompt: goal,
        intervalMs: 2 * 60_000,
        runImmediately: true,
      });
    }
  }
  return checkpointService.get(id);
});
ipcMain.handle('checkpoints.cancel', (_event, id: string) => {
  if (!checkpointService) throw new Error('Checkpoint service not initialized');
  return cancelWorkflowRunFully(id);
});

// ── Workflows (M4) ───────────────────────────────────────────────────────────
ipcMain.handle('workflows.list', () => {
  if (!workflowService) throw new Error('Workflow service not initialized');
  return workflowService.list();
});
ipcMain.handle('workflows.focus', (_event, id: string | null) => {
  if (!workflowService) throw new Error('Workflow service not initialized');
  const workflow = workflowService.setFocusedWorkflowId(id || null);
  return { id: workflow?.id ?? null };
});
ipcMain.handle('workflows.revise', async (_event, id: string, instruction: string) => {
  if (!workflowService) throw new Error('Workflow service not initialized');
  const text = typeof instruction === 'string' ? instruction.trim() : '';
  if (text.length < 3) throw new Error('Describe the change in a few words.');
  const result = await workflowService.revise({ workflowId: id, instruction: text });
  return result.workflow;
});
function workflowCaptureToolCatalogFromSessionManager(): import('../shared/workflow-session-capture').WorkflowCaptureToolRef[] {
  const tools = sessionManager?.getMCPManager()?.getTools() ?? [];
  return tools.map((t) => ({
    name: t.name,
    originalName: t.originalName,
  }));
}

ipcMain.handle('workflows.previewCapture', async (_event, sessionId: string) => {
  if (!workflowService || !sessionManager) {
    throw new Error('Workflow service not initialized');
  }
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!id) throw new Error('Session id is required.');
  const session = sessionManager.getSession(id);
  if (!session) throw new Error('Session not found.');
  const messages = sessionManager.getMessages(id);
  try {
    return await workflowService.previewCaptureFromSession({
      messages,
      sessionTitle: session.title,
      incognito: session.incognito,
      toolCatalog: workflowCaptureToolCatalogFromSessionManager(),
    });
  } catch (error) {
    const { SessionCaptureError } = await import('../shared/workflow-session-capture');
    if (error instanceof SessionCaptureError) throw error;
    throw error;
  }
});
ipcMain.handle('workflows.captureFromSession', async (_event, sessionId: string) => {
  if (!workflowService || !sessionManager) {
    throw new Error('Workflow service not initialized');
  }
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!id) throw new Error('Session id is required.');
  const session = sessionManager.getSession(id);
  if (!session) throw new Error('Session not found.');
  const messages = sessionManager.getMessages(id);
  const divisionValidated = await validateSessionDivisionAgainstAllocations(
    session,
    initDatabase()
  );
  if (divisionValidated.demoted) {
    emitSessionDivisionDemotionNotice(sendToRenderer, divisionValidated.reason);
  }
  try {
    return await workflowService.captureFromSession({
      messages,
      sessionTitle: session.title,
      incognito: session.incognito,
      binding: divisionValidated.fields,
      toolCatalog: workflowCaptureToolCatalogFromSessionManager(),
    });
  } catch (error) {
    const { SessionCaptureError } = await import('../shared/workflow-session-capture');
    if (error instanceof SessionCaptureError) throw error;
    throw error;
  }
});
ipcMain.handle('workflows.get', (_event, id: string) => {
  if (!workflowService) throw new Error('Workflow service not initialized');
  return workflowService.get(id);
});
ipcMain.handle(
  'workflows.create',
  async (
    _event,
    payload: {
      name: string;
      description?: string;
      status?: 'draft' | 'enabled' | 'disabled';
      graph: WorkflowGraph;
      division?: WorkflowBinding['division'];
      hubProjectId?: string | null;
      hubProjectName?: string | null;
      launchpadProjectId?: number | null;
      launchpadProjectName?: string | null;
      folderId?: string | null;
      folderName?: string | null;
      canonicalKey?: string | null;
      clientName?: string | null;
      clientProjectIds?: string | null;
    }
  ) => {
    if (!workflowService) throw new Error('Workflow service not initialized');
    const divisionValidated = await validateSessionDivisionAgainstAllocations(
      payload,
      initDatabase()
    );
    if (divisionValidated.demoted) {
      emitSessionDivisionDemotionNotice(sendToRenderer, divisionValidated.reason);
    }
    const binding = divisionValidated.fields;
    return workflowService.create({
      ...payload,
      division: binding.division,
      hubProjectId: binding.hubProjectId,
      hubProjectName: binding.hubProjectName,
      launchpadProjectId: binding.launchpadProjectId,
      launchpadProjectName: binding.launchpadProjectName,
      folderId: binding.folderId,
      folderName: binding.folderName,
      canonicalKey: binding.canonicalKey,
      clientName: binding.clientName,
      clientProjectIds: binding.clientProjectIds,
    });
  }
);
ipcMain.handle(
  'workflows.update',
  async (
    _event,
    id: string,
    updates: {
      name?: string;
      description?: string;
      status?: 'draft' | 'enabled' | 'disabled';
      graph?: WorkflowGraph;
      division?: WorkflowBinding['division'];
      hubProjectId?: string | null;
      hubProjectName?: string | null;
      launchpadProjectId?: number | null;
      launchpadProjectName?: string | null;
      folderId?: string | null;
      folderName?: string | null;
      canonicalKey?: string | null;
      clientName?: string | null;
      clientProjectIds?: string | null;
    }
  ) => {
    if (!workflowService) throw new Error('Workflow service not initialized');
    const existing = workflowService.get(id);
    if (!existing) return null;
    const mergedBinding = mergeWorkflowBindingUpdate(existing, updates);
    const divisionValidated = await validateSessionDivisionAgainstAllocations(
      mergedBinding,
      initDatabase()
    );
    if (divisionValidated.demoted) {
      emitSessionDivisionDemotionNotice(sendToRenderer, divisionValidated.reason);
    }
    const binding = divisionValidated.fields;
    const updated = await workflowService.update(id, {
      ...updates,
      division: binding.division,
      hubProjectId: binding.hubProjectId,
      hubProjectName: binding.hubProjectName,
      launchpadProjectId: binding.launchpadProjectId,
      launchpadProjectName: binding.launchpadProjectName,
      folderId: binding.folderId,
      folderName: binding.folderName,
      canonicalKey: binding.canonicalKey,
      clientName: binding.clientName,
      clientProjectIds: binding.clientProjectIds,
    });
    if (updates.status === 'disabled' && checkpointService && updated) {
      const active = checkpointService.findActiveForSource(id, 'workflow');
      if (active) cancelWorkflowRunFully(active.id);
    }
    return updated;
  }
);
ipcMain.handle('workflows.delete', async (_event, id: string) => {
  if (!workflowService) throw new Error('Workflow service not initialized');
  return { success: await workflowService.delete(id) };
});
ipcMain.handle(
  'workflows.propose',
  async (_event, description: string, binding?: Partial<WorkflowBinding> | null) => {
    if (!workflowService) throw new Error('Workflow service not initialized');
    const result = await workflowService.proposeFromDescription(description, { binding });
    return result.workflow;
  }
);
ipcMain.handle(
  'workflows.run',
  async (_event, id: string, options?: { confirmDraft?: boolean }) => {
    if (!workflowService) throw new Error('Workflow service not initialized');
    return workflowService.run(id, options);
  }
);
ipcMain.handle('workflows.listRuns', (_event, workflowId: string, limit?: number) => {
  if (!workflowService) throw new Error('Workflow service not initialized');
  return workflowService.listRuns(workflowId, limit);
});
ipcMain.handle('workflows.listAllRuns', (_event, limit?: number) => {
  if (!workflowService) throw new Error('Workflow service not initialized');
  return workflowService.listAllRuns(limit);
});
ipcMain.handle('workflows.getRun', (_event, runId: string) => {
  if (!workflowService) throw new Error('Workflow service not initialized');
  return workflowService.getRun(runId);
});
ipcMain.handle(
  'workflows.retryFromStep',
  async (_event, payload: { runId: string; nodeId: string }) => {
    if (!workflowService) throw new Error('Workflow service not initialized');
    return workflowService.retryRunFromStep(payload.runId, payload.nodeId);
  }
);
ipcMain.handle(
  'workflows.submitInput',
  (_event, payload: { runId: string; nodeId: string; answers: Record<string, string> }) => {
    const runId = typeof payload?.runId === 'string' ? payload.runId.trim() : '';
    const nodeId = typeof payload?.nodeId === 'string' ? payload.nodeId.trim() : '';
    if (!runId || !nodeId) {
      throw new Error('runId and nodeId are required');
    }
    const answers =
      payload?.answers && typeof payload.answers === 'object' && !Array.isArray(payload.answers)
        ? Object.fromEntries(Object.entries(payload.answers).map(([k, v]) => [k, String(v ?? '')]))
        : {};
    const key = `${runId}:${nodeId}`;
    if (checkpointService && isWorkflowInputAlreadyResolved(checkpointService, runId, nodeId)) {
      return { success: true, alreadyResolved: true };
    }
    if (checkpointService) {
      markWorkflowWaitResolved(checkpointService, runId, nodeId, {
        at: Date.now(),
        kind: 'input',
      });
    }
    const pending = pendingWorkflowInputs.get(key);
    if (!pending) {
      return { success: true, alreadyResolved: true };
    }
    pendingWorkflowInputs.delete(key);
    pending({ kind: 'submitted', answers });
    return { success: true };
  }
);
ipcMain.handle('workflows.cancelInput', (_event, payload: { runId: string; nodeId: string }) => {
  const runId = typeof payload?.runId === 'string' ? payload.runId.trim() : '';
  const nodeId = typeof payload?.nodeId === 'string' ? payload.nodeId.trim() : '';
  if (!runId || !nodeId) {
    throw new Error('runId and nodeId are required');
  }
  const key = `${runId}:${nodeId}`;
  const pending = pendingWorkflowInputs.get(key);
  if (!pending) {
    throw new Error('No pending input request for this workflow step');
  }
  pendingWorkflowInputs.delete(key);
  pending({ kind: 'cancelled' });
  return { success: true };
});

ipcMain.handle('meetings.getOverview', async () => {
  if (!meetingService) {
    throw new Error('Meeting service not initialized');
  }
  const overview = await meetingService.getOverview();
  const liveAssist = liveAssistService?.getLiveAssistStatus() ?? {
    meetingId: null,
    enabled: false,
    sessionId: null,
  };
  return {
    ...overview,
    liveAssistSessionId: liveAssist.sessionId,
    liveAssistEnabled: liveAssist.enabled,
  };
});

ipcMain.handle('meetings.setEnabled', (_event, enabled: boolean) => {
  if (!meetingService) {
    throw new Error('Meeting service not initialized');
  }
  const result = meetingService.setEnabled(enabled);
  sendToRenderer({
    type: 'config.status',
    payload: {
      isConfigured: configStore.isConfigured(),
      config: configStore.getAll(),
    },
  });
  return result;
});

ipcMain.handle(
  'meetings.start',
  async (
    _event,
    title?: string,
    options?: { liveAssist?: boolean; liveAssistInstructions?: string; memoryWorkspaceKey?: string }
  ) => {
    if (!meetingService) {
      throw new Error('Meeting service not initialized');
    }
    const meeting = await meetingService.start(title, options);
    if (meeting.liveAssist?.enabled && liveAssistService) {
      await liveAssistService.enableForMeeting(meeting.id, {
        instructions: meeting.liveAssist.instructions,
        focusChat: true,
      });
    }
    showMeetingOsNotification({
      title: 'Live capture in progress',
      body: meeting.title
        ? `York is capturing "${meeting.title}". Notes will save to History when it ends.`
        : 'York is capturing this call. Notes will save to History when it ends.',
    });
    return meeting;
  }
);

ipcMain.handle(
  'meetings.setLiveAssist',
  async (_event, payload: { enabled: boolean; instructions?: string; focusChat?: boolean }) => {
    if (!meetingService || !liveAssistService) {
      throw new Error('Meeting service not initialized');
    }
    const meeting = meetingService.setLiveAssist({
      enabled: payload.enabled,
      instructions: payload.instructions,
    });
    if (!meeting) {
      throw new Error('No active meeting capture');
    }
    if (payload.enabled) {
      await liveAssistService.enableForMeeting(meeting.id, {
        instructions: meeting.liveAssist?.instructions,
        focusChat: payload.focusChat !== false,
      });
    } else {
      await liveAssistService.disableForMeeting(meeting.id, { farewell: false });
    }
    return meetingService.getLiveAssistStatus();
  }
);

ipcMain.handle('meetings.getLiveAssist', () => {
  if (!meetingService) {
    throw new Error('Meeting service not initialized');
  }
  return meetingService.getLiveAssistStatus();
});

ipcMain.handle('meetings.stop', async () => {
  if (!meetingService) {
    throw new Error('Meeting service not initialized');
  }
  return meetingService.stop();
});

ipcMain.handle('meetings.getStatus', () => {
  if (!meetingService) {
    throw new Error('Meeting service not initialized');
  }
  return meetingService.getCaptureStatus();
});

ipcMain.handle('meetings.reportCaptureError', (_event, error: string) => {
  if (!meetingService) {
    throw new Error('Meeting service not initialized');
  }
  meetingService.reportCaptureError(error);
  return { success: true };
});

ipcMain.handle('meetings.createRealtimeTranscriptionSession', async () => {
  if (!meetingService) {
    throw new Error('Meeting service not initialized');
  }
  const runtime = meetingService.getRuntime();
  return createRealtimeTranscriptionSession({
    delay: runtime.realtimeTranscriptionDelay,
  });
});

ipcMain.handle('meetings.getSttProviderConfig', () => getMeetingSttProviderConfig());

ipcMain.handle('meetings.requestAppleSpeechAccess', async () => {
  if (process.platform !== 'darwin') {
    throw new Error('Apple speech recognition is only available on macOS');
  }
  await appleMeetingTranscriptionService.requestSpeechAccess();
  return { success: true };
});

ipcMain.handle('meetings.appleTranscription.start', async (_event, meetingId: string) => {
  if (process.platform !== 'darwin') {
    throw new Error('Apple transcription is only available on macOS');
  }
  if (!meetingService) {
    throw new Error('Meeting service not initialized');
  }
  if (!meetingId || typeof meetingId !== 'string') {
    throw new Error('Invalid meeting id');
  }
  await appleMeetingTranscriptionService.start(meetingId, meetingService);
  return { success: true };
});

ipcMain.handle('meetings.appleTranscription.stop', async () => {
  await appleMeetingTranscriptionService.stop();
  return { success: true };
});

ipcMain.on('meetings.appleTranscription.pcm', (_event, chunk: Buffer | ArrayBuffer) => {
  if (process.platform !== 'darwin') {
    return;
  }
  const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  appleMeetingTranscriptionService.pushPcm(buffer);
});

ipcMain.handle(
  'meetings.appendRealtimeSegment',
  async (
    _event,
    payload: {
      meetingId: string;
      text: string;
      itemId?: string;
      startedAt?: number;
      endedAt?: number;
    }
  ) => {
    if (!meetingService) {
      throw new Error('Meeting service not initialized');
    }
    return meetingService.appendRealtimeSegment(payload);
  }
);

ipcMain.handle(
  'meetings.appendRealtimeTranscriptPreview',
  async (_event, payload: { meetingId: string; itemId?: string; partialText: string }) => {
    if (!meetingService) {
      throw new Error('Meeting service not initialized');
    }
    return meetingService.appendRealtimeTranscriptPreview(payload);
  }
);

ipcMain.handle(
  'dictation.createRealtimeSession',
  async (_event, payload?: { targetLanguage?: string }) => {
    return createRealtimeTranslationSession({
      targetLanguage: payload?.targetLanguage,
    });
  }
);

ipcMain.handle('voice.getConfig', () => getVoiceControlConfig());

ipcMain.handle('voice.updateConfig', (_event, partial: Partial<VoiceControlConfig>) => {
  // The hotkey has its own channel (voice.setHotkey) so conflicts can roll back.
  const rest: Partial<VoiceControlConfig> = {
    ...(partial && typeof partial === 'object' ? partial : {}),
  };
  delete rest.hotkey;
  const next = updateVoiceControlConfig(rest);
  if (!next.enabled) voiceController.stop();
  buildMacMenu();
  refreshTrayMenu();
  return next;
});

ipcMain.handle('voice.addSiriShortcut', () =>
  installSiriShortcut(resolveResourcePath('voice', 'York.shortcut'))
);

ipcMain.handle('dictation.appleTranscription.start', async (event) => {
  if (process.platform !== 'darwin') {
    throw new Error('Apple transcription is only available on macOS');
  }
  const target = event.sender;
  dictationTarget = target;
  const sink = createDictationAppleSink((channel, payload) => {
    if (!target.isDestroyed()) {
      target.send(channel, payload);
    }
  });
  await appleMeetingTranscriptionService.start(DICTATION_APPLE_SESSION_ID, sink);
  return { success: true };
});

ipcMain.handle('dictation.appleTranscription.stop', async () => {
  await appleMeetingTranscriptionService.stop();
  return { success: true };
});

registerVoiceButtonIpc({
  setCaptureTarget: (contents) => {
    dictationTarget = contents;
  },
  onConfigChanged: () => {
    voiceButtonsController.syncFromConfig();
  },
});

ipcMain.handle('meetings.list', () => {
  if (!meetingService) {
    throw new Error('Meeting service not initialized');
  }
  return meetingService.list();
});

ipcMain.handle('meetings.get', (_event, id: string) => {
  if (!meetingService) {
    throw new Error('Meeting service not initialized');
  }
  return meetingService.get(id);
});

ipcMain.handle('meetings.search', (_event, query: string, limit?: number) => {
  if (!meetingService) {
    throw new Error('Meeting service not initialized');
  }
  return meetingService.search(query, limit);
});

ipcMain.handle('references.getStatus', () => {
  if (!sessionManager) {
    return { drive: false, slack: false, jira: false };
  }
  return getExternalReferenceStatus(sessionManager.getMCPManager());
});

ipcMain.handle(
  'references.search',
  async (_event, payload: { source: 'drive' | 'slack' | 'jira'; query: string }) => {
    if (!sessionManager) {
      throw new Error('Session manager not initialized');
    }
    return searchExternalReferences(
      sessionManager.getMCPManager(),
      payload.source,
      payload.query || ''
    );
  }
);

ipcMain.handle(
  'references.resolve',
  async (
    _event,
    payload: {
      source: 'drive' | 'slack' | 'jira';
      externalId: string;
      title?: string;
      url?: string;
      meta?: Record<string, string>;
    }
  ) => {
    if (!sessionManager) {
      throw new Error('Session manager not initialized');
    }
    return resolveExternalReference(sessionManager.getMCPManager(), {
      source: payload.source,
      externalId: payload.externalId,
      title: payload.title || payload.externalId,
      url: payload.url,
      meta: payload.meta,
    });
  }
);

ipcMain.handle('references.lookupUrl', async (_event, url: string) => {
  if (!sessionManager) {
    throw new Error('Session manager not initialized');
  }
  return lookupExternalReferenceFromUrl(sessionManager.getMCPManager(), url);
});

function requireKnowledgeBase(): KnowledgeBaseService {
  if (!knowledgeBaseService) {
    throw new Error('Knowledge base not initialized');
  }
  return knowledgeBaseService;
}

function assertKnowledgeScope(ref: KnowledgeScopeRef): KnowledgeScopeRef {
  if ((ref?.scope !== 'chat' && ref?.scope !== 'folder') || !ref.scopeId) {
    throw new Error('Invalid knowledge base scope');
  }
  return { scope: ref.scope, scopeId: String(ref.scopeId) };
}

ipcMain.handle('knowledge.list', (_event, refs: KnowledgeScopeRef[]) => {
  return requireKnowledgeBase().list((refs || []).map(assertKnowledgeScope));
});

ipcMain.handle('knowledge.addFiles', async (_event, payload: KnowledgeAddFilesPayload) => {
  const ref = assertKnowledgeScope(payload);
  const paths = (payload.paths || []).filter((p) => typeof p === 'string' && p.trim());
  return requireKnowledgeBase().addFiles(ref, paths);
});

ipcMain.handle('knowledge.addReference', async (_event, payload: KnowledgeAddReferencePayload) => {
  const ref = assertKnowledgeScope(payload);
  return requireKnowledgeBase().addReference({ ...payload, ...ref });
});

ipcMain.handle('knowledge.refresh', async (_event, id: string) => {
  return requireKnowledgeBase().refresh(String(id));
});

ipcMain.handle('knowledge.remove', (_event, id: string) => {
  return requireKnowledgeBase().remove(String(id));
});

ipcMain.handle('meetings.delete', (_event, id: string) => {
  if (!meetingService) {
    throw new Error('Meeting service not initialized');
  }
  return meetingService.delete(id);
});

ipcMain.handle('meetings.clearAll', () => {
  if (!meetingService) {
    throw new Error('Meeting service not initialized');
  }
  return meetingService.clearAll();
});

ipcMain.handle('meetings.requestMicrophoneAccess', async () => {
  if (!meetingService) {
    throw new Error('Meeting service not initialized');
  }
  return requestMeetingCapturePermissions();
});

ipcMain.handle('meetings.requestCapturePermissions', async () => {
  if (!meetingService) {
    throw new Error('Meeting service not initialized');
  }
  return requestMeetingCapturePermissions();
});

async function requestMeetingCapturePermissions(): Promise<{
  permissions: ReturnType<MeetingService['getPermissions']>;
  requestedMicrophone: boolean;
  requestedScreen: boolean;
}> {
  if (!meetingService) {
    throw new Error('Meeting service not initialized');
  }
  return meetingService.requestCapturePermissions();
}

ipcMain.handle('meetings.getPermissions', () => {
  if (!meetingService) {
    throw new Error('Meeting service not initialized');
  }
  return meetingService.getPermissions();
});

ipcMain.handle('meetings.autoStartResult', (_event, result: { ok: boolean; error?: string }) => {
  if (!meetingService) {
    return { success: false };
  }
  meetingService.reportAutoStartResult({
    ok: Boolean(result?.ok),
    error: typeof result?.error === 'string' ? result.error : undefined,
  });
  return { success: true };
});

ipcMain.handle('logs.write', (_event, level: 'info' | 'warn' | 'error', args: unknown[]) => {
  try {
    if (level === 'warn') {
      logWarn(...args);
    } else if (level === 'error') {
      logError(...args);
    } else {
      log(...args);
    }
    return { success: true };
  } catch (error) {
    console.error('[Logs] Error writing log:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

ipcMain.handle('sandbox.retryLimaSetup', async () => {
  if (process.platform !== 'darwin') {
    return { success: false, error: 'Lima is only available on macOS' };
  }

  try {
    const bootstrap = getSandboxBootstrap();
    bootstrap.setProgressCallback((progress) => {
      sendToRenderer({
        type: 'sandbox.progress',
        payload: progress,
      });
    });

    try {
      await LimaBridge.stopLimaInstance();
    } catch (error) {
      logError('[Sandbox] Error stopping Lima before retry:', error);
    }

    bootstrap.reset();
    const result = await bootstrap.bootstrap();
    const success = !result.error;
    return { success, result, error: result.error };
  } catch (error) {
    logError('[Sandbox] Error retrying Lima setup:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

// Generic retry setup for both WSL and Lima
ipcMain.handle('sandbox.retrySetup', async () => {
  try {
    const bootstrap = getSandboxBootstrap();
    bootstrap.setProgressCallback((progress) => {
      sendToRenderer({
        type: 'sandbox.progress',
        payload: progress,
      });
    });

    // Reset and re-run bootstrap
    bootstrap.reset();
    const result = await bootstrap.bootstrap();
    const success = !result.error;
    return { success, result, error: result.error };
  } catch (error) {
    logError('[Sandbox] Error retrying setup:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
});

type HandleClientEventOptions = {
  sender?: Electron.WebContents;
  /** Main-process / headless RPC paths with no IPC WebContents sender. */
  trustedHeadless?: boolean;
};

function rejectMultiWindowPromptIpc(
  sessionId: string | undefined,
  invokeOptions: HandleClientEventOptions | undefined
): { success: false; error: string } | null {
  if (!configStore.getAll().multiWindowChat) {
    return null;
  }
  if (!sessionId?.trim()) {
    return { success: false, error: 'MISSING_SESSION_ID' };
  }
  const sender = invokeOptions?.sender;
  if (!sender) {
    if (invokeOptions?.trustedHeadless) {
      return null;
    }
    return { success: false, error: 'NO_SENDER' };
  }
  const registry = ensureChatWindowRegistry();
  const sid = sessionId.trim();
  const hasPopout = Boolean(registry.getWindowForSession(sid));
  const owner = validatePromptResponseSender({
    sessionId: sid,
    sender,
    mainWindow,
    registry,
    interactiveOwner: sessionInteractiveOwner.resolve(sid, hasPopout),
    authorizeAlternateSender: (wc, boundSessionId) =>
      screenSnap.isComposerWebContents(wc) && screenSnap.ownsChatSession(boundSessionId),
  });
  if (!owner.ok) {
    return { success: false, error: owner.reason };
  }
  return null;
}

async function handleClientEvent(
  event: ClientEvent,
  invokeOptions?: HandleClientEventOptions
): Promise<unknown> {
  await ensureAuthenticatedSession();

  // "York LLM" in the picker is a category. Persist the first real model
  // before the credentials check, which rejects an empty model id.
  if (event.type === 'session.start') {
    const previousConfig = configStore.getAll();
    if (await ensureConcreteYorkLlmModel()) {
      await syncConfigAfterMutation(previousConfig);
    }
  }

  // Check if configured before starting sessions
  if (event.type === 'session.start' && !configStore.hasUsableCredentialsForActiveSet()) {
    sendToRenderer({
      type: 'error',
      payload: {
        message: 'No model is configured. Please select a model before starting a session.',
        code: 'CONFIG_REQUIRED_ACTIVE_SET',
      },
    });
    return null;
  }

  if (event.type === 'window.openSession') {
    return handleWindowOpenSession(event.payload.sessionId);
  }

  if (event.type === 'window.focusSession') {
    if (!configStore.getAll().multiWindowChat) {
      return { success: false, error: 'MULTI_WINDOW_DISABLED' };
    }
    const win = ensureChatWindowRegistry().getWindowForSession(event.payload.sessionId);
    return { success: focusPopoutWindow(win) };
  }

  if (event.type === 'window.claimSession') {
    if (!configStore.getAll().multiWindowChat) {
      return { success: false, error: 'MULTI_WINDOW_DISABLED' };
    }
    const owner = event.payload.owner === 'popout' ? 'popout' : 'main';
    const claimed = setInteractiveSessionOwner(
      event.payload.sessionId,
      owner,
      ensureChatWindowRegistry(),
      mainWindow
    );
    return { success: claimed };
  }

  if (event.type === 'window.getChatReplayState') {
    if (!configStore.getAll().multiWindowChat) {
      return null;
    }
    const replaySessionId = event.payload.sessionId;
    if (
      !sessionManager?.getSession(replaySessionId) ||
      sessionUiMirror.isTerminalSession(replaySessionId)
    ) {
      return null;
    }
    const snap = sessionUiMirror.getSnapshot(replaySessionId);
    return { sessionId: replaySessionId, ...snap };
  }

  if (eventRequiresSessionManager(event) && !sessionManager) {
    throw new Error('Session manager not initialized');
  }
  // After the guard above, sessionManager is guaranteed non-null for session.* events.
  // Use a local alias to satisfy TypeScript's control-flow narrowing.
  const sm = sessionManager!;

  switch (event.type) {
    case 'session.start':
      if (getWorkspacePathUnsupportedReason(event.payload.cwd)) {
        sendToRenderer({
          type: 'error',
          payload: {
            message: getWorkspacePathUnsupportedReason(event.payload.cwd)!,
          },
        });
        return null;
      }
      {
        const divisionOpts = await resolveValidatedSessionDivisionOptions(
          {
            division: event.payload.division,
            hubProjectId: event.payload.hubProjectId,
            hubProjectName: event.payload.hubProjectName,
            launchpadProjectId: event.payload.launchpadProjectId,
            launchpadProjectName: event.payload.launchpadProjectName,
            folderId: event.payload.folderId,
            folderName: event.payload.folderName,
            canonicalKey: event.payload.canonicalKey,
            clientName: event.payload.clientName,
            clientProjectIds: event.payload.clientProjectIds,
          },
          { db: initDatabase(), sendToRenderer }
        );
        return sm.startSession(
          event.payload.title,
          event.payload.prompt,
          event.payload.cwd,
          event.payload.allowedTools,
          event.payload.content,
          event.payload.incognito ? false : event.payload.memoryEnabled,
          {
            ...divisionOpts,
            incognito: event.payload.incognito === true,
            skillsDisabled: event.payload.skillsDisabled === true,
          }
        );
      }

    case 'session.create':
      if (getWorkspacePathUnsupportedReason(event.payload.cwd)) {
        sendToRenderer({
          type: 'error',
          payload: {
            message: getWorkspacePathUnsupportedReason(event.payload.cwd)!,
          },
        });
        return null;
      }
      {
        const divisionOpts = await resolveValidatedSessionDivisionOptions(
          {
            division: event.payload.division,
            hubProjectId: event.payload.hubProjectId,
            hubProjectName: event.payload.hubProjectName,
            launchpadProjectId: event.payload.launchpadProjectId,
            launchpadProjectName: event.payload.launchpadProjectName,
            folderId: event.payload.folderId,
            folderName: event.payload.folderName,
            canonicalKey: event.payload.canonicalKey,
            clientName: event.payload.clientName,
            clientProjectIds: event.payload.clientProjectIds,
          },
          { db: initDatabase(), sendToRenderer }
        );
        return sm.createIdleSession(
          event.payload.title,
          event.payload.cwd,
          event.payload.allowedTools,
          event.payload.incognito ? false : event.payload.memoryEnabled,
          {
            ...divisionOpts,
            incognito: event.payload.incognito === true,
          }
        );
      }

    case 'session.continue':
      return sm.continueSession(
        event.payload.sessionId,
        event.payload.prompt,
        event.payload.content,
        peerWindowUserMirrorOptions(event.payload.sessionId)
      );

    case 'session.editLast':
      return sm.editLastPrompt(
        event.payload.sessionId,
        event.payload.prompt,
        event.payload.content,
        peerWindowUserMirrorOptions(event.payload.sessionId)
      );

    case 'session.imageTurn':
      if (event.payload.sessionId) {
        return sm.runImageTurn(
          event.payload.sessionId,
          event.payload.prompt,
          event.payload.content,
          event.payload.modelId
        );
      }
      if (getWorkspacePathUnsupportedReason(event.payload.cwd)) {
        sendToRenderer({
          type: 'error',
          payload: {
            message: getWorkspacePathUnsupportedReason(event.payload.cwd)!,
          },
        });
        return null;
      }
      {
        const divisionOpts = await resolveValidatedSessionDivisionOptions(
          {
            division: event.payload.division,
            hubProjectId: event.payload.hubProjectId,
            hubProjectName: event.payload.hubProjectName,
            launchpadProjectId: event.payload.launchpadProjectId,
            launchpadProjectName: event.payload.launchpadProjectName,
            folderId: event.payload.folderId,
            folderName: event.payload.folderName,
            canonicalKey: event.payload.canonicalKey,
            clientName: event.payload.clientName,
            clientProjectIds: event.payload.clientProjectIds,
          },
          { db: initDatabase(), sendToRenderer }
        );
        return sm.startImageSession(
          event.payload.title || 'New Session',
          event.payload.prompt,
          event.payload.modelId,
          event.payload.cwd,
          event.payload.allowedTools,
          event.payload.content,
          event.payload.incognito ? false : event.payload.memoryEnabled,
          {
            ...divisionOpts,
            incognito: event.payload.incognito === true,
          }
        );
      }

    case 'session.stop': {
      const sessionId = event.payload.sessionId;
      let parentRunId = workflowRunIdForAgentSession(sessionId);
      if (!parentRunId && checkpointService) {
        const session = sm.getSession(sessionId);
        if (session && isWorkflowAgentExecutionContext({ title: session.title, prompt: '' })) {
          parentRunId =
            checkpointService.findActiveForSession(sessionId)?.id ??
            checkpointService.findActiveWorkflowRunForAgentSession(sessionId)?.id;
        }
      }
      if (parentRunId) {
        cancelWorkflowRunFully(parentRunId);
        return;
      }
      return sm.stopSession(sessionId);
    }

    case 'session.dequeue':
      return sm.removeQueuedPrompt(event.payload.sessionId, event.payload.queueIndex);

    case 'session.steer-queued':
      return sm.steerQueuedPrompt(event.payload.sessionId, event.payload.queueIndex);

    case 'session.delete': {
      const { sessionId } = event.payload;
      chatLoopManager?.stop(sessionId, 'session_deleted');
      if (configStore.getAll().multiWindowChat) {
        sessionUiMirror.clearSession(sessionId);
        clearPersistedChatPopoutBounds(sessionId);
      }
      ensureChatWindowRegistry().closeForSession(sessionId);
      return sm.deleteSession(sessionId);
    }

    case 'session.rename':
      return sm.renameSession(event.payload.sessionId, event.payload.title);

    case 'session.batchDelete': {
      const registry = ensureChatWindowRegistry();
      const multiWindow = configStore.getAll().multiWindowChat;
      for (const sessionId of event.payload.sessionIds) {
        chatLoopManager?.stop(sessionId, 'session_deleted');
        if (multiWindow) {
          sessionUiMirror.clearSession(sessionId);
          clearPersistedChatPopoutBounds(sessionId);
        }
        registry.closeForSession(sessionId);
      }
      return sm.batchDeleteSessions(event.payload.sessionIds);
    }

    case 'session.setPinned':
      return sm.setSessionPinned(event.payload.sessionId, event.payload.pinned);

    case 'session.setSkillsDisabled':
      return sm.setSessionSkillsDisabled(event.payload.sessionId, event.payload.skillsDisabled);

    case 'session.setTitle':
      return sm.setSessionTitle(event.payload.sessionId, event.payload.title);

    case 'session.list': {
      const sessions = sm.listSessions();
      sendToRenderer({ type: 'session.list', payload: { sessions } });
      return sessions;
    }

    case 'session.getMessages':
      return boundMessagesForRenderer(sm.getMessages(event.payload.sessionId));

    case 'session.getTraceSteps':
      return slimTraceSteps(sm.getTraceSteps(event.payload.sessionId));

    case 'session.compact':
      return sm.compactSession(event.payload.sessionId, event.payload.customInstructions);

    case 'session.getContextUsage':
      return sm.getContextUsage(event.payload.sessionId);

    case 'session.searchChats':
      return sm.searchChats(event.payload.query, event.payload.limit, {
        scope: event.payload.scope,
        activeDivision: event.payload.activeDivision ?? null,
      });

    case 'permission.response': {
      const toolUseId = event.payload.toolUseId || '';
      const gateDecision = getWorkflowPermissionGate().respond(toolUseId, event.payload.result);
      if (gateDecision !== null) {
        const colon = toolUseId.indexOf(':');
        const wfRunId = colon > 0 ? toolUseId.slice(0, colon) : '';
        if (wfRunId && isWorkflowRunCancelled(wfRunId)) {
          return { success: true, ignored: true };
        }
        recordWorkflowApprovalResolution(toolUseId, gateDecision);
        return { success: true };
      }
      if (configStore.getAll().multiWindowChat) {
        const ipcReject = rejectMultiWindowPromptIpc(event.payload.sessionId, invokeOptions);
        if (ipcReject) return ipcReject;
        const validation = promptResponseGuard.validatePermissionResponse(
          sessionUiMirror,
          event.payload.sessionId,
          event.payload.toolUseId
        );
        if (!validation.ok) {
          return { success: false, error: validation.reason };
        }
      }
      const accepted = sm.handlePermissionResponse(
        event.payload.toolUseId,
        event.payload.result,
        event.payload.editedInput
      );
      if (configStore.getAll().multiWindowChat && accepted) {
        promptResponseGuard.markPermissionConsumed(event.payload.toolUseId);
      }
      return accepted;
    }

    case 'permission.hold': {
      const heldWorkflow = getWorkflowPermissionGate().hold(event.payload.toolUseId);
      const heldSession = sm.holdPermission(event.payload.toolUseId);
      return heldWorkflow || heldSession;
    }

    case 'question.response': {
      if (configStore.getAll().multiWindowChat) {
        const ipcReject = rejectMultiWindowPromptIpc(event.payload.sessionId, invokeOptions);
        if (ipcReject) return ipcReject;
        const validation = promptResponseGuard.validateQuestionResponse(
          sessionUiMirror,
          event.payload.sessionId,
          event.payload.questionId
        );
        if (!validation.ok) {
          return { success: false, error: validation.reason };
        }
      }
      const accepted = sm.handleQuestionResponse(event.payload.questionId, event.payload.answer);
      if (configStore.getAll().multiWindowChat && accepted) {
        promptResponseGuard.markQuestionConsumed(event.payload.questionId);
      }
      return accepted;
    }

    case 'sleep.skip': {
      if (configStore.getAll().multiWindowChat) {
        const ipcReject = rejectMultiWindowPromptIpc(event.payload.sessionId, invokeOptions);
        if (ipcReject) return ipcReject;
        const validation = promptResponseGuard.validateSleepSkip(
          sessionUiMirror,
          event.payload.sessionId,
          event.payload.sleepId
        );
        if (!validation.ok) {
          return { success: false, error: validation.reason };
        }
      }
      const accepted = sm.handleSleepSkip(event.payload.sleepId);
      if (configStore.getAll().multiWindowChat && accepted) {
        promptResponseGuard.markSleepConsumed(event.payload.sleepId);
      }
      return accepted;
    }

    case 'app.foregroundSession': {
      const sender = invokeOptions?.sender;
      if (!sender) {
        return { success: false, error: 'NO_SENDER' };
      }
      const sessionId =
        typeof event.payload.sessionId === 'string' ? event.payload.sessionId : null;
      const accepted = validateAndSetForegroundSession(sender, sessionId);
      if (!accepted.ok) {
        return { success: false, error: accepted.reason };
      }
      return { success: true };
    }

    case 'sudo.password.response':
      return sm.handleSudoPasswordResponse(event.payload.toolUseId, event.payload.password);

    case 'folder.select': {
      const folderResult = await dialog.showOpenDialog(mainWindow!, {
        properties: ['openDirectory'],
      });
      if (!folderResult.canceled && folderResult.filePaths.length > 0) {
        sendToRenderer({
          type: 'folder.selected',
          payload: { path: folderResult.filePaths[0] },
        });
        return folderResult.filePaths[0];
      }
      return null;
    }

    case 'skill.selectFile': {
      const skillFileResult = await dialog.showOpenDialog(mainWindow!, {
        properties: ['openFile'],
        title: 'Select Skill Package',
        filters: [
          { name: 'Skill packages', extensions: ['skill', 'zip', 'md'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      });
      if (!skillFileResult.canceled && skillFileResult.filePaths.length > 0) {
        return skillFileResult.filePaths[0];
      }
      return null;
    }

    case 'workdir.get':
      return getWorkingDir();

    case 'workdir.set':
      return setWorkingDir(event.payload.path, event.payload.sessionId);

    case 'workdir.select': {
      const dialogDefaultPath =
        event.payload.currentPath && isAbsolute(event.payload.currentPath)
          ? event.payload.currentPath
          : getWorkingDir() || undefined;
      const workdirResult = await dialog.showOpenDialog(mainWindow!, {
        properties: ['openDirectory'],
        title: 'Select Working Directory',
        defaultPath: dialogDefaultPath,
      });
      if (!workdirResult.canceled && workdirResult.filePaths.length > 0) {
        const selectedPath = workdirResult.filePaths[0];
        return setWorkingDir(selectedPath, event.payload.sessionId);
      }
      return { success: false, path: '', error: 'User cancelled' };
    }

    case 'settings.update':
      if (
        event.payload.theme === 'dark' ||
        event.payload.theme === 'light' ||
        event.payload.theme === 'system'
      ) {
        const nextTheme = event.payload.theme as AppTheme;
        configStore.update({ theme: nextTheme });
        // Startup imports config.public.json over the encrypted store. Without
        // this export, the next launch restores the previous (usually default) theme.
        exportOnConfigChange();
        applyNativeThemePreference(nextTheme);
        if (mainWindow && !mainWindow.isDestroyed()) {
          const effectiveTheme = resolveEffectiveTheme(nextTheme);
          mainWindow.setBackgroundColor(effectiveTheme === 'dark' ? DARK_BG : LIGHT_BG);
        }
        sendToRenderer({
          type: 'config.status',
          payload: {
            isConfigured: configStore.isConfigured(),
            config: configStore.getAll(),
          },
        });
      }

      if (Array.isArray((event.payload as { permissionRules?: unknown }).permissionRules)) {
        setPermissionRules(
          (event.payload as { permissionRules: PermissionRule[] }).permissionRules
        );
      }
      return null;

    case 'brainstorm.list':
      return requireBrainstormService().list();

    case 'brainstorm.profile':
      return requireBrainstormService().previewProfile();

    case 'brainstorm.get':
      return requireBrainstormService().get(event.payload.id);

    case 'brainstorm.getBySession':
      return requireBrainstormService().getBySessionId(event.payload.sessionId);

    case 'brainstorm.create': {
      const payload = event.payload as BrainstormCreateInput;
      if (!sessionManager) throw new Error('Session manager not initialized');
      if (!configStore.hasUsableCredentialsForActiveSet()) {
        throw new Error('No model is configured. Pick a model before starting a brainstorm.');
      }
      return requireBrainstormService().create(payload);
    }

    case 'brainstorm.updateIdea': {
      const payload = event.payload as { id: string; patch: BrainstormIdeaPatch };
      return requireBrainstormService().updateIdea(payload.id, payload.patch);
    }

    case 'brainstorm.addIdea': {
      const payload = event.payload as { brainstormId: string; title: string; body?: string };
      return requireBrainstormService().addIdeas(
        payload.brainstormId,
        [{ title: payload.title, body: payload.body || '' }],
        'user'
      );
    }

    case 'brainstorm.delete':
      return requireBrainstormService().delete(event.payload.id);

    case 'brainstorm.exportBrief':
      return requireBrainstormService().exportBrief(event.payload.id);

    case 'brainstorm.setModel':
      return requireBrainstormService().setModel(
        event.payload.id,
        event.payload.model,
        event.payload.provider
      );

    case 'brainstorm.addThought':
      return requireBrainstormService().addThought(
        event.payload.id,
        event.payload.ideaId ?? null,
        event.payload.text
      );

    case 'brainstorm.addFiles':
      return requireBrainstormService().addFiles(event.payload.id, event.payload.paths);

    case 'brainstorm.share':
      return requireBrainstormService().share(event.payload.id);

    case 'brainstorm.join':
      return requireBrainstormService().join(event.payload.roomId);

    default:
      logWarn('Unknown event type:', event);
      return null;
  }
}
