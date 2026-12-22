import type {
  BrainstormCreateInput,
  BrainstormDetail,
  BrainstormIdeaPatch,
} from '../../shared/brainstorm-types';
import type { ActiveDivision, WorkspaceDivisionKind } from '../../shared/workspace-division';
import type { ChatSearchScope } from '../../shared/chat-search';
import type { ExternalReferenceContent } from '../../shared/external-reference';
import type { SubagentConfig } from '../../shared/subagent-config';

export type {
  ExternalReferenceContent,
  ExternalReferenceSource,
} from '../../shared/external-reference';

// Session types
export interface Session {
  id: string;
  title: string;
  claudeSessionId?: string;
  openaiThreadId?: string;
  status: SessionStatus;
  cwd?: string;
  mountedPaths: MountedPath[];
  allowedTools: string[];
  memoryEnabled: boolean;
  model?: string;
  /** When set, agent runs use this provider instead of global config. */
  provider?: string;
  /** When true, session model/provider stay pinned and are not overwritten from config. */
  modelLocked?: boolean;
  /** Workspace division: general / hub / project / client / folder. Defaults to general. */
  division?: WorkspaceDivisionKind;
  /** Hub project id when division === 'project'. */
  hubProjectId?: string | null;
  /** Hub project display name when division === 'project'. */
  hubProjectName?: string | null;
  /** LaunchPad numeric project id when division === 'project'. */
  launchpadProjectId?: number | null;
  /** LaunchPad project display name. */
  launchpadProjectName?: string | null;
  /** Personal folder id when division === 'folder'. */
  folderId?: string | null;
  folderName?: string | null;
  /** Company project canonical key (hub:… or lp:…). */
  canonicalKey?: string | null;
  /** Hub client display name when division === 'client'. */
  clientName?: string | null;
  /** JSON array of client projects when division === 'client'. */
  clientProjectIds?: string | null;
  /** When true, session stays in the sidebar Pinned group. */
  pinned?: boolean;
  /** When true, chat is in-memory only and does not update long-term memory. */
  incognito?: boolean;
  /** Shared-collab room id (ephemeral Yjs relay). */
  collabRoomId?: string | null;
  /** Local role in the shared room. */
  collabRole?: 'owner' | 'member' | null;
  /**
   * When true, tool permission `ask` decisions are auto-allowed (workflow agent
   * steps). Hard `deny` rules and MCP write kill-switch still apply.
   * Runtime enforcement is session-id scoped in the permission store so it
   * survives DB reload during the run.
   */
  autoApproveToolPermissions?: boolean;
  /**
   * When true, no skills are listed to the model, auto-injected, or expanded
   * from /skill or @skill mentions for this chat.
   */
  skillsDisabled?: boolean;
  /** chat sessions appear in the sidebar. brainstorm sessions open from the Brainstorm page. */
  kind?: 'chat' | 'brainstorm';
  createdAt: number;
  updatedAt: number;
}

export type SessionStatus = 'idle' | 'running' | 'completed' | 'error';

export interface MountedPath {
  virtual: string;
  real: string;
}

// Message types
export interface Message {
  id: string;
  sessionId: string;
  role: MessageRole;
  content: ContentBlock[];
  timestamp: number;
  api?: string;
  provider?: string;
  model?: string;
  tokenUsage?: TokenUsage;
  localStatus?: 'queued' | 'cancelled';
  executionTimeMs?: number;
  /** Display name of the person who sent this message in a shared chat. */
  authorName?: string;
  /** Cognito sub of the person who sent this message in a shared chat. */
  authorSub?: string;
}

export type MessageRole = 'user' | 'assistant' | 'system';

export type ContentBlock =
  | TextContent
  | ImageContent
  | FileAttachmentContent
  | MeetingAttachmentContent
  | MeetingTranscriptContent
  | LiveAssistActivityContent
  | ExternalReferenceContent
  | ToolUseContent
  | ToolResultContent
  | ThinkingContent;

export interface TextContent {
  type: 'text';
  text: string;
}

export interface ImageContent {
  type: 'image';
  source: {
    type: 'base64';
    media_type: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
    data: string;
  };
}

export interface FileAttachmentContent {
  type: 'file_attachment';
  filename: string;
  relativePath: string; // Path relative to session's .tmp folder
  size: number;
  mimeType?: string;
  inlineDataBase64?: string;
}

export interface MeetingAttachmentContent {
  type: 'meeting_attachment';
  meetingId: string;
  title: string;
  includeTranscript?: boolean;
}

export interface MeetingTranscriptContent {
  type: 'meeting_transcript';
  segmentId: string;
  speaker?: string | null;
  text: string;
}

export type LiveAssistActivityPhase =
  | 'detected'
  | 'answering'
  | 'planning'
  | 'mcp'
  | 'summarizing'
  | 'done'
  | 'failed';

export interface LiveAssistActivityContent {
  type: 'live_assist_activity';
  activityId: string;
  phase: LiveAssistActivityPhase;
  question: string;
  detail?: string;
  status: 'running' | 'completed' | 'failed';
}

export interface ToolUseContent {
  type: 'tool_use';
  id: string;
  name: string;
  displayName?: string;
  input: Record<string, unknown>;
}

export interface ToolResultContent {
  type: 'tool_result';
  toolUseId: string;
  content: string;
  isError?: boolean;
  images?: Array<{
    data: string; // base64 encoded image data
    mimeType: string; // e.g., 'image/png'
  }>;
}

