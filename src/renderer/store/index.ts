import { create } from 'zustand';
import type {
  Session,
  Message,
  ContentBlock,
  TraceStep,
  PermissionRequest,
  SudoPasswordRequest,
  UserQuestionRequest,
  SleepRequest,
  Settings,
  AppConfig,
  SandboxSetupProgress,
  SandboxSyncStatus,
  SkillsStorageChangeEvent,
  ChatLoopStatus,
} from '../types';
import { applySessionUpdate } from '../utils/session-update';
import { previewKindFromPath } from '../utils/html-preview';
import type { ActiveDivision } from '../../shared/workspace-division';
import type { MatterChatDraft } from '../../shared/matter-chat';
import type { BrainstormDetail, BrainstormSummary } from '../../shared/brainstorm-types';
import { summaryFromDetail } from '../../shared/brainstorm-types';
import type { HubUsageMeterSnapshot } from '../../shared/fe-budget-gate';
import type { BackendModelInfo } from '../../shared/backend-config';
import type { ComposerMode } from '../../shared/image-generation';
import {
  loadActiveDivisionFromStorage,
  saveActiveDivisionToStorage,
  sessionMatchesActiveDivision,
  activeDivisionFromSession,
} from '../../shared/workspace-division';
import {
  appendCappedPartial,
  boundMessagesForRenderer,
  slimMessageForRenderer,
  slimTraceStep,
  slimTraceSteps,
} from '../../shared/renderer-payload-budget';
import {
  mergeSnapshotById,
  pickNewerMessage,
  pickNewerTraceStep,
} from '../utils/merge-hydrated-snapshot';

function userPromptText(content: ContentBlock[]): string {
  const block = content.find((item) => item.type === 'text');
  return block && 'text' in block ? block.text.trim() : '';
}

export type GlobalNoticeType = 'info' | 'warning' | 'error' | 'success';

export interface GlobalNotice {
  id: string;
  message: string;
  messageKey?: string;
  messageValues?: Record<string, string | number>;
  type: GlobalNoticeType;
  actionLabel?: string;
  /** Prefer this over actionLabel so the toast translates at render time. */
  actionLabelKey?: string;
  action?: string;
  /** Auto-dismiss delay in ms (default 6000). */
  durationMs?: number;
}

export interface SessionExecutionClock {
  startAt: number | null;
  endAt: number | null;
}

export interface CompactionEvent {
  id: string;
  timestamp: number;
  tokensBefore: number;
  tokensAfter: number | null;
  summary: string;
  readFiles: string[];
  modifiedFiles: string[];
  type: 'auto' | 'manual';
}

// Unified per-session state that replaces 8 parallel xxxBySession Maps
export interface SessionState {
  messages: Message[];
  partialMessage: string;
  partialThinking: string;
  pendingTurns: string[];
  activeTurn: { stepId: string; userMessageId: string } | null;
  executionClock: SessionExecutionClock;
  traceSteps: TraceStep[];
  contextWindow: number;
  compactionHistory: CompactionEvent[];
}

const DEFAULT_SESSION_STATE: SessionState = {
  messages: [],
  partialMessage: '',
  partialThinking: '',
  pendingTurns: [],
  activeTurn: null,
  executionClock: { startAt: null, endAt: null },
  traceSteps: [],
  contextWindow: 0,
  compactionHistory: [],
};

// Helper to immutably update a single session's state within the record
function patchSession(
  states: Record<string, SessionState>,
  sessionId: string,
  updates: Partial<SessionState>
): Record<string, SessionState> {
  const current = states[sessionId] ?? DEFAULT_SESSION_STATE;
  return {
    ...states,
    [sessionId]: { ...current, ...updates },
  };
}

function sessionCanReleaseTranscript(session: Session | undefined, ss: SessionState): boolean {
  if (!session || session.incognito) return false;
  if (session.status === 'running') return false;
  if (ss.activeTurn || ss.pendingTurns.length > 0) return false;
  if (ss.messages.some((message) => message.localStatus)) return false;
  return ss.messages.length > 0 || ss.traceSteps.length > 0;
}

/** Drop transcripts the user is not looking at so the renderer helper can release them. */
function releaseIdleTranscripts(
  sessions: Session[],
  sessionStates: Record<string, SessionState>,
  keepSessionId: string | null
): Record<string, SessionState> | null {
  let changed = false;
  const next: Record<string, SessionState> = { ...sessionStates };
  for (const [id, ss] of Object.entries(sessionStates)) {
    if (id === keepSessionId) continue;
    const session = sessions.find((item) => item.id === id);
    if (!sessionCanReleaseTranscript(session, ss)) continue;
    next[id] = {
      ...ss,
      messages: [],
      traceSteps: [],
      partialMessage: '',
      partialThinking: '',
    };
    changed = true;
  }
  return changed ? next : null;
}

// Helper to get a session's state with safe defaults
function getSession(states: Record<string, SessionState>, sessionId: string): SessionState {
  return states[sessionId] ?? DEFAULT_SESSION_STATE;
}

export type InspectorTab = 'preview' | 'context' | 'sources' | 'files';

export interface AppState {
  // Sessions
  sessions: Session[];
  activeSessionId: string | null;

  // Per-session state (messages, partials, turns, traces, etc.)
  sessionStates: Record<string, SessionState>;

  // Ephemeral viewport state, kept separate so scrolling does not rerender message consumers.
  sessionScrollPositions: Record<string, number>;

  // Unsent composer text, kept separate so typing does not rerender message consumers.
  sessionInputDrafts: Record<string, string>;

  // UI state
  isLoading: boolean;
  sidebarCollapsed: boolean;
  contextPanelCollapsed: boolean;
  /** Live HTML/markdown artifact preview in the right rail (Claude Desktop–style). */
  activeHtmlPreview: {
    path: string;
    title?: string;
    kind: 'html' | 'markdown';
    revision: number;
    shared?: import('../../shared/shared-docs/types').SharedDocPreviewMeta;
  } | null;
  showSettings: boolean;
  showMatter: boolean;
  showWorkflows: boolean;
  showLoops: boolean;
  showBrainstorm: boolean;
  /** Open brainstorm when the Brainstorm page is showing a board. */
  activeBrainstormId: string | null;
  brainstormList: BrainstormSummary[];
  brainstormsById: Record<string, BrainstormDetail>;
  /** Which Follow-ups tab to show when the page next opens. */
  followUpsTab: 'mine' | 'waiting' | 'closed';
  /** Which Automations tab to show when the page next opens. */
  automationsTab: 'workflows' | 'schedules';
  /** Right-panel tab; 'preview' only applies while an HTML preview is open. */
  inspectorTab: InspectorTab;
  settingsTab: string | null;
  matterBadgeCount: number;
  /** Open loops I own that are overdue or due today. */
  loopsBadgeCount: number;
  /** When opening Matter, switch to Calendar and select this meeting id. */
  matterFocusMeetingId: string | null;
  /** When opening Matter, switch to Signals and select this item id. */
  matterFocusItemId: string | null;
  /** When true with focus meeting, open prep note fullscreen. */
  matterFocusPrepFullscreen: boolean;
  /** Meeting id currently running Prep (sidebar + Matter detail share this). */
  matterPrepLoadingId: string | null;
  /** Global “Ask Growth OS” overlay open state. */
  askGrowthOSOpen: boolean;
  /** Session id bound to the Ask Growth OS popup (multi-turn while open). */
  askGrowthOSSessionId: string | null;

