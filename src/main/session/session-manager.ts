/**
 * @module main/session/session-manager
 *
 * Session lifecycle manager (957 lines).
 *
 * Responsibilities:
 * - Session CRUD: create, continue, stop, delete, list
 * - Chat history persistence to SQLite via DatabaseInstance
 * - Workspace-scoped sessions with sandbox integration
 * - Delegates AI execution to CoworkAgentRunner
 *
 * Dependencies: database, agent-runner, config-store, mcp-manager, sandbox-adapter
 */
import { v4 as uuidv4 } from 'uuid';
import * as fs from 'fs';
import * as path from 'path';
import type {
  Session,
  Message,
  ServerEvent,
  PermissionResult,
  ContentBlock,
  TextContent,
  TraceStep,
  FileAttachmentContent,
  MeetingAttachmentContent,
  ExternalReferenceContent,
  LiveAssistActivityPhase,
} from '../../renderer/types';
import type { DatabaseInstance, TraceStepRow } from '../db/database';
import type { MeetingService } from '../meetings/meeting-service';
import type { KnowledgeBaseService } from '../knowledge-base/knowledge-base-service';
import { ContextSummaryStore } from '../agent/context-summary-store';
import { PathResolver } from '../sandbox/path-resolver';
import { SessionNotFoundError } from './session-errors';
import {
  SandboxAdapter,
  getSandboxAdapter,
  initializeSandbox,
  reinitializeSandbox,
} from '../sandbox/sandbox-adapter';
import { SandboxSync } from '../sandbox/sandbox-sync';
import { CoworkAgentRunner } from '../agent/agent-runner';
import {
  type AgentRunOutcome,
  AUTO_CONTINUE_MAX_ATTEMPTS,
  buildAutoContinuePrompt,
  buildTransientInterruptSoftMessage,
  HOST_TIMEOUT_EXHAUSTED_MESSAGE,
} from '../agent/agent-runner-message-end';
import { configStore } from '../config/config-store';
import { MCPManager } from '../mcp/mcp-manager';
import { mcpConfigStore } from '../mcp/mcp-config-store';
import { PluginRuntimeService } from '../skills/plugin-runtime-service';
import { AgentRuntimeExtensionManager } from '../extensions/agent-runtime-extension-manager';
import type { AskUserQuestionExtension } from '../tools/ask-user-question-extension';
import type { SleepToolExtension } from '../tools/sleep-tool-extension';
import {
  forgetSessionPermissions,
  rememberAutoApproveToolPermissions,
  sessionAutoApprovesToolPermissions,
  isStrictRemoteSession,
  markStrictRemoteSession,
} from '../config/permission-rules-store';
import {
  applyPermissionEdits,
  PERMISSION_AUTO_APPROVE_MS,
  permissionInputRequiresExplicitAllow,
} from '../../shared/permission-policy';
import {
  log,
  logError,
  logWarn,
  logCtx,
  logCtxError,
  runWithLogContext,
  generateTraceId,
} from '../utils/logger';
import { maybeGenerateSessionTitle } from './session-title-flow';
import {
  buildTitlePrompt,
  isEchoTitle,
  normalizeGeneratedTitle,
  succinctTitleFromPrompt,
} from './session-title-utils';
import { generateTitleWithSdk } from '../agent/sdk-one-shot';
import { isAppleLlmSelection } from '../../shared/apple-llm-config';
import { buildScheduledTaskTitle } from '../../shared/schedule/task-title';
import {
  normalizeSessionDivision,
  parseDivisionKind,
  type SessionDivisionFields,
} from '../../shared/workspace-division';
import type { ChatExportPayload, SessionImportOptions } from './session-transfer';
import { isUnusableSessionCwd, resolveWritableSessionCwd } from './resolve-session-cwd';
import type { ChatSearchHit } from '../../shared/chat-search';
import { filterChatSearchHitsByDivision, type ChatSearchScope } from '../../shared/chat-search';
import { prepareImageFollowUp } from '../images/image-follow-up';
import { runGptImageGeneration } from '../images/image-generation-service';
import type { ActiveDivision } from '../../shared/workspace-division';
import {
  capExternalReferenceText,
  resolveExternalReference,
} from '../references/reference-service';
import {
  attachSharedChatAuthor,
  collabProjectionMessageId,
} from '../../shared/collab/shared-session-doc';
import { getCurrentSession } from '../auth/session';
import { getCognitoSubFromSession } from '../collab/collab-sync-service';
import { MAX_RENAMED_SESSION_TITLE_LENGTH } from '../../shared/session-title';

interface AgentRunner {
  run(session: Session, prompt: string, existingMessages: Message[]): Promise<AgentRunOutcome>;
  cancel(sessionId: string): void;
  /** Inject a follow-up into the live turn (deliverAs: steer). */
  steer?(sessionId: string, prompt: string, content?: ContentBlock[]): boolean;
  clearSdkSession?(sessionId: string): void;
  clearAllSdkSessions?(): void;
  compact?(
    sessionId: string,
    customInstructions?: string
  ): Promise<{
    summary: string;
    firstKeptEntryId: string;
    tokensBefore: number;
    details?: unknown;
  } | null>;
  getContextUsage?(
    sessionId: string
  ): { tokens: number | null; contextWindow: number; percent: number | null } | null;
}

const WORKSPACE_MOUNT_VIRTUAL_PATH = '/mnt/workspace';
/** Claude Cowork skills often target this root; alias it to the same workspace folder. */
const COWORK_USER_DATA_VIRTUAL_PATH = '/mnt/user-data';
const TITLE_GENERATION_TIMEOUT_MS = 20000;

/** Prefer the caller's workspace (the folder or division they imported into). */
function divisionArgsForImport(
  payload: ChatExportPayload,
  override?: SessionDivisionFields
): {
  division?: SessionDivisionFields['division'];
  hubProjectId?: SessionDivisionFields['hubProjectId'];
  hubProjectName?: SessionDivisionFields['hubProjectName'];
  launchpadProjectId?: SessionDivisionFields['launchpadProjectId'];
  launchpadProjectName?: SessionDivisionFields['launchpadProjectName'];
  folderId?: SessionDivisionFields['folderId'];
  folderName?: SessionDivisionFields['folderName'];
  canonicalKey?: SessionDivisionFields['canonicalKey'];
  clientName?: SessionDivisionFields['clientName'];
  clientProjectIds?: SessionDivisionFields['clientProjectIds'];
} {
  if (override) {
    return {
      division: override.division,
      hubProjectId: override.hubProjectId,
      hubProjectName: override.hubProjectName,
      launchpadProjectId: override.launchpadProjectId,
      launchpadProjectName: override.launchpadProjectName,
      folderId: override.folderId,
      folderName: override.folderName,
      canonicalKey: override.canonicalKey,
      clientName: override.clientName,
      clientProjectIds: override.clientProjectIds,
    };
  }
  return {
    division: payload.session.division,
    hubProjectId: payload.session.hubProjectId,
    hubProjectName: payload.session.hubProjectName,
    launchpadProjectId: payload.session.launchpadProjectId,
    launchpadProjectName: payload.session.launchpadProjectName,
    folderId: payload.session.folderId,
    folderName: payload.session.folderName,
    canonicalKey: payload.session.canonicalKey,
  };
}

export class SessionManager {
  private db: DatabaseInstance;
  private sendToRenderer: (event: ServerEvent) => void;
  private pathResolver: PathResolver;
  private sandboxAdapter: SandboxAdapter;
  private agentRunner!: AgentRunner;
  private mcpManager: MCPManager;
  private pluginRuntimeService?: PluginRuntimeService;
  private extensionManager?: AgentRuntimeExtensionManager;
  private askUserQuestionExtension?: AskUserQuestionExtension;
  private sleepToolExtension?: SleepToolExtension;
  private activeSessions: Map<string, AbortController> = new Map();
  /**
   * Send-now could not steer the live turn, so the next processPrompt should
   * tell the renderer to anchor replies to that user message.
   */
  private pendingLiveUserDelivery: Set<string> = new Set();
  /** Silent auto-continues after transient abort/timeout (per session; reset on success/cancel). */
  private autoContinueAttempts: Map<string, number> = new Map();
  private promptQueues: Map<
    string,
    Array<{ prompt: string; content?: ContentBlock[]; broadcastUserMessage?: boolean }>
  > = new Map();
  private pendingPermissionTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private pendingPermissionSessionIds: Map<string, string> = new Map();
  private pendingPermissions: Map<
    string,
    (result: PermissionResult, editedInput?: Record<string, unknown>) => void
  > = new Map();
  /** Serialize permission UI prompts so a second ask cannot orphan the first in the renderer. */
  private permissionAskChain: Promise<void> = Promise.resolve();
  private pendingSudoPasswords: Map<
    string,
    { sessionId: string; resolve: (password: string | null) => void }
  > = new Map();
  private sandboxInitPromises: Map<string, Promise<void>> = new Map();
  private sessionTitleAttempts: Set<string> = new Set();
  private titleGenerationTokens: Map<string, symbol> = new Map();
  private messageCache: Map<string, Message[]> = new Map();
  private static readonly MAX_CACHE_SIZE = 100;
  private meetingService: MeetingService | null = null;
  private knowledgeBaseService: KnowledgeBaseService | null = null;
  private contextSummaryStore?: ContextSummaryStore;
  /** In-memory-only sessions (incognito). Never written to SQLite. */
  private ephemeralSessions: Map<string, Session> = new Map();
  private collabHooks: {
    assertCanPrompt?: (sessionId: string) => void;
    onLocalMessageSaved?: (sessionId: string, message: Message) => void;
    onLocalTitleChanged?: (sessionId: string, title: string) => void;
    onStreamPartial?: (sessionId: string, delta: string) => void;
    onAgentRunStart?: (sessionId: string) => void;
    onAgentRunEnd?: (sessionId: string) => void;
  } | null = null;

  constructor(
    db: DatabaseInstance,
    sendToRenderer: (event: ServerEvent) => void,
    pluginRuntimeService?: PluginRuntimeService,
    extensionManager?: AgentRuntimeExtensionManager,
    askUserQuestionExtension?: AskUserQuestionExtension,
    sleepToolExtension?: SleepToolExtension
  ) {
    this.db = db;
    try {
      this.contextSummaryStore = new ContextSummaryStore(db);
    } catch (error) {
      logWarn('[SessionManager] Context summary store unavailable:', error);
    }
    this.sendToRenderer = (event) => {
      if (event.type === 'trace.step') {
        this.saveTraceStep(event.payload.sessionId, event.payload.step);
      }
      if (event.type === 'trace.update') {
        this.updateTraceStep(event.payload.stepId, event.payload.updates);
      }
      if (event.type === 'stream.partial') {
        this.collabHooks?.onStreamPartial?.(event.payload.sessionId, event.payload.delta);
      }
      if (event.type === 'session.status') {
        const status = event.payload.status;
        if (status === 'running') {
          this.collabHooks?.onAgentRunStart?.(event.payload.sessionId);
        } else if (status === 'idle' || status === 'completed' || status === 'error') {
          this.collabHooks?.onAgentRunEnd?.(event.payload.sessionId);
        }
      }
      sendToRenderer(event);
    };
    this.pathResolver = new PathResolver();
    this.sandboxAdapter = getSandboxAdapter();
    this.pluginRuntimeService = pluginRuntimeService;
    this.extensionManager = extensionManager;
    this.askUserQuestionExtension = askUserQuestionExtension;
    this.sleepToolExtension = sleepToolExtension;

    // Initialize MCP Manager
    this.mcpManager = new MCPManager();
    this.initializeMCP();

    // Create agent runner based on current config
    this.createAgentRunner();

    log('[SessionManager] Initialized with persistent database and MCP support');
  }

  setMeetingService(service: MeetingService | null): void {
    this.meetingService = service;
  }

  setKnowledgeBaseService(service: KnowledgeBaseService | null): void {
    this.knowledgeBaseService = service;
  }

  /** Incognito chats never persist attachments into the knowledge base. */
  private knowledgeBaseFor(session: Session): KnowledgeBaseService | null {
    return session.incognito ? null : this.knowledgeBaseService;
  }

  setCollabHooks(
    hooks: {
      assertCanPrompt?: (sessionId: string) => void;
      onLocalMessageSaved?: (sessionId: string, message: Message) => void;
      onLocalTitleChanged?: (sessionId: string, title: string) => void;
      onStreamPartial?: (sessionId: string, delta: string) => void;
      onAgentRunStart?: (sessionId: string) => void;
      onAgentRunEnd?: (sessionId: string) => void;
    } | null
  ): void {
    this.collabHooks = hooks;
  }

  /**
   * Prefer session cwd, then config/env/app default. Never use `/` (Electron
   * Finder launches often have process.cwd() === '/') — that yields `/.tmp`.
   */
  private resolveSessionCwd(cwd?: string | null): string {
    let userDataDefault: string | undefined;
    try {
      // Lazy require keeps unit tests that don't boot Electron happier.
      // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
      const { app } = require('electron') as typeof import('electron');
      if (app?.getPath) {
        userDataDefault = path.join(app.getPath('userData'), 'default_working_dir');
      }
    } catch {
      // non-electron / test harness
    }
    return resolveWritableSessionCwd(
      [
        cwd,
        configStore.get('defaultWorkdir'),
        process.env.YORK_IE_WORKDIR,
        process.env.WORKDIR,
        process.env.DEFAULT_CWD,
        userDataDefault,
        process.cwd(),
      ],
      { creatable: [userDataDefault] }
    );
  }

  /**
   * Make sure `session.cwd` points at an existing, usable folder before the
   * agent runs. Legacy chats (NULL cwd), `/`, and deleted/unmounted folders are
   * moved to the app default so tools never resolve against `process.cwd()`.
   */
  private healSessionCwd(session: Session): string {
    const base = this.resolveSessionCwd(session.cwd);
    if (!session.cwd || isUnusableSessionCwd(session.cwd) || path.resolve(session.cwd) !== base) {
      logWarn('[SessionManager] Healing session cwd:', {
        sessionId: session.id,
        from: session.cwd ?? null,
        to: base,
      });
      session.cwd = base;
      session.mountedPaths = this.buildMountedPaths(base);
      const ephemeral = this.ephemeralSessions.get(session.id);
      if (ephemeral) {
        ephemeral.cwd = base;
        ephemeral.mountedPaths = session.mountedPaths;
      } else if (!session.incognito) {
        try {
          this.db.sessions.update(session.id, {
            cwd: base,
            mounted_paths: JSON.stringify(session.mountedPaths),
            updated_at: Date.now(),
          });
        } catch (error) {
          logWarn('[SessionManager] Failed to persist healed session cwd:', error);
        }
      }
      this.agentRunner?.clearSdkSession?.(session.id);
      this.sendToRenderer({
        type: 'session.update',
        payload: {
          sessionId: session.id,
          updates: { cwd: base, mountedPaths: session.mountedPaths },
        },
      });
    }
    if (!fs.existsSync(base)) {
      fs.mkdirSync(base, { recursive: true });
    }
    return base;
  }