export interface ThinkingContent {
  type: 'thinking';
  thinking: string;
}

export interface TokenUsage {
  input: number;
  output: number;
  /** Anthropic prompt-cache read tokens (0.10× price when hit). */
  cacheRead?: number;
  /** Anthropic prompt-cache write / creation tokens. */
  cacheWrite?: number;
}

// Trace types for visualization
export interface TraceStep {
  id: string;
  type: TraceStepType;
  status: TraceStepStatus;
  title: string;
  content?: string;
  toolName?: string;
  toolInput?: Record<string, unknown>;
  toolOutput?: string;
  isError?: boolean;
  timestamp: number;
  duration?: number;
}

export type TraceStepType = 'thinking' | 'text' | 'tool_call' | 'tool_result';
export type TraceStepStatus = 'pending' | 'running' | 'completed' | 'error';

export type ScheduleRepeatUnit = 'minute' | 'hour' | 'day';
export type ScheduleWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface DailyScheduleConfig {
  kind: 'daily';
  times: string[];
}

export interface WeeklyScheduleConfig {
  kind: 'weekly';
  weekdays: ScheduleWeekday[];
  times: string[];
}

export type ScheduleConfig = DailyScheduleConfig | WeeklyScheduleConfig;

export interface ScheduleTask {
  id: string;
  title: string;
  prompt: string;
  cwd: string;
  runAt: number;
  nextRunAt: number | null;
  scheduleConfig: ScheduleConfig | null;
  repeatEvery: number | null;
  repeatUnit: ScheduleRepeatUnit | null;
  enabled: boolean;
  lastRunAt: number | null;
  lastRunSessionId: string | null;
  lastError: string | null;
  /** Model id used when the task runs. */
  model: string;
  /** Provider for the locked model. */
  provider: string;
  kind: 'schedule' | 'loop' | 'watch';
  sessionMode: 'new' | 'continue';
  boundSessionId: string | null;
  watchConfig: WatchConfig | null;
  lastState: string | null;
  lastCheckedAt: number | null;
  consecutiveUnchanged: number;
  /** Workspace division where run chats are created. */
  division: 'general' | 'hub' | 'project' | 'folder';
  hubProjectId: string | null;
  hubProjectName: string | null;
  launchpadProjectId: number | null;
  launchpadProjectName: string | null;
  folderId: string | null;
  folderName: string | null;
  canonicalKey: string | null;
  createdAt: number;
  updatedAt: number;
}

export type WatchCheckType = 'http' | 'command' | 'file' | 'agent';
export type WatchCompareMode = 'hash' | 'status' | 'jsonpath' | 'regex';

export interface WatchConfig {
  checkType: WatchCheckType;
  checkConfig: Record<string, string>;
  compareMode: WatchCompareMode;
  lastState?: string;
  lastCheckedAt?: number;
  consecutiveUnchanged?: number;
}