  // Permission — head of queue is pendingPermission; remainder in permissionQueue
  pendingPermission: PermissionRequest | null;
  permissionQueue: PermissionRequest[];
  /** Session-scoped Always Allow tool names (from main process). */
  sessionAlwaysAllowBySession: Record<string, string[]>;
  /** Tools that have triggered a permission ask (per session). */
  askedPermissionToolsBySession: Record<string, string[]>;

  // AskUserQuestion — keyed by sessionId so concurrent sessions cannot clobber each other
  pendingQuestionsBySessionId: Record<string, UserQuestionRequest>;
  pendingSleepBySessionId: Record<string, SleepRequest>;

  // Sudo password
  pendingSudoPassword: SudoPasswordRequest | null;

  // Settings
  settings: Settings;

  // App Config (API settings)
  appConfig: AppConfig | null;
  isConfigured: boolean;
  hasSeenInitialConfigStatus: boolean;
  globalNotice: GlobalNotice | null;

  // Working directory (pending path for new chats / WelcomeView)
  workingDir: string | null;
  /**
   * App default workspace folder (userData/default_working_dir).
   * Captured on first workdir.changed from main; used to reset after project switches.
   */
  defaultWorkingDir: string | null;

  /** Active workspace division (General / Hub / Project). Null = show chooser. */
  activeDivision: ActiveDivision | null;

  // Sandbox setup
  sandboxSetupProgress: SandboxSetupProgress | null;
  isSandboxSetupComplete: boolean;

  // Sandbox sync (per-session)
  sandboxSyncStatus: SandboxSyncStatus | null;
  skillsStorageChangedAt: number;
  skillsStorageChangeEvent: SkillsStorageChangeEvent | null;

  /** Active /loop|/goal status keyed by sessionId (null/missing = no loop). */
  chatLoopBySessionId: Record<string, ChatLoopStatus>;

  /** Session ids with an open chat pop-out (main shows read-only banner). */
  poppedOutSessionIds: Record<string, true>;

  /** York LLM queue status keyed by sessionId. */
  yorkLlmQueueBySessionId: Record<
    string,
    {
      status: 'waiting' | 'active';
      position: number;
      activeCount: number;
      maxConcurrent: number;
      waitingCount: number;
    }
  >;

  /**
   * Pending Matter chat draft keyed by session id — context card + composer prefill
   * until the user sends their first message (no auto-run).
   */
  matterChatDraftBySessionId: Record<string, MatterChatDraft>;

  // System theme (from OS native theme)
  systemDarkMode: boolean;

  /** Welcome composer is primed for an incognito (ephemeral) chat. */
  incognitoDraft: boolean;

  /** Welcome composer will start the next chat with skills turned off. */
  skillsOffDraft: boolean;

  /** Hub AI budget meter (seeded from GET ai-budget, updated after usage ingest). */
  hubUsage: HubUsageMeterSnapshot | null;

  /**
   * Shared Hub model catalog across Welcome/Chat remounts (stale-while-revalidate).
   * Survives ModelSelector unmount so new chat does not flash empty.
   */
  backendModelsCatalog: BackendModelInfo[];

  /** Welcome + chat composer: chat (agent) vs image (GPT Image 2.5). */
  composerMode: ComposerMode;

  // Actions
  setSessions: (sessions: Session[]) => void;
  addSession: (session: Session) => void;
  /** Swap a client-side pending session for the real session from session.start. */
  replacePendingSession: (pendingId: string, session: Session) => void;
  updateSession: (sessionId: string, updates: Partial<Session>) => void;
  removeSession: (sessionId: string) => void;
  removeSessions: (sessionIds: string[]) => void;
  setActiveSession: (sessionId: string | null) => void;
  setIncognitoDraft: (enabled: boolean) => void;
  setSkillsOffDraft: (enabled: boolean) => void;
  setSessionScrollPosition: (sessionId: string, scrollTop: number) => void;
  setSessionInputDraft: (sessionId: string, draft: string) => void;

  addMessage: (sessionId: string, message: Message, options?: { remote?: boolean }) => void;
  /** Server-persisted user bubble: reconcile local optimistic send or mirror to peer window. */
  ingestCommittedUserMessage: (sessionId: string, message: Message) => void;
  updateMessage: (sessionId: string, messageId: string, updates: Partial<Message>) => void;
  startExecutionClock: (sessionId: string, startAt: number) => void;
  finishExecutionClock: (sessionId: string, endAt?: number) => void;
  clearExecutionClock: (sessionId: string) => void;
  setMessages: (sessionId: string, messages: Message[]) => void;
  /** Hydrate history without dropping messages that arrived over IPC before fetch completed. */
  mergeHydratedMessages: (sessionId: string, messages: Message[]) => void;
  mergeHydratedTraceSteps: (sessionId: string, steps: TraceStep[]) => void;
  setPartialMessage: (sessionId: string, partial: string) => void;
  replaceStreamingPartials: (
    sessionId: string,
    partialMessage: string,
    partialThinking: string
  ) => void;
  clearPartialMessage: (sessionId: string) => void;
  setPartialThinking: (sessionId: string, delta: string) => void;
  clearPartialThinking: (sessionId: string) => void;
  activateNextTurn: (sessionId: string, stepId: string) => void;
  beginActiveTurn: (sessionId: string, stepId: string, userMessageId: string) => void;
  updateActiveTurnStep: (sessionId: string, stepId: string) => void;
  clearActiveTurn: (sessionId: string, stepId?: string) => void;
  clearPendingTurns: (sessionId: string) => void;
  clearQueuedMessages: (sessionId: string) => void;
  cancelQueuedMessages: (sessionId: string) => void;
  /** Remove a single queued message from the transcript queue and pending turns. */
  removeQueuedMessage: (sessionId: string, messageId: string) => number | null;
  /**
   * Promote a queued message into the live transcript (clear localStatus) and
   * drop it from pendingTurns. Returns its FIFO queue index for the backend.
   */
  promoteQueuedMessage: (sessionId: string, messageId: string) => number | null;
  /**
   * Point the live turn at a send-now user message so later assistant output
   * is inserted after that bubble instead of the previous turn.
   */
  rebindActiveTurn: (sessionId: string, userMessageId: string) => void;

  addTraceStep: (sessionId: string, step: TraceStep) => void;
  updateTraceStep: (sessionId: string, stepId: string, updates: Partial<TraceStep>) => void;
  setTraceSteps: (sessionId: string, steps: TraceStep[]) => void;

  setLoading: (loading: boolean) => void;
  toggleSidebar: () => void;
  toggleContextPanel: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setContextPanelCollapsed: (collapsed: boolean) => void;
  openHtmlPreview: (
    path: string,
    title?: string,
    kind?: 'html' | 'markdown',
    shared?: import('../../shared/shared-docs/types').SharedDocPreviewMeta
  ) => void;
  closeHtmlPreview: () => void;
  setShowSettings: (show: boolean) => void;
  setShowMatter: (show: boolean) => void;
  setShowWorkflows: (show: boolean) => void;
  setShowLoops: (show: boolean) => void;
  setShowBrainstorm: (show: boolean) => void;
  setActiveBrainstormId: (id: string | null) => void;
  setBrainstormList: (list: BrainstormSummary[]) => void;
  upsertBrainstorm: (detail: BrainstormDetail) => void;
  removeBrainstorm: (id: string) => void;
  ensureSession: (session: Session) => void;
  setFollowUpsTab: (tab: 'mine' | 'waiting' | 'closed') => void;
  setAutomationsTab: (tab: 'workflows' | 'schedules') => void;
  setInspectorTab: (tab: InspectorTab) => void;
  setSettingsTab: (tab: string | null) => void;
  setMatterBadgeCount: (count: number) => void;
  setLoopsBadgeCount: (count: number) => void;
  setMatterFocusMeetingId: (meetingId: string | null) => void;
  setMatterFocusItemId: (itemId: string | null) => void;
  openMatterToItem: (itemId: string) => void;
  openMatterToMeeting: (meetingId: string, options?: { prepFullscreen?: boolean }) => void;
  setMatterPrepLoadingId: (meetingId: string | null) => void;
  setAskGrowthOSOpen: (open: boolean) => void;
  toggleAskGrowthOS: () => void;
  setAskGrowthOSSessionId: (sessionId: string | null) => void;