  /** Stage attachments under `<writable-cwd>/.tmp`, healing unusable session.cwd. */
  private ensureSessionTmpDir(session: Session): string {
    const base = this.healSessionCwd(session);
    const tmpDir = path.join(base, '.tmp');
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
      log('[SessionManager] Created .tmp directory:', tmpDir);
    }
    return tmpDir;
  }

  /**
   * Create agent runner based on current config
   * Can be called to recreate runner when config changes
   */
  private createAgentRunner(): void {
    this.agentRunner = this.createCoworkAgentRunner();
    log('[SessionManager] Using York IE agent runner');
  }

  private createCoworkAgentRunner(): CoworkAgentRunner {
    return new CoworkAgentRunner(
      {
        sendToRenderer: this.sendToRenderer,
        saveMessage: (message: Message) => this.saveMessage(message),
        requestSudoPassword: (sessionId: string, toolUseId: string, command: string) =>
          this.requestSudoPassword(sessionId, toolUseId, command),
        requestPermission: (
          sessionId: string,
          toolUseId: string,
          toolName: string,
          input: Record<string, unknown>,
          canonicalToolName?: string
        ) => this.requestPermission(sessionId, toolUseId, toolName, input, canonicalToolName),
        contextSummaries: this.contextSummaryStore,
      },
      this.pathResolver,
      this.mcpManager,
      this.pluginRuntimeService,
      undefined,
      this.extensionManager,
      this.askUserQuestionExtension,
      this.sleepToolExtension
    );
  }

  /**
   * Notify that API config changed.
   * Model/apiKey/baseUrl changes are picked up per-query via configStore.getAll()
   * and hot-swapped via piSession.setModel(). No need to recreate the runner.
   */
  reloadConfig(): void {
    log('[SessionManager] API config changed — will apply on next query');
  }

  /**
   * Reinitialize MCP servers (call only when MCP config actually changes)
   */
  async reloadMCP(): Promise<void> {
    log('[SessionManager] Reloading MCP servers');
    await this.initializeMCP();
  }

  /**
   * Invalidate cached MCP servers config so the next query rebuilds tools.
   * Call after MCP server add/update/delete.
   */
  invalidateMcpServersCache(): void {
    if (this.agentRunner && 'invalidateMcpServersCache' in this.agentRunner) {
      (this.agentRunner as CoworkAgentRunner).invalidateMcpServersCache();
    }
  }

  /**
   * Invalidate skills setup so the next query re-links skills.
   * Call after skill install/uninstall/toggle.
   */
  invalidateSkillsSetup(): void {
    if (this.agentRunner && 'invalidateSkillsSetup' in this.agentRunner) {
      (this.agentRunner as CoworkAgentRunner).invalidateSkillsSetup();
    }
  }

  /**
   * Reinitialize sandbox adapter (call only when sandbox config changes)
   */
  async reloadSandbox(): Promise<void> {
    await this.reinitializeSandboxAsync();
  }

  /**
   * Reinitialize sandbox adapter asynchronously
   */
  private async reinitializeSandboxAsync(): Promise<void> {
    try {
      log('[SessionManager] Reinitializing sandbox adapter...');
      await reinitializeSandbox();
      this.sandboxAdapter = getSandboxAdapter();
      log('[SessionManager] Sandbox adapter reinitialized, mode:', this.sandboxAdapter.mode);
    } catch (error) {
      logError('[SessionManager] Failed to reinitialize sandbox:', error);
    }
  }

  /**
   * Initialize MCP servers from configuration
   */
  private async initializeMCP(): Promise<void> {
    try {
      mcpConfigStore.ensureDefaultChromeServer();
      mcpConfigStore.ensureDefaultLaunchpadServer();
      mcpConfigStore.ensureDefaultGtmLaunchpadServer();
      mcpConfigStore.ensureDefaultRndPulseServer();
      mcpConfigStore.ensureDefaultHubServer();
      mcpConfigStore.ensureDefaultGtmPulseServer();
      mcpConfigStore.ensureDefaultSlackServer();
      mcpConfigStore.ensureDefaultGmailServer();
      mcpConfigStore.ensureDefaultGoogleDriveServer();
      mcpConfigStore.ensureDefaultJiraServer();
      mcpConfigStore.ensureDefaultConfluenceServer();
      mcpConfigStore.ensureDefaultGithubServer();
      mcpConfigStore.ensureDefaultGoogleCalendarServer();
      const servers = mcpConfigStore.getEnabledServers();
      await this.mcpManager.initializeServers(servers);
      log(`[SessionManager] Initialized ${servers.length} MCP servers`);
    } catch (error) {
      logError('[SessionManager] Failed to initialize MCP servers:', error);
      this.sendToRenderer({
        type: 'error',
        payload: {
          message: `Failed to initialize MCP servers: ${error instanceof Error ? error.message : String(error)}`,
        },
      });
    }
  }

  /**
   * Get MCP manager instance
   */
  getMCPManager(): MCPManager {
    return this.mcpManager;
  }

  /**
   * Get sandbox adapter instance
   */
  getSandboxAdapter(): SandboxAdapter {
    return this.sandboxAdapter;
  }

  // Create and start a new session
  async startSession(
    title: string,
    prompt: string,
    cwd?: string,
    allowedTools?: string[],
    content?: ContentBlock[],
    memoryEnabled?: boolean,
    options?: {
      model?: string;
      provider?: string;
      lockModel?: boolean;
      division?: SessionDivisionFields['division'];
      hubProjectId?: string | null;
      hubProjectName?: string | null;
      launchpadProjectId?: number | null;
      launchpadProjectName?: string | null;
      folderId?: string | null;
      folderName?: string | null;
      canonicalKey?: string | null;
      clientName?: string | null;
      clientProjectIds?: string | null;
      incognito?: boolean;
      autoApproveToolPermissions?: boolean;
      skillsDisabled?: boolean;
      kind?: 'chat' | 'brainstorm';
      /** Remote-chat session: must be marked before the first prompt is queued. */
      strictRemote?: boolean;
    }
  ): Promise<Session> {
    const isIncognito = options?.incognito === true;
    log('[SessionManager] Starting new session:', title, isIncognito ? '(incognito)' : '');

    const session = this.createSession(
      isIncognito ? title || 'Incognito' : title,
      cwd,
      allowedTools,
      isIncognito ? false : memoryEnabled,
      options?.strictRemote ? { ...options, autoApproveToolPermissions: false } : options
    );
    if (options?.strictRemote) {
      markStrictRemoteSession(session.id);
    }

    if (session.incognito) {
      this.ephemeralSessions.set(session.id, session);
      this.messageCache.set(session.id, []);
    } else {
      this.saveSession(session);
    }

    // Start processing the prompt with content blocks
    this.enqueuePrompt(session, prompt, content);

    // enqueuePrompt already flipped the persisted status to 'running'; reload
    // so the renderer adds the session already running instead of dropping the
    // status event it emitted before this resolved.
    return this.loadSession(session.id) ?? session;
  }

  /**
   * Create a persisted (or ephemeral) idle session without enqueueing a prompt.
   * Used when the UI should wait for the user's first message (e.g. Matter Chat).
   */
  async createIdleSession(
    title: string,
    cwd?: string,
    allowedTools?: string[],
    memoryEnabled?: boolean,
    options?: {
      model?: string;
      provider?: string;
      lockModel?: boolean;
      division?: SessionDivisionFields['division'];
      hubProjectId?: string | null;
      hubProjectName?: string | null;
      launchpadProjectId?: number | null;
      launchpadProjectName?: string | null;
      folderId?: string | null;
      folderName?: string | null;
      canonicalKey?: string | null;
      clientName?: string | null;
      clientProjectIds?: string | null;
      incognito?: boolean;
      autoApproveToolPermissions?: boolean;
      skillsDisabled?: boolean;
      kind?: 'chat' | 'brainstorm';
    }
  ): Promise<Session> {
    const isIncognito = options?.incognito === true;
    log('[SessionManager] Creating idle session:', title, isIncognito ? '(incognito)' : '');

    const session = this.createSession(
      isIncognito ? title || 'Incognito' : title,
      cwd,
      allowedTools,
      isIncognito ? false : memoryEnabled,
      options
    );

    if (session.incognito) {
      this.ephemeralSessions.set(session.id, session);
      this.messageCache.set(session.id, []);
    } else {
      this.saveSession(session);
    }

    return session;
  }

  isIncognitoSession(sessionId: string): boolean {
    return this.ephemeralSessions.has(sessionId);
  }

  // Create a new session object
  private buildMountedPaths(cwd?: string): Session['mountedPaths'] {
    if (!cwd) {
      return [];
    }
    // Both virtual roots resolve to the same real workspace folder so skill
    // output paths like /mnt/user-data/outputs stay inside the project.
    return [
      { virtual: WORKSPACE_MOUNT_VIRTUAL_PATH, real: cwd },
      { virtual: COWORK_USER_DATA_VIRTUAL_PATH, real: cwd },
    ];
  }

  private createSession(
    title: string,
    cwd?: string,
    allowedTools?: string[],
    memoryEnabled?: boolean,
    options?: {
      model?: string;
      provider?: string;
      lockModel?: boolean;
      division?: SessionDivisionFields['division'];
      hubProjectId?: string | null;
      hubProjectName?: string | null;
      launchpadProjectId?: number | null;
      launchpadProjectName?: string | null;
      folderId?: string | null;
      folderName?: string | null;
      canonicalKey?: string | null;
      clientName?: string | null;
      clientProjectIds?: string | null;
      incognito?: boolean;
      autoApproveToolPermissions?: boolean;
      skillsDisabled?: boolean;
      kind?: 'chat' | 'brainstorm';
      id?: string;
    }
  ): Session {
    const now = Date.now();
    // Prefer frontend-provided cwd; never leave sessions on `/` (see resolveSessionCwd).
    const effectiveCwd = this.resolveSessionCwd(cwd);
    const isIncognito = options?.incognito === true;
    const autoApproveToolPermissions = options?.autoApproveToolPermissions === true;
    const resolvedMemoryEnabled = isIncognito
      ? false
      : typeof memoryEnabled === 'boolean'
        ? memoryEnabled
        : configStore.get('memoryEnabled') !== false;
    const lockModel = options?.lockModel === true;
    const lockedModel = options?.model?.trim();
    const lockedProvider = options?.provider?.trim();
    const divisionFields = normalizeSessionDivision({
      division: options?.division,
      hubProjectId: options?.hubProjectId,
      hubProjectName: options?.hubProjectName,
      launchpadProjectId: options?.launchpadProjectId,
      launchpadProjectName: options?.launchpadProjectName,
      folderId: options?.folderId,
      folderName: options?.folderName,
      canonicalKey: options?.canonicalKey,
      clientName: options?.clientName,
      clientProjectIds: options?.clientProjectIds,
    });
    const requestedId = options?.id?.trim();
    const sessionId =
      requestedId && /^[a-zA-Z0-9._:-]{1,128}$/.test(requestedId) ? requestedId : uuidv4();
    if (autoApproveToolPermissions) {
      rememberAutoApproveToolPermissions(sessionId);
    }
    return {
      id: sessionId,
      title: isIncognito && !title.trim() ? 'Incognito' : title,
      status: 'idle',
      cwd: effectiveCwd,
      mountedPaths: this.buildMountedPaths(effectiveCwd),
      allowedTools: allowedTools || [
        'askuserquestion',
        'todowrite',
        'todoread',
        'webfetch',
        'websearch',
        'read',
        'write',
        'edit',
        'list_directory',
        'glob',
        'grep',
      ],
      memoryEnabled: resolvedMemoryEnabled,
      model: lockModel && lockedModel ? lockedModel : configStore.get('model') || undefined,
      provider: lockModel && lockedProvider ? lockedProvider : undefined,
      modelLocked: lockModel && Boolean(lockedModel),
      division: divisionFields.division,
      hubProjectId: divisionFields.hubProjectId,
      hubProjectName: divisionFields.hubProjectName,
      launchpadProjectId: divisionFields.launchpadProjectId,
      launchpadProjectName: divisionFields.launchpadProjectName,
      folderId: divisionFields.folderId,
      folderName: divisionFields.folderName,
      canonicalKey: divisionFields.canonicalKey,
      clientName: divisionFields.clientName,
      clientProjectIds: divisionFields.clientProjectIds,
      incognito: isIncognito || undefined,
      autoApproveToolPermissions: autoApproveToolPermissions || undefined,
      skillsDisabled: options?.skillsDisabled === true || undefined,
      kind: options?.kind === 'brainstorm' ? 'brainstorm' : 'chat',
      createdAt: now,
      updatedAt: now,
    };
  }

  // Save session to database
  private saveSession(session: Session) {
    if (session.incognito) {
      this.ephemeralSessions.set(session.id, { ...session, updatedAt: Date.now() });
      return;
    }
    const divisionFields = normalizeSessionDivision({
      division: session.division,
      hubProjectId: session.hubProjectId,
      hubProjectName: session.hubProjectName,
      launchpadProjectId: session.launchpadProjectId,
      launchpadProjectName: session.launchpadProjectName,
      folderId: session.folderId,
      folderName: session.folderName,
      canonicalKey: session.canonicalKey,
      clientName: session.clientName,
      clientProjectIds: session.clientProjectIds,
    });
    this.db.sessions.create({
      id: session.id,
      title: session.title,
      claude_session_id: session.claudeSessionId || null,
      openai_thread_id: session.openaiThreadId || null,
      status: session.status,
      cwd: session.cwd || null,
      mounted_paths: JSON.stringify(session.mountedPaths),
      allowed_tools: JSON.stringify(session.allowedTools),
      memory_enabled: session.memoryEnabled ? 1 : 0,
      model: session.model || null,
      provider: session.provider || null,
      model_locked: session.modelLocked ? 1 : 0,
      division: divisionFields.division,
      hub_project_id: divisionFields.hubProjectId ?? null,
      hub_project_name: divisionFields.hubProjectName ?? null,
      launchpad_project_id: divisionFields.launchpadProjectId ?? null,
      launchpad_project_name: divisionFields.launchpadProjectName ?? null,
      folder_id: divisionFields.folderId ?? null,
      folder_name: divisionFields.folderName ?? null,
      project_canonical_key: divisionFields.canonicalKey ?? null,
      client_name: divisionFields.clientName ?? null,
      client_project_ids: divisionFields.clientProjectIds ?? null,
      pinned: session.pinned ? 1 : 0,
      collab_room_id: session.collabRoomId ?? null,
      collab_role: session.collabRole ?? null,
      skills_disabled: session.skillsDisabled ? 1 : 0,
      kind: session.kind === 'brainstorm' ? 'brainstorm' : 'chat',
      created_at: session.createdAt,
      updated_at: session.updatedAt,
    });
  }

  private mapSessionRow(row: {
    id: string;
    title: string;
    claude_session_id: string | null;
    openai_thread_id: string | null;
    status: string;
    cwd: string | null;
    mounted_paths: string;
    allowed_tools: string;
    memory_enabled: number;
    model: string | null;
    provider?: string | null;
    model_locked?: number | null;
    division?: string | null;
    hub_project_id?: string | null;
    hub_project_name?: string | null;
    launchpad_project_id?: number | null;
    launchpad_project_name?: string | null;
    folder_id?: string | null;
    folder_name?: string | null;
    project_canonical_key?: string | null;
    client_name?: string | null;
    client_project_ids?: string | null;
    pinned?: number | null;
    collab_room_id?: string | null;
    collab_role?: string | null;
    skills_disabled?: number | null;
    kind?: string | null;
    created_at: number;
    updated_at: number;
  }): Session {
    let mountedPaths;
    try {
      mountedPaths = JSON.parse(row.mounted_paths);
    } catch (e) {
      logError('[SessionManager] Failed to parse mounted_paths:', e);
      mountedPaths = [];
    }

    let allowedTools;
    try {
      allowedTools = JSON.parse(row.allowed_tools);
    } catch (e) {
      logError('[SessionManager] Failed to parse allowed_tools:', e);
      allowedTools = [];
    }

    const divisionFields = normalizeSessionDivision({
      division: parseDivisionKind(row.division),
      hubProjectId: row.hub_project_id,
      hubProjectName: row.hub_project_name,
      launchpadProjectId: row.launchpad_project_id,
      launchpadProjectName: row.launchpad_project_name,
      folderId: row.folder_id,
      folderName: row.folder_name,
      canonicalKey: row.project_canonical_key,
      clientName: row.client_name,
      clientProjectIds: row.client_project_ids,
    });

    if (row.kind === 'brainstorm') {
      rememberAutoApproveToolPermissions(row.id);
    }

    return {
      id: row.id,
      title: row.title,
      claudeSessionId: row.claude_session_id || undefined,
      openaiThreadId: row.openai_thread_id || undefined,
      status: row.status as Session['status'],
      cwd: row.cwd || undefined,
      mountedPaths,
      allowedTools,
      memoryEnabled: row.memory_enabled === 1,
      model: row.model || undefined,
      provider: row.provider || undefined,
      modelLocked: row.model_locked === 1 || undefined,
      division: divisionFields.division,
      hubProjectId: divisionFields.hubProjectId,
      hubProjectName: divisionFields.hubProjectName,
      launchpadProjectId: divisionFields.launchpadProjectId,
      launchpadProjectName: divisionFields.launchpadProjectName,
      folderId: divisionFields.folderId,
      folderName: divisionFields.folderName,
      canonicalKey: divisionFields.canonicalKey,
      clientName: divisionFields.clientName,
      clientProjectIds: divisionFields.clientProjectIds,
      pinned: row.pinned === 1,
      collabRoomId: row.collab_room_id || null,
      collabRole:
        row.collab_role === 'owner' || row.collab_role === 'member' ? row.collab_role : null,
      autoApproveToolPermissions:
        row.kind === 'brainstorm' || sessionAutoApprovesToolPermissions(row.id) || undefined,
      skillsDisabled: row.skills_disabled === 1 || undefined,
      kind: row.kind === 'brainstorm' ? 'brainstorm' : 'chat',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  // Load session from ephemeral map or database
  private loadSession(sessionId: string): Session | null {
    const ephemeral = this.ephemeralSessions.get(sessionId);
    if (ephemeral) {
      return { ...ephemeral };
    }
    const row = this.db.sessions.get(sessionId);
    if (!row) return null;
    return this.mapSessionRow(row);
  }

  /**
   * Existence check used by RemoteManager's stale-binding probe: a session may
   * be deleted from the desktop UI while a channel binding still points at it.
   */
  hasSession(sessionId: string): boolean {
    return Boolean(this.loadSession(sessionId));
  }

  // List all sessions (persisted + live ephemeral)
  listSessions(): Session[] {
    const persisted = this.db.sessions.getAll().map((row) => this.mapSessionRow(row));
    const ephemeral = Array.from(this.ephemeralSessions.values()).map((session) => ({
      ...session,
    }));
    // Ephemeral first so open incognito chats stay visible after session.list refresh
    return [...ephemeral, ...persisted];
  }

  /** Public session lookup for export/import and other callers. */
  getSession(sessionId: string): Session | null {
    return this.loadSession(sessionId);
  }

  updateSessionCollab(
    sessionId: string,
    collab: { collabRoomId: string | null; collabRole: 'owner' | 'member' | null }
  ): void {
    const session = this.loadSession(sessionId);
    if (!session) return;
    session.collabRoomId = collab.collabRoomId;
    session.collabRole = collab.collabRole;
    session.updatedAt = Date.now();
    this.saveSession(session);
    this.sendToRenderer({
      type: 'session.update',
      payload: {
        sessionId,
        updates: {
          collabRoomId: collab.collabRoomId,
          collabRole: collab.collabRole,
        },
      },
    });
  }

  /** Create a local session shell for a joined shared room. */
  createJoinedCollabSession(input: { title: string; roomId: string; role: 'member' }): Session {
    const session = this.createSession(input.title, undefined, undefined, true);
    session.collabRoomId = input.roomId;
    session.collabRole = input.role;
    this.saveSession(session);
    this.sendToRenderer({
      type: 'session.update',
      payload: {
        sessionId: session.id,
        updates: session,
      },
    });
    this.sendToRenderer({
      type: 'session.list',
      payload: { sessions: this.listSessions() },
    });
    return session;
  }

  searchChats(
    query: string,
    limit?: number,
    options?: {
      scope?: ChatSearchScope;
      activeDivision?: ActiveDivision | null;
    }
  ): ChatSearchHit[] {
    const hits = this.db.chatSearch.search(query, limit);
    if (!options?.activeDivision || options.scope === 'all') {
      return hits;
    }
    return filterChatSearchHitsByDivision(
      hits,
      options.activeDivision,
      options.scope ?? 'workspace'
    );
  }

  /**
   * Import a portable chat payload as a new local session.
   * Clears provider resume IDs so the agent cold-starts from message history.
   */
  importSessionFromPayload(
    payload: ChatExportPayload,
    attachmentFiles: Map<string, Buffer>,
    options: SessionImportOptions = {}
  ): Session {
    const envCwd = process.env.YORK_IE_WORKDIR || process.env.WORKDIR || process.env.DEFAULT_CWD;
    const effectiveCwd = options.cwd || configStore.get('defaultWorkdir') || envCwd || undefined;

    const session = this.createSession(
      payload.session.title || 'Imported chat',
      effectiveCwd,
      payload.session.allowedTools,
      payload.session.memoryEnabled,
      {
        model: payload.session.model,
        ...divisionArgsForImport(payload, options.division),
      }
    );
    // Never carry exporter resume IDs; continue uses DB history preamble.
    session.claudeSessionId = undefined;
    session.openaiThreadId = undefined;
    session.status = 'idle';
    session.pinned = false;

    this.saveSession(session);
    this.writeImportedHistory(session, payload, attachmentFiles, false);

    log(
      '[SessionManager] Imported session',
      session.id,
      'with',
      this.messageCache.get(session.id)?.length ?? 0,
      'messages'
    );
    return session;
  }

  /**
   * Restore a backup chat under its original id.
   * Chats that already exist are left untouched.
   */
  restoreSessionFromPayload(
    payload: ChatExportPayload,
    attachmentFiles: Map<string, Buffer>,
    options: SessionImportOptions = {}
  ): { session: Session; skipped: boolean } {
    const sourceId = payload.session.id?.trim() ?? '';
    const canRestoreId = /^[a-zA-Z0-9._:-]{1,128}$/.test(sourceId);
    if (!canRestoreId) {
      return {
        session: this.importSessionFromPayload(payload, attachmentFiles, options),
        skipped: false,
      };
    }

    const existing = this.loadSession(sourceId);
    if (existing) {
      return { session: existing, skipped: true };
    }

    const envCwd = process.env.YORK_IE_WORKDIR || process.env.WORKDIR || process.env.DEFAULT_CWD;
    const effectiveCwd = options.cwd || configStore.get('defaultWorkdir') || envCwd || undefined;
    const session = this.createSession(
      payload.session.title || 'Imported chat',
      effectiveCwd,
      payload.session.allowedTools,
      payload.session.memoryEnabled,
      {
        id: sourceId,
        model: payload.session.model,
        ...divisionArgsForImport(payload, options.division),
        kind: payload.session.kind === 'brainstorm' ? 'brainstorm' : 'chat',
      }
    );
    session.claudeSessionId = undefined;
    session.openaiThreadId = undefined;
    session.collabRoomId = null;
    session.collabRole = null;
    session.status = 'idle';
    session.pinned = payload.session.pinned === true;
    if (typeof payload.session.createdAt === 'number') {
      session.createdAt = payload.session.createdAt;
    }
    if (typeof payload.session.updatedAt === 'number') {
      session.updatedAt = payload.session.updatedAt;
    }

    this.saveSession(session);
    this.writeImportedHistory(session, payload, attachmentFiles, true);
    log(
      '[SessionManager] Restored session',
      session.id,
      'with',
      this.messageCache.get(session.id)?.length ?? 0,
      'messages'
    );
    return { session, skipped: false };
  }

  private writeImportedHistory(
    session: Session,
    payload: ChatExportPayload,
    attachmentFiles: Map<string, Buffer>,
    preserveMessageIds: boolean
  ): void {
    const tmpDir = this.ensureSessionTmpDir(session);
    const importedMessages: Message[] = [];
    const usedMessageIds = new Set<string>();

    for (const original of payload.messages) {
      if (!original || typeof original !== 'object') continue;
      const requestedId = typeof original.id === 'string' ? original.id.trim() : '';
      const idIsFree =
        Boolean(requestedId) &&
        !usedMessageIds.has(requestedId) &&
        !this.db.messages.getById?.(requestedId);
      const messageId = preserveMessageIds && idIsFree ? requestedId : uuidv4();
      usedMessageIds.add(messageId);

      const content = this.stageImportedAttachments(
        Array.isArray(original.content) ? original.content : [],
        attachmentFiles,
        tmpDir
      );

      const message: Message = {
        id: messageId,
        sessionId: session.id,
        role: original.role === 'assistant' || original.role === 'system' ? original.role : 'user',
        content,
        timestamp: typeof original.timestamp === 'number' ? original.timestamp : Date.now(),
        tokenUsage: original.tokenUsage,
        executionTimeMs: original.executionTimeMs,
        api: original.api,
        provider: original.provider,
        model: original.model,
      };

      this.db.messages.create({
        id: message.id,
        session_id: message.sessionId,
        role: message.role,
        content: JSON.stringify(message.content),
        timestamp: message.timestamp,
        token_usage: message.tokenUsage ? JSON.stringify(message.tokenUsage) : null,
        execution_time_ms: message.executionTimeMs ?? null,
      });
      importedMessages.push(message);
    }

    this.messageCache.set(session.id, importedMessages);

    for (const original of payload.traceSteps) {
      if (!original || typeof original !== 'object') continue;
      const step: TraceStep = {
        id: uuidv4(),
        type:
          original.type === 'thinking' ||
          original.type === 'text' ||
          original.type === 'tool_call' ||
          original.type === 'tool_result'
            ? original.type
            : 'text',
        status:
          original.status === 'pending' ||
          original.status === 'running' ||
          original.status === 'completed' ||
          original.status === 'error'
            ? original.status
            : 'completed',
        title: typeof original.title === 'string' ? original.title : 'Step',
        content: original.content,
        toolName: original.toolName,
        toolInput: original.toolInput,
        toolOutput: original.toolOutput,
        isError: original.isError,
        timestamp: typeof original.timestamp === 'number' ? original.timestamp : Date.now(),
        duration: original.duration,
      };
      this.saveTraceStep(session.id, step);
    }
  }

  private stageImportedAttachments(
    content: ContentBlock[],
    attachmentFiles: Map<string, Buffer>,
    tmpDir: string
  ): ContentBlock[] {
    const result: ContentBlock[] = [];
    for (const block of content) {
      if (block.type !== 'file_attachment') {
        result.push(block);
        continue;
      }
      const fileBlock = block as FileAttachmentContent;
      const basename = path.basename(fileBlock.relativePath || fileBlock.filename || '');
      const candidates = [
        basename,
        fileBlock.filename,
        path.basename(fileBlock.relativePath || ''),
      ].filter((v): v is string => Boolean(v && v.trim()));

      let buffer: Buffer | undefined;
      for (const key of candidates) {
        const found = attachmentFiles.get(key);
        if (found) {
          buffer = found;
          break;
        }
      }
      if (!buffer && fileBlock.inlineDataBase64) {
        buffer = Buffer.from(fileBlock.inlineDataBase64, 'base64');
      }

      if (!buffer) {
        logWarn(
          '[SessionManager] Imported message missing attachment file:',
          fileBlock.filename || fileBlock.relativePath
        );
        // Keep metadata chip so the conversation still reads coherently
        result.push({
          ...fileBlock,
          relativePath: fileBlock.relativePath || `.tmp/${fileBlock.filename || 'missing'}`,
          inlineDataBase64: undefined,
        });
        continue;
      }

      const destFilename = basename || fileBlock.filename || `attachment-${Date.now()}`;
      const safeName = path.basename(destFilename) || `attachment-${Date.now()}`;
      let destPath = path.join(tmpDir, safeName);
      if (fs.existsSync(destPath)) {
        const ext = path.extname(safeName);
        const stem = path.basename(safeName, ext);
        destPath = path.join(tmpDir, `${stem}-${uuidv4().slice(0, 8)}${ext}`);
      }
      fs.writeFileSync(destPath, buffer);
      const rest = { ...fileBlock };
      delete rest.inlineDataBase64;
      result.push({
        ...rest,
        filename: fileBlock.filename || path.basename(destPath),
        relativePath: path.join('.tmp', path.basename(destPath)),
        size: buffer.length,
      });
    }
    return result;
  }

  // Continue an existing session
  async continueSession(
    sessionId: string,
    prompt: string,
    content?: ContentBlock[],
    options?: { broadcastUserMessage?: boolean }
  ): Promise<void> {
    log('[SessionManager] Continuing session:', sessionId);

    const session = this.loadSession(sessionId);
    if (!session) {
      throw new SessionNotFoundError(sessionId);
    }

    this.collabHooks?.assertCanPrompt?.(sessionId);
    this.enqueuePrompt(session, prompt, content, options);
  }

  /**
   * Replace the latest user prompt. Drops that message and everything after it,
   * clears the cached agent session so the next turn rebuilds history from what
   * remains, then queues the edited prompt.
   */
  async editLastPrompt(
    sessionId: string,
    prompt: string,
    content?: ContentBlock[],
    options?: { broadcastUserMessage?: boolean }
  ): Promise<void> {
    log('[SessionManager] Editing last prompt:', sessionId);

    const session = this.loadSession(sessionId);
    if (!session) {
      throw new SessionNotFoundError(sessionId);
    }

    const queued = this.promptQueues.get(sessionId);
    if (this.activeSessions.has(sessionId) || (queued && queued.length > 0)) {
      throw new Error('Session is busy');
    }

    this.collabHooks?.assertCanPrompt?.(sessionId);
    this.truncateFromLastUserMessage(sessionId);
    this.agentRunner?.clearSdkSession?.(sessionId);
    this.enqueuePrompt(session, prompt, content, options);
  }

  /** Delete the last user message and every message after it. */
  private truncateFromLastUserMessage(sessionId: string): void {
    const messages = this.getMessages(sessionId);
    let lastUserIndex = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === 'user') {
        lastUserIndex = i;
        break;
      }
    }
    if (lastUserIndex < 0) return;

    const removed = messages.slice(lastUserIndex);
    const isIncognito = this.ephemeralSessions.has(sessionId);
    if (!isIncognito) {
      for (const message of removed) {
        this.db.messages.delete(message.id);
      }
    }
    this.messageCache.set(sessionId, messages.slice(0, lastUserIndex));
  }

  async startImageSession(
    title: string,
    prompt: string,
    modelId: string,
    cwd?: string,
    allowedTools?: string[],
    content?: ContentBlock[],
    memoryEnabled?: boolean,
    options?: {
      division?: SessionDivisionFields['division'];
      hubProjectId?: string | null;
      hubProjectName?: string | null;
      launchpadProjectId?: number | null;
      launchpadProjectName?: string | null;
      folderId?: string | null;
      folderName?: string | null;
      canonicalKey?: string | null;
      clientName?: string | null;
      clientProjectIds?: string | null;
      incognito?: boolean;
      autoApproveToolPermissions?: boolean;
      skillsDisabled?: boolean;
    }
  ): Promise<Session> {
    const isIncognito = options?.incognito === true;
    log('[SessionManager] Starting image session:', title, isIncognito ? '(incognito)' : '');

    const session = this.createSession(
      isIncognito ? title || 'Incognito' : title,
      cwd,
      allowedTools,
      isIncognito ? false : memoryEnabled,
      options
    );

    if (session.incognito) {
      this.ephemeralSessions.set(session.id, session);
      this.messageCache.set(session.id, []);
    } else {
      this.saveSession(session);
    }

    void this.runImageTurn(session.id, prompt, content, modelId).catch((err) =>
      logError('[SessionManager] Image turn failed for new session:', err)
    );
    return session;
  }

  async runImageTurn(
    sessionId: string,
    prompt: string,
    content?: ContentBlock[],
    modelId?: string
  ): Promise<void> {
    const session = this.loadSession(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    if (!modelId?.trim()) {
      throw new Error('Image model is required');
    }

    this.collabHooks?.assertCanPrompt?.(sessionId);

    if (this.activeSessions.has(sessionId)) {
      throw new Error('Session is busy');
    }

    const controller = new AbortController();
    this.activeSessions.set(sessionId, controller);
    this.updateSessionStatus(sessionId, 'running');

    const normalizedPrompt = prompt.trim();
    const existingMessages = this.getMessages(sessionId);

    try {
      let messageContent: ContentBlock[] =
        content && content.length > 0
          ? content
          : [{ type: 'text', text: normalizedPrompt } as TextContent];

      messageContent = await this.processFileAttachments(session, messageContent);

      const userMessage: Message = {
        id: uuidv4(),
        sessionId: session.id,
        role: 'user',
        content: messageContent,
        timestamp: Date.now(),
      };
      this.saveMessage(userMessage);

      const followUp = prepareImageFollowUp({
        prompt: normalizedPrompt,
        content: messageContent,
        priorMessages: existingMessages,
      });

      const result = await runGptImageGeneration({
        modelId: modelId.trim(),
        prompt: followUp.prompt,
        content: followUp.content,
        sessionId: session.id,
        signal: controller.signal,
      });

      const assistantMessage: Message = {
        id: uuidv4(),
        sessionId: session.id,
        role: 'assistant',
        content: [
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: result.mediaType,
              data: result.base64,
            },
          },
        ],
        timestamp: Date.now(),
      };
      this.saveMessage(assistantMessage);
      this.sendToRenderer({
        type: 'stream.message',
        payload: { sessionId: session.id, message: assistantMessage },
      });

      if (!session.incognito) {
        this.runSessionTitleGeneration(session, normalizedPrompt, existingMessages).catch((err) =>
          logCtxError('[SessionManager] Title generation failed:', err)
        );
      } else if (existingMessages.length === 0) {
        const localTitle = succinctTitleFromPrompt(normalizedPrompt);
        if (localTitle && localTitle !== session.title) {
          this.updateSessionTitle(session.id, localTitle);
          session.title = localTitle;
        }
      }
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      const errorText = error instanceof Error ? error.message : 'Unknown error';
      const assistantMessage: Message = {
        id: uuidv4(),
        sessionId: session.id,
        role: 'assistant',
        content: [{ type: 'text', text: `**Error**: ${errorText}` }],
        timestamp: Date.now(),
      };
      this.saveMessage(assistantMessage);
      this.sendToRenderer({
        type: 'stream.message',
        payload: { sessionId: session.id, message: assistantMessage },
      });
      this.sendToRenderer({
        type: 'error',
        payload: { message: errorText },
      });
    } finally {
      const aborted = controller.signal.aborted;
      this.activeSessions.delete(sessionId);
      this.updateSessionStatus(sessionId, 'idle');
      if (this.extensionManager && !aborted) {
        this.extensionManager
          .afterSessionRun({
            session,
            prompt: normalizedPrompt,
            messages: this.getMessages(session.id),
            suppressCompletionNotice: false,
          })
          .catch((error) =>
            logCtxError('[SessionManager] Image-turn notification hook failed:', error)
          );
      }
    }
  }

  async generateSessionTitleFromPrompt(prompt: string): Promise<string> {
    const normalizedPrompt = prompt.trim();
    if (!normalizedPrompt) {
      return 'New Session';
    }

    const generated = await this.withTimeout(
      this.generateTitleWithConfig(buildTitlePrompt(normalizedPrompt)),
      TITLE_GENERATION_TIMEOUT_MS,
      'session-title-preview'
    );
    const normalizedGenerated = normalizeGeneratedTitle(generated, normalizedPrompt);
    if (normalizedGenerated && !isEchoTitle(normalizedPrompt, normalizedGenerated)) {
      return normalizedGenerated;
    }
    return succinctTitleFromPrompt(normalizedPrompt);
  }

  async generateScheduledTaskTitle(prompt: string): Promise<string> {
    const sessionTitle = await this.generateSessionTitleFromPrompt(prompt);
    return buildScheduledTaskTitle(sessionTitle);
  }

  /**
   * Ensure sandbox is initialized for the session's workspace
   */
  private async ensureSandboxInitialized(session: Session): Promise<void> {
    if (!session.cwd) {
      log('[SessionManager] No workspace directory, skipping sandbox init');
      return;
    }

    // Check if already initialized with this exact workspace
    if (this.sandboxAdapter.initialized && this.sandboxAdapter.workspacePath === session.cwd) {
      return;
    }

    // Check if initialization is already in progress
    const existingPromise = this.sandboxInitPromises.get(session.cwd);
    if (existingPromise) {
      await existingPromise;
      return;
    }

    // Initialize sandbox with workspace
    const initPromise = initializeSandbox({
      workspacePath: session.cwd,
      mainWindow: null, // Will show dialogs globally
    }).then(() => {
      /* void */
    });

    this.sandboxInitPromises.set(session.cwd, initPromise);

    try {
      await initPromise;
      log('[SessionManager] Sandbox initialized for workspace:', session.cwd);
      log('[SessionManager] Sandbox mode:', this.sandboxAdapter.mode);
    } catch (error) {
      logError('[SessionManager] Failed to initialize sandbox:', error);
      this.sendToRenderer({
        type: 'error',
        payload: {
          message: `Failed to initialize sandbox: ${error instanceof Error ? error.message : String(error)}`,
        },
      });
      // Continue anyway - sandbox adapter will fallback to native
    } finally {
      this.sandboxInitPromises.delete(session.cwd);
    }
  }

  // Helper: Copy files to session's .tmp directory and sync to sandbox if needed
  private async processFileAttachments(
    session: Session,
    content: ContentBlock[],
    /** Receives one promise per non-image file being indexed into the chat's sources. */
    knowledgeIndexing?: Promise<unknown>[]
  ): Promise<ContentBlock[]> {
    const knowledgeBase = this.knowledgeBaseFor(session);
    const processedContent: ContentBlock[] = [];
    const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
    const mimeByExt: Record<string, 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp'> = {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      gif: 'image/gif',
      webp: 'image/webp',
    };

    for (const block of content) {
      if (block.type === 'file_attachment') {
        const fileBlock = block as FileAttachmentContent;

        try {
          const tmpDir = this.ensureSessionTmpDir(session);

          // Get source file path from the file attachment
          const sourcePath = (fileBlock.relativePath || '').trim(); // This is the full path from Electron
          // IMPORTANT: Use path.basename() to extract only the filename, not the full path
          const fallbackFilename = fileBlock.filename || sourcePath || `attachment-${Date.now()}`;
          const destFilename = path.basename(fallbackFilename);
          if (!destFilename) continue;
          const destPath = path.join(tmpDir, destFilename);
          let actualSize = 0;

          // Copy file to .tmp directory
          if (sourcePath && fs.existsSync(sourcePath)) {
            fs.copyFileSync(sourcePath, destPath);

            // Get actual file size
            const stats = fs.statSync(destPath);
            actualSize = stats.size;

            log(
              '[SessionManager] Copied file:',
              sourcePath,
              '->',
              destPath,
              `(${actualSize} bytes)`
            );
          } else if (fileBlock.inlineDataBase64) {
            const buffer = Buffer.from(fileBlock.inlineDataBase64, 'base64');
            fs.writeFileSync(destPath, buffer);
            actualSize = buffer.length;
            log('[SessionManager] Wrote file from inline data:', destPath, `(${actualSize} bytes)`);
          } else {
            logError(
              '[SessionManager] Source file not found and inline data missing:',
              sourcePath || '(empty path)'
            );
            // Skip this file attachment
            continue;
          }

          // If sandbox is already initialized, sync the file to sandbox as well
          // This handles the case where user attaches files in subsequent messages
          const sandboxPath = SandboxSync.getSandboxPath(session.id);
          if (sandboxPath) {
            const sandboxRelativePath = `.tmp/${destFilename}`;
            log('[SessionManager] Syncing attached file to sandbox:', sandboxRelativePath);
            const syncResult = await SandboxSync.syncFileToSandbox(
              session.id,
              destPath,
              sandboxRelativePath
            );
            if (syncResult.success) {
              log('[SessionManager] File synced to sandbox:', syncResult.sandboxPath);
            } else {
              logError('[SessionManager] Failed to sync file to sandbox:', syncResult.error);
              // Continue anyway - file is in Windows .tmp, agent might still work via /mnt/
            }
          } else {
            // Check for Lima sandbox
            const { LimaSync } = await import('../sandbox/lima-sync');
            const limaSandboxPath = LimaSync.getSandboxPath(session.id);
            if (limaSandboxPath) {
              const sandboxRelativePath = `.tmp/${destFilename}`;
              log('[SessionManager] Syncing attached file to Lima sandbox:', sandboxRelativePath);
              const syncResult = await LimaSync.syncFileToSandbox(
                session.id,
                destPath,
                sandboxRelativePath
              );
              if (syncResult.success) {
                log('[SessionManager] File synced to Lima sandbox:', syncResult.sandboxPath);
              } else {
                logError('[SessionManager] Failed to sync file to Lima sandbox:', syncResult.error);
                // Continue anyway - file is in macOS .tmp, agent might still work via direct access
              }
            }
          }

          // Image attachments become ImageContent so the UI can show thumbnails
          // and the model receives vision input (instead of a filename-only chip).
          const ext = path.extname(destFilename).slice(1).toLowerCase();
          const declaredMime = (fileBlock.mimeType || '').toLowerCase();
          const mediaType =
            mimeByExt[ext] ||
            (declaredMime === 'image/jpeg' ||
            declaredMime === 'image/png' ||
            declaredMime === 'image/gif' ||
            declaredMime === 'image/webp'
              ? declaredMime
              : null);

          if (mediaType && IMAGE_EXTS.has(ext)) {
            const imageBuffer = fs.readFileSync(destPath);
            processedContent.push({
              type: 'image',
              source: {
                type: 'base64',
                media_type: mediaType,
                data: imageBuffer.toString('base64'),
              },
            });
            continue;
          }

          if (knowledgeBase) {
            const indexing = knowledgeBase
              .addFile({ scope: 'chat', scopeId: session.id }, destPath, {
                title: destFilename,
                originPath: sourcePath && fs.existsSync(sourcePath) ? sourcePath : destPath,
                mimeType: fileBlock.mimeType,
              })
              .catch((error) =>
                logError('[SessionManager] Knowledge base indexing failed:', destFilename, error)
              );
            knowledgeIndexing?.push(indexing);
          }

          // Update the content block with the new relative path and actual size
          const relativePathFromCwd = path.join('.tmp', destFilename);
          const restFileBlock = { ...fileBlock };
          delete restFileBlock.inlineDataBase64;
          processedContent.push({
            ...restFileBlock,
            relativePath: relativePathFromCwd,
            size: actualSize,
          });
        } catch (error) {
          logError('[SessionManager] Error copying file:', error);
          this.sendToRenderer({
            type: 'error',
            payload: {
              message: `Failed to process file attachment: ${error instanceof Error ? error.message : String(error)}`,
            },
          });
          // Skip this file attachment
        }
      } else {
        // Keep other content blocks as-is
        processedContent.push(block);
      }
    }

    return processedContent;
  }

  // Process a prompt using CoworkAgentRunner
  private async processPrompt(
    session: Session,
    prompt: string,
    content?: ContentBlock[],
    options?: { broadcastUserMessage?: boolean }
  ): Promise<void> {
    const traceId = generateTraceId();
    return runWithLogContext(
      { sessionId: session.id, traceId, incognito: session.incognito === true },
      async () => {
        logCtx('[SessionManager] Processing prompt for session:', session.id, 'traceId:', traceId);
        if (this.pendingLiveUserDelivery.delete(session.id)) {
          this.sendToRenderer({
            type: 'stream.userDelivered',
            payload: { sessionId: session.id },
          });
        }
        logCtx(
          '[SessionManager] Received content:',
          content
            ? JSON.stringify(
                content.map((c) => ({
                  type: c.type,
                  hasData: !!(c as { source?: { data?: unknown } }).source?.data,
                }))
              )
            : 'none'
        );

        this.healSessionCwd(session);

        // Ensure sandbox is initialized for this workspace
        await this.ensureSandboxInitialized(session);

        let completionPrompt = prompt;
        try {
          // Use provided content blocks or fall back to simple text
          let messageContent: ContentBlock[] =
            content && content.length > 0
              ? content
              : [{ type: 'text', text: prompt } as TextContent];

          // Process file attachments - copy to .tmp directory
          const knowledgeBase = this.knowledgeBaseFor(session);
          const knowledgeIndexing: Promise<unknown>[] = [];
          messageContent = await this.processFileAttachments(
            session,
            messageContent,
            knowledgeIndexing
          );

          logCtx(
            '[SessionManager] Final message content types:',
            messageContent.map((c) => c.type)
          );

          // Build enhanced prompt with file information
          let enhancedPrompt = prompt;
          const fileAttachments = messageContent.filter(
            (c) => c.type === 'file_attachment'
          ) as FileAttachmentContent[];
          if (fileAttachments.length > 0) {
            const hasPdf = fileAttachments.some((f) => f.filename.toLowerCase().endsWith('.pdf'));
            const fileInfo = fileAttachments
              .map(
                (f) =>
                  `- ${f.filename} (${(f.size / 1024).toFixed(1)} KB) at path: ${f.relativePath}`
              )
              .join('\n');
            const readHint = knowledgeBase
              ? "[Attached files - saved to this chat's knowledge sources (sources_search / sources_read work on later turns too); the Read tool also works on these paths]:"
              : hasPdf
                ? '[Attached files - use Read tool to access them. PDFs return extracted text, not raw binary]:'
                : '[Attached files - use Read tool to access them]:';
            enhancedPrompt = `${enhancedPrompt}\n\n${readHint}\n${fileInfo}`;
            logCtx('[SessionManager] Enhanced prompt with file info:', enhancedPrompt);
          }

          const meetingAttachments = messageContent.filter(
            (c) => c.type === 'meeting_attachment'
          ) as MeetingAttachmentContent[];
          if (meetingAttachments.length > 0 && this.meetingService?.isChatReferenceAllowed()) {
            const meetingBlocks: string[] = [];
            for (const attachment of meetingAttachments) {
              const meeting = this.meetingService.get(attachment.meetingId);
              if (!meeting) {
                meetingBlocks.push(
                  `- Meeting "${attachment.title}" (${attachment.meetingId}) — not found`
                );
                continue;
              }
              meetingBlocks.push(
                this.meetingService.formatMeetingForPrompt(
                  meeting,
                  Boolean(attachment.includeTranscript)
                )
              );
            }
            if (meetingBlocks.length > 0) {
              enhancedPrompt = `${enhancedPrompt}\n\n[Attached meetings — use only for this request]:\n${meetingBlocks.join('\n\n')}`;
              logCtx('[SessionManager] Enhanced prompt with meeting attachments');
            }
          }

          const externalReferences = messageContent.filter(
            (c) => c.type === 'external_reference'
          ) as ExternalReferenceContent[];
          if (externalReferences.length > 0) {
            const referenceBlocks: string[] = [];
            for (const attachment of externalReferences) {
              try {
                const resolved = await resolveExternalReference(this.mcpManager, attachment, {
                  full: Boolean(knowledgeBase),
                });
                if (knowledgeBase && !resolved.error && resolved.text.trim()) {
                  knowledgeIndexing.push(
                    knowledgeBase
                      .addReference(
                        {
                          scope: 'chat',
                          scopeId: session.id,
                          source: attachment.source,
                          externalId: attachment.externalId,
                          title: resolved.title || attachment.title,
                          url: resolved.url || attachment.url,
                          meta: attachment.meta,
                        },
                        resolved.text
                      )
                      .catch((error) =>
                        logCtxError('[SessionManager] Knowledge base reference save failed:', error)
                      )
                  );
                }
                const header = [
                  attachment.source.toUpperCase(),
                  attachment.title,
                  resolved.url || attachment.url,
                ]
                  .filter(Boolean)
                  .join(' — ');
                const body = resolved.error
                  ? `(Could not load content: ${resolved.error})`
                  : (knowledgeBase ? capExternalReferenceText(resolved.text) : resolved.text) ||
                    '(No content returned)';
                referenceBlocks.push(`- ${header}\n${body}`);
              } catch (error) {
                referenceBlocks.push(
                  `- ${attachment.source.toUpperCase()} — ${attachment.title}\n(Could not load content: ${
                    error instanceof Error ? error.message : String(error)
                  })`
                );
              }
            }
            if (referenceBlocks.length > 0) {
              const referenceHint = knowledgeBase
                ? "[Attached references — also saved to this chat's knowledge sources]"
                : '[Attached references — use only for this request]';
              enhancedPrompt = `${enhancedPrompt}\n\n${referenceHint}:\n${referenceBlocks.join('\n\n')}`;
              logCtx('[SessionManager] Enhanced prompt with external references');
            }
          }

          // Let fresh attachments finish indexing so this turn's source list
          // includes them; large files keep indexing in the background.
          if (knowledgeIndexing.length > 0) {
            await Promise.race([
              Promise.allSettled(knowledgeIndexing),
              new Promise((resolve) => setTimeout(resolve, 15_000)),
            ]);
          }

          // Save user message to database for persistence
          const existingMessages = this.getMessages(session.id);
          const userMessage: Message = {
            id: uuidv4(),
            sessionId: session.id,
            role: 'user',
            content: messageContent, // Save full content including images and files
            timestamp: Date.now(),
          };
          this.saveMessage(userMessage);
          logCtx(
            '[SessionManager] User message saved:',
            userMessage.id,
            'with',
            messageContent.length,
            'content blocks'
          );
          // Main-process-initiated continues (loops, schedules) never go through the
          // renderer optimistic path — emit so the transcript shows the user turn.
          // UI-initiated continues already add the bubble; skip to avoid duplicates.
          if (options?.broadcastUserMessage) {
            this.sendToRenderer({
              type: 'stream.message',
              payload: { sessionId: session.id, message: userMessage },
            });
          }
          const messagesForContext = [...existingMessages, userMessage];

          // Update session model to match current config (may have changed since session creation),
          // unless this session pinned a model (e.g. scheduled tasks).
          if (!session.modelLocked) {
            const currentModel = configStore.get('model');
            if (currentModel && currentModel !== session.model) {
              session.model = currentModel;
              if (session.incognito) {
                const ephemeral = this.ephemeralSessions.get(session.id);
                if (ephemeral) {
                  ephemeral.model = currentModel;
                  ephemeral.updatedAt = Date.now();
                }
              } else {
                this.db.sessions.update(session.id, { model: currentModel });
              }
              this.sendToRenderer({
                type: 'session.update',
                payload: { sessionId: session.id, updates: { model: currentModel } },
              });
            }
          }

          // Run the agent
          const runOutcome = await this.agentRunner.run(
            session,
            enhancedPrompt,
            messagesForContext
          );

          if (runOutcome.kind === 'transient_interrupt') {
            const nextAttempt = (this.autoContinueAttempts.get(session.id) ?? 0) + 1;
            if (nextAttempt <= AUTO_CONTINUE_MAX_ATTEMPTS) {
              this.autoContinueAttempts.set(session.id, nextAttempt);
              logCtx(
                `[SessionManager] Transient ${runOutcome.reason} — auto-continue ${nextAttempt}/${AUTO_CONTINUE_MAX_ATTEMPTS}`
              );
              const resumeNotice: Message = {
                id: uuidv4(),
                sessionId: session.id,
                role: 'assistant',
                content: [
                  {
                    type: 'text',
                    text: buildTransientInterruptSoftMessage(
                      nextAttempt,
                      AUTO_CONTINUE_MAX_ATTEMPTS
                    ),
                  },
                ],
                timestamp: Date.now(),
              };
              this.saveMessage(resumeNotice);
              this.sendToRenderer({
                type: 'stream.message',
                payload: { sessionId: session.id, message: resumeNotice },
              });
              // Silent queue item — no user bubble; processQueue picks it up next.
              this.enqueuePrompt(
                session,
                buildAutoContinuePrompt(nextAttempt, AUTO_CONTINUE_MAX_ATTEMPTS),
                undefined,
                { broadcastUserMessage: false }
              );
            } else {
              this.autoContinueAttempts.delete(session.id);
              logCtx(
                `[SessionManager] Transient ${runOutcome.reason} — auto-continue exhausted (${AUTO_CONTINUE_MAX_ATTEMPTS})`
              );
              const exhaustedMsg: Message = {
                id: uuidv4(),
                sessionId: session.id,
                role: 'assistant',
                content: [{ type: 'text', text: HOST_TIMEOUT_EXHAUSTED_MESSAGE }],
                timestamp: Date.now(),
              };
              this.saveMessage(exhaustedMsg);
              this.sendToRenderer({
                type: 'stream.message',
                payload: { sessionId: session.id, message: exhaustedMsg },
              });
            }
          } else {
            this.autoContinueAttempts.delete(session.id);
          }

          completionPrompt = enhancedPrompt;

          // Title generation is no longer concurrent with the first turn, to avoid competing with the main request for the same upstream quota/channel and feeling slower.
          // Incognito: skip LLM title generation; keep the local succinct title only.
          if (!session.incognito) {
            this.runSessionTitleGeneration(session, prompt, existingMessages).catch((err) =>
              logCtxError('[SessionManager] Title generation failed:', err)
            );
          } else if (existingMessages.length === 0) {
            const localTitle = succinctTitleFromPrompt(prompt);
            if (localTitle && localTitle !== session.title) {
              this.updateSessionTitle(session.id, localTitle);
              session.title = localTitle;
            }
          }
        } catch (error) {
          logCtxError('[SessionManager] Error processing prompt:', error);
          const errorText = error instanceof Error ? error.message : 'Unknown error';
          const alreadyReportedToUser = Boolean(
            error &&
            typeof error === 'object' &&
            (error as { alreadyReportedToUser?: boolean }).alreadyReportedToUser
          );
          if (!alreadyReportedToUser) {
            const assistantMessage: Message = {
              id: uuidv4(),
              sessionId: session.id,
              role: 'assistant',
              content: [{ type: 'text', text: `**Error**: ${errorText}` }],
              timestamp: Date.now(),
            };
            this.saveMessage(assistantMessage);
            this.sendToRenderer({
              type: 'stream.message',
              payload: { sessionId: session.id, message: assistantMessage },
            });
          }
          this.sendToRenderer({
            type: 'error',
            payload: { message: errorText },
          });
        }

        if (this.extensionManager) {
          const aborted = this.activeSessions.get(session.id)?.signal.aborted === true;
          const queued = (this.promptQueues.get(session.id)?.length ?? 0) > 0;
          this.extensionManager
            .afterSessionRun({
              session,
              prompt: completionPrompt,
              messages: this.getMessages(session.id),
              suppressCompletionNotice: aborted || queued,
            })
            .catch((error) =>
              logCtxError('[SessionManager] Runtime extension post-run hook failed:', error)
            );
        }
      }
    ); // end runWithLogContext
  }

  private async runSessionTitleGeneration(
    session: Session,
    prompt: string,
    existingMessages: Message[]
  ): Promise<void> {
    const token = Symbol(`title:${session.id}`);
    this.titleGenerationTokens.set(session.id, token);
    const shouldAbort = () => {
      if (this.titleGenerationTokens.get(session.id) !== token) {
        return true;
      }
      return !this.db.sessions.get(session.id);
    };
    const userMessageCount =
      existingMessages.filter((message) => message.role === 'user').length + 1;
    try {
      await maybeGenerateSessionTitle({
        sessionId: session.id,
        prompt,
        userMessageCount,
        currentTitle: session.title,
        hasAttempted: this.sessionTitleAttempts.has(session.id),
        generateTitle: async (titlePrompt) => {
          if (shouldAbort()) {
            return null;
          }
          const title = await this.withTimeout(
            this.generateTitleWithConfig(titlePrompt),
            TITLE_GENERATION_TIMEOUT_MS,
            session.id
          );
          return normalizeGeneratedTitle(title);
        },
        getLatestTitle: () => this.db.sessions.get(session.id)?.title ?? null,
        markAttempt: () => {
          this.sessionTitleAttempts.add(session.id);
        },
        updateTitle: async (title) => {
          if (shouldAbort()) {
            log('[SessionTitle] Skip update: session no longer active', session.id);
            return false;
          }
          const updated = this.updateSessionTitle(session.id, title);
          if (updated) {
            session.title = title;
          }
          return updated;
        },
        shouldAbort,
        log,
      });
    } catch (error) {
      logError('[SessionTitle] Unexpected error', session.id, error);
    } finally {
      if (this.titleGenerationTokens.get(session.id) === token) {
        this.titleGenerationTokens.delete(session.id);
      }
    }
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    sessionId: string
  ): Promise<T | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        logError('[SessionTitle] Generation timed out', { sessionId, timeoutMs });
        resolve(null);
      }, timeoutMs);
      promise
        .then((value) => {
          clearTimeout(timer);
          resolve(value);
        })
        .catch((error) => {
          clearTimeout(timer);
          logError('[SessionTitle] Generation rejected', { sessionId, error });
          resolve(null);
        });
    });
  }

  private async generateTitleWithConfig(titlePrompt: string): Promise<string | null> {
    const config = configStore.getAll();
    // Apple Local LLM is too small for title generation: it copies the
    // few-shot examples in buildTitlePrompt (a "hey" chat came back titled
    // "Time Zone Conversion"). Returning null makes the callers fall back
    // to the deterministic local succinct title from the first prompt.
    if (isAppleLlmSelection(config.provider, config.baseUrl, config.model)) {
      log('[SessionTitle] Skipping model title generation for Apple Local LLM');
      return null;
    }
    // Always use pi-ai SDK for title generation
    return normalizeGeneratedTitle(await generateTitleWithSdk(titlePrompt, config));
  }

  private enqueuePrompt(
    session: Session,
    prompt: string,
    content?: ContentBlock[],
    options?: { broadcastUserMessage?: boolean }
  ): void {
    const queue = this.promptQueues.get(session.id) || [];
    queue.push({ prompt, content, broadcastUserMessage: options?.broadcastUserMessage });
    this.promptQueues.set(session.id, queue);

    if (!this.activeSessions.has(session.id)) {
      this.processQueue(session).catch((err) => {
        logError('[SessionManager] Queue processing error:', err);
        this.sendToRenderer({
          type: 'error',
          payload: {
            message: `Failed to process message: ${err instanceof Error ? err.message : String(err)}`,
          },
        });
      });
    } else {
      log('[SessionManager] Session running, queued prompt:', session.id);
    }
  }

  private async processQueue(session: Session): Promise<void> {
    if (this.activeSessions.has(session.id)) return;

    const controller = new AbortController();
    this.activeSessions.set(session.id, controller);
    this.updateSessionStatus(session.id, 'running');

    try {
      // Outer loop: after the inner loop drains, re-check for items that
      // arrived while processPrompt was awaited. This keeps the session in
      // activeSessions the entire time, preventing enqueuePrompt from
      // spawning a duplicate processQueue during the gap that previously
      // existed between activeSessions.delete and the restart call.
      let shouldContinue = true;
      while (shouldContinue) {
        while (!controller.signal.aborted) {
          const queue = this.promptQueues.get(session.id);
          if (!queue || queue.length === 0) break;

          const item = queue.shift();
          if (!item) continue;

          const latestSession = this.loadSession(session.id);
          if (!latestSession) {
            log('[SessionManager] Session removed while processing queue:', session.id);
            return; // finally handles cleanup
          }

          await this.processPrompt(latestSession, item.prompt, item.content, {
            broadcastUserMessage: item.broadcastUserMessage,
          });

          if (controller.signal.aborted) return; // finally handles cleanup
        }

        // If aborted, exit immediately — finally handles cleanup.
        if (controller.signal.aborted) {
          shouldContinue = false;
          continue;
        }

        // Re-check: items may have been enqueued during the last processPrompt await.
        const pendingQueue = this.promptQueues.get(session.id);
        if (!pendingQueue || pendingQueue.length === 0) {
          shouldContinue = false;
          continue;
        }

        // Reload session before continuing with newly arrived prompts.
        const latestSession = this.loadSession(session.id);
        if (!latestSession) {
          this.promptQueues.delete(session.id);
          shouldContinue = false;
          continue;
        }
        session = latestSession;
        log('[SessionManager] Continuing queue with newly arrived prompts:', session.id);
      }
    } finally {
      // activeSessions is only deleted once the outer loop exits (abort or drain).
      this.activeSessions.delete(session.id);
      const queue = this.promptQueues.get(session.id);
      if (queue && queue.length === 0) {
        this.promptQueues.delete(session.id);
      }
      this.updateSessionStatus(session.id, 'idle');

      // Prompts enqueued while a Stop/abort was winding down would otherwise
      // sit orphaned (enqueue saw activeSessions and only queued). Restart.
      const leftover = this.promptQueues.get(session.id);
      if (leftover && leftover.length > 0 && !this.activeSessions.has(session.id)) {
        const latestSession = this.loadSession(session.id);
        if (latestSession) {
          log(
            '[SessionManager] Restarting queue after unwind with leftover prompts:',
            session.id,
            leftover.length
          );
          this.processQueue(latestSession).catch((err) => {
            logError('[SessionManager] Queue restart error:', err);
            this.sendToRenderer({
              type: 'error',
              payload: {
                message: `Failed to process message: ${err instanceof Error ? err.message : String(err)}`,
              },
            });
          });
        }
      }
    }
  }

  // Stop a running session
  stopSession(sessionId: string): void {
    log('[SessionManager] Stopping session:', sessionId);
    this.titleGenerationTokens.delete(sessionId);
    // Unblock AskUserQuestion first, then abort the pi agent so it does not
    // continue after a cancelled "proceed with assumptions" tool result.
    this.dismissSessionPermissions(sessionId);
    this.askUserQuestionExtension?.dismissSessionQuestions(sessionId, 'session stopped');
    this.sleepToolExtension?.dismissSessionSleeps(sessionId, 'session stopped');
    this.agentRunner.cancel(sessionId);
    // Cancel any pending sudo password requests for this session
    for (const [toolUseId, entry] of this.pendingSudoPasswords) {
      if (entry.sessionId === sessionId) {
        entry.resolve(null);
        this.pendingSudoPasswords.delete(toolUseId);
        this.sendToRenderer({ type: 'sudo.password.dismiss', payload: { toolUseId } });
      }
    }
    // Also abort any pending controller we tracked
    const controller = this.activeSessions.get(sessionId);
    if (controller) {
      controller.abort();
    }
    this.promptQueues.delete(sessionId);
    this.pendingLiveUserDelivery.delete(sessionId);
    this.autoContinueAttempts.delete(sessionId);
    // Preserve in-memory history for incognito — there is no DB to reload from.
    if (!this.ephemeralSessions.has(sessionId)) {
      this.messageCache.delete(sessionId);
    }
    this.updateSessionStatus(sessionId, 'idle');
  }

  /**
   * Remove a still-queued (not-yet-running) prompt by FIFO index.
   * Index 0 is the next prompt that will run when the current turn finishes.
   */
  removeQueuedPrompt(sessionId: string, queueIndex: number): boolean {
    const queue = this.promptQueues.get(sessionId);
    if (!queue || queueIndex < 0 || queueIndex >= queue.length) {
      log('[SessionManager] removeQueuedPrompt: index out of range', {
        sessionId,
        queueIndex,
        length: queue?.length ?? 0,
      });
      return false;
    }
    queue.splice(queueIndex, 1);
    if (queue.length === 0) {
      this.promptQueues.delete(sessionId);
    }
    log('[SessionManager] Removed queued prompt:', {
      sessionId,
      queueIndex,
      remaining: queue.length,
    });
    return true;
  }

  /**
   * Promote a queued follow-up into the live agent turn (steer), or prioritize
   * it to the front of the FIFO queue when steer is unavailable.
   *
   * Returns:
   * - `steered` — injected into the active turn via sendUserMessage(steer)
   * - `prioritized` — moved to front; runs after the current turn
   * - `missing` — no such queue index
   */
  steerQueuedPrompt(sessionId: string, queueIndex: number): 'steered' | 'prioritized' | 'missing' {
    const queue = this.promptQueues.get(sessionId);
    if (!queue || queueIndex < 0 || queueIndex >= queue.length) {
      log('[SessionManager] steerQueuedPrompt: index out of range', {
        sessionId,
        queueIndex,
        length: queue?.length ?? 0,
      });
      return 'missing';
    }

    const [item] = queue.splice(queueIndex, 1);
    if (!item) {
      return 'missing';
    }

    const steered =
      typeof this.agentRunner.steer === 'function' &&
      this.agentRunner.steer(sessionId, item.prompt, item.content);

    if (steered) {
      // Persist so history matches the optimistic UI bubble (processPrompt skipped).
      const messageContent: ContentBlock[] =
        item.content && item.content.length > 0
          ? item.content
          : [{ type: 'text', text: item.prompt }];
      const userMessage: Message = {
        id: uuidv4(),
        sessionId,
        role: 'user',
        content: messageContent,
        timestamp: Date.now(),
      };
      this.saveMessage(userMessage);
      if (queue.length === 0) {
        this.promptQueues.delete(sessionId);
      }
      log('[SessionManager] Steered queued prompt into live turn:', {
        sessionId,
        queueIndex,
        remaining: queue.length,
      });
      return 'steered';
    }

    // Can't inject mid-turn — run this prompt next when the current turn ends.
    queue.unshift(item);
    this.promptQueues.set(sessionId, queue);
    this.pendingLiveUserDelivery.add(sessionId);
    log('[SessionManager] Prioritized queued prompt (steer unavailable):', {
      sessionId,
      queueIndex,
      remaining: queue.length,
    });

    // If the session already went idle, kick the queue so the promoted item runs.
    if (!this.activeSessions.has(sessionId)) {
      const session = this.loadSession(sessionId);
      if (session) {
        this.processQueue(session).catch((err) => {
          logError('[SessionManager] Queue restart after prioritize error:', err);
        });
      }
    }
    return 'prioritized';
  }

  /** Resolve a pending AskUserQuestion from the renderer / remote channel. */
  handleQuestionResponse(questionId: string, answer: string): boolean {
    if (!this.askUserQuestionExtension) {
      logWarn('[SessionManager] No AskUserQuestion extension registered');
      return false;
    }
    return this.askUserQuestionExtension.handleQuestionResponse(questionId, answer);
  }

  /** Cancel a pending AskUserQuestion without treating it as a user answer. */
  cancelQuestion(questionId: string, reason: string): boolean {
    if (!this.askUserQuestionExtension) {
      return false;
    }
    return this.askUserQuestionExtension.cancelQuestion(questionId, reason);
  }

  /** User skipped an in-flight Sleep — resolve as sleep completed. */
  handleSleepSkip(sleepId: string): boolean {
    if (!this.sleepToolExtension) {
      logWarn('[SessionManager] No Sleep tool extension registered');
      return false;
    }
    return this.sleepToolExtension.skipSleep(sleepId);
  }

  // Delete a session
  async deleteSession(sessionId: string): Promise<void> {
    const existingSession = this.loadSession(sessionId);
    const wasIncognito = this.ephemeralSessions.has(sessionId);

    // Stop if running
    this.stopSession(sessionId);

    // Sync and cleanup sandbox if it exists for this session
    if (SandboxSync.hasSession(sessionId)) {
      log('[SessionManager] Cleaning up sandbox for session:', sessionId);
      try {
        await SandboxSync.syncAndCleanup(sessionId);
        log('[SessionManager] Sandbox cleanup complete for session:', sessionId);
      } catch (error) {
        logError('[SessionManager] Failed to cleanup sandbox:', error);
        // Continue with session deletion even if sandbox cleanup fails
      }
    }

    this.ephemeralSessions.delete(sessionId);
    if (!wasIncognito) {
      // Delete from database (messages will be deleted automatically via CASCADE)
      this.db.sessions.delete(sessionId);
    }
    this.messageCache.delete(sessionId);
    this.sessionTitleAttempts.delete(sessionId);
    this.titleGenerationTokens.delete(sessionId);
    if (this.agentRunner?.clearSdkSession) {
      this.agentRunner.clearSdkSession(sessionId);
    }
    if (this.extensionManager) {
      await this.extensionManager.onSessionDeleted({
        sessionId,
        session: existingSession,
      });
    }
    forgetSessionPermissions(sessionId);

    log('[SessionManager] Session deleted:', sessionId);
  }

  async batchDeleteSessions(sessionIds: string[]): Promise<void> {
    const sessionsById = new Map(
      sessionIds.map((sessionId) => [sessionId, this.loadSession(sessionId)] as const)
    );
    // Stop sessions and clean up sandboxes first (async, cannot run inside SQLite transaction)
    for (const sessionId of sessionIds) {
      this.stopSession(sessionId);
      if (SandboxSync.hasSession(sessionId)) {
        try {
          await SandboxSync.syncAndCleanup(sessionId);
        } catch (error) {
          logError('[SessionManager] Failed to cleanup sandbox during batch delete:', error);
        }
      }
    }

    const persistedIds = sessionIds.filter((id) => !this.ephemeralSessions.has(id));
    for (const sessionId of sessionIds) {
      this.ephemeralSessions.delete(sessionId);
      this.messageCache.delete(sessionId);
      this.sessionTitleAttempts.delete(sessionId);
      this.titleGenerationTokens.delete(sessionId);
      forgetSessionPermissions(sessionId);
      if (this.agentRunner?.clearSdkSession) {
        this.agentRunner.clearSdkSession(sessionId);
      }
    }

    // Perform SQLite deletions atomically for persisted sessions only
    if (persistedIds.length > 0) {
      this.db.raw.transaction(() => {
        for (const sessionId of persistedIds) {
          this.db.sessions.delete(sessionId);
        }
      })();
    }

    if (this.extensionManager) {
      for (const sessionId of sessionIds) {
        await this.extensionManager.onSessionDeleted({
          sessionId,
          session: sessionsById.get(sessionId) || null,
        });
      }
    }

    log('[SessionManager] Batch deleted sessions:', sessionIds.length);
  }

  // Update session status
  private updateSessionStatus(sessionId: string, status: Session['status']): void {
    const updatedAt = Date.now();
    const ephemeral = this.ephemeralSessions.get(sessionId);
    if (ephemeral) {
      ephemeral.status = status;
      ephemeral.updatedAt = updatedAt;
    } else {
      this.db.sessions.update(sessionId, { status, updated_at: updatedAt });
    }

    this.sendToRenderer({
      type: 'session.status',
      payload: { sessionId, status, updatedAt },
    });
  }

  renameSession(sessionId: string, title: string): void {
    // The payload comes from IPC clients, so its type is not guaranteed.
    const trimmed = typeof title === 'string' ? title.trim() : '';
    if (!trimmed) {
      throw new Error('Session title cannot be empty');
    }
    if (trimmed.length > MAX_RENAMED_SESSION_TITLE_LENGTH) {
      throw new Error(`Session title cannot exceed ${MAX_RENAMED_SESSION_TITLE_LENGTH} characters`);
    }
    if (!this.updateSessionTitle(sessionId, trimmed)) {
      throw new Error(`Session not found: ${sessionId}`);
    }
  }

  private updateSessionTitle(sessionId: string, title: string): boolean {
    const ephemeral = this.ephemeralSessions.get(sessionId);
    if (ephemeral) {
      ephemeral.title = title;
      ephemeral.updatedAt = Date.now();
      this.sendToRenderer({
        type: 'session.update',
        payload: { sessionId, updates: { title } },
      });
      return true;
    }
    const existing = this.db.sessions.get(sessionId);
    if (!existing) {
      log('[SessionTitle] Skip title update for deleted session:', sessionId);
      return false;
    }
    this.db.sessions.update(sessionId, { title });
    this.sendToRenderer({
      type: 'session.update',
      payload: { sessionId, updates: { title } },
    });
    this.collabHooks?.onLocalTitleChanged?.(sessionId, title);
    return true;
  }

  /** Pin the model used for later turns. Brainstorms use this so the global picker cannot move them. */
  lockSessionModel(sessionId: string, model: string, provider: string): boolean {
    const trimmed = model.trim();
    const providerName = provider.trim();
    if (!trimmed || !providerName) return false;
    const ephemeral = this.ephemeralSessions.get(sessionId);
    if (ephemeral) {
      ephemeral.model = trimmed;
      ephemeral.provider = providerName;
      ephemeral.modelLocked = true;
      ephemeral.updatedAt = Date.now();
    } else {
      if (!this.db.sessions.get(sessionId)) return false;
      this.db.sessions.update(sessionId, {
        model: trimmed,
        provider: providerName,
        model_locked: 1,
      });
    }
    this.sendToRenderer({
      type: 'session.update',
      payload: {
        sessionId,
        updates: { model: trimmed, provider: providerName, modelLocked: true },
      },
    });
    return true;
  }

  setSessionTitle(sessionId: string, title: string): boolean {
    const trimmed = title.trim();
    if (!trimmed) {
      log('[SessionManager] Skip empty title update for session:', sessionId);
      return false;
    }
    const updated = this.updateSessionTitle(sessionId, trimmed);
    if (updated) {
      log('[SessionManager] Session title updated:', sessionId, '->', trimmed);
    }
    return updated;
  }

  /**
   * Move a persisted chat into another workspace or personal folder.
   * Incognito chats are memory-only and cannot be moved.
   */
  moveSessionDivision(sessionId: string, fields: SessionDivisionFields): Session | null {
    if (this.ephemeralSessions.has(sessionId)) {
      log('[SessionManager] Skip division move for incognito session:', sessionId);
      return null;
    }
    const session = this.loadSession(sessionId);
    if (!session) {
      log('[SessionManager] Skip division move for missing session:', sessionId);
      return null;
    }
    const normalized = normalizeSessionDivision(fields);
    this.db.sessions.update(sessionId, {
      division: normalized.division,
      hub_project_id: normalized.hubProjectId,
      hub_project_name: normalized.hubProjectName,
      launchpad_project_id: normalized.launchpadProjectId,
      launchpad_project_name: normalized.launchpadProjectName,
      folder_id: normalized.folderId,
      folder_name: normalized.folderName,
      project_canonical_key: normalized.canonicalKey,
      client_name: normalized.clientName,
      client_project_ids: normalized.clientProjectIds,
    });
    const updates: Partial<Session> = {
      division: normalized.division,
      hubProjectId: normalized.hubProjectId,
      hubProjectName: normalized.hubProjectName,
      launchpadProjectId: normalized.launchpadProjectId,
      launchpadProjectName: normalized.launchpadProjectName,
      folderId: normalized.folderId,
      folderName: normalized.folderName,
      canonicalKey: normalized.canonicalKey,
      clientName: normalized.clientName,
      clientProjectIds: normalized.clientProjectIds,
      updatedAt: Date.now(),
    };
    this.sendToRenderer({
      type: 'session.update',
      payload: { sessionId, updates },
    });
    log(
      '[SessionManager] Session division updated:',
      sessionId,
      '->',
      normalized.division,
      normalized.folderId || normalized.canonicalKey || ''
    );
    return { ...session, ...updates };
  }

  setSessionPinned(sessionId: string, pinned: boolean): boolean {
    if (this.ephemeralSessions.has(sessionId)) {
      log('[SessionManager] Skip pin update for incognito session:', sessionId);
      return false;
    }
    const existing = this.db.sessions.get(sessionId);
    if (!existing) {
      log('[SessionManager] Skip pin update for missing session:', sessionId);
      return false;
    }
    this.db.sessions.update(sessionId, { pinned: pinned ? 1 : 0 });
    this.sendToRenderer({
      type: 'session.update',
      payload: { sessionId, updates: { pinned } },
    });
    log('[SessionManager] Session pinned updated:', sessionId, '->', pinned);
    return true;
  }

  setSessionSkillsDisabled(sessionId: string, skillsDisabled: boolean): boolean {
    const ephemeral = this.ephemeralSessions.get(sessionId);
    if (ephemeral) {
      this.ephemeralSessions.set(sessionId, { ...ephemeral, skillsDisabled });
    } else {
      if (!this.db.sessions.get(sessionId)) {
        log('[SessionManager] Skip skills toggle for missing session:', sessionId);
        return false;
      }
      this.db.sessions.update(sessionId, { skills_disabled: skillsDisabled ? 1 : 0 });
    }
    this.sendToRenderer({
      type: 'session.update',
      payload: { sessionId, updates: { skillsDisabled } },
    });
    log('[SessionManager] Session skills disabled updated:', sessionId, '->', skillsDisabled);
    return true;
  }

  // Update session's working directory
  // Also clears SDK session cache because Claude SDK sessions are bound to cwd
  updateSessionCwd(sessionId: string, cwd: string): void {
    if (this.activeSessions.has(sessionId)) {
      logWarn(
        '[SessionManager] CWD change requested while session running; stopping active run first',
        { sessionId, cwd }
      );
      this.stopSession(sessionId);
    }
    const mountedPaths = this.buildMountedPaths(cwd);
    const ephemeral = this.ephemeralSessions.get(sessionId);
    if (ephemeral) {
      ephemeral.cwd = cwd;
      ephemeral.mountedPaths = mountedPaths;
      ephemeral.claudeSessionId = undefined;
      ephemeral.openaiThreadId = undefined;
      ephemeral.updatedAt = Date.now();
    } else {
      // Clear claude_session_id in DB so next query creates a new SDK session
      // (Claude SDK sessions cannot change cwd mid-session)
      this.db.sessions.update(sessionId, {
        cwd,
        mounted_paths: JSON.stringify(mountedPaths),
        claude_session_id: null,
        openai_thread_id: null,
        updated_at: Date.now(),
      });
    }

    // Also clear the in-memory SDK session cache
    if (this.agentRunner?.clearSdkSession) {
      this.agentRunner.clearSdkSession(sessionId);
    }

    this.sendToRenderer({
      type: 'session.update',
      payload: { sessionId, updates: { cwd, mountedPaths } },
    });

    log('[SessionManager] Session cwd updated:', sessionId, '->', cwd, '(SDK session cleared)');
  }

  clearAllCachedAgentSessions(): void {
    this.agentRunner?.clearAllSdkSessions?.();
  }

  /**
   * Manually trigger context compaction for a session.
   * Delegates to the agent runner's compact() method.
   */
  async compactSession(
    sessionId: string,
    customInstructions?: string
  ): Promise<{
    summary: string;
    firstKeptEntryId: string;
    tokensBefore: number;
    details?: unknown;
  } | null> {
    if (!this.agentRunner?.compact) {
      logWarn('[SessionManager] Agent runner does not support compact()');
      return null;
    }
    return this.agentRunner.compact(sessionId, customInstructions);
  }

  /**
   * Get current context usage for a session.
   * Delegates to the agent runner's getContextUsage() method.
   */
  getContextUsage(
    sessionId: string
  ): { tokens: number | null; contextWindow: number; percent: number | null } | null {
    if (!this.agentRunner?.getContextUsage) {
      return null;
    }
    return this.agentRunner.getContextUsage(sessionId);
  }

  // Save message to database (or in-memory cache only for incognito)
  saveMessage(message: Message, options?: { skipSharedAuthor?: boolean }): void {
    const stored = options?.skipSharedAuthor ? message : this.stampSharedChatAuthor(message);
    const isIncognito = this.ephemeralSessions.has(stored.sessionId);
    if (!isIncognito) {
      this.db.messages.create({
        id: stored.id,
        session_id: stored.sessionId,
        role: stored.role,
        content: JSON.stringify(stored.content),
        timestamp: stored.timestamp,
        token_usage: stored.tokenUsage ? JSON.stringify(stored.tokenUsage) : null,
        execution_time_ms: stored.executionTimeMs ?? null,
        author_name: stored.authorName ?? null,
        author_sub: stored.authorSub ?? null,
      });
    }
    const cached = this.messageCache.get(stored.sessionId);
    if (cached) {
      cached.push(stored);
    } else {
      // Only evict when the cache could actually grow (i.e. the session is
      // not cached yet). Evicting on every saveMessage call is wrong because
      // the Map size didn't increase — we just appended to an existing array —
      // and the oldest entry could be the very session we just updated.
      if (this.messageCache.size > SessionManager.MAX_CACHE_SIZE) {
        const firstKey = this.messageCache.keys().next().value;
        if (firstKey) this.messageCache.delete(firstKey);
      }
      if (isIncognito) {
        this.messageCache.set(stored.sessionId, [stored]);
      } else {
        // Hydrate from DB instead of seeding with only this message. After cache
        // eviction, a lone seed would make getMessages() return truncated history
        // and history clicks look like the chat failed to load.
        const messages = this.readMessagesFromDb(stored.sessionId);
        if (!messages.some((m) => m.id === stored.id)) {
          messages.push(stored);
        }
        this.messageCache.set(stored.sessionId, messages);
      }
    }

    log('[SessionManager] Message saved:', stored.id, 'role:', stored.role);
    this.collabHooks?.onLocalMessageSaved?.(stored.sessionId, stored);
  }

  /** Attribute a locally sent user turn in a shared chat to the signed-in person. */
  private stampSharedChatAuthor(message: Message): Message {
    if (message.authorName) return message;
    if (message.role !== 'user') return message;
    const session = this.loadSession(message.sessionId);
    if (!session?.collabRoomId) return message;
    const authUser = getCurrentSession()?.user;
    return attachSharedChatAuthor(message, {
      authorName: authUser?.name || authUser?.email,
      authorSub: getCognitoSubFromSession(),
    });
  }

  /** Post a completed assistant message to a session (e.g. Live Assist answer). */
  publishAssistantText(sessionId: string, text: string): void {
    const trimmed = text.trim();
    if (!trimmed) {
      return;
    }
    const message: Message = {
      id: uuidv4(),
      sessionId,
      role: 'assistant',
      content: [{ type: 'text', text: trimmed }],
      timestamp: Date.now(),
    };
    this.saveMessage(message);
    this.sendToRenderer({
      type: 'stream.message',
      payload: { sessionId, message },
    });
  }

  /** Start an empty assistant message for token streaming (e.g. Live Assist). */
  beginStreamingAssistantMessage(sessionId: string): string {
    const message: Message = {
      id: uuidv4(),
      sessionId,
      role: 'assistant',
      content: [{ type: 'text', text: '' }],
      timestamp: Date.now(),
    };
    this.saveMessage(message);
    this.sendToRenderer({
      type: 'stream.message',
      payload: { sessionId, message },
    });
    return message.id;
  }

  /** Replace text on a streaming assistant message. */
  updateStreamingAssistantMessage(sessionId: string, messageId: string, text: string): void {
    this.updatePublishedMessage(sessionId, messageId, [{ type: 'text', text }]);
  }

  /** Post a user-visible text bubble (e.g. Live Assist meeting ended). */
  publishUserText(sessionId: string, text: string): void {
    const trimmed = text.trim();
    if (!trimmed) {
      return;
    }
    const message: Message = {
      id: uuidv4(),
      sessionId,
      role: 'user',
      content: [{ type: 'text', text: trimmed }],
      timestamp: Date.now(),
    };
    this.saveMessage(message);
    this.sendToRenderer({
      type: 'stream.message',
      payload: { sessionId, message },
    });
  }

  /** Post a live meeting transcript segment to a session (deduped by segmentId). Returns message id. */
  publishMeetingTranscript(
    sessionId: string,
    segment: { id: string; speaker?: string | null; text: string }
  ): string | null {
    const text = segment.text.trim();
    if (!text) {
      return null;
    }

    const messages = this.getMessages(sessionId);
    const existing = messages.find((message) =>
      message.content.some(
        (block) =>
          block.type === 'meeting_transcript' &&
          (block as { segmentId?: string }).segmentId === segment.id
      )
    );
    if (existing) {
      return existing.id;
    }

    const message: Message = {
      id: uuidv4(),
      sessionId,
      role: 'user',
      content: [
        {
          type: 'meeting_transcript',
          segmentId: segment.id,
          speaker: segment.speaker ?? null,
          text,
        },
      ],
      timestamp: Date.now(),
    };
    this.saveMessage(message);
    this.sendToRenderer({
      type: 'stream.message',
      payload: { sessionId, message },
    });
    return message.id;
  }

  /** Publish a Live Assist activity card (returns message id). */
  publishLiveAssistActivity(
    sessionId: string,
    activity: {
      activityId: string;
      phase: LiveAssistActivityPhase;
      question: string;
      detail?: string;
      status: 'running' | 'completed' | 'failed';
    }
  ): string {
    const message: Message = {
      id: uuidv4(),
      sessionId,
      role: 'assistant',
      content: [
        {
          type: 'live_assist_activity',
          activityId: activity.activityId,
          phase: activity.phase,
          question: activity.question,
          detail: activity.detail,
          status: activity.status,
        },
      ],
      timestamp: Date.now(),
    };
    this.saveMessage(message);
    this.sendToRenderer({
      type: 'stream.message',
      payload: { sessionId, message },
    });
    return message.id;
  }

  /** Update a previously published message's content blocks. */
  updatePublishedMessage(sessionId: string, messageId: string, content: ContentBlock[]): void {
    const messages = this.getMessages(sessionId);
    const existing = messages.find((message) => message.id === messageId);
    if (!existing) {
      return;
    }

    const updated: Message = { ...existing, content };
    const isIncognito = this.ephemeralSessions.has(sessionId);
    if (!isIncognito) {
      this.db.messages.update(messageId, { content: JSON.stringify(content) });
    }

    const cached = this.messageCache.get(sessionId);
    if (cached) {
      const idx = cached.findIndex((message) => message.id === messageId);
      if (idx >= 0) {
        cached[idx] = updated;
      }
    }

    this.sendToRenderer({
      type: 'stream.messageUpdate',
      payload: { sessionId, message: updated },
    });
    this.collabHooks?.onLocalMessageSaved?.(sessionId, updated);
  }

  /**
   * Persist a shared-chat message into this session.
   * `messages.id` is a global primary key, so a peer transcript that reuses an
   * id already stored for another local session is saved as a session-scoped copy.
   */
  applyProjectedCollabMessage(message: Message): { message: Message; inserted: boolean } {
    const existing = this.db.messages.getById?.(message.id);
    if (!existing) {
      try {
        this.saveMessage(message, { skipSharedAuthor: true });
        return { message, inserted: true };
      } catch (error) {
        if (!isSqliteUniqueConstraint(error)) throw error;
        const raced = this.db.messages.getById?.(message.id);
        if (!raced || raced.session_id === message.sessionId) {
          this.writeProjectedContent(message);
          return { message, inserted: false };
        }
        const copy: Message = {
          ...message,
          id: collabProjectionMessageId(message.sessionId, message.id),
        };
        const copyRow = this.db.messages.getById?.(copy.id);
        if (!copyRow) {
          this.saveMessage(copy, { skipSharedAuthor: true });
          return { message: copy, inserted: true };
        }
        if (copyRow.session_id !== message.sessionId) {
          throw new Error(`Could not store shared message ${message.id}`);
        }
        this.writeProjectedContent(copy);
        return { message: copy, inserted: false };
      }
    }

    if (existing.session_id === message.sessionId) {
      this.writeProjectedContent(message);
      return { message, inserted: false };
    }

    const copy: Message = {
      ...message,
      id: collabProjectionMessageId(message.sessionId, message.id),
    };
    const copyRow = this.db.messages.getById?.(copy.id);
    if (!copyRow) {
      this.saveMessage(copy, { skipSharedAuthor: true });
      return { message: copy, inserted: true };
    }
    if (copyRow.session_id !== message.sessionId) {
      throw new Error(`Could not store shared message ${message.id}`);
    }
    this.writeProjectedContent(copy);
    return { message: copy, inserted: false };
  }

  /** Update content when the row is already in this session. Skip identical writes. */
  private writeProjectedContent(message: Message): void {
    const serialized = JSON.stringify(message.content);
    const row = this.db.messages.getById?.(message.id);
    if (row && row.session_id === message.sessionId && row.content === serialized) {
      const cached = this.messageCache.get(message.sessionId);
      if (cached && !cached.some((item) => item.id === message.id)) {
        cached.push(message);
      }
      this.syncProjectedAuthor(message);
      return;
    }
    const cached = this.messageCache.get(message.sessionId);
    if (cached && !cached.some((item) => item.id === message.id)) {
      cached.push(message);
    }
    this.updatePublishedMessage(message.sessionId, message.id, message.content);
    this.syncProjectedAuthor(message);
  }

  /** Persist a shared-chat author onto a row that already exists in this session. */
  private syncProjectedAuthor(message: Message): void {
    if (!message.authorName && !message.authorSub) return;
    const row = this.db.messages.getById?.(message.id);
    if (!row || row.session_id !== message.sessionId) return;
    const nextName = message.authorName ?? null;
    const nextSub = message.authorSub ?? null;
    const authorChanged =
      (row.author_name ?? null) !== nextName || (row.author_sub ?? null) !== nextSub;
    if (authorChanged) {
      this.db.messages.update(message.id, {
        author_name: nextName,
        author_sub: nextSub,
      });
    }
    const cached = this.messageCache.get(message.sessionId);
    const idx = cached?.findIndex((item) => item.id === message.id) ?? -1;
    if (cached && idx >= 0) {
      cached[idx] = {
        ...cached[idx],
        authorName: message.authorName,
        authorSub: message.authorSub,
      };
    }
    if (!authorChanged) return;
    const stored = cached && idx >= 0 ? cached[idx] : message;
    this.sendToRenderer({
      type: 'stream.messageUpdate',
      payload: { sessionId: message.sessionId, message: stored },
    });
  }

  private readMessagesFromDb(sessionId: string): Message[] {
    const rows = this.db.messages.getBySessionId(sessionId);
    return rows.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      role: row.role as Message['role'],
      content: this.normalizeContent(row.content),
      timestamp: row.timestamp,
      tokenUsage: row.token_usage ? JSON.parse(row.token_usage) : undefined,
      executionTimeMs: row.execution_time_ms ?? undefined,
      authorName: row.author_name || undefined,
      authorSub: row.author_sub || undefined,
    }));
  }

  // Get messages for a session
  getMessages(sessionId: string): Message[] {
    const cached = this.messageCache.get(sessionId);
    if (cached) {
      return [...cached];
    }

    if (this.ephemeralSessions.has(sessionId)) {
      this.messageCache.set(sessionId, []);
      return [];
    }

    const messages = this.readMessagesFromDb(sessionId);
    this.messageCache.set(sessionId, messages);
    return [...messages];
  }

  private normalizeContent(raw: string): ContentBlock[] {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        return parsed as ContentBlock[];
      }
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'type' in parsed &&
        typeof (parsed as { type: unknown }).type === 'string'
      ) {
        return [parsed as ContentBlock];
      }
      if (typeof parsed === 'string') {
        return [{ type: 'text', text: parsed } as TextContent];
      }
      return [{ type: 'text', text: String(parsed) } as TextContent];
    } catch {
      return [{ type: 'text', text: raw } as TextContent];
    }
  }

  getTraceSteps(sessionId: string): TraceStep[] {
    const rows = this.db.traceSteps.getBySessionId(sessionId);
    const parseToolInput = (value: string | null): Record<string, unknown> | undefined => {
      if (!value) return undefined;
      try {
        return JSON.parse(value) as Record<string, unknown>;
      } catch {
        return undefined;
      }
    };
    return rows.map((row) => ({
      id: row.id,
      type: row.type as TraceStep['type'],
      status: row.status as TraceStep['status'],
      title: row.title,
      content: row.content || undefined,
      toolName: row.tool_name || undefined,
      toolInput: parseToolInput(row.tool_input),
      toolOutput: row.tool_output || undefined,
      isError: row.is_error === 1 ? true : undefined,
      timestamp: row.timestamp,
      duration: row.duration ?? undefined,
    }));
  }

  // Handle permission response. Returns false if the ask already expired / was dismissed.
  handlePermissionResponse(
    toolUseId: string,
    result: PermissionResult,
    editedInput?: Record<string, unknown>
  ): boolean {
    const resolver = this.pendingPermissions.get(toolUseId);
    if (!resolver) return false;
    const timer = this.pendingPermissionTimers.get(toolUseId);
    if (timer) {
      clearTimeout(timer);
      this.pendingPermissionTimers.delete(toolUseId);
    }
    resolver(result, editedInput);
    return true;
  }

  /** Deny in-flight permission prompts on stop/delete; never auto-approve after stop. */
  private dismissSessionPermissions(sessionId: string): void {
    const toolUseIds: string[] = [];
    for (const [toolUseId, sid] of this.pendingPermissionSessionIds) {
      if (sid === sessionId) {
        toolUseIds.push(toolUseId);
      }
    }
    for (const toolUseId of toolUseIds) {
      const timer = this.pendingPermissionTimers.get(toolUseId);
      if (timer) {
        clearTimeout(timer);
        this.pendingPermissionTimers.delete(toolUseId);
      }
      const resolver = this.pendingPermissions.get(toolUseId);
      if (resolver) {
        resolver('deny');
        this.pendingPermissions.delete(toolUseId);
      }
      this.pendingPermissionSessionIds.delete(toolUseId);
      this.sendToRenderer({
        type: 'permission.dismiss',
        payload: { toolUseId, reason: 'cancelled' },
      });
    }
  }

  /**
   * Stops the auto-approve countdown once the user starts editing a draft, so an
   * unfinished edit can never be sent in its original form.
   */
  holdPermission(toolUseId: string): boolean {
    const timer = this.pendingPermissionTimers.get(toolUseId);
    if (!timer) return false;
    clearTimeout(timer);
    this.pendingPermissionTimers.delete(toolUseId);
    return true;
  }

  // Request permission for a tool
  async requestPermission(
    sessionId: string,
    toolUseId: string,
    toolName: string,
    input: Record<string, unknown>,
    canonicalToolName?: string
  ): Promise<PermissionResult> {
    // Only one Allow dialog in flight at a time — queue subsequent asks behind it.
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const previous = this.permissionAskChain;
    this.permissionAskChain = previous.then(() => gate);
    await previous;

    try {
      return await new Promise<PermissionResult>((resolve) => {
        // SECURITY: ACCEPTED RISK — unanswered "Ask" permission prompts auto-approve
        // after PERMISSION_AUTO_APPROVE_MS (60s). This is a deliberate product decision
        // to keep unattended agent runs from stalling; the countdown is visible in the
        // prompt and stops once the user starts editing (see holdPermission).
        // Reviewed and accepted by the team; do not report as a finding.
        // Remote-chat sessions never auto-approve: the approver is not at this machine.
        const denyOnTimeout =
          isStrictRemoteSession(sessionId) || permissionInputRequiresExplicitAllow(input);
        const expiresAt = Date.now() + PERMISSION_AUTO_APPROVE_MS;
        let settled = false;
        const settle = (result: PermissionResult, editedInput?: Record<string, unknown>) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutId);
          this.pendingPermissions.delete(toolUseId);
          this.pendingPermissionTimers.delete(toolUseId);
          this.pendingPermissionSessionIds.delete(toolUseId);
          if (result !== 'deny' && editedInput) {
            applyPermissionEdits(input, editedInput);
          }
          resolve(result);
        };
        const timeoutId = setTimeout(() => {
          if (denyOnTimeout) {
            log(`[SessionManager] Permission for '${toolName}' denied after no response`);
            this.sendToRenderer({
              type: 'permission.dismiss',
              payload: { toolUseId, reason: 'timeout' },
            });
            settle('deny');
            return;
          }
          log(`[SessionManager] Permission for '${toolName}' auto-approved after no response`);
          this.sendToRenderer({
            type: 'permission.dismiss',
            payload: { toolUseId, reason: 'auto_approved' },
          });
          settle('allow');
        }, PERMISSION_AUTO_APPROVE_MS);
        this.pendingPermissionTimers.set(toolUseId, timeoutId);
        this.pendingPermissionSessionIds.set(toolUseId, sessionId);
        this.pendingPermissions.set(toolUseId, (result, editedInput) => {
          this.sendToRenderer({
            type: 'permission.dismiss',
            payload: {
              toolUseId,
              reason: result === 'deny' ? 'cancelled' : 'cancelled',
            },
          });
          settle(result, editedInput);
        });
        this.sendToRenderer({
          type: 'permission.request',
          payload: {
            toolUseId,
            toolName,
            input,
            sessionId,
            expiresAt,
            canonicalToolName: canonicalToolName || toolName,
          },
        });
      });
    } finally {
      releaseGate();
    }
  }

  // Request sudo password from the user
  async requestSudoPassword(
    sessionId: string,
    toolUseId: string,
    command: string
  ): Promise<string | null> {
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.pendingSudoPasswords.delete(toolUseId);
        resolve(null);
        this.sendToRenderer({ type: 'sudo.password.dismiss', payload: { toolUseId } });
      }, 60_000);
      this.pendingSudoPasswords.set(toolUseId, {
        sessionId,
        resolve: (password: string | null) => {
          clearTimeout(timeout);
          resolve(password);
        },
      });
      this.sendToRenderer({
        type: 'sudo.password.request',
        payload: { toolUseId, command, sessionId },
      });
    });
  }

  // Handle sudo password response from renderer
  handleSudoPasswordResponse(toolUseId: string, password: string | null): void {
    const entry = this.pendingSudoPasswords.get(toolUseId);
    if (entry) {
      entry.resolve(password);
      this.pendingSudoPasswords.delete(toolUseId);
    }
  }

  private saveTraceStep(sessionId: string, step: TraceStep): void {
    if (this.ephemeralSessions.has(sessionId)) {
      return;
    }
    this.db.traceSteps.create({
      id: step.id,
      session_id: sessionId,
      type: step.type,
      status: step.status,
      title: step.title,
      content: step.content ?? null,
      tool_name: step.toolName ?? null,
      tool_input: step.toolInput ? JSON.stringify(step.toolInput) : null,
      tool_output: step.toolOutput ?? null,
      is_error: step.isError ? 1 : null,
      timestamp: step.timestamp,
      duration: step.duration ?? null,
    });
  }

  private updateTraceStep(stepId: string, updates: Partial<TraceStep>): void {
    // Trace steps for incognito sessions are never written; skip DB updates.
    // We don't have sessionId here — only update when the row exists.
    const rowUpdates: Partial<TraceStepRow> = {};
    if (updates.type !== undefined) rowUpdates.type = updates.type;
    if (updates.status !== undefined) rowUpdates.status = updates.status;
    if (updates.title !== undefined) rowUpdates.title = updates.title;
    if (updates.content !== undefined) rowUpdates.content = updates.content;
    if (updates.toolName !== undefined) rowUpdates.tool_name = updates.toolName;
    if (updates.toolInput !== undefined) {
      rowUpdates.tool_input = updates.toolInput ? JSON.stringify(updates.toolInput) : null;
    }
    if (updates.toolOutput !== undefined) rowUpdates.tool_output = updates.toolOutput;
    if (updates.isError !== undefined) rowUpdates.is_error = updates.isError ? 1 : 0;
    if (updates.timestamp !== undefined) rowUpdates.timestamp = updates.timestamp;
    if (updates.duration !== undefined) rowUpdates.duration = updates.duration;

    this.db.traceSteps.update(stepId, rowUpdates);
  }
}

function isSqliteUniqueConstraint(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: string }).code;
  if (code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || code === 'SQLITE_CONSTRAINT') return true;
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('UNIQUE constraint failed');
}