export interface ScheduleCreateInput {
  title?: string;
  prompt: string;
  cwd: string;
  runAt: number;
  nextRunAt?: number | null;
  scheduleConfig?: ScheduleConfig | null;
  repeatEvery?: number | null;
  repeatUnit?: ScheduleRepeatUnit | null;
  enabled?: boolean;
  model?: string;
  provider?: string;
  kind?: 'schedule' | 'loop' | 'watch';
  sessionMode?: 'new' | 'continue';
  boundSessionId?: string | null;
  watchConfig?: WatchConfig | null;
  division?: WorkspaceDivisionKind;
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

export interface ScheduleUpdateInput {
  title?: string;
  prompt?: string;
  cwd?: string;
  runAt?: number;
  nextRunAt?: number | null;
  scheduleConfig?: ScheduleConfig | null;
  repeatEvery?: number | null;
  repeatUnit?: ScheduleRepeatUnit | null;
  enabled?: boolean;
  lastRunAt?: number | null;
  lastRunSessionId?: string | null;
  lastError?: string | null;
  model?: string;
  provider?: string;
  kind?: 'schedule' | 'loop' | 'watch';
  sessionMode?: 'new' | 'continue';
  boundSessionId?: string | null;
  watchConfig?: WatchConfig | null;
  lastState?: string | null;
  lastCheckedAt?: number | null;
  consecutiveUnchanged?: number;
  division?: WorkspaceDivisionKind;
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

export interface ChatLoopStatus {
  sessionId: string;
  kind: 'interval' | 'goal';
  prompt: string;
  intervalMs: number;
  tickCount: number;
  maxIterations: number | null;
  startedAt: number;
  nextTickAt: number | null;
  stopReason: string | null;
}

export interface ChatLoopStartInput {
  sessionId: string;
  kind: 'interval' | 'goal';
  prompt: string;
  intervalMs: number;
  maxIterations?: number | null;
  runImmediately?: boolean;
}

// Skills types
export interface Skill {
  id: string;
  name: string;
  description?: string;
  type: SkillType;
  enabled: boolean;
  config?: Record<string, unknown>;
  createdAt: number;
  /** When false, skill is hidden from the `/` slash menu. Default true. */
  userInvocable?: boolean;
  /** When true, skill is excluded from model auto-invocation. Default false. */
  disableModelInvocation?: boolean;
  /** Optional hint shown in the slash menu for arguments. */
  argumentHint?: string;
  /** Hub AI skills library id when installed from York Hub. */
  hubSkillId?: string;
}

export type SkillType = 'builtin' | 'mcp' | 'custom';

export type PluginComponentKind = 'skills' | 'commands' | 'agents' | 'hooks' | 'mcp';

export interface PluginComponentCounts {
  skills: number;
  commands: number;
  agents: number;
  hooks: number;
  mcp: number;
}

export interface PluginComponentEnabledState {
  skills: boolean;
  commands: boolean;
  agents: boolean;
  hooks: boolean;
  mcp: boolean;
}

export interface PluginCatalogItemV2 {
  name: string;
  description?: string;
  version?: string;
  authorName?: string;
  installable: boolean;
  hasManifest: boolean;
  componentCounts: PluginComponentCounts;
  pluginId?: string;
  installCommand?: string;
  detailUrl?: string;
  catalogSource?: 'claude-marketplace';
}

export interface PluginCatalogItem extends PluginCatalogItemV2 {
  skillCount: number;
  hasSkills: boolean;
}

export interface InstalledPlugin {
  pluginId: string;
  name: string;
  description?: string;
  version?: string;
  authorName?: string;
  enabled: boolean;
  sourcePath: string;
  runtimePath: string;
  componentCounts: PluginComponentCounts;
  componentsEnabled: PluginComponentEnabledState;
  installedAt: number;
  updatedAt: number;
}

export interface PluginInstallResultV2 {
  plugin: InstalledPlugin;
  installedSkills: string[];
  warnings: string[];
}

export interface PluginToggleResult {
  success: boolean;
  plugin: InstalledPlugin;
}

export interface PluginInstallResult {
  pluginName: string;
  installedSkills: string[];
  skippedSkills: string[];
  errors: string[];
}

export interface SkillsStorageChangeEvent {
  path: string;
  reason: 'updated' | 'path_changed' | 'fallback' | 'watcher_error';
  message?: string;
}

export interface HubSkillCatalogEntry {
  id: string;
  title: string;
  description?: string;
  slug?: string;
}

// Memory types
export interface MemoryEntry {
  id: string;
  sessionId: string;
  content: string;
  metadata: MemoryMetadata;
  createdAt: number;
}

export interface MemoryMetadata {
  source: string;
  timestamp: number;
  tags: string[];
}

export type MemorySearchScope = 'workspace' | 'global' | 'all';
export type MemorySearchKind = 'core' | 'experience_session' | 'experience_chunk' | 'raw_session';

export interface MemoryTranscriptTurn {
  role: string;
  content: string;
  messageId?: string;
  timestamp?: number;
}

export interface ChunkMemoryItem {
  id: string;
  sessionId: string;
  sourceWorkspace?: string | null;
  sourceWorkspaceLabel?: string;
  sourceSessionId: string;
  sourceSessionTitle?: string;
  sourceSessionDate?: string;
  summary: string;
  details: string;
  keywords: string[];
  sourceTurns: number[];
  rawText: string;
  sessionDate: string;
  createdAt: string;
  ingestedAt: string;
  embedding: number[];
}

export interface SessionMemoryItem {
  id: string;
  sessionId: string;
  sourceWorkspace?: string | null;
  sourceWorkspaceLabel?: string;
  sourceSessionId: string;
  sourceSessionTitle?: string;
  sourceSessionDate?: string;
  summary: string;
  keywords: string[];
  chunkIds: string[];
  rawSession: MemoryTranscriptTurn[];
  sessionDate: string;
  createdAt: string;
  ingestedAt: string;
  embedding: number[];
}

export interface MemoryDebugFileInfo {
  kind: 'core' | 'experience' | 'state' | 'artifacts';
  label: string;
  filePath: string;
  exists: boolean;
  sizeBytes: number;
  updatedAt: number | null;
  sessionCount?: number;
  chunkCount?: number;
}

export interface MemoryDebugFileContent {
  kind: MemoryDebugFileInfo['kind'];
  filePath: string;
  text: string;
  parsed: unknown | null;
  sizeBytes: number;
  updatedAt: number | null;
}

export interface MemoryInspectSessionResult {
  sourceWorkspace?: string | null;
  filePath: string;
  session: SessionMemoryItem;
  chunks: ChunkMemoryItem[];
}

export interface CoreMemoryListEntry {
  combinedKey: string;
  category?: 'identity' | 'preferences' | 'skills' | 'interests';
  key: string;
  value: string;
  /** Written by the user in Settings; extraction and rebuild keep it as is. */
  userWritten: boolean;
}

export interface MemoryOverview {
  enabled: boolean;
  storageRoot: string;
  coreFilePath: string;
  experienceFilePath: string;
  stateFilePath: string;
  coreCount: number;
  experienceSessionCount: number;
  experienceChunkCount: number;
  sourceWorkspaceCount: number;
  failedSessionCount: number;
  latestIngestionAt: number | null;
  latestError: string | null;
  currentWorkspace?: {
    workspaceKey: string;
    experienceSessionCount: number;
    experienceChunkCount: number;
  };
  topSourceWorkspaces: Array<{
    workspaceKey: string;
    sessionCount: number;
    chunkCount: number;
  }>;
}

export interface MemorySearchResult {
  id: string;
  recordId: string;
  kind: MemorySearchKind;
  title: string;
  summary: string;
  contentPreview: string;
  workspaceKey?: string;
  sourceWorkspace?: string | null;
  sourceWorkspaceLabel?: string;
  sourceSessionId?: string;
  sourceSessionTitle?: string;
  sessionId?: string;
  sessionTitle?: string;
  category?: 'identity' | 'preferences' | 'skills' | 'interests';
  score: number;
  createdAt: number;
  updatedAt?: number;
  keywords?: string[];
  sourceFile?: string;
}

export interface MemoryReadResult extends MemorySearchResult {
  rawText?: string;
  details?: string;
  rawSession?: MemoryTranscriptTurn[];
  sourceTurns?: number[];
  chunkIds?: string[];
  sourceExcerpt?: string;
}

// Permission types
export interface PermissionRequest {
  toolUseId: string;
  toolName: string;
  input: Record<string, unknown>;
  sessionId: string;
  /** Epoch ms when the ask auto-expires (timeout). */
  expiresAt?: number;
  /** Canonical tool name for rule matching (may differ from display toolName). */
  canonicalToolName?: string;
}

export type PermissionResult = 'allow' | 'deny' | 'allow_always' | 'timeout';

// Sudo password types
export interface SudoPasswordRequest {
  toolUseId: string;
  command: string;
  sessionId: string;
}

// AskUserQuestion types — interactive clarifying questions (A/B/C/D + Recommended)
export interface QuestionOption {
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface QuestionItem {
  question: string;
  header?: string;
  options?: QuestionOption[];
  multiSelect?: boolean;
}

export interface UserQuestionRequest {
  questionId: string;
  sessionId: string;
  toolUseId: string;
  questions: QuestionItem[];
}

export interface UserQuestionResponse {
  questionId: string;
  sessionId: string;
  answer: string; // JSON string of Record<number, string[]> (questionIndex -> selected labels / free text)
}

/** Skippable Sleep tool — pause between polls; Skip completes the wait. */
export interface SleepRequest {
  sleepId: string;
  sessionId: string;
  toolUseId: string;
  durationMs: number;
  startedAt: number;
  endsAt: number;
}

export interface SleepSkipResponse {
  sleepId: string;
  sessionId: string;
}

export interface PermissionRule {
  tool: string;
  pattern?: string;
  action: 'allow' | 'deny' | 'ask';
}

// IPC Event types
export type ClientEvent =
  | {
      type: 'session.start';
      payload: {
        title: string;
        prompt: string;
        cwd?: string;
        allowedTools?: string[];
        content?: ContentBlock[];
        memoryEnabled?: boolean;
        /** When true, session is ephemeral (not persisted) and memory is disabled. */
        incognito?: boolean;
        skillsDisabled?: boolean;
        division?: WorkspaceDivisionKind;
        hubProjectId?: string | null;
        hubProjectName?: string | null;
        launchpadProjectId?: number | null;
        launchpadProjectName?: string | null;
        folderId?: string | null;
        folderName?: string | null;
        canonicalKey?: string | null;
        clientName?: string | null;
        clientProjectIds?: string | null;
      };
    }
  | {
      /** Create an idle session without enqueueing / running a prompt. */
      type: 'session.create';
      payload: {
        title: string;
        cwd?: string;
        allowedTools?: string[];
        memoryEnabled?: boolean;
        incognito?: boolean;
        division?: WorkspaceDivisionKind;
        hubProjectId?: string | null;
        hubProjectName?: string | null;
        launchpadProjectId?: number | null;
        launchpadProjectName?: string | null;
        folderId?: string | null;
        folderName?: string | null;
        canonicalKey?: string | null;
        clientName?: string | null;
        clientProjectIds?: string | null;
      };
    }
  | {
      type: 'session.continue';
      payload: { sessionId: string; prompt: string; content?: ContentBlock[] };
    }
  | {
      type: 'session.editLast';
      payload: { sessionId: string; prompt: string; content?: ContentBlock[] };
    }
  | {
      type: 'session.imageTurn';
      payload: {
        modelId: string;
        prompt: string;
        content?: ContentBlock[];
        sessionId?: string;
        title?: string;
        cwd?: string;
        allowedTools?: string[];
        memoryEnabled?: boolean;
        incognito?: boolean;
        division?: WorkspaceDivisionKind;
        hubProjectId?: string | null;
        hubProjectName?: string | null;
        launchpadProjectId?: number | null;
        launchpadProjectName?: string | null;
        folderId?: string | null;
        folderName?: string | null;
        canonicalKey?: string | null;
        clientName?: string | null;
        clientProjectIds?: string | null;
      };
    }
  | { type: 'session.stop'; payload: { sessionId: string } }
  | {
      /** Chat currently on screen, or null when a feature page covers the chat. */
      type: 'app.foregroundSession';
      payload: { sessionId: string | null };
    }
  | { type: 'session.dequeue'; payload: { sessionId: string; queueIndex: number } }
  | { type: 'session.steer-queued'; payload: { sessionId: string; queueIndex: number } }
  | { type: 'session.delete'; payload: { sessionId: string } }
  | { type: 'session.rename'; payload: { sessionId: string; title: string } }
  | { type: 'session.batchDelete'; payload: { sessionIds: string[] } }
  | { type: 'session.setPinned'; payload: { sessionId: string; pinned: boolean } }
  | {
      type: 'session.setSkillsDisabled';
      payload: { sessionId: string; skillsDisabled: boolean };
    }
  | { type: 'session.setTitle'; payload: { sessionId: string; title: string } }
  | { type: 'session.list'; payload: Record<string, never> }
  | { type: 'session.getMessages'; payload: { sessionId: string } }
  | { type: 'session.getTraceSteps'; payload: { sessionId: string } }
  | {
      type: 'session.compact';
      payload: { sessionId: string; customInstructions?: string };
    }
  | { type: 'session.getContextUsage'; payload: { sessionId: string } }
  | {
      type: 'session.searchChats';
      payload: {
        query: string;
        limit?: number;
        scope?: ChatSearchScope;
        activeDivision?: ActiveDivision | null;
      };
    }
  | {
      type: 'permission.response';
      payload: {
        toolUseId: string;
        sessionId: string;
        result: PermissionResult;
        /** User-edited string fields (e.g. a draft message) to apply before the tool runs. */
        editedInput?: Record<string, unknown>;
      };
    }
  | { type: 'permission.hold'; payload: { toolUseId: string } }
  | { type: 'question.response'; payload: UserQuestionResponse }
  | { type: 'sleep.skip'; payload: SleepSkipResponse }
  | {
      type: 'sudo.password.response';
      payload: { toolUseId: string; sessionId: string; password: string | null };
    }
  | { type: 'settings.update'; payload: Record<string, unknown> }
  | { type: 'folder.select'; payload: Record<string, never> }
  | { type: 'skill.selectFile'; payload: Record<string, never> }
  | { type: 'workdir.get'; payload: Record<string, never> }
  | { type: 'workdir.set'; payload: { path: string; sessionId?: string } }
  | { type: 'workdir.select'; payload: { sessionId?: string; currentPath?: string } }
  | { type: 'brainstorm.list'; payload: Record<string, never> }
  | { type: 'brainstorm.profile'; payload: Record<string, never> }
  | { type: 'brainstorm.get'; payload: { id: string } }
  | { type: 'brainstorm.getBySession'; payload: { sessionId: string } }
  | { type: 'brainstorm.create'; payload: BrainstormCreateInput }
  | { type: 'brainstorm.updateIdea'; payload: { id: string; patch: BrainstormIdeaPatch } }
  | { type: 'brainstorm.addIdea'; payload: { brainstormId: string; title: string; body?: string } }
  | { type: 'brainstorm.delete'; payload: { id: string } }
  | { type: 'brainstorm.exportBrief'; payload: { id: string } }
  | { type: 'brainstorm.setModel'; payload: { id: string; model: string; provider: string } }
  | { type: 'brainstorm.addThought'; payload: { id: string; ideaId?: string | null; text: string } }
  | { type: 'brainstorm.addFiles'; payload: { id: string; paths: string[] } }
  | { type: 'brainstorm.share'; payload: { id: string } }
  | { type: 'brainstorm.join'; payload: { roomId: string } }
  | { type: 'window.openSession'; payload: { sessionId: string } }
  | { type: 'window.focusSession'; payload: { sessionId: string } }
  | {
      type: 'window.claimSession';
      payload: { sessionId: string; owner?: 'main' | 'popout' };
    }
  | { type: 'window.getChatReplayState'; payload: { sessionId: string } };

// Sandbox setup types (app startup)
export type SandboxSetupPhase =
  | 'checking' // Checking WSL/Lima availability
  | 'creating' // Creating Lima instance (macOS only)
  | 'starting' // Starting Lima instance (macOS only)
  | 'installing_node' // Installing Node.js
  | 'installing_python' // Installing Python
  | 'installing_pip' // Installing pip
  | 'installing_deps' // Installing skill dependencies (markitdown, pypdf, etc.)
  | 'ready' // Ready to use
  | 'skipped' // No sandbox needed (native mode)
  | 'error'; // Setup failed

export interface SandboxSetupProgress {
  phase: SandboxSetupPhase;
  message: string;
  detail?: string;
  progress?: number; // 0-100
  error?: string;
}

// Sandbox sync types (per-session file sync)
export type SandboxSyncPhase =
  | 'starting_agent' // Starting WSL/Lima agent
  | 'syncing_files' // Syncing files to sandbox
  | 'syncing_skills' // Copying skills
  | 'ready' // Sync complete
  | 'error'; // Sync failed

export interface SandboxSyncStatus {
  sessionId: string;
  phase: SandboxSyncPhase;
  message: string;
  detail?: string;
  fileCount?: number;
  totalSize?: number;
}

export type ServerEvent =
  | { type: 'stream.message'; payload: { sessionId: string; message: Message; remote?: boolean } }
  | { type: 'stream.messageUpdate'; payload: { sessionId: string; message: Message } }
  | { type: 'stream.partial'; payload: { sessionId: string; delta: string } }
  | { type: 'stream.userDelivered'; payload: { sessionId: string } }
  | { type: 'stream.thinking'; payload: { sessionId: string; delta: string } }
  | {
      type: 'stream.executionTime';
      payload: { sessionId: string; messageId: string; executionTimeMs: number };
    }
  | {
      type: 'session.status';
      payload: { sessionId: string; status: SessionStatus; error?: string; updatedAt?: number };
    }
  | { type: 'session.update'; payload: { sessionId: string; updates: Partial<Session> } }
  | { type: 'session.list'; payload: { sessions: Session[] } }
  | { type: 'permission.request'; payload: PermissionRequest }
  | {
      type: 'permission.dismiss';
      payload: {
        toolUseId: string;
        reason?: 'timeout' | 'cancelled' | 'auto_approved' | 'transferred';
      };
    }
  | {
      type: 'chat.window.popoutChanged';
      payload: { sessionId: string; open: boolean };
    }
  | {
      type: 'permission.sessionAlwaysAllow';
      payload: { sessionId: string; tools: string[] };
    }
  | {
      type: 'permission.rulesUpdated';
      payload: { permissionRules: PermissionRule[] };
    }
  | { type: 'question.request'; payload: UserQuestionRequest }
  | { type: 'question.dismiss'; payload: { questionId: string; sessionId: string } }
  | { type: 'sleep.request'; payload: SleepRequest }
  | { type: 'sleep.dismiss'; payload: { sleepId: string; sessionId: string } }
  | {
      type: 'chat.notification';
      payload: {
        sessionId: string;
        title: string;
        body: string;
        level: 'complete' | 'attention';
      };
    }
  | { type: 'sudo.password.request'; payload: SudoPasswordRequest }
  | { type: 'sudo.password.dismiss'; payload: { toolUseId: string } }
  | { type: 'trace.step'; payload: { sessionId: string; step: TraceStep } }
  | {
      type: 'trace.update';
      payload: { sessionId: string; stepId: string; updates: Partial<TraceStep> };
    }
  | { type: 'folder.selected'; payload: { path: string } }
  | { type: 'config.status'; payload: { isConfigured: boolean; config: AppConfig } }
  | { type: 'sandbox.progress'; payload: SandboxSetupProgress }
  | { type: 'sandbox.sync'; payload: SandboxSyncStatus }
  | { type: 'skills.storageChanged'; payload: SkillsStorageChangeEvent }
  | {
      type: 'plugins.runtimeApplied';
      payload: { sessionId: string; plugins: Array<{ name: string; path: string }> };
    }
  | { type: 'workdir.changed'; payload: { path: string; isDefault?: boolean } }
  | { type: 'session.contextInfo'; payload: { sessionId: string; contextWindow: number } }
  | {
      type: 'session.autoRoute';
      payload: {
        sessionId: string;
        provider: string;
        modelId: string;
        tier: 'fast' | 'balanced' | 'frontier';
        score: number;
        reason: string;
      };
    }
  | {
      type: 'compaction.result';
      payload: {
        sessionId: string;
        summary: string;
        tokensBefore: number;
        isManual?: boolean;
        readFiles: string[];
        modifiedFiles: string[];
      };
    }
  | {
      type: 'subagent.progress';
      payload: {
        parentSessionId: string;
        subagentId: string;
        event: 'started' | 'tool_start' | 'tool_end' | 'text_delta' | 'completed' | 'failed';
        task?: string;
        toolName?: string;
        isError?: boolean;
        text?: string;
        error?: string;
        durationMs?: number;
        model?: string;
      };
    }
  | {
      type: 'navigate.to';
      payload: { page: 'welcome' | 'settings' | 'session'; tab?: string; sessionId?: string };
    }
  | { type: 'native-theme.changed'; payload: { shouldUseDarkColors: boolean } }
  | { type: 'new-session' }
  | { type: 'open-ask-growthos' }
  | { type: 'open-ask-growthos-toggle' }
  /** A Screen Snap chat should open here; pull its session id via `snap.takePendingOpen`. */
  | { type: 'snap-open-session' }
  | { type: 'navigate'; payload: string }
  | { type: 'find-in-chat'; payload: 'open' | 'next' | 'previous' }
  | { type: 'scheduled-task.error'; payload: { taskId: string; error: string } }
  | {
      type: 'chat-loop.update';
      payload: { sessionId: string; status: ChatLoopStatus | null };
    }
  | {
      type: 'liveAssist.sessionStarted';
      payload: { session: Session; sessionId: string };
    }
  | {
      type: 'notice';
      payload: {
        message: string;
        noticeType?: 'info' | 'warning' | 'error' | 'success';
        code?: 'PROJECT_SCOPE_VIOLATION' | 'CONNECTOR_SCOPE_VIOLATION' | 'SESSION_DIVISION_DEMOTED';
        projectName?: string;
      };
    }
  | {
      type: 'yorkLlm.queue';
      payload: {
        sessionId?: string;
        ticketId: string;
        status: 'waiting' | 'active' | 'done';
        position: number;
        activeCount: number;
        maxConcurrent: number;
        waitingCount: number;
      };
    }
  | {
      type: 'error';
      payload: {
        message: string;
        code?: 'CONFIG_REQUIRED_ACTIVE_SET' | 'AUTH_REQUIRED';
        /** When set, route to the session pop-out; toast only in the matching window. */
        sessionId?: string;
      };
    }
  | { type: 'brainstorm.updated'; payload: { brainstorm: BrainstormDetail } }
  | { type: 'brainstorm.deleted'; payload: { id: string } };

// Settings types
export interface Settings {
  theme: AppTheme;
  apiKey?: string;
  defaultTools: string[];
  permissionRules: PermissionRule[];
  globalSkillsPath: string;
  memoryStrategy: 'auto' | 'manual' | 'rolling';
  maxContextTokens: number;
}

// Tool types
export type ToolName =
  | 'read'
  | 'write'
  | 'edit'
  | 'glob'
  | 'grep'
  | 'bash'
  | 'webFetch'
  | 'webSearch';

export interface ToolResult {
  success: boolean;
  output?: string;
  error?: string;
}

// Execution context
export interface ExecutionContext {
  sessionId: string;
  cwd: string;
  mountedPaths: MountedPath[];
  allowedTools: string[];
}

// App Config types
export type ProviderType = 'anthropic' | 'custom' | 'openai' | 'gemini' | 'ollama';
export type CustomProtocolType = 'anthropic' | 'openai' | 'gemini';
export type AppTheme = 'dark' | 'light' | 'system';
export type ProviderProfileKey =
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'ollama'
  | 'custom:anthropic'
  | 'custom:openai'
  | 'custom:gemini';
export type ConfigSetId = string;

export interface ProviderProfile {
  apiKey: string;
  baseUrl?: string;
  model: string;
  contextWindow?: number;
  maxTokens?: number;
}

export interface ApiConfigSet {
  id: ConfigSetId;
  name: string;
  isSystem?: boolean;
  provider: ProviderType;
  customProtocol: CustomProtocolType;
  activeProfileKey: ProviderProfileKey;
  profiles: Partial<Record<ProviderProfileKey, ProviderProfile>>;
  enableThinking: boolean;
  updatedAt: string;
}

export interface CreateSetPayload {
  name: string;
  mode: 'blank' | 'clone';
  fromSetId?: string;
}

export interface MemoryModelRuntimeConfig {
  inheritFromActive: boolean;
  provider?: ProviderType;
  customProtocol?: CustomProtocolType;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  timeoutMs: number;
}

export interface MemoryRuntimeConfig {
  llm: MemoryModelRuntimeConfig;
  embedding: MemoryModelRuntimeConfig;
  useEmbedding: boolean;
  maxNavSteps: number;
  ingestionConcurrency: number;
  storageRoot?: string;
  evalEnabled?: boolean;
  evalWorkspaces?: string[];
  evalMaxRounds?: number;
  evalArtifactsRoot?: string;
  promptIterationRounds?: number;
}

export type RealtimeTranscriptionDelay = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export interface MeetingsRuntimeConfig {
  realtimeTranscriptionDelay: RealtimeTranscriptionDelay;
  allowChatReference: boolean;
  ingestIntoGlobalMemory: boolean;
  recentMeetingCount: number;
  processDetectEnabled: boolean;
  storageRoot?: string;
  liveAssistInstructions?: string;
  liveAssistIntervalMs?: number;
}

export type {
  BrainstormCreateInput,
  BrainstormDetail,
  BrainstormIdeaPatch,
  BrainstormProfileSnapshot,
  BrainstormSummary,
  BrainstormPhase,
  BrainstormTechnique,
  BrainstormIdea,
  BrainstormBrief,
} from '../../shared/brainstorm-types';

export type {
  MatterRuntimeConfig,
  MatterSourcesConfig,
  MatterSensitivity,
  MatterSnapshot,
  MatterItem,
  MatterLens,
  MatterItemActionInput,
} from '../../shared/matter';

export type MeetingStatus = 'recording' | 'finalizing' | 'ready' | 'error';

export type MeetingSegmentSource = 'zoom-rtms' | 'local-stt';

export interface MeetingSegment {
  id: string;
  text: string;
  startedAt: number;
  endedAt: number;
  createdAt: number;
  speaker?: string | null;
  speakerUserId?: string | null;
  source?: MeetingSegmentSource;
}

export interface MeetingNotes {
  title: string;
  summary: string;
  actionItems: string[];
  keyTopics: string[];
  generatedAt: number;
}

export interface MeetingSession {
  id: string;
  title: string;
  status: MeetingStatus;
  createdAt: number;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  segments: MeetingSegment[];
  transcriptText: string;
  notes?: MeetingNotes;
  error?: string;
  updatedAt: number;
  attendees?: string[];
  zoomMeetingUuid?: string | null;
  zoomMeetingId?: string | null;
  calendarEventId?: string | null;
  liveAssist?: MeetingLiveAssist;
}

export interface MeetingLiveAssist {
  enabled: boolean;
  instructions?: string;
  sessionId?: string | null;
}

export interface MeetingStartOptions {
  liveAssist?: boolean;
  liveAssistInstructions?: string;
  memoryWorkspaceKey?: string;
}

export interface MeetingLiveAssistStatus {
  meetingId: string | null;
  enabled: boolean;
  sessionId: string | null;
}

export interface MeetingListItem {
  id: string;
  title: string;
  status: MeetingStatus;
  createdAt: number;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  summary?: string;
  segmentCount: number;
  updatedAt: number;
}

export interface MeetingCaptureStatus {
  active: boolean;
  meetingId: string | null;
  startedAt: number | null;
  segmentCount: number;
  liveTranscript: string;
  localSttFallbackActive?: boolean;
  speakerLabelsActive?: boolean;
  warning?: string;
  error?: string;
}

export interface MeetingPermissionStatus {
  microphone: 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';
  screen: 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';
}

export interface MeetingOverview {
  enabled: boolean;
  zoomConnected: boolean;
  allowChatReference: boolean;
  processDetectEnabled: boolean;
  realtimeTranscriptionDelay: RealtimeTranscriptionDelay;
  storageRoot: string;
  meetingCount: number;
  transcriptionReady: boolean;
  transcriptionReadyReason?: string;
  meetingSttProvider?: 'openai' | 'apple';
  appleTranscriptionReady?: boolean;
  permissions: MeetingPermissionStatus;
  capture: MeetingCaptureStatus;
  detectedMeetingApps: string[];
  liveAssistSessionId?: string | null;
  liveAssistEnabled?: boolean;
}

export interface AppConfig {
  subagent?: SubagentConfig;
  subagentConfigError?: string;
  provider: ProviderType;
  apiKey: string;
  baseUrl?: string;
  customProtocol?: CustomProtocolType;
  model: string;
  contextWindow?: number;
  maxTokens?: number;
  autoModelPreference?: 'eco' | 'balanced' | 'max';
  activeProfileKey: ProviderProfileKey;
  profiles: Partial<Record<ProviderProfileKey, ProviderProfile>>;
  activeConfigSetId: ConfigSetId;
  configSets: ApiConfigSet[];
  agentCliPath?: string;
  defaultWorkdir?: string;
  globalSkillsPath?: string;
  theme?: AppTheme;
  /** Global accelerator for Screen Snap (macOS). `null` disables the shortcut. */
  screenSnapShortcut?: string | null;
  screenSnapWiggle?: boolean;
  /** Last-used Screen Snap composer mode. */
  screenSnapMode?: 'chat' | 'write';
  sandboxEnabled?: boolean;
  memoryEnabled?: boolean;
  /**
   * SuperContext scout mode: off | cold_intent (default) | always.
   */
  superContextMode?: 'off' | 'cold_intent' | 'always';
  /**
   * Global kill-switch for mutating MCP connector tools.
   * When false, all connector writes are hard-denied. Default: true.
   */
  mcpWriteAccessEnabled?: boolean;
  memoryRuntime?: MemoryRuntimeConfig;
  /** TypeSafe API key for Jev decisions (secret). */
  typesafeApiKey?: string;
  /** Kill-switch for TypeSafe Jev; default true. */
  jevEnabled?: boolean;
  meetingsEnabled?: boolean;
  meetingsRuntime?: MeetingsRuntimeConfig;
  matterEnabled?: boolean;
  matterRuntime?: import('../../shared/matter').MatterRuntimeConfig;
  loopsRuntime?: import('../../shared/loops').LoopsRuntimeConfig;
  voiceControl?: import('../../shared/voice-control').VoiceControlConfig;
  voiceButtons?: import('../../shared/voice-buttons').VoiceButtonsConfig;
  enableThinking?: boolean;
  /** Pop-out chat windows (read-only live view in Phase 1). Default off. */
  multiWindowChat?: boolean;
  /** Desktop notifications when a chat finishes or needs attention. Default true. */
  desktopNotificationsEnabled?: boolean;
  /** Slack DM copy of those chat notifications. Default true. */
  slackNotificationsEnabled?: boolean;
  /** User profile MUST instructions for chat + subagents. */
  profileDosPrompt?: string;
  profileDontsPrompt?: string;
  profileCustomPrompt?: string;
  isConfigured: boolean;
}

export interface ProviderPreset {
  name: string;
  baseUrl: string;
  models: { id: string; name: string }[];
  keyPlaceholder: string;
  keyHint: string;
}

export interface ProviderPresets {
  anthropic: ProviderPreset;
  custom: ProviderPreset;
  openai: ProviderPreset;
  gemini: ProviderPreset;
  ollama: ProviderPreset;
}

export interface ProviderModelInfo {
  id: string;
  name: string;
  contextWindow?: number;
}

export interface ApiTestInput {
  provider: AppConfig['provider'];
  apiKey: string;
  baseUrl?: string;
  customProtocol?: AppConfig['customProtocol'];
  model?: string;
  useLiveRequest?: boolean;
  verificationLevel?: DiagnosticVerificationLevel;
}

export interface ApiTestResult {
  ok: boolean;
  latencyMs?: number;
  status?: number;
  errorType?:
    | 'missing_key'
    | 'missing_base_url'
    | 'unauthorized'
    | 'not_found'
    | 'rate_limited'
    | 'server_error'
    | 'network_error'
    | 'ollama_not_running'
    | 'ollama_loading'
    | 'unknown';
  details?: string;
}

// API Diagnostics types
export type DiagnosticStepName = 'dns' | 'tcp' | 'tls' | 'auth' | 'model';
export type DiagnosticStepStatus = 'pending' | 'running' | 'ok' | 'fail' | 'skip';
export type DiagnosticVerificationLevel = 'fast' | 'deep';
export type DiagnosticAdvisoryCode = 'not_deep_verified' | 'model_loading' | 'manual_model';

export interface DiagnosticStep {
  name: DiagnosticStepName;
  status: DiagnosticStepStatus;
  latencyMs?: number;
  error?: string;
  fix?: string;
}

export interface DiagnosticResult {
  steps: DiagnosticStep[];
  overallOk: boolean;
  /** Which step failed first (null if all ok) */
  failedAt?: DiagnosticStepName;
  totalLatencyMs: number;
  verificationLevel?: DiagnosticVerificationLevel;
  advisoryCode?: DiagnosticAdvisoryCode;
  advisoryText?: string;
  /** Present when the run was skipped (e.g. 'concurrent_run') */
  skippedReason?: string;
}

export interface DiagnosticInput {
  provider: AppConfig['provider'];
  apiKey: string;
  baseUrl?: string;
  customProtocol?: AppConfig['customProtocol'];
  model?: string;
  verificationLevel?: DiagnosticVerificationLevel;
}

export interface LocalServiceInfo {
  type: 'ollama';
  baseUrl: string;
  models?: string[];
}

export type LocalOllamaDiscoveryStatus = 'unavailable' | 'service_available' | 'models_available';

export interface LocalOllamaDiscoveryResult {
  available: boolean;
  baseUrl: string;
  models?: string[];
  status: LocalOllamaDiscoveryStatus;
}

// MCP types
export interface MCPServerInfo {
  id: string;
  name: string;
  connected: boolean;
  status?: 'connecting' | 'connected' | 'failed' | 'disabled';
  toolCount: number;
  tools?: MCPToolInfo[];
}

export interface MCPToolInfo {
  name: string;
  description: string;
  serverId: string;
  serverName: string;
}