  setPendingPermission: (permission: PermissionRequest | null) => void;
  /** Enqueue a permission ask; shows immediately if none is active. */
  enqueuePermission: (permission: PermissionRequest) => void;
  /** Resolve/dismiss by toolUseId and surface the next queued ask. */
  dequeuePermission: (toolUseId: string) => void;
  setSessionAlwaysAllow: (sessionId: string, tools: string[]) => void;
  rememberAskedPermissionTool: (sessionId: string, toolName: string) => void;

  setPendingQuestion: (question: UserQuestionRequest) => void;
  clearPendingQuestion: (sessionId: string, questionId?: string) => void;
  setPendingSleep: (sleep: SleepRequest) => void;
  clearPendingSleep: (sessionId: string, sleepId?: string) => void;

  setPendingSudoPassword: (request: SudoPasswordRequest | null) => void;

  setSettings: (updates: Partial<Settings>) => void;
  updateSettings: (updates: Partial<Settings>) => void;

  // Config actions
  setAppConfig: (config: AppConfig | null) => void;
  setIsConfigured: (configured: boolean) => void;
  markInitialConfigStatusSeen: () => void;
  setGlobalNotice: (notice: GlobalNotice | null) => void;
  clearGlobalNotice: () => void;

  // Working directory actions
  setWorkingDir: (path: string | null) => void;
  setDefaultWorkingDir: (path: string | null) => void;

  // Workspace division
  setActiveDivision: (division: ActiveDivision | null) => void;
  openSessionWithDivision: (sessionId: string) => boolean;
  /** Chat pop-out: bind this renderer to one session for its lifetime. */
  initializeChatPopoutSession: (sessionId: string) => void;
  setPopoutSessionOpen: (sessionId: string, open: boolean) => void;

  // Sandbox setup actions
  setSandboxSetupProgress: (progress: SandboxSetupProgress | null) => void;
  setSandboxSetupComplete: (complete: boolean) => void;

  // Sandbox sync actions
  setSandboxSyncStatus: (status: SandboxSyncStatus | null) => void;
  setSkillsStorageChangedAt: (timestamp: number) => void;
  setSkillsStorageChangeEvent: (event: SkillsStorageChangeEvent | null) => void;

  setChatLoopStatus: (sessionId: string, status: ChatLoopStatus | null) => void;
  setYorkLlmQueueStatus: (
    sessionId: string,
    status: AppState['yorkLlmQueueBySessionId'][string] | null
  ) => void;

  setHubUsage: (snapshot: HubUsageMeterSnapshot | null) => void;
  setBackendModelsCatalog: (models: BackendModelInfo[]) => void;
  setComposerMode: (mode: ComposerMode) => void;

  setMatterChatDraft: (sessionId: string, draft: MatterChatDraft) => void;
  clearMatterChatDraft: (sessionId: string) => void;

  // Context window actions
  setSessionContextWindow: (sessionId: string, contextWindow: number) => void;

  // Compaction history actions
  addCompactionEvent: (sessionId: string, event: CompactionEvent) => void;

  // System theme actions
  setSystemDarkMode: (dark: boolean) => void;
}

const defaultSettings: Settings = {
  theme: 'light',
  defaultTools: [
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
  permissionRules: [
    { tool: 'read', action: 'allow' },
    { tool: 'glob', action: 'allow' },
    { tool: 'grep', action: 'allow' },
    { tool: 'wiki_search', action: 'allow' },
    { tool: 'wiki_read', action: 'allow' },
    { tool: 'wiki_list', action: 'allow' },
    { tool: 'matter_list', action: 'allow' },
    { tool: 'matter_read', action: 'allow' },
    { tool: 'matter_meetings', action: 'allow' },
    { tool: 'matter_meeting', action: 'allow' },
    { tool: 'matter_opportunities', action: 'allow' },
    { tool: 'loop_list', action: 'allow' },
    { tool: 'loop_read', action: 'allow' },
    { tool: 'loop_research', action: 'allow' },
    { tool: 'write', action: 'ask' },
    { tool: 'edit', action: 'ask' },
    { tool: 'bash', action: 'ask' },
  ],
  globalSkillsPath: '',
  memoryStrategy: 'auto',
  maxContextTokens: 180000,
};

export const useAppStore = create<AppState>((set, get) => ({
  // Initial state
  sessions: [],
  activeSessionId: null,
  sessionStates: {},
  sessionScrollPositions: {},
  sessionInputDrafts: {},
  isLoading: false,
  sidebarCollapsed: false,
  contextPanelCollapsed: false,
  activeHtmlPreview: null,
  showSettings: false,
  showMatter: false,
  showWorkflows: false,
  showLoops: false,
  showBrainstorm: false,
  activeBrainstormId: null,
  brainstormList: [],
  brainstormsById: {},
  followUpsTab: 'mine',
  automationsTab: 'workflows',
  inspectorTab: 'context',
  settingsTab: null,
  matterBadgeCount: 0,
  loopsBadgeCount: 0,
  matterFocusMeetingId: null,
  matterFocusItemId: null,
  matterFocusPrepFullscreen: false,
  matterPrepLoadingId: null,
  askGrowthOSOpen: false,
  askGrowthOSSessionId: null,
  pendingPermission: null,
  permissionQueue: [],
  sessionAlwaysAllowBySession: {},
  askedPermissionToolsBySession: {},
  pendingQuestionsBySessionId: {},
  pendingSleepBySessionId: {},
  pendingSudoPassword: null,
  settings: defaultSettings,
  appConfig: null,
  isConfigured: false,
  hasSeenInitialConfigStatus: false,
  globalNotice: null,
  workingDir: null,
  defaultWorkingDir: null,
  activeDivision: loadActiveDivisionFromStorage() ?? { kind: 'hub' },
  sandboxSetupProgress: null,
  isSandboxSetupComplete: false,
  sandboxSyncStatus: null,
  skillsStorageChangedAt: 0,
  skillsStorageChangeEvent: null,
  poppedOutSessionIds: {},
  chatLoopBySessionId: {},
  yorkLlmQueueBySessionId: {},
  matterChatDraftBySessionId: {},
  systemDarkMode: false,
  incognitoDraft: false,
  skillsOffDraft: false,
  hubUsage: null,
  backendModelsCatalog: [],
  composerMode: 'chat',

  // Session actions
  setSessions: (sessions) =>
    set((state) => {
      // Keep live incognito chats and client-side pending sessions if a list
      // refresh races before main merges them / session.start returns.
      const missingLocal = state.sessions.filter(
        (session) =>
          (session.incognito === true || session.id.startsWith('pending-session-')) &&
          !sessions.some((incoming) => incoming.id === session.id)
      );
      if (missingLocal.length === 0) {
        return { sessions };
      }
      return { sessions: [...missingLocal, ...sessions] };
    }),

  addSession: (session) =>
    set((state) => ({
      sessions: [session, ...state.sessions],
      sessionStates: {
        ...state.sessionStates,
        [session.id]: { ...DEFAULT_SESSION_STATE },
      },
      incognitoDraft: false,
      skillsOffDraft: false,
    })),

  ensureSession: (session) =>
    set((state) => {
      const exists = state.sessions.some((existing) => existing.id === session.id);
      if (exists) {
        return {
          sessions: state.sessions.map((existing) =>
            existing.id === session.id ? { ...existing, ...session } : existing
          ),
        };
      }
      return {
        sessions: [session, ...state.sessions],
        sessionStates: {
          ...state.sessionStates,
          [session.id]: state.sessionStates[session.id] ?? { ...DEFAULT_SESSION_STATE },
        },
      };
    }),

  replacePendingSession: (pendingId, session) =>
    set((state) => {
      const pendingState = state.sessionStates[pendingId] ?? DEFAULT_SESSION_STATE;
      const existingReal = state.sessionStates[session.id];

      let mergedState: SessionState;
      if (
        existingReal &&
        (existingReal.messages.some((m) => m.role === 'assistant') ||
          existingReal.traceSteps.length > 0 ||
          existingReal.partialMessage ||
          existingReal.partialThinking ||
          existingReal.activeTurn)
      ) {
        const hasUser = existingReal.messages.some((m) => m.role === 'user');
        const pendingUsers = pendingState.messages
          .filter((m) => m.role === 'user')
          .map((m) => ({ ...m, sessionId: session.id }));
        mergedState = {
          ...existingReal,
          messages: hasUser ? existingReal.messages : [...pendingUsers, ...existingReal.messages],
          pendingTurns:
            existingReal.pendingTurns.length > 0
              ? existingReal.pendingTurns
              : pendingState.pendingTurns,
          activeTurn: existingReal.activeTurn ?? pendingState.activeTurn,
          executionClock: existingReal.executionClock.startAt
            ? existingReal.executionClock
            : pendingState.executionClock,
        };
      } else {
        mergedState = {
          ...pendingState,
          messages: pendingState.messages.map((m) => ({ ...m, sessionId: session.id })),
        };
      }

      const restStates = { ...state.sessionStates };
      delete restStates[pendingId];

      return {
        sessions: [
          session,
          ...state.sessions.filter((s) => s.id !== pendingId && s.id !== session.id),
        ],
        sessionStates: {
          ...restStates,
          [session.id]: mergedState,
        },
        activeSessionId: state.activeSessionId === pendingId ? session.id : state.activeSessionId,
        incognitoDraft: false,
      };
    }),

  updateSession: (sessionId, updates) =>
    set((state) => ({
      sessions: applySessionUpdate(state.sessions, sessionId, updates),
    })),

  removeSession: (sessionId) =>
    set((state) => {
      const restSessionStates = { ...state.sessionStates };
      delete restSessionStates[sessionId];
      const restScrollPositions = Object.fromEntries(
        Object.entries(state.sessionScrollPositions).filter(([id]) => id !== sessionId)
      );
      const restMatterDrafts = { ...state.matterChatDraftBySessionId };
      delete restMatterDrafts[sessionId];
      const restInputDrafts = Object.fromEntries(
        Object.entries(state.sessionInputDrafts).filter(([id]) => id !== sessionId)
      );
      return {
        sessions: state.sessions.filter((s) => s.id !== sessionId),
        sessionStates: restSessionStates,
        sessionScrollPositions: restScrollPositions,
        matterChatDraftBySessionId: restMatterDrafts,
        sessionInputDrafts: restInputDrafts,
        activeSessionId: state.activeSessionId === sessionId ? null : state.activeSessionId,
      };
    }),

  removeSessions: (sessionIds) =>
    set((state) => {
      const idSet = new Set(sessionIds);
      const newSessionStates: Record<string, SessionState> = {};
      const newScrollPositions: Record<string, number> = {};
      const newMatterDrafts: Record<string, MatterChatDraft> = {};
      const newInputDrafts: Record<string, string> = {};
      for (const key of Object.keys(state.sessionStates)) {
        if (!idSet.has(key)) newSessionStates[key] = state.sessionStates[key];
      }
      for (const key of Object.keys(state.sessionScrollPositions)) {
        if (!idSet.has(key)) newScrollPositions[key] = state.sessionScrollPositions[key];
      }
      for (const key of Object.keys(state.matterChatDraftBySessionId)) {
        if (!idSet.has(key)) newMatterDrafts[key] = state.matterChatDraftBySessionId[key];
      }
      for (const key of Object.keys(state.sessionInputDrafts)) {
        if (!idSet.has(key)) newInputDrafts[key] = state.sessionInputDrafts[key];
      }

      return {
        sessions: state.sessions.filter((s) => !idSet.has(s.id)),
        sessionStates: newSessionStates,
        sessionScrollPositions: newScrollPositions,
        matterChatDraftBySessionId: newMatterDrafts,
        sessionInputDrafts: newInputDrafts,
        activeSessionId:
          state.activeSessionId && idSet.has(state.activeSessionId) ? null : state.activeSessionId,
      };
    }),

  setActiveSession: (sessionId) =>
    set((state) => {
      const switching = sessionId !== state.activeSessionId;
      // Opening a chat mirrors its folder; leaving to a new chat resets to the app default.
      const opening = sessionId ? state.sessions.find((s) => s.id === sessionId) : undefined;
      const sessionCwd = opening?.cwd;
      const nextWorkingDir = sessionId ? sessionCwd : state.defaultWorkingDir;
      const openingBrainstorm = opening?.kind === 'brainstorm';
      const base = sessionId
        ? {
            activeSessionId: sessionId,
            showMatter: false,
            showSettings: false,
            showWorkflows: false,
            showLoops: false,
            showBrainstorm: openingBrainstorm,
            ...(switching ? { activeHtmlPreview: null } : {}),
            ...(nextWorkingDir ? { workingDir: nextWorkingDir } : {}),
          }
        : {
            activeSessionId: sessionId as string | null,
            activeHtmlPreview: null,
            ...(switching && nextWorkingDir ? { workingDir: nextWorkingDir } : {}),
          };
      const released = switching
        ? releaseIdleTranscripts(state.sessions, state.sessionStates, sessionId)
        : null;
      const sessionStates = released ?? state.sessionStates;
      if (!sessionId || sessionStates[sessionId]) {
        return released ? { ...base, sessionStates } : base;
      }
      return {
        ...base,
        sessionStates: {
          ...sessionStates,
          [sessionId]: { ...DEFAULT_SESSION_STATE },
        },
      };
    }),

  setIncognitoDraft: (enabled) => set({ incognitoDraft: enabled }),
  setSkillsOffDraft: (enabled) => set({ skillsOffDraft: enabled }),

  setSessionScrollPosition: (sessionId, scrollTop) =>
    set((state) => ({
      sessionScrollPositions: {
        ...state.sessionScrollPositions,
        [sessionId]: scrollTop,
      },
    })),

  setSessionInputDraft: (sessionId, draft) =>
    set((state) => {
      if (!draft) {
        if (!(sessionId in state.sessionInputDrafts)) return state;
        const restInputDrafts = Object.fromEntries(
          Object.entries(state.sessionInputDrafts).filter(([id]) => id !== sessionId)
        );
        return { sessionInputDrafts: restInputDrafts };
      }
      if (state.sessionInputDrafts[sessionId] === draft) return state;
      return {
        sessionInputDrafts: {
          ...state.sessionInputDrafts,
          [sessionId]: draft,
        },
      };
    }),

  // Message actions
  addMessage: (sessionId, message, options) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      const messages = ss.messages;
      if (messages.some((existing) => existing.id === message.id)) {
        return {};
      }
      let updatedMessages = messages;
      let updatedPendingTurns = ss.pendingTurns;

      // Shared-chat messages from teammates never start a local turn.
      if (options?.remote) {
        updatedMessages = [...messages, message];
      } else if (message.role === 'user') {
        updatedMessages = [...messages, message];
        updatedPendingTurns = [...ss.pendingTurns, message.id];
      } else {
        const activeTurn = ss.activeTurn;
        if (activeTurn?.userMessageId) {
          const anchorIndex = messages.findIndex((item) => item.id === activeTurn.userMessageId);
          if (anchorIndex >= 0) {
            let insertIndex = anchorIndex + 1;
            while (insertIndex < messages.length) {
              if (messages[insertIndex].role === 'user') break;
              insertIndex += 1;
            }
            updatedMessages = [
              ...messages.slice(0, insertIndex),
              message,
              ...messages.slice(insertIndex),
            ];
          } else {
            updatedMessages = [...messages, message];
          }
        } else {
          updatedMessages = [...messages, message];
        }
      }

      const shouldClearPartial = message.role === 'assistant';
      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          messages: boundMessagesForRenderer(updatedMessages),
          pendingTurns: updatedPendingTurns,
          ...(shouldClearPartial ? { partialMessage: '', partialThinking: '' } : {}),
        }),
      };
    }),

  ingestCommittedUserMessage: (sessionId, committed) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      if (ss.messages.some((existing) => existing.id === committed.id)) {
        return {};
      }

      const text = userPromptText(committed.content);
      const optimisticIndex = ss.messages.findIndex(
        (message) =>
          message.role === 'user' &&
          message.id.startsWith('msg-user-') &&
          userPromptText(message.content) === text
      );

      if (optimisticIndex >= 0) {
        const optimisticId = ss.messages[optimisticIndex].id;
        const messages = [...ss.messages];
        messages[optimisticIndex] = {
          ...messages[optimisticIndex],
          id: committed.id,
          timestamp: committed.timestamp,
          content: committed.content,
          localStatus: undefined,
        };
        const pendingTurns = ss.pendingTurns.map((id) => (id === optimisticId ? committed.id : id));
        const activeTurn =
          ss.activeTurn?.userMessageId === optimisticId
            ? { ...ss.activeTurn, userMessageId: committed.id }
            : ss.activeTurn;
        return {
          sessionStates: patchSession(state.sessionStates, sessionId, {
            messages: boundMessagesForRenderer(messages),
            pendingTurns,
            activeTurn,
          }),
        };
      }

      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          messages: boundMessagesForRenderer([...ss.messages, committed]),
        }),
      };
    }),

  updateMessage: (sessionId, messageId, updates) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      const idx = ss.messages.findIndex((m) => m.id === messageId);
      if (idx === -1) return {};
      const updatedMessages = ss.messages.map((m) => {
        if (m.id !== messageId) return m;
        const merged = { ...m, ...updates };
        return updates.content ? slimMessageForRenderer(merged) : merged;
      });
      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          messages: updates.content ? boundMessagesForRenderer(updatedMessages) : updatedMessages,
        }),
      };
    }),

  startExecutionClock: (sessionId, startAt) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      // A follow-up queued while this turn is still running must not restart it.
      if (ss.executionClock.startAt !== null && ss.executionClock.endAt === null) {
        return {};
      }
      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          executionClock: { startAt, endAt: null },
        }),
      };
    }),

  finishExecutionClock: (sessionId, endAt) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      if (ss.executionClock.startAt === null) return {};
      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          executionClock: {
            startAt: ss.executionClock.startAt,
            endAt: endAt ?? Date.now(),
          },
        }),
      };
    }),

  clearExecutionClock: (sessionId) =>
    set((state) => ({
      sessionStates: patchSession(state.sessionStates, sessionId, {
        executionClock: { startAt: null, endAt: null },
      }),
    })),

  setMessages: (sessionId, messages) =>
    set((state) => ({
      sessionStates: patchSession(state.sessionStates, sessionId, {
        messages: boundMessagesForRenderer(messages),
      }),
    })),

  mergeHydratedMessages: (sessionId, messages) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      const hydrated = boundMessagesForRenderer(messages);
      const merged = mergeSnapshotById(hydrated, ss.messages, pickNewerMessage);
      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          messages: merged,
        }),
      };
    }),

  mergeHydratedTraceSteps: (sessionId, steps) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      const hydrated = slimTraceSteps(steps);
      const merged = mergeSnapshotById(hydrated, ss.traceSteps, pickNewerTraceStep);
      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          traceSteps: merged,
        }),
      };
    }),

  setPartialMessage: (sessionId, partial) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      const partialMessage = appendCappedPartial(ss.partialMessage, partial);
      if (partialMessage === ss.partialMessage) return {};
      return {
        sessionStates: patchSession(state.sessionStates, sessionId, { partialMessage }),
      };
    }),

  replaceStreamingPartials: (sessionId, partialMessage, partialThinking) =>
    set((state) => ({
      sessionStates: patchSession(state.sessionStates, sessionId, {
        partialMessage,
        partialThinking,
      }),
    })),

  clearPartialMessage: (sessionId) =>
    set((state) => ({
      sessionStates: patchSession(state.sessionStates, sessionId, { partialMessage: '' }),
    })),

  setPartialThinking: (sessionId, delta) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      const partialThinking = appendCappedPartial(ss.partialThinking, delta);
      if (partialThinking === ss.partialThinking) return {};
      return {
        sessionStates: patchSession(state.sessionStates, sessionId, { partialThinking }),
      };
    }),

  clearPartialThinking: (sessionId) =>
    set((state) => ({
      sessionStates: patchSession(state.sessionStates, sessionId, { partialThinking: '' }),
    })),

  activateNextTurn: (sessionId, stepId) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      if (ss.pendingTurns.length === 0) {
        return {
          sessionStates: patchSession(state.sessionStates, sessionId, {
            activeTurn: null,
          }),
        };
      }

      const [nextMessageId, ...rest] = ss.pendingTurns;
      const updatedMessages = ss.messages.map((message) =>
        message.id === nextMessageId ? { ...message, localStatus: undefined } : message
      );

      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          messages: updatedMessages,
          pendingTurns: rest,
          activeTurn: { stepId, userMessageId: nextMessageId },
        }),
      };
    }),

  beginActiveTurn: (sessionId, stepId, userMessageId) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      const updatedMessages = ss.messages.map((message) =>
        message.id === userMessageId ? { ...message, localStatus: undefined } : message
      );
      const updatedPendingTurns = ss.pendingTurns.filter((id) => id !== userMessageId);

      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          messages: updatedMessages,
          pendingTurns: updatedPendingTurns,
          activeTurn: { stepId, userMessageId },
        }),
      };
    }),

  updateActiveTurnStep: (sessionId, stepId) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      if (!ss.activeTurn || ss.activeTurn.stepId === stepId) return {};
      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          activeTurn: { ...ss.activeTurn, stepId },
        }),
      };
    }),

  clearActiveTurn: (sessionId, stepId) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      if (!ss.activeTurn) return {};
      // Optimistic pending-step-* may never rebind; allow clear from the real
      // thinking step id so Processing cannot stick after a race.
      if (
        stepId &&
        ss.activeTurn.stepId !== stepId &&
        !ss.activeTurn.stepId.startsWith('pending-step-')
      ) {
        return {};
      }
      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          activeTurn: null,
        }),
      };
    }),

  clearPendingTurns: (sessionId) =>
    set((state) => ({
      sessionStates: patchSession(state.sessionStates, sessionId, { pendingTurns: [] }),
    })),

  clearQueuedMessages: (sessionId) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      let hasQueued = false;
      const updatedMessages = ss.messages.map((message) => {
        if (message.localStatus === 'queued') {
          hasQueued = true;
          return { ...message, localStatus: undefined };
        }
        return message;
      });
      // Also remove any queued message IDs from pendingTurns
      const queuedIds = new Set(
        ss.messages.filter((m) => m.localStatus === 'queued').map((m) => m.id)
      );
      const updatedPendingTurns = ss.pendingTurns.filter((id) => !queuedIds.has(id));
      if (!hasQueued) return {};
      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          messages: updatedMessages,
          pendingTurns: updatedPendingTurns,
        }),
      };
    }),

  cancelQueuedMessages: (sessionId) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      let hasQueued = false;
      const updatedMessages = ss.messages.map((message) => {
        if (message.localStatus === 'queued') {
          hasQueued = true;
          return { ...message, localStatus: 'cancelled' as const };
        }
        return message;
      });
      if (!hasQueued) return {};
      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          messages: updatedMessages,
        }),
      };
    }),

  removeQueuedMessage: (sessionId, messageId) => {
    const ss = getSession(get().sessionStates, sessionId);
    const target = ss.messages.find(
      (message) => message.id === messageId && message.localStatus === 'queued'
    );
    if (!target) return null;

    const queueIndex = ss.messages
      .filter((message) => message.localStatus === 'queued')
      .findIndex((message) => message.id === messageId);
    if (queueIndex < 0) return null;

    set((state) => {
      const current = getSession(state.sessionStates, sessionId);
      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          messages: current.messages.filter((message) => message.id !== messageId),
          pendingTurns: current.pendingTurns.filter((id) => id !== messageId),
        }),
      };
    });
    return queueIndex;
  },

  promoteQueuedMessage: (sessionId, messageId) => {
    const ss = getSession(get().sessionStates, sessionId);
    const queueIndex = ss.messages
      .filter((message) => message.localStatus === 'queued')
      .findIndex((message) => message.id === messageId);
    if (queueIndex < 0) return null;

    set((state) => {
      const current = getSession(state.sessionStates, sessionId);
      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          messages: current.messages.map((message) =>
            message.id === messageId ? { ...message, localStatus: undefined } : message
          ),
          pendingTurns: current.pendingTurns.filter((id) => id !== messageId),
        }),
      };
    });
    return queueIndex;
  },

  rebindActiveTurn: (sessionId, userMessageId) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      const index = ss.messages.findIndex(
        (message) => message.id === userMessageId && message.role === 'user'
      );
      if (index < 0) return {};

      const message = { ...ss.messages[index], localStatus: undefined };
      const without = ss.messages.filter((item) => item.id !== userMessageId);
      const firstQueued = without.findIndex((item) => item.localStatus === 'queued');
      const insertAt = firstQueued === -1 ? without.length : firstQueued;
      const messages = [...without.slice(0, insertAt), message, ...without.slice(insertAt)];
      const stepId = ss.activeTurn?.stepId ?? `steer-${userMessageId}`;
      const sameAnchor = ss.activeTurn?.userMessageId === userMessageId;
      const sameOrder = ss.messages[index]?.id === messages[insertAt]?.id && index === insertAt;
      if (sameAnchor && sameOrder && ss.partialMessage === '' && ss.partialThinking === '') {
        return {};
      }

      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          messages,
          pendingTurns: ss.pendingTurns.filter((id) => id !== userMessageId),
          activeTurn: { stepId, userMessageId },
          partialMessage: '',
          partialThinking: '',
        }),
      };
    }),

  // Trace actions
  addTraceStep: (sessionId, step) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          traceSteps: slimTraceSteps([...ss.traceSteps, slimTraceStep(step)]),
        }),
      };
    }),

  updateTraceStep: (sessionId, stepId, updates) =>
    set((state) => {
      const ss = getSession(state.sessionStates, sessionId);
      return {
        sessionStates: patchSession(state.sessionStates, sessionId, {
          traceSteps: ss.traceSteps.map((step) =>
            step.id === stepId ? slimTraceStep({ ...step, ...updates }) : step
          ),
        }),
      };
    }),

  setTraceSteps: (sessionId, steps) =>
    set((state) => ({
      sessionStates: patchSession(state.sessionStates, sessionId, {
        traceSteps: slimTraceSteps(steps),
      }),
    })),

  // UI actions
  setLoading: (loading) => set({ isLoading: loading }),
  toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
  toggleContextPanel: () =>
    set((state) => ({ contextPanelCollapsed: !state.contextPanelCollapsed })),
  setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),
  setContextPanelCollapsed: (collapsed) => set({ contextPanelCollapsed: collapsed }),
  openHtmlPreview: (path, title, kind, shared) =>
    set((state) => {
      const trimmed = path.trim();
      if (!trimmed) {
        return state;
      }
      const prev = state.activeHtmlPreview;
      const samePath = prev?.path === trimmed;
      const resolvedKind =
        kind || (samePath ? prev?.kind : undefined) || previewKindFromPath(trimmed) || 'html';
      const resolvedShared = shared !== undefined ? shared : samePath ? prev?.shared : undefined;
      return {
        activeHtmlPreview: {
          path: trimmed,
          title: title?.trim() || (samePath ? prev?.title : undefined) || undefined,
          kind: resolvedKind,
          revision: samePath ? (prev?.revision ?? 0) + 1 : 1,
          shared: resolvedShared,
        },
        contextPanelCollapsed: false,
      };
    }),
  closeHtmlPreview: () => set({ activeHtmlPreview: null }),
  setShowSettings: (show) =>
    set(
      show
        ? {
            showSettings: true,
            showMatter: false,
            showWorkflows: false,
            showLoops: false,
            showBrainstorm: false,
          }
        : { showSettings: false }
    ),
  // Matter lives on Today (home): "show Matter" means go to Today.
  setShowMatter: (show) =>
    set(
      show
        ? {
            showMatter: false,
            showSettings: false,
            showWorkflows: false,
            showLoops: false,
            showBrainstorm: false,
            activeSessionId: null,
          }
        : { showMatter: false }
    ),
  setShowWorkflows: (show) =>
    set(
      show
        ? {
            showWorkflows: true,
            showSettings: false,
            showMatter: false,
            showLoops: false,
            showBrainstorm: false,
            activeSessionId: null,
          }
        : { showWorkflows: false }
    ),
  setShowLoops: (show) =>
    set(
      show
        ? {
            showLoops: true,
            showSettings: false,
            showMatter: false,
            showWorkflows: false,
            showBrainstorm: false,
            activeSessionId: null,
          }
        : { showLoops: false }
    ),
  setShowBrainstorm: (show) =>
    set(
      show
        ? {
            showBrainstorm: true,
            showSettings: false,
            showMatter: false,
            showWorkflows: false,
            showLoops: false,
            activeSessionId: null,
          }
        : { showBrainstorm: false }
    ),
  setActiveBrainstormId: (id) => set({ activeBrainstormId: id }),
  setBrainstormList: (list) => set({ brainstormList: list }),
  upsertBrainstorm: (detail) =>
    set((state) => {
      const summary = summaryFromDetail(detail);
      const rest = state.brainstormList.filter((item) => item.id !== detail.id);
      return {
        brainstormsById: { ...state.brainstormsById, [detail.id]: detail },
        brainstormList: [summary, ...rest].sort((a, b) => b.updatedAt - a.updatedAt),
      };
    }),
  removeBrainstorm: (id) =>
    set((state) => {
      const next = { ...state.brainstormsById };
      delete next[id];
      return {
        brainstormsById: next,
        brainstormList: state.brainstormList.filter((item) => item.id !== id),
        activeBrainstormId: state.activeBrainstormId === id ? null : state.activeBrainstormId,
      };
    }),
  setFollowUpsTab: (tab) => set({ followUpsTab: tab }),
  setAutomationsTab: (tab) => set({ automationsTab: tab }),
  setInspectorTab: (tab) => set({ inspectorTab: tab }),
  setSettingsTab: (tab) => set({ settingsTab: tab }),
  setMatterBadgeCount: (count) => set({ matterBadgeCount: Math.max(0, count) }),
  setLoopsBadgeCount: (count) => set({ loopsBadgeCount: Math.max(0, count) }),
  setMatterFocusMeetingId: (meetingId) =>
    set(
      meetingId == null
        ? { matterFocusMeetingId: null, matterFocusPrepFullscreen: false }
        : { matterFocusMeetingId: meetingId }
    ),
  setMatterFocusItemId: (itemId) =>
    set(itemId == null ? { matterFocusItemId: null } : { matterFocusItemId: itemId }),
  openMatterToItem: (itemId) =>
    set({
      matterFocusItemId: itemId,
      matterFocusMeetingId: null,
      matterFocusPrepFullscreen: false,
      showMatter: false,
      showSettings: false,
      showWorkflows: false,
      showLoops: false,
      showBrainstorm: false,
      activeSessionId: null,
    }),
  openMatterToMeeting: (meetingId, options) =>
    set({
      matterFocusMeetingId: meetingId,
      matterFocusItemId: null,
      matterFocusPrepFullscreen: Boolean(options?.prepFullscreen),
      showMatter: false,
      showSettings: false,
      showWorkflows: false,
      showLoops: false,
      showBrainstorm: false,
      activeSessionId: null,
    }),
  setMatterPrepLoadingId: (meetingId) => set({ matterPrepLoadingId: meetingId }),
  setHubUsage: (snapshot) => set({ hubUsage: snapshot }),
  setBackendModelsCatalog: (models) => set({ backendModelsCatalog: models }),
  setComposerMode: (mode) => set({ composerMode: mode }),
  setAskGrowthOSOpen: (open) =>
    set((state) =>
      open
        ? { askGrowthOSOpen: true }
        : { askGrowthOSOpen: false, askGrowthOSSessionId: state.askGrowthOSSessionId }
    ),
  toggleAskGrowthOS: () =>
    set((state) =>
      state.askGrowthOSOpen ? { askGrowthOSOpen: false } : { askGrowthOSOpen: true }
    ),
  setAskGrowthOSSessionId: (sessionId) => set({ askGrowthOSSessionId: sessionId }),

  // Permission actions — queue so multi-tool asks (e.g. Slack posts to N channels)
  // are not overwritten when several permission.request events arrive.
  setPendingPermission: (permission) =>
    set(
      permission
        ? { pendingPermission: permission }
        : { pendingPermission: null, permissionQueue: [] }
    ),
  enqueuePermission: (permission) =>
    set((state) => {
      const activeId = state.pendingPermission?.toolUseId;
      if (activeId === permission.toolUseId) {
        return { pendingPermission: permission };
      }
      if (state.permissionQueue.some((p) => p.toolUseId === permission.toolUseId)) {
        return {
          permissionQueue: state.permissionQueue.map((p) =>
            p.toolUseId === permission.toolUseId ? permission : p
          ),
        };
      }
      if (!state.pendingPermission) {
        return { pendingPermission: permission };
      }
      return { permissionQueue: [...state.permissionQueue, permission] };
    }),
  dequeuePermission: (toolUseId) =>
    set((state) => {
      if (state.pendingPermission?.toolUseId === toolUseId) {
        const [next, ...rest] = state.permissionQueue;
        return {
          pendingPermission: next ?? null,
          permissionQueue: rest,
        };
      }
      return {
        permissionQueue: state.permissionQueue.filter((p) => p.toolUseId !== toolUseId),
      };
    }),
  setSessionAlwaysAllow: (sessionId, tools) =>
    set((state) => {
      const prev = state.sessionAlwaysAllowBySession[sessionId];
      if (prev && prev.length === tools.length && prev.every((tool, i) => tool === tools[i])) {
        return state;
      }
      return {
        sessionAlwaysAllowBySession: {
          ...state.sessionAlwaysAllowBySession,
          [sessionId]: tools,
        },
      };
    }),
  rememberAskedPermissionTool: (sessionId, toolName) =>
    set((state) => {
      const tool = toolName.trim().toLowerCase();
      if (!sessionId || !tool) return state;
      const prev = state.askedPermissionToolsBySession[sessionId] ?? [];
      if (prev.includes(tool)) return state;
      return {
        askedPermissionToolsBySession: {
          ...state.askedPermissionToolsBySession,
          [sessionId]: [...prev, tool],
        },
      };
    }),

  // AskUserQuestion actions
  setPendingQuestion: (question) =>
    set((state) => ({
      pendingQuestionsBySessionId: {
        ...state.pendingQuestionsBySessionId,
        [question.sessionId]: question,
      },
    })),
  clearPendingQuestion: (sessionId, questionId) =>
    set((state) => {
      const current = state.pendingQuestionsBySessionId[sessionId];
      if (!current) {
        return state;
      }
      if (questionId && current.questionId !== questionId) {
        return state;
      }
      const next = { ...state.pendingQuestionsBySessionId };
      delete next[sessionId];
      return { pendingQuestionsBySessionId: next };
    }),

  setPendingSleep: (sleep) =>
    set((state) => ({
      pendingSleepBySessionId: {
        ...state.pendingSleepBySessionId,
        [sleep.sessionId]: sleep,
      },
    })),
  clearPendingSleep: (sessionId, sleepId) =>
    set((state) => {
      const current = state.pendingSleepBySessionId[sessionId];
      if (!current) {
        return state;
      }
      if (sleepId && current.sleepId !== sleepId) {
        return state;
      }
      const next = { ...state.pendingSleepBySessionId };
      delete next[sessionId];
      return { pendingSleepBySessionId: next };
    }),

  // Sudo password actions
  setPendingSudoPassword: (request) => set({ pendingSudoPassword: request }),

  // Settings actions
  setSettings: (updates) =>
    set((state) => ({
      settings: { ...state.settings, ...updates },
    })),
  updateSettings: (updates) => {
    if (typeof window !== 'undefined' && window.electronAPI) {
      window.electronAPI.send({
        type: 'settings.update',
        payload: updates as Record<string, unknown>,
      });
    }
    set((state) => ({
      settings: { ...state.settings, ...updates },
    }));
  },

  // Config actions
  setAppConfig: (config) => set({ appConfig: config }),
  setIsConfigured: (configured) => set({ isConfigured: configured }),
  markInitialConfigStatusSeen: () => set({ hasSeenInitialConfigStatus: true }),
  setGlobalNotice: (notice) => set({ globalNotice: notice }),
  clearGlobalNotice: () => set({ globalNotice: null }),

  // Working directory actions
  setWorkingDir: (path) => set({ workingDir: path }),
  setDefaultWorkingDir: (path) => set({ defaultWorkingDir: path }),

  setActiveDivision: (division) =>
    set((state) => {
      saveActiveDivisionToStorage(division);
      const activeSession =
        state.activeSessionId != null
          ? state.sessions.find((s) => s.id === state.activeSessionId)
          : null;
      const keepActive =
        activeSession && sessionMatchesActiveDivision(activeSession, division)
          ? state.activeSessionId
          : null;
      const divisionChanged = JSON.stringify(state.activeDivision) !== JSON.stringify(division);
      // Drop cross-project pending workdir so WelcomeView / new chats don't keep the old path.
      const shouldResetWorkdir = divisionChanged && !keepActive && Boolean(state.defaultWorkingDir);
      return {
        activeDivision: division,
        activeSessionId: keepActive,
        ...(shouldResetWorkdir ? { workingDir: state.defaultWorkingDir } : {}),
      };
    }),

  openSessionWithDivision: (sessionId) => {
    const session = useAppStore.getState().sessions.find((item) => item.id === sessionId);
    if (!session) return false;
    const division = activeDivisionFromSession(session);
    saveActiveDivisionToStorage(division);
    useAppStore.setState({ activeDivision: division });
    useAppStore.getState().setActiveSession(sessionId);
    return true;
  },

  initializeChatPopoutSession: (sessionId) => {
    set({ activeSessionId: sessionId });
  },

  setPopoutSessionOpen: (sessionId, open) =>
    set((state) => {
      const next = { ...state.poppedOutSessionIds };
      if (open) {
        next[sessionId] = true;
      } else {
        delete next[sessionId];
      }
      return { poppedOutSessionIds: next };
    }),

  // Sandbox setup actions
  setSandboxSetupProgress: (progress) => set({ sandboxSetupProgress: progress }),
  setSandboxSetupComplete: (complete) => set({ isSandboxSetupComplete: complete }),

  // Sandbox sync actions
  setSandboxSyncStatus: (status) => set({ sandboxSyncStatus: status }),
  setSkillsStorageChangedAt: (timestamp) => set({ skillsStorageChangedAt: timestamp }),
  setSkillsStorageChangeEvent: (event) => set({ skillsStorageChangeEvent: event }),

  setChatLoopStatus: (sessionId, status) =>
    set((state) => {
      if (!status) {
        if (!(sessionId in state.chatLoopBySessionId)) return {};
        const next = { ...state.chatLoopBySessionId };
        delete next[sessionId];
        return { chatLoopBySessionId: next };
      }
      return {
        chatLoopBySessionId: {
          ...state.chatLoopBySessionId,
          [sessionId]: status,
        },
      };
    }),

  setYorkLlmQueueStatus: (sessionId, status) =>
    set((state) => {
      if (!status) {
        if (!(sessionId in state.yorkLlmQueueBySessionId)) return {};
        const next = { ...state.yorkLlmQueueBySessionId };
        delete next[sessionId];
        return { yorkLlmQueueBySessionId: next };
      }
      return {
        yorkLlmQueueBySessionId: {
          ...state.yorkLlmQueueBySessionId,
          [sessionId]: status,
        },
      };
    }),

  setMatterChatDraft: (sessionId, draft) =>
    set((state) => ({
      matterChatDraftBySessionId: {
        ...state.matterChatDraftBySessionId,
        [sessionId]: draft,
      },
    })),

  clearMatterChatDraft: (sessionId) =>
    set((state) => {
      if (!(sessionId in state.matterChatDraftBySessionId)) return {};
      const next = { ...state.matterChatDraftBySessionId };
      delete next[sessionId];
      return { matterChatDraftBySessionId: next };
    }),

  // Context window actions
  setSessionContextWindow: (sessionId, contextWindow) =>
    set((state) => ({
      sessionStates: patchSession(state.sessionStates, sessionId, { contextWindow }),
    })),

  // Compaction history actions
  addCompactionEvent: (sessionId, event) =>
    set((state) => {
      const current = state.sessionStates[sessionId] ?? DEFAULT_SESSION_STATE;
      return {
        sessionStates: {
          ...state.sessionStates,
          [sessionId]: {
            ...current,
            compactionHistory: [...current.compactionHistory, event],
          },
        },
      };
    }),

  // System theme actions
  setSystemDarkMode: (dark) => set({ systemDarkMode: dark }),
}));

// Expose helpers for nav-server (CLI-driven UI navigation via executeJavaScript)
if (typeof window !== 'undefined') {
  const w = window as unknown as Record<string, unknown>;

  w.__getNavStatus = () => {
    const s = useAppStore.getState();
    return {
      showSettings: !!s.showSettings,
      showMatter: !!s.showMatter,
      showWorkflows: !!s.showWorkflows,
      showLoops: !!s.showLoops,
      showBrainstorm: !!s.showBrainstorm,
      activeBrainstormId: s.activeBrainstormId,
      askGrowthOSOpen: !!s.askGrowthOSOpen,
      activeSessionId: s.activeSessionId || null,
      sessionCount: (s.sessions || []).length,
    };
  };

  w.__navigate = (page: string, tab?: string, sessionId?: string) => {
    const store = useAppStore.getState();
    if (page === 'welcome') {
      store.setShowSettings(false);
      store.setShowMatter(false);
      store.setShowWorkflows(false);
      store.setShowLoops(false);
      store.setShowBrainstorm(false);
      store.setAskGrowthOSOpen(false);
      store.setActiveSession(null);
    } else if (page === 'matter') {
      const enabled =
        store.appConfig?.matterEnabled ?? store.appConfig?.matterRuntime?.enabled ?? true;
      if (!enabled) return false;
      store.setShowMatter(true);
    } else if (page === 'workflows') {
      store.setShowWorkflows(true);
    } else if (page === 'loops') {
      store.setShowLoops(true);
    } else if (page === 'brainstorm') {
      store.setShowBrainstorm(true);
      if (sessionId) store.setActiveBrainstormId(sessionId);
    } else if (page === 'settings') {
      if (tab === 'workflows') {
        store.setShowWorkflows(true);
        return true;
      }
      store.setSettingsTab(tab || 'connectors');
      store.setShowSettings(true);
    } else if (page === 'ask') {
      store.setAskGrowthOSOpen(true);
    } else if (page === 'session') {
      if (!sessionId || typeof sessionId !== 'string') return false;
      const exists = store.sessions.some((s) => s.id === sessionId);
      if (!exists) return false;
      store.setShowSettings(false);
      store.setShowMatter(false);
      store.setShowWorkflows(false);
      store.setShowLoops(false);
      store.setShowBrainstorm(false);
      store.setAskGrowthOSOpen(false);
      store.openSessionWithDivision(sessionId);
    }
    return true;
  };
}
