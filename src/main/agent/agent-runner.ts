/**
 * @module main/agent/agent-runner
 *
 * AI query execution engine (1514 lines).
 *
 * Responsibilities:
 * - Runs AI conversations via the York IE agent SDK (createAgentSession)
 * - Routes providers via pi-ai SDK for model resolution
 * - Bridges MCP tools into SDK ToolDefinition format
 * - Streams responses back as ServerEvents (stream.message, stream.partial, trace.step)
 * - Skills injection, system prompt assembly, permission handling
 *
 * Dependencies: session-manager, mcp-manager, config-store, skills-manager
 */
import {
  createAgentSession,
  SessionManager as PiSessionManager,
  SettingsManager as PiSettingsManager,
  createCodingTools,
  type BashToolOptions,
  type AgentSession as PiAgentSession,
  type CreateAgentSessionOptions,
  type ToolDefinition,
} from '@mariozechner/pi-coding-agent';
import { Type, type TSchema } from '@sinclair/typebox';
import { getSharedAuthStorage, ModelRegistry } from './shared-auth';
import type { Session, Message, TraceStep, ServerEvent, ContentBlock } from '../../renderer/types';
import { v4 as uuidv4 } from 'uuid';
import {
  rememberAlwaysAllow,
  listSessionAlwaysAllow,
  upsertToolPermission,
  resolveSessionToolPermissionAsync,
} from '../config/permission-rules-store';
import {
  MCP_WRITE_DISABLED_MESSAGE,
  isMcpWriteAccessDenied,
} from '../config/mcp-write-access-store';
import type { AskUserQuestionExtension } from '../tools/ask-user-question-extension';
import { parseBashSleepCommandMs, type SleepToolExtension } from '../tools/sleep-tool-extension';
import { PathResolver } from '../sandbox/path-resolver';
import { MCPManager } from '../mcp/mcp-manager';
import { mcpConfigStore } from '../mcp/mcp-config-store';
import { annotateReadToolForPdfs, createPdfAwareReadOptions } from '../utils/pdf-text';
import {
  getSharedDocLinkByLocalPath,
  listSharedDocLinksForSession,
} from '../shared-docs/shared-doc-link-store';
import { sharedDocAccessCanEdit } from '../../shared/shared-docs/types';
import { sharedDocsService, workspaceRelativePath } from '../shared-docs/shared-docs-service';
import {
  log,
  logWarn,
  logError,
  logCtx,
  logCtxWarn,
  logCtxError,
  logTiming,
} from '../utils/logger';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { execFileSync, spawn } from 'child_process';
import { app } from 'electron';
import { setMaxListeners } from 'node:events';
import { getSandboxAdapter } from '../sandbox/sandbox-adapter';
import { pathConverter } from '../sandbox/wsl-bridge';
import { SandboxSync } from '../sandbox/sandbox-sync';
import { extractArtifactsFromText, buildArtifactTraceSteps } from '../utils/artifact-parser';
import { wrapReadToolForImageResizeErrors } from './image-resize-packaging';
import { getDefaultShell } from '../utils/shell-resolver';
import { PluginRuntimeService } from '../skills/plugin-runtime-service';
import type { SkillsAdapter } from '../skills/skills-adapter';
import {
  GOAL_RUNNER_SKILL_NAME,
  HTML_ARTIFACT_SKILL_NAME,
  LAUNCHPAD_SKILL_NAME,
  ORBIT_SKILL_NAME,
  YORK_OS_SKILL_NAME,
  isGoalTickPrompt,
  resolveSkillIntentExpansions,
} from '../skills/skill-intent-expand';
import { GOAL_TURN_MARKER } from '../../shared/loop/types';
import {
  discoverSkillsFromPaths,
  expandAtSkillMentions,
  expandSlashSkillPrompt,
} from '../skills/slash-skill-expand';
import { AgentRuntimeExtensionManager } from '../extensions/agent-runtime-extension-manager';
import { configStore } from '../config/config-store';
import { getClientAppVersion, resolveBackendClientApiKey } from '../config/backend-auth';
import { normalizeOpenAICompatibleBaseUrl } from '../config/auth-utils';
import { buildThinkingModePromptSection, resolveThinkingLevel } from '../../shared/thinking-mode';
import { withThinkToolIfEnabled } from '../tools/think-tool';
import {
  applyBackendManagedCredentials,
  isBackendManagedProvider,
} from '../../shared/backend-config';
import { withAppVersionHeader } from '../../shared/client-version';
import { reportHubGovernanceUsageFromCompletion } from '../hub/hub-ai-governance';
import {
  type AgentRunOutcome,
  buildTerminalErrorEmissionDetails,
  buildTerminalErrorMessage,
  classifyTransientInterruptReason,
  isSdkRecoverableContextOverflowError,
  isSdkRetryableTransientError,
  isTransientInterruptError,
  resolveAbortDisposition,
  resolveAssistantStreamErrorText,
  resolveMessageEndPayload,
  shouldPreserveExistingTrace,
  toUserFacingErrorText,
  TRANSIENT_INTERRUPT_SOFT_MESSAGE,
} from './agent-runner-message-end';
import {
  buildSyntheticPiModelFromRuntimeConfig,
  resolvePiRegistryModel,
  resolvePiRouteProtocol,
} from './pi-model-resolution';
import { enableLongAnthropicPromptCache } from './prompt-cache';
import {
  injectAnthropicContextEditing,
  supportsAnthropicContextEditing,
  withAnthropicContextManagementBeta,
} from './live-context-prune';
import {
  PER_TURN_CONTEXT_TAG,
  applyContextHygiene,
  compactionSettingsForWindow,
  effectiveContextWindow,
} from './context-hygiene';
import { buildColdStartRecap } from './cold-start-recap';
import { formatAutoRouteLabel, resolveAutoModelIfNeeded } from './auto-model-resolve';
import {
  buildDivisionActiveProjectContext,
  buildDivisionActiveClientContext,
  buildDivisionSystemPrompt,
  filterMcpToolsForDivision,
  isProviderAllowedInDivision,
  modelProviderUnavailableMessage,
  type SessionDivisionFields,
} from '../../shared/workspace-division';
import { applyCompanyProjectScopedMcpResultFilter } from '../../shared/company-project-mcp-scope';
import { prepareCompanyProjectScopedMcpArgs as prepareProjectScopedMcpArgs } from '../../shared/company-project-mcp-scope';
import { buildConnectorScopePromptLines } from '../../shared/connector-project-scope';
import type { OnProjectScopeViolation } from '../../shared/project-mcp-scope';
import { prefetchSessionProjectLinkage, linkageForSession } from '../hub/project-linkage-cache';
import type { ProjectLinkageMetadata } from '../../shared/project-linkage-metadata';
import {
  createProjectScopeViolationReporter,
  emitProjectScopeBlock,
} from './project-scope-violation';
import { buildPiSessionRuntimeSignature } from './pi-session-runtime';
import { buildProfileInstructionsBlock } from './profile-instructions';
import { buildWorkspaceTopLevelListing } from '../utils/workspace-snapshot';
import { createFolderManager } from '../folders/folder-manager';
import { initDatabase } from '../db/database';
import {
  LoopGuard,
  buildAbortUserMessage,
  buildHaltSteerMessage,
  buildWarnSteerMessage,
  type LoopGuardDecision,
  type ToolCallDescriptor,
} from './agent-runner-loop-guard';
import {
  normalizeMcpToolResultForModel,
  normalizeToolExecutionResultForUi,
} from './tool-result-utils';
import {
  augmentMcpToolDescription,
  compressToolResultTextForModel,
  leanMcpToolArgs,
} from './mcp-tool-payload';
import {
  MCP_CALL_TOOL_NAME,
  MCP_SEARCH_TOOLS_NAME,
  selectCustomToolsForModel,
  type McpToolExposureMode,
} from './mcp-tool-budget';
import {
  MULTI_STEER_INCOMPLETE_REASONS,
  INCOMPLETE_TURN_MULTI_STEER_MAX,
  buildIncompleteTurnSteerMessage,
  detectIncompleteTurnAsync,
  incompleteTurnFailureMessage,
  summarizeContentBlocks,
  type TurnContentSummary,
} from './incomplete-turn';
import { waitForPiSessionIdle } from './pi-session-idle';
import {
  LaunchPadTurnProgress,
  isLaunchPadPollToolForLoopGuard,
  type OnLaunchPadProgressRecord,
} from './launchpad-turn-progress';
import { fetchOllamaModelInfo } from '../config/ollama-api';
import {
  APPLE_LLM_CONTEXT_WINDOW,
  APPLE_LLM_MAX_RESPONSE_TOKENS,
  APPLE_LLM_SYSTEM_PROMPT,
  APPLE_LLM_ZERO_COST,
  isAppleLlmBaseUrl,
} from '../../shared/apple-llm-config';
import { ensureAppleLlmServer } from '../apple-llm/apple-fm-service';
import { getYorkLlmModelContextWindow, resolveDefaultYorkLlmModelId } from '../config/york-llm-api';
import { acquireYorkLlmSlot, subscribeYorkLlmQueue } from '../york-llm/york-llm-gate';
import {
  isYorkLlmBaseUrl,
  isRetiredYorkLlmModelId,
  resolveYorkLlmApiKey,
  resolveYorkLlmBaseUrl,
  YORK_LLM_PROMPT_TIMEOUT_MS,
  YORK_LLM_SDK_MAX_RETRIES,
  YORK_LLM_SESSION_HEADER,
  YORK_LLM_ZERO_COST,
} from '../../shared/york-llm-config';
import { createWindowsBashOperations } from './windows-bash-operations';
import { agentShellSpawnHook } from '../utils/agent-shell-env';
import { createLimaSandboxCodingTools, VIRTUAL_WORKSPACE_PATH } from './lima-sandbox-operations';
import { guardSensitiveConfigTools } from '../config/sensitive-config-paths';
import { createCompactionExtensionFactory } from './compaction-extension';
import { remapCoworkVirtualPath, remapCoworkVirtualPathsInCommand } from './cowork-path-remap';

/**
 * Estimate chars-per-token ratio based on content language.
 * CJK characters tokenize at ~1.5 chars/token vs ~4 for English.
 */
function estimateCharsPerToken(sampleText: string): number {
  if (!sampleText || sampleText.length === 0) return 4;
  const sample = sampleText.substring(0, 500);
  const cjkCount = (sample.match(/[\u4e00-\u9fff\u3040-\u309f\u30a0-\u30ff\uac00-\ud7af]/g) || [])
    .length;
  const cjkRatio = cjkCount / sample.length;
  return 4 - cjkRatio * 2.5; // Range: 1.5 (pure CJK) ~ 4 (pure English)
}

// Escape characters that would break the cold-start `<conversation_history>`
// envelope when interpolated into XML tag bodies or attribute values. Raw user
// text blocks are intentionally not escaped (preserves legacy compatibility);
// only the new wrapper tags (`<thinking>`, `<tool_use>`, `<tool_result>`) and
// their attributes pass through these.
//
// Attribute values additionally need `"` escaped because attributes are
// double-quoted. Tag bodies do not (keeping `"` keeps JSON input legible to
// the model).
function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeXmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Serialize a message's content blocks into the XML representation used inside the
 * cold-start `<conversation_history>` preamble.
 *
 * Why this exists: when the cached pi-coding-agent SDK session is disposed (cwd
 * change or runtime-signature change), agent-runner rebuilds history from
 * DB-persisted messages. The previous implementation only kept `text` blocks,
 * which silently dropped `thinking`, `tool_use`, and `tool_result` blocks.
 * Providers that require previous reasoning/tool-call replay (e.g. DeepSeek V4
 * Flash) then fail with 400 on the next turn, and every other thinking-capable
 * model loses its reasoning trace across cwd switches (issue #162 \u2014 Bug B).
 *
 * Blocks handled:
 *   - text          \u2192 raw text (matches the legacy serializer's output)
 *   - thinking      \u2192 `<thinking>\u2026</thinking>`
 *   - tool_use      \u2192 `<tool_use name="\u2026" id="\u2026">{json input}</tool_use>`
 *   - tool_result   \u2192 `<tool_result tool_use_id="\u2026"[ is_error="true"]>\u2026</tool_result>`
 *   - image         \u2192 skipped (binary, cannot live inside an XML text preamble)
 *   - file_attachment \u2192 skipped (large, would bloat the prompt)
 */
export function serializeMessageContentForHistory(content: ContentBlock[]): string {
  const parts: string[] = [];
  for (const block of content) {
    switch (block.type) {
      case 'text': {
        const text = block.text ?? '';
        if (text.length > 0) parts.push(text);
        break;
      }
      case 'thinking': {
        // Cold-start preamble: keep a short stub so providers that need
        // reasoning continuity know thinking happened, without re-billing
        // the full chain-of-thought.
        const thinking = block.thinking ?? '';
        if (thinking.length > 0) {
          const stub =
            thinking.length > 200
              ? `${escapeXmlText(thinking.slice(0, 200))}…[thinking truncated]`
              : escapeXmlText(thinking);
          parts.push(`<thinking>${stub}</thinking>`);
        }
        break;
      }
      case 'tool_use': {
        const name = block.name ?? 'unknown';
        const id = block.id ?? '';
        let inputStr: string;
        try {
          inputStr = JSON.stringify(block.input ?? {});
        } catch {
          inputStr = '{}';
        }
        parts.push(
          `<tool_use name="${escapeXmlAttr(name)}" id="${escapeXmlAttr(id)}">${escapeXmlText(inputStr)}</tool_use>`
        );
        break;
      }
      case 'tool_result': {
        const id = block.toolUseId ?? '';
        const errAttr = block.isError ? ' is_error="true"' : '';
        // Local type says `content: string`, but Anthropic-style payloads
        // from older message rows or third-party providers may store an
        // array of content blocks. Flatten defensively so we never serialize
        // "[object Object]".
        const rawContent = (block as { content: unknown }).content;
        let text: string;
        if (typeof rawContent === 'string') {
          text = rawContent;
        } else if (Array.isArray(rawContent)) {
          text = rawContent
            .map((c) =>
              c && typeof c === 'object' && 'text' in c
                ? String((c as { text: unknown }).text ?? '')
                : ''
            )
            .join('\n');
        } else {
          text = '';
        }
        // Compress JSON tool dumps (TOON / spillover) so cold-start history
        // cannot re-inject multi-MB Hub analytics payloads into the prompt.
        text = compressToolResultTextForModel(text);
        // Hard cap for cold-start history — full results are still in the
        // live session; the preamble only needs a short outcome stub.
        if (text.length > 2000) {
          text = `${text.slice(0, 2000)}…[tool_result truncated for history]`;
        }
        parts.push(
          `<tool_result tool_use_id="${escapeXmlAttr(id)}"${errAttr}>${escapeXmlText(text)}</tool_result>`
        );
        break;
      }
      case 'image':
        // Skip — not representable as XML text in a history preamble.
        break;
      case 'file_attachment': {
        const filename = (block as { filename?: string }).filename || 'file';
        parts.push(`[Attached file: ${filename}]`);
        break;
      }
      case 'meeting_attachment': {
        const title = (block as { title?: string }).title || 'Meeting';
        const id = (block as { meetingId?: string }).meetingId || '';
        parts.push(`[Attached meeting: ${title}${id ? ` (${id})` : ''}]`);
        break;
      }
      case 'external_reference': {
        const title = (block as { title?: string }).title || 'Reference';
        const source = (block as { source?: string }).source || '';
        const url = (block as { url?: string }).url || '';
        parts.push(`[Attached ${source || 'reference'}: ${title}${url ? ` — ${url}` : ''}]`);
        break;
      }
    }
  }
  return parts.join('\n');
}

/** Image part passed to pi-coding-agent via `prompt(text, { images })`. */
export interface PiPromptImage {
  type: 'image';
  data: string;
  mimeType: string;
}

/**
 * Current-turn image blocks for the model. The chat UI stores them on the
 * user message; `prompt()` only forwards them when they are passed as
 * `PromptOptions.images`. Image-only sends have no text block, so without
 * this the model reports that no image arrived.
 */
export function userTurnImagesForPiPrompt(content: ContentBlock[] | undefined): PiPromptImage[] {
  if (!content?.length) return [];
  const images: PiPromptImage[] = [];
  for (const block of content) {
    if (block.type !== 'image') continue;
    const data = block.source?.data?.trim();
    const mimeType = block.source?.media_type;
    if (!data || !mimeType) continue;
    images.push({ type: 'image', data, mimeType });
  }
  return images;
}

/**
 * Payload for AgentSession.sendUserMessage(..., { deliverAs: 'steer' }).
 * Prefers text + inline images; falls back to the prompt string.
 */
export function buildSteerUserMessagePayload(
  prompt: string,
  content?: ContentBlock[]
): string | PiPromptImage[] | Array<{ type: 'text'; text: string } | PiPromptImage> {
  const images = userTurnImagesForPiPrompt(content);
  const text =
    prompt.trim() ||
    (Array.isArray(content)
      ? content
          .filter(
            (b): b is { type: 'text'; text: string } =>
              b.type === 'text' && typeof (b as { text?: unknown }).text === 'string'
          )
          .map((b) => b.text.trim())
          .filter(Boolean)
          .join('\n')
      : '');

  if (images.length === 0) {
    return text || prompt;
  }
  if (!text) {
    return images;
  }
  return [{ type: 'text', text }, ...images];
}

// Bundled node/npx paths never change at runtime — resolve once.
let cachedBundledNodePaths: { node: string; npx: string } | null | undefined = undefined;

function getBundledNodePaths(): { node: string; npx: string } | null {
  if (cachedBundledNodePaths !== undefined) {
    return cachedBundledNodePaths;
  }
  const platform = process.platform;
  const arch = process.arch;
  const projectRoot = path.join(__dirname, '..', '..');
  // Branded Electron in local dev reports isPackaged=true without extraResources;
  // try packaged layout first, then resources/node/{platform}-{arch}.
  const candidates: string[] = [];
  if (app.isPackaged) {
    candidates.push(path.join(process.resourcesPath, 'node'));
  }
  candidates.push(path.join(projectRoot, 'resources', 'node', `${platform}-${arch}`));

  const nodeExe = platform === 'win32' ? 'node.exe' : 'node';
  const npxExe = platform === 'win32' ? 'npx.cmd' : 'npx';
  for (const resourcesPath of candidates) {
    const binDir = platform === 'win32' ? resourcesPath : path.join(resourcesPath, 'bin');
    const nodePath = path.join(binDir, nodeExe);
    const npxPath = path.join(binDir, npxExe);
    if (fs.existsSync(nodePath) && fs.existsSync(npxPath)) {
      cachedBundledNodePaths = { node: nodePath, npx: npxPath };
      return cachedBundledNodePaths;
    }
  }
  cachedBundledNodePaths = null;
  return cachedBundledNodePaths;
}

/**
 * Resolve bundled Python bin directory path (if available).
 * Checks packaged and dev layouts, returns the bin dir containing python3.
 */
function resolveBundledPythonBinDir(): string | null {
  const platform = process.platform;
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';

  const candidates: string[] = [];
  if (!app.isPackaged) {
    const projectRoot = path.join(__dirname, '..', '..');
    if (platform === 'darwin') {
      candidates.push(path.join(projectRoot, 'resources', 'python', `darwin-${arch}`, 'bin'));
    }
    candidates.push(path.join(projectRoot, 'resources', 'python', 'bin'));
  } else {
    // Packaged layout: Resources/python/bin/python3
    candidates.push(path.join(process.resourcesPath, 'python', 'bin'));
  }

  const pythonExe = platform === 'win32' ? 'python.exe' : 'python3';
  for (const binDir of candidates) {
    if (fs.existsSync(path.join(binDir, pythonExe))) return binDir;
  }
  return null;
}

/**
 * Resolve bundled tools directory (cliclick etc., macOS only).
 */
function resolveBundledToolsBinDir(): string | null {
  if (process.platform !== 'darwin') return null;
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';

  const candidates: string[] = [];
  if (!app.isPackaged) {
    const projectRoot = path.join(__dirname, '..', '..');
    candidates.push(path.join(projectRoot, 'resources', 'tools', `darwin-${arch}`, 'bin'));
    candidates.push(path.join(projectRoot, 'resources', 'tools', 'bin'));
  } else {
    candidates.push(path.join(process.resourcesPath, 'tools', `darwin-${arch}`, 'bin'));
    candidates.push(path.join(process.resourcesPath, 'tools', 'bin'));
  }

  for (const binDir of candidates) {
    if (fs.existsSync(binDir)) return binDir;
  }
  return null;
}

/**
 * One-time enrichment of process.env.PATH for build (production) mode.
 *
 * In dev mode, Electron inherits the user's full shell PATH, so Skill commands
 * like `python3` and `node` just work. In build mode, `process.env.PATH` is
 * minimal (often just `/usr/bin:/bin`).
 *
 * This function:
 * 1. Restores the user's login-shell PATH (safe: uses execFileSync, not execSync)
 * 2. Prepends bundled Node, Python, and tools bin dirs (highest priority)
 * 3. Deduplicates all entries
 * 4. Writes the result back to `process.env.PATH`
 *
 * Called once before the first `createCodingTools()` — subsequent calls are no-ops.
 */
let pathEnriched = false;

async function enrichProcessPathForBuild(): Promise<void> {
  if (pathEnriched) return;
  pathEnriched = true;

  if (!app.isPackaged) {
    log('[CoworkAgentRunner] Dev mode — skipping PATH enrichment');
    return;
  }

  const platform = process.platform;
  const delimiter = platform === 'win32' ? ';' : ':';
  const currentPaths = (process.env.PATH || '').split(delimiter).filter((p: string) => p.trim());

  // 1. Restore user's login-shell PATH
  let shellPaths: string[] = [];
  if (platform === 'darwin' || platform === 'linux') {
    try {
      const shell = getDefaultShell();
      const output = (
        execFileSync(shell, ['-l', '-c', 'echo $PATH'], {
          encoding: 'utf-8',
          timeout: 5000,
          env: { ...process.env, HOME: os.homedir() },
        }) as string
      ).trim();
      if (output) {
        shellPaths = output.split(':').filter((p: string) => p.trim());
        log(`[CoworkAgentRunner] Restored ${shellPaths.length} paths from login shell`);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logWarn(`[CoworkAgentRunner] Could not restore shell PATH: ${message}`);
    }
  } else if (platform === 'win32') {
    try {
      const output = (
        execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-Command',
            "[Environment]::GetEnvironmentVariable('Path', 'User') + ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine')",
          ],
          { encoding: 'utf-8', timeout: 5000 }
        ) as string
      ).trim();
      if (output) {
        shellPaths = output.split(';').filter((p: string) => p.trim());
        log(`[CoworkAgentRunner] Restored ${shellPaths.length} paths from Windows registry`);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logWarn(`[CoworkAgentRunner] Could not restore Windows PATH: ${message}`);
    }
  }

  // 2. Collect bundled bin directories (highest priority)
  const bundledDirs: string[] = [];

  const nodePaths = getBundledNodePaths();
  if (nodePaths) {
    bundledDirs.push(path.dirname(nodePaths.node));
  }

  const pythonBinDir = resolveBundledPythonBinDir();
  if (pythonBinDir) {
    bundledDirs.push(pythonBinDir);
  }

  const toolsBinDir = resolveBundledToolsBinDir();
  if (toolsBinDir) {
    bundledDirs.push(toolsBinDir);
  }

  // 3. Merge: bundled (highest) → shell → current process, deduplicate
  const seen = new Set<string>();
  const merged: string[] = [];

  for (const p of [...bundledDirs, ...shellPaths, ...currentPaths]) {
    const normalized = platform === 'win32' ? p.toLowerCase() : p;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      merged.push(p);
    }
  }

  process.env.PATH = merged.join(delimiter);
  log(
    `[CoworkAgentRunner] Enriched process.env.PATH for build mode: ${bundledDirs.length} bundled + ${shellPaths.length} shell + ${currentPaths.length} process → ${merged.length} total`
  );
}

// Shared pi-ai auth storage — created once, reused across sessions.

/**
 * Bridge MCP tools from MCPManager into ToolDefinition[] format for the agent SDK.
 * Each MCP tool becomes a customTool whose execute() delegates to mcpManager.callTool().
 */
function buildMcpCustomTools(
  mcpManager: MCPManager,
  division?: Partial<SessionDivisionFields> | null,
  onProjectScopeViolation?: OnProjectScopeViolation | null,
  sessionId?: string | null,
  onLaunchPadProgress?: OnLaunchPadProgressRecord | null,
  linkage?: ProjectLinkageMetadata
): ToolDefinition[] {
  const mcpTools = mcpManager.getTools();
  return mcpTools.map((mcpTool) => {
    // Wrap the raw JSON Schema inputSchema as a TypeBox TSchema
    const parameters = Type.Unsafe<Record<string, unknown>>(
      mcpTool.inputSchema as Record<string, unknown>
    );

    const baseDescription = mcpTool.description || `MCP tool from ${mcpTool.serverName}`;
    const toolDef: ToolDefinition<TSchema, unknown> = {
      name: mcpTool.name,
      label: `${mcpTool.serverName} → ${mcpTool.originalName || mcpTool.name}`,
      description: augmentMcpToolDescription(mcpTool.name, baseDescription),
      parameters,
      async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
        try {
          const leanArgs = leanMcpToolArgs(params as Record<string, unknown>, mcpTool.inputSchema);
          const prepared = prepareProjectScopedMcpArgs(mcpTool.name, leanArgs, division, linkage);
          if (prepared.kind === 'block') {
            emitProjectScopeBlock(
              onProjectScopeViolation,
              prepared,
              mcpTool.name,
              division,
              sessionId
            );
            onLaunchPadProgress?.({
              toolName: mcpTool.name,
              args: leanArgs,
              resultText: prepared.message,
              isError: true,
            });
            return {
              content: [{ type: 'text' as const, text: prepared.message }],
              details: undefined,
            };
          }
          const result = await mcpManager.callTool(mcpTool.name, prepared.args);
          const normalizedResult = normalizeMcpToolResultForModel(result, {
            compress: !prepared.filterResult,
            toolName: mcpTool.name,
          });
          const text = prepared.filterResult
            ? compressToolResultTextForModel(
                applyCompanyProjectScopedMcpResultFilter(
                  mcpTool.name,
                  normalizedResult.text,
                  division
                ),
                { toolName: mcpTool.name }
              )
            : normalizedResult.text;
          onLaunchPadProgress?.({
            toolName: mcpTool.name,
            args: prepared.args,
            resultText: text,
            isError: false,
          });
          return {
            content: [{ type: 'text' as const, text }],
            details:
              normalizedResult.images.length > 0
                ? { openCoworkImages: normalizedResult.images }
                : undefined,
          };
        } catch (err: unknown) {
          logError(`[CoworkAgentRunner] MCP tool ${mcpTool.name} failed:`, err);
          onLaunchPadProgress?.({
            toolName: mcpTool.name,
            args: params as Record<string, unknown>,
            resultText: err instanceof Error ? err.message : String(err),
            isError: true,
          });
          throw err instanceof Error ? err : new Error(String(err));
        }
      },
    };
    return toolDef;
  });
}

/**
 * Get shell environment with proper PATH (including node, npm, etc.)
 * GUI apps on macOS don't inherit shell PATH, so we need to extract it
 */

function safeStringify(value: unknown, space = 0): string {
  try {
    return JSON.stringify(value, null, space);
  } catch (error) {
    const details = error instanceof Error ? error.message : String(error);
    return `[Unserializable: ${details}]`;
  }
}

function summarizeMessageForLog(message: unknown): Record<string, unknown> {
  if (!message || typeof message !== 'object') {
    return { present: false };
  }

  const typedMessage = message as {
    role?: unknown;
    stopReason?: unknown;
    content?: unknown[];
    usage?: unknown;
  };
  const content = Array.isArray(typedMessage.content) ? typedMessage.content : [];

  return {
    present: true,
    role: typeof typedMessage.role === 'string' ? typedMessage.role : undefined,
    stopReason: typedMessage.stopReason ?? undefined,
    contentBlocks: content.length,
    contentTypes: content.slice(0, 8).map((block) => {
      if (!block || typeof block !== 'object') {
        return typeof block;
      }
      const type = (block as { type?: unknown }).type;
      return typeof type === 'string' ? type : 'unknown';
    }),
    usage: normalizeTokenUsage(typedMessage.usage),
  };
}

function toErrorText(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'string') {
    return error;
  }
  if (error && typeof error === 'object') {
    const maybeMessage = (error as { message?: unknown }).message;
    if (typeof maybeMessage === 'string' && maybeMessage.trim()) {
      return maybeMessage;
    }
  }
  const serialized = safeStringify(error);
  if (serialized.startsWith('[Unserializable:')) {
    return String(error);
  }
  return serialized;
}

function normalizeTokenUsage(usage: unknown): Message['tokenUsage'] | undefined {
  if (!usage || typeof usage !== 'object') {
    return undefined;
  }

  const raw = usage as {
    input?: unknown;
    output?: unknown;
    input_tokens?: unknown;
    output_tokens?: unknown;
    inputTokens?: unknown;
    outputTokens?: unknown;
    cacheRead?: unknown;
    cacheWrite?: unknown;
    cache_read?: unknown;
    cache_write?: unknown;
    cache_read_input_tokens?: unknown;
    cache_creation_input_tokens?: unknown;
  };

  const input = raw.input ?? raw.input_tokens ?? raw.inputTokens;
  const output = raw.output ?? raw.output_tokens ?? raw.outputTokens;

  if (typeof input !== 'number' || typeof output !== 'number') {
    return undefined;
  }

  const cacheRead =
    typeof raw.cacheRead === 'number'
      ? raw.cacheRead
      : typeof raw.cache_read === 'number'
        ? raw.cache_read
        : typeof raw.cache_read_input_tokens === 'number'
          ? raw.cache_read_input_tokens
          : undefined;
  const cacheWrite =
    typeof raw.cacheWrite === 'number'
      ? raw.cacheWrite
      : typeof raw.cache_write === 'number'
        ? raw.cache_write
        : typeof raw.cache_creation_input_tokens === 'number'
          ? raw.cache_creation_input_tokens
          : undefined;

  const result: NonNullable<Message['tokenUsage']> = { input, output };
  if (typeof cacheRead === 'number' && Number.isFinite(cacheRead)) {
    result.cacheRead = cacheRead;
  }
  if (typeof cacheWrite === 'number' && Number.isFinite(cacheWrite)) {
    result.cacheWrite = cacheWrite;
  }
  return result;
}

interface AgentRunnerOptions {
  sendToRenderer: (event: ServerEvent) => void;
  saveMessage?: (message: Message) => void;
  requestSudoPassword?: (
    sessionId: string,
    toolUseId: string,
    command: string
  ) => Promise<string | null>;
  requestPermission?: (
    sessionId: string,
    toolUseId: string,
    toolName: string,
    input: Record<string, unknown>,
    canonicalToolName?: string
  ) => Promise<'allow' | 'deny' | 'allow_always' | 'timeout'>;
  /** Persisted compaction summaries, used to recover older turns on cold start. */
  contextSummaries?: {
    get: (sessionId: string) => { summary: string; updatedAt: number } | null;
    save: (sessionId: string, summary: string) => void;
  };
}

interface CachedPiSession {
  session: PiAgentSession;
  modelId: string;
  thinkingLevel: string;
  runtimeSignature: string;
  skillsSignature?: string;
  toolsSignature?: string;
  ollamaNumCtx?: { value: number };
  /** Whether SDK auto-compaction is enabled for overflow recovery. */
  compactionEnabled: boolean;
  /** Skill names whose full body was already injected once this session. */
  injectedSkillBodies?: Set<string>;
}

/**
 * CoworkAgentRunner - Uses @mariozechner/pi-coding-agent SDK
 *
 */
export class CoworkAgentRunner {
  private sendToRenderer: (event: ServerEvent) => void;
  private saveMessage?: (message: Message) => void;
  private requestSudoPassword?: (
    sessionId: string,
    toolUseId: string,
    command: string
  ) => Promise<string | null>;
  private requestPermission?: (
    sessionId: string,
    toolUseId: string,
    toolName: string,
    input: Record<string, unknown>,
    canonicalToolName?: string
  ) => Promise<'allow' | 'deny' | 'allow_always' | 'timeout'>;
  private contextSummaries?: AgentRunnerOptions['contextSummaries'];
  private pathResolver: PathResolver;
  private mcpManager?: MCPManager;
  private _pluginRuntimeService?: PluginRuntimeService;
  private _skillsAdapter?: SkillsAdapter;
  private extensionManager?: AgentRuntimeExtensionManager;
  private askUserQuestionExtension?: AskUserQuestionExtension;
  private sleepToolExtension?: SleepToolExtension;
  private activeControllers: Map<string, AbortController> = new Map();
  private piSessions: Map<string, CachedPiSession> = new Map();
  /**
   * Send-now steers waiting for the SDK to inject them (message_start role=user
   * after the prompt's own user message). Loop-guard steers do not increment this.
   */
  private steerDeliveriesPending: Map<string, number> = new Map();
  private toolDisplayNameCache: Map<string, string> = new Map();
  /** Per-session LaunchPad MCP progress for the active prompt turn (wait/continue). */
  private launchPadProgressBySession: Map<string, LaunchPadTurnProgress> = new Map();
  private static readonly MAX_CACHED_SESSIONS = 50;

  // Per-instance caches — invalidated when the underlying config changes.
  private _mcpServersCache: { fingerprint: string; servers: Record<string, unknown> } | null = null;
  private _skillsSetupDone = false;

  /**
   * Start a fresh LaunchPad progress tracker for this session turn.
   * Tool wrappers call the returned recorder; it always targets the current progress instance.
   */
  private beginLaunchPadProgress(sessionId: string): OnLaunchPadProgressRecord {
    this.launchPadProgressBySession.set(sessionId, new LaunchPadTurnProgress());
    return (record) => {
      this.launchPadProgressBySession.get(sessionId)?.record(record);
    };
  }

  private getLaunchPadProgressSnapshot(sessionId: string, userPrompt: string) {
    return this.launchPadProgressBySession.get(sessionId)?.snapshot(userPrompt) ?? null;
  }

  /**
   * Clear SDK session cache for a session
   * Called when session's cwd changes - SDK sessions are bound to cwd
   */
  clearSdkSession(sessionId: string): void {
    const cached = this.piSessions.get(sessionId);
    if (cached) {
      try {
        cached.session.dispose();
      } catch (e) {
        logWarn('[CoworkAgentRunner] dispose error:', e);
      }
      this.piSessions.delete(sessionId);
      log('[CoworkAgentRunner] Disposed pi session for:', sessionId);
    }
    this.launchPadProgressBySession.delete(sessionId);
  }

  clearAllSdkSessions(): void {
    for (const sessionId of Array.from(this.piSessions.keys())) {
      this.clearSdkSession(sessionId);
    }
  }

  /** Call after the user installs / removes a skill so the next query re-links everything. */
  invalidateSkillsSetup(): void {
    this._skillsSetupDone = false;
  }

  /** Call after the user changes MCP server config so the next query rebuilds mcpServers. */
  invalidateMcpServersCache(): void {
    this._mcpServersCache = null;
    // Sessions stay alive — MCP tools are rebuilt each query via buildMcpCustomTools()
    log('[CoworkAgentRunner] MCP servers cache invalidated — tools will rebuild on next query');
  }

  // TODO: Credentials should be served via a secure MCP tool or IPC channel,
  // not injected as plaintext into the system prompt. The getCredentialsPrompt()
  // method was removed to eliminate credential leakage risk.

  /**
   * Generate bundled executable path hints for production mode system prompt.
   * In dev mode returns empty string (user PATH already works).
   * This is a defense-in-depth layer — even if PATH enrichment works, explicit
   * paths help the model avoid ambiguity when Skills reference bare commands.
   */
  private getBundledPathHints(): string {
    if (!app.isPackaged) return '';

    const hints: string[] = [];

    const nodePaths = getBundledNodePaths();
    if (nodePaths) {
      hints.push(`- node: ${nodePaths.node}`);
      hints.push(`- npx: ${nodePaths.npx}`);
    }

    const pythonBinDir = resolveBundledPythonBinDir();
    if (pythonBinDir) {
      const pythonExe = process.platform === 'win32' ? 'python.exe' : 'python3';
      const pipExe = process.platform === 'win32' ? 'pip.exe' : 'pip3';
      hints.push(`- python3: ${path.join(pythonBinDir, pythonExe)}`);
      if (fs.existsSync(path.join(pythonBinDir, pipExe))) {
        hints.push(`- pip3: ${path.join(pythonBinDir, pipExe)}`);
      }
    }

    if (hints.length === 0) return '';

    return `<bundled_executables>
This application bundles its own executables. When executing commands, prefer these absolute paths:
${hints.join('\n')}
</bundled_executables>`;
  }

  /** Fallback skill path resolution when SkillsAdapter is not provided. */
  private legacySkillPaths(): string[] {
    const paths: string[] = [];
    const builtin = this.getBuiltinSkillsPath();
    if (builtin && fs.existsSync(builtin)) paths.push(builtin);
    const global = this.getConfiguredGlobalSkillsDir();
    if (global && fs.existsSync(global)) paths.push(global);
    return paths;
  }

  private async resolveSkillPaths(sessionId?: string): Promise<string[]> {
    const basePaths = this._skillsAdapter
      ? this._skillsAdapter.getSkillPaths()
      : this.legacySkillPaths();
    const mergedPaths = new Set(
      basePaths.filter((item): item is string => Boolean(item && fs.existsSync(item)))
    );
    const appliedPlugins: Array<{ name: string; path: string }> = [];

    if (this._pluginRuntimeService) {
      try {
        const runtimePlugins = await this._pluginRuntimeService.getEnabledRuntimePlugins();
        for (const plugin of runtimePlugins) {
          if (!plugin.componentsEnabled.skills || plugin.componentCounts.skills <= 0) {
            continue;
          }
          const runtimeSkillsPath = path.join(plugin.runtimePath, 'skills');
          if (!fs.existsSync(runtimeSkillsPath)) {
            continue;
          }
          mergedPaths.add(runtimeSkillsPath);
          appliedPlugins.push({ name: plugin.name, path: runtimeSkillsPath });
        }
      } catch (error) {
        logWarn('[CoworkAgentRunner] Failed to resolve runtime plugin skill paths:', error);
      }
    }

    if (sessionId && appliedPlugins.length > 0) {
      this.sendToRenderer({
        type: 'plugins.runtimeApplied',
        payload: { sessionId, plugins: appliedPlugins },
      });
    }

    return Array.from(mergedPaths);
  }

  /**
   * Get the built-in skills directory (shipped with the app)
   */
  private getBuiltinSkillsPath(): string {
    // In development, skills are in the project's .claude/skills directory
    // In production, they're extracted via extraResources to resources/skills
    const appPath = app.getAppPath();
    const unpackedPath = appPath.replace(/\.asar$/, '.asar.unpacked');

    const possiblePaths = [
      // Development: relative to this file
      path.join(__dirname, '..', '..', '..', '.claude', 'skills'),
      // Production: extraResources extracts .claude/skills → resources/skills
      // This is the preferred production path (real directory, no asar issues)
      path.join(process.resourcesPath || '', 'skills'),
      // Legacy: in app.asar.unpacked (for older builds with asarUnpack)
      ...(this.physicalDirExists(path.join(unpackedPath, '.claude', 'skills'))
        ? [path.join(unpackedPath, '.claude', 'skills')]
        : []),
      // Last resort: read from inside the asar archive (Electron intercepts this)
      path.join(appPath, '.claude', 'skills'),
    ];

    for (const p of possiblePaths) {
      if (fs.existsSync(p)) {
        log('[CoworkAgentRunner] Found built-in skills at:', p);
        return p;
      }
    }

    logWarn('[CoworkAgentRunner] No built-in skills directory found');
    return '';
  }

  /**
   * Check if a directory physically exists on disk, bypassing Electron's
   * asar interception.
   */
  private physicalDirExists(dirPath: string): boolean {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const originalFs = require('original-fs') as typeof import('fs');
      return originalFs.existsSync(dirPath) && originalFs.statSync(dirPath).isDirectory();
    } catch {
      return false;
    }
  }

  private getAppAgentDir(): string {
    return path.join(app.getPath('userData'), 'claude');
  }

  private getRuntimeSkillsDir(): string {
    return path.join(this.getAppAgentDir(), 'skills');
  }

  private getConfiguredGlobalSkillsDir(): string {
    const configuredPath = (configStore.get('globalSkillsPath') || '').trim();
    if (!configuredPath) {
      return this.getRuntimeSkillsDir();
    }

    const resolvedPath = path.resolve(configuredPath);
    try {
      if (!fs.existsSync(resolvedPath)) {
        fs.mkdirSync(resolvedPath, { recursive: true });
      }
      if (fs.statSync(resolvedPath).isDirectory()) {
        return resolvedPath;
      }
      logWarn(
        '[CoworkAgentRunner] Configured skills path is not a directory, fallback to runtime path:',
        resolvedPath
      );
    } catch (error) {
      logWarn(
        '[CoworkAgentRunner] Configured skills path is unavailable, fallback to runtime path:',
        resolvedPath,
        error
      );
    }

    return this.getRuntimeSkillsDir();
  }

  private getUserSkillsDir(): string {
    return path.join(app.getPath('home'), '.claude', 'skills');
  }

  private syncUserSkillsToAppDir(appSkillsDir: string): void {
    const userSkillsDir = this.getUserSkillsDir();
    if (!fs.existsSync(userSkillsDir)) {
      return;
    }

    const entries = fs.readdirSync(userSkillsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const sourcePath = path.join(userSkillsDir, entry.name);
      const targetPath = path.join(appSkillsDir, entry.name);

      if (fs.existsSync(targetPath)) {
        try {
          const stat = fs.lstatSync(targetPath);
          if (!stat.isSymbolicLink()) {
            continue;
          }
          fs.unlinkSync(targetPath);
        } catch {
          continue;
        }
      }

      try {
        fs.symlinkSync(sourcePath, targetPath, 'dir');
      } catch (err) {
        try {
          this.copyDirectorySync(sourcePath, targetPath);
        } catch (copyErr) {
          logWarn('[CoworkAgentRunner] Failed to import user skill:', entry.name, copyErr);
        }
      }
    }
  }

  private syncConfiguredSkillsToRuntimeDir(runtimeSkillsDir: string): void {
    const configuredSkillsDir = this.getConfiguredGlobalSkillsDir();
    if (configuredSkillsDir === runtimeSkillsDir) {
      return;
    }
    if (!fs.existsSync(configuredSkillsDir) || !fs.statSync(configuredSkillsDir).isDirectory()) {
      return;
    }

    const entries = fs.readdirSync(configuredSkillsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const sourcePath = path.join(configuredSkillsDir, entry.name);
      const targetPath = path.join(runtimeSkillsDir, entry.name);
      try {
        if (fs.existsSync(targetPath)) {
          // Use lstatSync so we don't follow symlinks — check the entry itself
          const stat = fs.lstatSync(targetPath);
          if (stat.isSymbolicLink()) {
            fs.unlinkSync(targetPath);
          } else {
            fs.rmSync(targetPath, { recursive: true, force: true });
          }
        }
        fs.symlinkSync(sourcePath, targetPath, 'dir');
      } catch (err) {
        try {
          this.copyDirectorySync(sourcePath, targetPath);
        } catch (copyErr) {
          logWarn('[CoworkAgentRunner] Failed to sync configured skill:', entry.name, copyErr);
        }
      }
    }
  }

  private copyDirectorySync(source: string, target: string): void {
    if (!fs.existsSync(target)) {
      fs.mkdirSync(target, { recursive: true });
    }

    const entries = fs.readdirSync(source);
    for (const entry of entries) {
      const sourcePath = path.join(source, entry);
      const targetPath = path.join(target, entry);
      const stat = fs.statSync(sourcePath);

      if (stat.isDirectory()) {
        this.copyDirectorySync(sourcePath, targetPath);
      } else {
        fs.copyFileSync(sourcePath, targetPath);
      }
    }
  }

  constructor(
    options: AgentRunnerOptions,
    pathResolver: PathResolver,
    mcpManager?: MCPManager,
    pluginRuntimeService?: PluginRuntimeService,
    skillsAdapter?: SkillsAdapter,
    extensionManager?: AgentRuntimeExtensionManager,
    askUserQuestionExtension?: AskUserQuestionExtension,
    sleepToolExtension?: SleepToolExtension
  ) {
    this.sendToRenderer = options.sendToRenderer;
    this.saveMessage = options.saveMessage;
    this.requestSudoPassword = options.requestSudoPassword;
    this.requestPermission = options.requestPermission;
    this.contextSummaries = options.contextSummaries;
    this.pathResolver = pathResolver;
    this.mcpManager = mcpManager;
    this._pluginRuntimeService = pluginRuntimeService;
    this._skillsAdapter = skillsAdapter;
    this.extensionManager = extensionManager;
    this.askUserQuestionExtension = askUserQuestionExtension;
    this.sleepToolExtension = sleepToolExtension;

    log('[CoworkAgentRunner] Initialized with York IE agent SDK');
    log('[CoworkAgentRunner] Skills enabled: settingSources=[user, project], Skill tool enabled');
    if (mcpManager) {
      log('[CoworkAgentRunner] MCP support enabled');
    }
  }

  /**
   * Install a permission-gating hook on the pi-coding-agent session via
   * `agent.setBeforeToolCall`. This is the only interception point that
   * fires for built-in tools (read, bash, edit, write) — the SDK ignores
   * wrapped `execute` functions on built-in tools passed via `options.tools`.
   *
   * The hook consults `resolveSessionToolPermission` from the main-process rules cache:
   *  - 'allow' → delegate to SDK's original hook (proceeds normally; includes
   *    workflow auto-approve of former `ask`)
   *  - 'deny'  → return { block: true, reason } (SDK treats as tool error)
   *  - 'ask'   → await requestPermission() IPC round-trip to PermissionDialog
   *
   * Known limitation: the async requestPermission wait (user dialog) causes
   * the renderer to miss UI update events. The tool executes correctly on
   * the backend, but the renderer's loading spinner may not clear. This is
   * a renderer-side issue tracked as a follow-up.
   */
  /**
   * Install live tool-result pruning + Anthropic context editing.
   * Runs every turn (not only at compact) so long agent loops stop re-billing
   * giant Hub/MCP dumps. Safe to call once per new pi session.
   */
  private installLiveContextHooks(piSession: PiAgentSession, api: string | undefined | null): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const agent = (piSession as any).agent;
    if (!agent) {
      logWarn('[CoworkAgentRunner] No agent on pi session — skipping live context hooks');
      return;
    }

    // Live context hygiene on a per-request copy: drop stale per-turn context
    // from older turns and shorten old tool dumps once the context is large.
    const previousTransform = agent.transformContext;
    agent.transformContext = async (
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      messages: any[],
      signal?: AbortSignal
    ) => {
      let next = messages;
      if (typeof previousTransform === 'function') {
        next = await previousTransform.call(agent, messages, signal);
      }
      if (Array.isArray(next)) {
        const hygiene = applyContextHygiene(next, agent.state?.model?.contextWindow);
        next = hygiene.messages;
        if (hygiene.trimmedCount > 0) {
          log(
            `[CoworkAgentRunner] Context hygiene: stripped ${hygiene.strippedCount} stale turn blocks, trimmed ${hygiene.trimmedCount} old tool outputs`
          );
        }
      }
      return next;
    };

    if (!supportsAnthropicContextEditing(api)) {
      log('[CoworkAgentRunner] Live tool-result prune installed (non-Anthropic API)');
      return;
    }

    // Anthropic clear_tool_uses via onPayload + beta header on the model.
    if (!('_onPayload' in agent)) {
      logWarn(
        '[CoworkAgentRunner] SDK agent does not expose _onPayload — skipping context editing'
      );
      return;
    }

    const originalOnPayload = agent._onPayload as
      | ((payload: Record<string, unknown>, modelArg: unknown) => unknown)
      | undefined;

    agent._onPayload = (payload: Record<string, unknown>, modelArg: unknown) => {
      let nextPayload = payload;
      if (typeof originalOnPayload === 'function') {
        const maybe = originalOnPayload.call(agent, payload, modelArg);
        if (maybe && typeof maybe === 'object') {
          nextPayload = maybe as Record<string, unknown>;
        }
      }
      if (nextPayload && typeof nextPayload === 'object') {
        // Clearing old tool uses too early is a main cause of vague follow-ups
        // (data fetched a few turns ago vanishes), so scale with the window.
        const effective = effectiveContextWindow(agent.state?.model?.contextWindow);
        injectAnthropicContextEditing(nextPayload, {
          triggerTokens: Math.max(50_000, Math.floor(effective * 0.5)),
          keepToolUses: 8,
        });
      }
      return nextPayload;
    };

    log('[CoworkAgentRunner] Live prune + Anthropic context editing installed');
  }

  private installPermissionHook(piSession: PiAgentSession, sessionId: string): void {
    if (!this.requestPermission) {
      log('[CoworkAgentRunner] No requestPermission callback — skipping permission hook');
      return;
    }

    // Access the Agent instance (public readonly property on AgentSession)
    // and wrap its beforeToolCall hook with our permission gate.
    //
    // We must chain to the SDK's original beforeToolCall hook because it
    // fires extension tool_call events and manages the _agentEventQueue.
    // Without chaining, the renderer misses completion events.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const agent = (piSession as any).agent;
    if (!agent || typeof agent.setBeforeToolCall !== 'function') {
      logWarn(
        '[CoworkAgentRunner] Cannot access agent.setBeforeToolCall — skipping permission hook'
      );
      return;
    }

    // Sequential tools: each MCP write (e.g. Slack post_message per channel) gets its
    // own Allow prompt and completes before the next ask — avoids orphaned popups when
    // multiple channel posts are prepared in one turn.
    try {
      if ('toolExecution' in agent) {
        agent.toolExecution = 'sequential';
      }
    } catch (err) {
      logWarn('[CoworkAgentRunner] Could not set sequential toolExecution:', err);
    }

    // Capture the SDK's hook before we overwrite it
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sdkBeforeToolCall: ((ctx: any, signal?: AbortSignal) => Promise<any>) | undefined =
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (agent as any)._beforeToolCall;

    const requestPermission = this.requestPermission;
    const getDisplayName = (name: string): string => this.getToolDisplayName(name);

    agent.setBeforeToolCall(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      async (ctx: any, signal?: AbortSignal): Promise<any> => {
        const toolName: string = ctx.toolCall?.name ?? '';
        const input: Record<string, unknown> = ctx.args ?? {};

        const decision = await resolveSessionToolPermissionAsync(sessionId, toolName, input);
        // Human-readable name for prompts/messages (e.g. MCP sanitized
        // 'mcp__chrome__chrome_screenshot__ab12' → 'chrome_screenshot').
        // Rule matching and rememberAlwaysAllow still use the canonical
        // `toolName` so allow-once decisions stay stable across calls.
        const displayName = getDisplayName(toolName);

        if (decision === 'deny') {
          const reason = isMcpWriteAccessDenied(toolName)
            ? MCP_WRITE_DISABLED_MESSAGE
            : `Tool '${displayName}' is denied by your permission rules.`;
          log(`[CoworkAgentRunner] Tool '${toolName}' denied: ${reason}`);
          return {
            block: true,
            reason,
          };
        }

        if (decision === 'ask') {
          const toolUseId = `${ctx.toolCall?.id ?? 'unknown'}-perm-${uuidv4().slice(0, 8)}`;
          let result: 'allow' | 'deny' | 'allow_always' | 'timeout';
          try {
            // Send the display name to the renderer so the dialog shows a
            // human-readable tool name; canonical `toolName` is still used
            // for rule matching above and "always allow" memory below.
            result = await requestPermission(sessionId, toolUseId, displayName, input, toolName);
          } catch (permErr) {
            logError(
              `[CoworkAgentRunner] Permission request failed for '${toolName}' — failing closed`,
              permErr
            );
            return {
              block: true,
              reason: `Permission request failed for '${displayName}'; tool not executed.`,
            };
          }

          if (result === 'timeout') {
            log(`[CoworkAgentRunner] Tool '${toolName}' permission timed out`);
            return {
              block: true,
              reason: `Permission timed out for '${displayName}'. Ask the user to retry, or set the tool to Allow in the Context panel.`,
            };
          }

          if (result === 'deny') {
            log(`[CoworkAgentRunner] Tool '${toolName}' denied by user`);
            return { block: true, reason: `User denied permission for '${displayName}'.` };
          }

          if (result === 'allow_always') {
            rememberAlwaysAllow(sessionId, toolName);
            // Persist as Allow so subsequent turns stop prompting even if
            // session Always Allow memory is cleared or a new pi session starts.
            const permissionRules = upsertToolPermission(toolName, 'allow');
            this.sendToRenderer({
              type: 'permission.sessionAlwaysAllow',
              payload: {
                sessionId,
                tools: listSessionAlwaysAllow(sessionId),
              },
            });
            this.sendToRenderer({
              type: 'permission.rulesUpdated',
              payload: { permissionRules },
            });
          }
        }

        // Allowed — delegate to SDK's original hook for event pipeline
        return sdkBeforeToolCall ? sdkBeforeToolCall(ctx, signal) : undefined;
      }
    );

    log(
      `[CoworkAgentRunner] Permission hook installed on session ${sessionId} via agent.setBeforeToolCall`
    );
  }

  /**
   * Check if a command contains sudo
   */
  private static isSudoCommand(command: string): boolean {
    return /\bsudo\b/.test(command);
  }

  private getToolDisplayName(toolName: string): string {
    if (!toolName?.trim()) return 'Invalid tool call (model will retry)';
    const cached = this.toolDisplayNameCache.get(toolName);
    if (cached) {
      return cached;
    }

    let displayName = toolName;
    if (!toolName.startsWith('mcp__')) {
      this.toolDisplayNameCache.set(toolName, displayName);
      return displayName;
    }

    const mcpTool = this.mcpManager?.getTool(toolName);
    if (mcpTool?.originalName) {
      displayName = mcpTool.originalName;
    } else {
      const match = toolName.match(/^mcp__(.+?)__(.+)$/);
      displayName = match?.[2] || toolName;
    }

    this.toolDisplayNameCache.set(toolName, displayName);
    return displayName;
  }

  /**
   * Wrap the bash tool in the coding tools array to intercept sudo commands.
   * When a sudo command is detected, prompts the user for a password,
   * then rewrites the command to pipe the password into sudo -S.
   */
  private wrapBashToolForSudo(
    tools: ToolDefinition[],
    sessionId: string,
    effectiveCwd: string,
    useLimaSandbox: boolean
  ): ToolDefinition[] {
    // Lima commands, including sudo, stay in the guest tool backend.
    if (useLimaSandbox || !this.requestSudoPassword) return tools;

    const requestSudoPassword = this.requestSudoPassword;

    return tools.map((tool) => {
      if (tool.name !== 'bash') return tool;

      const originalExecute = tool.execute;
      return {
        ...tool,
        execute: async (
          toolCallId: string,
          params: { command: string; timeout?: number },
          signal: AbortSignal | undefined,
          onUpdate: ((update: unknown) => void) | undefined,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ctx: any
        ) => {
          const command = params.command;

          if (CoworkAgentRunner.isSudoCommand(command)) {
            log('[CoworkAgentRunner] Sudo command detected, requesting password');
            const password = await requestSudoPassword(sessionId, toolCallId, command);

            if (!password) {
              log('[CoworkAgentRunner] Sudo password cancelled by user');
              return {
                content: [
                  { type: 'text' as const, text: 'Command cancelled: user denied sudo password.' },
                ],
                details: undefined as unknown,
              };
            }

            // Add -S flag to sudo invocations that don't already have it
            const rewrittenCommand = command.replace(/\bsudo\b(?!\s+-S)/g, 'sudo -S');

            // Pass password via stdin pipe so it never appears in process args
            // or environment variables. Uses async spawn with stdio: 'pipe'.
            log(
              '[CoworkAgentRunner] Executing sudo command with password injection (via stdin pipe)'
            );
            try {
              const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
              const shellArgs =
                process.platform === 'win32' ? ['/c', rewrittenCommand] : ['-c', rewrittenCommand];
              const timeoutMs = (params.timeout ?? 120) * 1000;
              const output = await new Promise<string>((resolve, reject) => {
                const child = spawn(shell, shellArgs, {
                  stdio: ['pipe', 'pipe', 'pipe'],
                  cwd: effectiveCwd,
                });
                let stdout = '';
                let stderr = '';
                const timer = setTimeout(() => {
                  child.kill('SIGKILL');
                  reject(new Error(`Sudo command timed out after ${timeoutMs}ms`));
                }, timeoutMs);
                child.stdout.on('data', (chunk: Buffer) => {
                  stdout += chunk.toString();
                });
                child.stderr.on('data', (chunk: Buffer) => {
                  stderr += chunk.toString();
                });
                child.on('error', (err) => {
                  clearTimeout(timer);
                  reject(err);
                });
                child.on('close', () => {
                  clearTimeout(timer);
                  resolve(stdout + stderr);
                });
                child.stdin.write(password + '\n');
                child.stdin.end();
              });
              return {
                content: [{ type: 'text' as const, text: output || '(no output)' }],
                details: undefined as unknown,
              };
            } catch (sudoErr) {
              logError('[CoworkAgentRunner] Sudo command failed:', sudoErr);
              throw sudoErr instanceof Error ? sudoErr : new Error(String(sudoErr));
            }
          }

          return originalExecute(toolCallId, params, signal, onUpdate, ctx);
        },
      } as ToolDefinition;
    });
  }

  /**
   * Remap virtual roots (`/mnt/user-data`, `/mnt/workspace`, `/workspace`) onto
   * the session workspace so skill-driven doc generation writes into the same folder.
   */
  private static wrapToolsForCoworkPathRemap(
    tools: ToolDefinition[],
    workspaceRoot: string,
    sessionId?: string
  ): ToolDefinition[] {
    if (!workspaceRoot) return tools;

    return tools.map((tool) => {
      const originalExecute = tool.execute;

      const toolName = tool.name.toLowerCase();

      if (toolName === 'bash') {
        return {
          ...tool,
          execute: async (
            toolCallId: string,
            params: { command: string; timeout?: number },
            signal: AbortSignal | undefined,
            onUpdate: ((update: unknown) => void) | undefined,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            ctx: any
          ) => {
            const command = remapCoworkVirtualPathsInCommand(params.command, workspaceRoot);
            const nextParams = command === params.command ? params : { ...params, command };
            return originalExecute(toolCallId, nextParams, signal, onUpdate, ctx);
          },
        } as ToolDefinition;
      }

      if (toolName === 'write' || toolName === 'edit' || toolName === 'read') {
        return {
          ...tool,
          execute: async (
            toolCallId: string,
            params: { path?: string; [key: string]: unknown },
            signal: AbortSignal | undefined,
            onUpdate: ((update: unknown) => void) | undefined,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            ctx: any
          ) => {
            if (typeof params.path !== 'string') {
              return originalExecute(toolCallId, params, signal, onUpdate, ctx);
            }
            const remapped = remapCoworkVirtualPath(params.path, workspaceRoot);
            const nextParams = remapped === params.path ? params : { ...params, path: remapped };
            if (sessionId && workspaceRoot && (toolName === 'write' || toolName === 'edit')) {
              try {
                const relativePath = workspaceRelativePath(workspaceRoot, remapped);
                const link = getSharedDocLinkByLocalPath(sessionId, relativePath);
                if (link && !sharedDocAccessCanEdit(link.permission)) {
                  throw new Error(`Read-only shared document: cannot modify ${relativePath}`);
                }
              } catch (error) {
                if (error instanceof Error && error.message.startsWith('Read-only shared')) {
                  throw error;
                }
                // ignore path resolution failures for non-workspace writes
              }
            }
            const result = await originalExecute(toolCallId, nextParams, signal, onUpdate, ctx);
            if (
              sessionId &&
              workspaceRoot &&
              (toolName === 'write' || toolName === 'edit') &&
              typeof nextParams.path === 'string'
            ) {
              try {
                const relativePath = workspaceRelativePath(workspaceRoot, nextParams.path);
                void sharedDocsService.trySyncAfterFileWrite({
                  sessionId,
                  cwd: workspaceRoot,
                  relativePath,
                });
              } catch {
                // ignore path resolution failures for non-workspace writes
              }
            }
            return result;
          },
        } as ToolDefinition;
      }

      return tool;
    });
  }

  private static buildSharedDocsSystemNote(sessionId: string): string {
    try {
      const links = listSharedDocLinksForSession(sessionId);
      if (links.length === 0) return '';
      const lines = links.map(
        (link) =>
          `- ${link.local_path} (permission: ${link.permission}, shared doc id: ${link.doc_id})`
      );
      return `Shared York documents in this workspace. When permission is edit or owner, saving these paths syncs to Hub for collaborators:\n${lines.join('\n')}`;
    } catch {
      return '';
    }
  }

  /**
   * Route pure `bash sleep N` through SleepToolExtension so the UI can Skip
   * and the agent sees a successful sleep completion.
   */
  private wrapBashSleepAsSkippable(tools: ToolDefinition[], sessionId: string): ToolDefinition[] {
    const sleepExt = this.sleepToolExtension;
    if (!sleepExt) return tools;

    return tools.map((tool) => {
      if (tool.name.toLowerCase() !== 'bash') return tool;
      const originalExecute = tool.execute;
      return {
        ...tool,
        execute: async (
          toolCallId: string,
          params: { command: string; timeout?: number },
          signal: AbortSignal | undefined,
          onUpdate: ((update: unknown) => void) | undefined,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ctx: any
        ) => {
          const sleepMs = parseBashSleepCommandMs(String(params?.command ?? ''));
          if (sleepMs == null) {
            return originalExecute(toolCallId, params, signal, onUpdate, ctx);
          }
          return sleepExt.executeSleep(sessionId, toolCallId, sleepMs, signal);
        },
      } as ToolDefinition;
    });
  }

  private static wrapBashToolWithDefaultTimeout(tools: ToolDefinition[]): ToolDefinition[] {
    const DEFAULT_BASH_TIMEOUT_SECONDS = 120;

    return tools.map((tool) => {
      if (tool.name !== 'bash') return tool;

      const originalExecute = tool.execute;
      return {
        ...tool,
        execute: async (
          toolCallId: string,
          params: { command: string; timeout?: number },
          signal: AbortSignal | undefined,
          onUpdate: ((update: unknown) => void) | undefined,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ctx: any
        ) => {
          const effectiveParams =
            params.timeout != null ? params : { ...params, timeout: DEFAULT_BASH_TIMEOUT_SECONDS };
          return originalExecute(toolCallId, effectiveParams, signal, onUpdate, ctx);
        },
      } as ToolDefinition;
    });
  }

  /**
   * Resolve current model string from runtime config.
   */
  private getCurrentModelString(preferredModel?: string): string {
    const routeModel = preferredModel?.trim();
    const configuredModel = configStore.get('model')?.trim();
    // Prefer configured/York model — never invent virtual "auto" for empty config.
    const model = routeModel || configuredModel || '';
    logCtx('[CoworkAgentRunner] Current model:', model || '(empty)');
    logCtx(
      '[CoworkAgentRunner] Model source:',
      routeModel ? 'runtimeRoute.model' : configuredModel ? 'configStore.model' : 'default'
    );
    return model;
  }

  async run(
    session: Session,
    prompt: string,
    existingMessages: Message[]
  ): Promise<AgentRunOutcome> {
    const runStartTime = Date.now();
    logCtx('[CoworkAgentRunner] run() started');
    let runOutcome: AgentRunOutcome = { kind: 'completed' };

    const controller = new AbortController();
    try {
      // The SDK attaches many listeners on the same AbortSignal; raise the limit to avoid noisy warnings while debugging.
      setMaxListeners(0, controller.signal);
    } catch {
      // Older runtimes that cannot adjust EventTarget listener limits can be ignored.
    }
    this.activeControllers.set(session.id, controller);

    // Sandbox isolation state (defined outside try for finally access)
    let sandboxPath: string | null = null;
    let useSandboxIsolation = false;

    // Helper to convert real sandbox paths back to virtual workspace paths in output
    // Cache the compiled regex to avoid recompilation on every call
    let sandboxPathRegex: RegExp | null = null;
    const sanitizeOutputPaths = (content: string): string => {
      if (!sandboxPath || !useSandboxIsolation) return content;
      if (!sandboxPathRegex) {
        sandboxPathRegex = new RegExp(sandboxPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
      }
      // Replace real sandbox path with virtual workspace path
      return content.replace(sandboxPathRegex, VIRTUAL_WORKSPACE_PATH);
    };

    const thinkingStepId = uuidv4();
    let abortedByTimeout = false;
    // Set to true when the loop-guard unilaterally aborts (hash_abort / freq_abort).
    // The catch block consults this flag to avoid overwriting the 'error' trace
    // status that handleLoopGuardDecision has already published.
    let abortedByLoopGuard = false;
    // Set to true when the provider emits a terminal stream error mid-turn.
    // The catch block consults this flag to avoid overwriting the published
    // 'Request failed' trace state with a generic 'Cancelled' update.
    let abortedByStreamError = false;
    // Hoisted so AbortError catch can classify transient stream failures for auto-continue.
    let terminalErrorText: string | undefined;

    try {
      this.pathResolver.registerSession(session.id, session.mountedPaths);
      logTiming('pathResolver.registerSession', runStartTime);

      // Note: User message is now added by the frontend immediately for better UX
      // No need to send it again from backend

      // Send initial thinking trace
      this.sendTraceStep(session.id, {
        id: thinkingStepId,
        type: 'thinking',
        status: 'running',
        title: 'Processing request...',
        timestamp: Date.now(),
      });
      logTiming('sendTraceStep (thinking)', runStartTime);

      // Use session's cwd - each session has its own working directory
      const workingDir = session.cwd || undefined;
      logCtx('[CoworkAgentRunner] Working directory:', workingDir || '(none)');

      // Initialize sandbox sync if WSL mode is active
      const sandbox = getSandboxAdapter();

      if (sandbox.isWSL && sandbox.wslStatus?.distro && workingDir) {
        log('[CoworkAgentRunner] WSL mode active, initializing sandbox sync...');

        // Only show sync UI for new sessions (first message)
        const isNewSession = !SandboxSync.hasSession(session.id);

        if (isNewSession) {
          // Notify UI: syncing files (only for new sessions)
          this.sendToRenderer({
            type: 'sandbox.sync',
            payload: {
              sessionId: session.id,
              phase: 'syncing_files',
              message: 'Syncing files to sandbox...',
              detail: 'Copying project files to isolated WSL environment',
            },
          });
        }

        const syncResult = await SandboxSync.initSync(
          workingDir,
          session.id,
          sandbox.wslStatus.distro
        );

        if (syncResult.success) {
          sandboxPath = syncResult.sandboxPath;
          useSandboxIsolation = true;
          log(`[CoworkAgentRunner] Sandbox initialized: ${sandboxPath}`);
          log(
            `[CoworkAgentRunner]   Files: ${syncResult.fileCount}, Size: ${syncResult.totalSize} bytes`
          );

          if (isNewSession) {
            // Update UI with file count (only for new sessions)
            this.sendToRenderer({
              type: 'sandbox.sync',
              payload: {
                sessionId: session.id,
                phase: 'syncing_skills',
                message: 'Configuring skills...',
                detail: 'Copying built-in skills to sandbox',
                fileCount: syncResult.fileCount,
                totalSize: syncResult.totalSize,
              },
            });
          }

          // Copy skills to sandbox ~/.claude/skills/
          const builtinSkillsPath = this.getBuiltinSkillsPath();
          try {
            const distro = sandbox.wslStatus!.distro!;
            const sandboxSkillsPath = `${sandboxPath}/.claude/skills`;

            // Create .claude/skills directory in sandbox
            execFileSync('wsl', ['-d', distro, '-e', 'mkdir', '-p', sandboxSkillsPath], {
              encoding: 'utf-8',
              timeout: 10000,
            });

            if (builtinSkillsPath && fs.existsSync(builtinSkillsPath)) {
              // Use rsync via execFileSync with array args to avoid shell injection
              const wslSourcePath = pathConverter.toWSL(builtinSkillsPath);
              log(
                `[CoworkAgentRunner] Copying skills with rsync: ${wslSourcePath}/ -> ${sandboxSkillsPath}/`
              );

              execFileSync(
                'wsl',
                ['-d', distro, '-e', 'rsync', '-av', wslSourcePath + '/', sandboxSkillsPath + '/'],
                {
                  encoding: 'utf-8',
                  timeout: 120000, // 2 min timeout for large skill directories
                }
              );
            }

            const appSkillsDir = this.getRuntimeSkillsDir();
            if (!fs.existsSync(appSkillsDir)) {
              fs.mkdirSync(appSkillsDir, { recursive: true });
            }
            this.syncUserSkillsToAppDir(appSkillsDir);
            this.syncConfiguredSkillsToRuntimeDir(appSkillsDir);

            if (fs.existsSync(appSkillsDir)) {
              const wslSourcePath = pathConverter.toWSL(appSkillsDir);
              log(
                `[CoworkAgentRunner] Copying app skills with rsync: ${wslSourcePath}/ -> ${sandboxSkillsPath}/`
              );

              execFileSync(
                'wsl',
                ['-d', distro, '-e', 'rsync', '-avL', wslSourcePath + '/', sandboxSkillsPath + '/'],
                {
                  encoding: 'utf-8',
                  timeout: 120000, // 2 min timeout for large skill directories
                }
              );
            }

            // List copied skills for verification
            const copiedSkills = execFileSync(
              'wsl',
              ['-d', distro, '-e', 'ls', sandboxSkillsPath],
              {
                encoding: 'utf-8',
                timeout: 10000,
              }
            )
              .trim()
              .split(/\r?\n/)
              .filter(Boolean);

            log(`[CoworkAgentRunner] Skills copied to sandbox: ${sandboxSkillsPath}`);
            log(`[CoworkAgentRunner]   Skills: ${copiedSkills.join(', ')}`);
          } catch (error) {
            logError('[CoworkAgentRunner] Failed to copy skills to sandbox:', error);
          }

          if (isNewSession) {
            // Notify UI: sync complete (only for new sessions)
            this.sendToRenderer({
              type: 'sandbox.sync',
              payload: {
                sessionId: session.id,
                phase: 'ready',
                message: 'Sandbox ready',
                detail: `Synced ${syncResult.fileCount} files`,
                fileCount: syncResult.fileCount,
                totalSize: syncResult.totalSize,
              },
            });
          }
        } else {
          logError('[CoworkAgentRunner] Sandbox sync failed:', syncResult.error);
          log('[CoworkAgentRunner] Falling back to /mnt/ access (less secure)');

          if (isNewSession) {
            // Notify UI: error (only for new sessions)
            this.sendToRenderer({
              type: 'sandbox.sync',
              payload: {
                sessionId: session.id,
                phase: 'error',
                message: 'Sandbox file sync failed, falling back to direct access mode',
                detail: 'Falling back to direct access mode (less secure)',
              },
            });
          }
        }
      }

      // Initialize sandbox sync if Lima mode is active
      if (sandbox.isLima && sandbox.limaStatus?.instanceRunning && workingDir) {
        log('[CoworkAgentRunner] Lima mode active, initializing sandbox sync...');

        const { LimaSync } = await import('../sandbox/lima-sync');

        // Only show sync UI for new sessions (first message)
        const isNewLimaSession = !LimaSync.hasSession(session.id);

        if (isNewLimaSession) {
          // Notify UI: syncing files (only for new sessions)
          this.sendToRenderer({
            type: 'sandbox.sync',
            payload: {
              sessionId: session.id,
              phase: 'syncing_files',
              message: 'Syncing files to sandbox...',
              detail: 'Copying project files to isolated Lima environment',
            },
          });
        }

        const syncResult = await LimaSync.initSync(workingDir, session.id);

        if (syncResult.success) {
          sandboxPath = syncResult.sandboxPath;
          useSandboxIsolation = true;
          log(`[CoworkAgentRunner] Sandbox initialized: ${sandboxPath}`);
          log(
            `[CoworkAgentRunner]   Files: ${syncResult.fileCount}, Size: ${syncResult.totalSize} bytes`
          );

          if (isNewLimaSession) {
            // Update UI with file count (only for new sessions)
            this.sendToRenderer({
              type: 'sandbox.sync',
              payload: {
                sessionId: session.id,
                phase: 'syncing_skills',
                message: 'Configuring skills...',
                detail: 'Copying built-in skills to sandbox',
                fileCount: syncResult.fileCount,
                totalSize: syncResult.totalSize,
              },
            });
          }

          // Copy skills to sandbox ~/.claude/skills/
          const builtinSkillsPath = this.getBuiltinSkillsPath();
          try {
            const sandboxSkillsPath = `${sandboxPath}/.claude/skills`;

            // Create .claude/skills directory in sandbox
            execFileSync(
              'limactl',
              ['shell', 'claude-sandbox', '--', 'mkdir', '-p', sandboxSkillsPath],
              {
                encoding: 'utf-8',
                timeout: 10000,
              }
            );

            if (builtinSkillsPath && fs.existsSync(builtinSkillsPath)) {
              // Use rsync via execFileSync with array args to avoid shell injection
              // Lima mounts /Users directly, so paths are the same
              log(
                `[CoworkAgentRunner] Copying skills with rsync: ${builtinSkillsPath}/ -> ${sandboxSkillsPath}/`
              );

              execFileSync(
                'limactl',
                [
                  'shell',
                  'claude-sandbox',
                  '--',
                  'rsync',
                  '-av',
                  builtinSkillsPath + '/',
                  sandboxSkillsPath + '/',
                ],
                {
                  encoding: 'utf-8',
                  timeout: 120000, // 2 min timeout for large skill directories
                }
              );
            }

            const appSkillsDir = this.getRuntimeSkillsDir();
            if (!fs.existsSync(appSkillsDir)) {
              fs.mkdirSync(appSkillsDir, { recursive: true });
            }
            this.syncUserSkillsToAppDir(appSkillsDir);
            this.syncConfiguredSkillsToRuntimeDir(appSkillsDir);

            if (fs.existsSync(appSkillsDir)) {
              log(
                `[CoworkAgentRunner] Copying app skills with rsync: ${appSkillsDir}/ -> ${sandboxSkillsPath}/`
              );

              execFileSync(
                'limactl',
                [
                  'shell',
                  'claude-sandbox',
                  '--',
                  'rsync',
                  '-avL',
                  appSkillsDir + '/',
                  sandboxSkillsPath + '/',
                ],
                {
                  encoding: 'utf-8',
                  timeout: 120000, // 2 min timeout for large skill directories
                }
              );
            }

            // List copied skills for verification
            const copiedSkills = execFileSync(
              'limactl',
              ['shell', 'claude-sandbox', '--', 'ls', sandboxSkillsPath],
              {
                encoding: 'utf-8',
                timeout: 10000,
              }
            )
              .trim()
              .split(/\r?\n/)
              .filter(Boolean);

            log(`[CoworkAgentRunner] Skills copied to sandbox: ${sandboxSkillsPath}`);
            log(`[CoworkAgentRunner]   Skills: ${copiedSkills.join(', ')}`);
          } catch (error) {
            logError('[CoworkAgentRunner] Failed to copy skills to sandbox:', error);
          }

          if (isNewLimaSession) {
            // Notify UI: sync complete (only for new sessions)
            this.sendToRenderer({
              type: 'sandbox.sync',
              payload: {
                sessionId: session.id,
                phase: 'ready',
                message: 'Sandbox ready',
                detail: `Synced ${syncResult.fileCount} files`,
                fileCount: syncResult.fileCount,
                totalSize: syncResult.totalSize,
              },
            });
          }
        } else {
          logError('[CoworkAgentRunner] Sandbox sync failed:', syncResult.error);
          log('[CoworkAgentRunner] Falling back to direct access (less secure)');

          if (isNewLimaSession) {
            // Notify UI: error (only for new sessions)
            this.sendToRenderer({
              type: 'sandbox.sync',
              payload: {
                sessionId: session.id,
                phase: 'error',
                message: 'Sandbox file sync failed, falling back to direct access mode',
                detail: 'Falling back to direct access mode (less secure)',
              },
            });
          }
        }
      }

      // Check if current user message includes images
      const lastUserMessage =
        existingMessages.length > 0 ? existingMessages[existingMessages.length - 1] : null;

      logCtx('[CoworkAgentRunner] Total messages:', existingMessages.length);

      const turnImages = userTurnImagesForPiPrompt(lastUserMessage?.content);
      const hasImages = turnImages.length > 0;
      if (hasImages) {
        log('[CoworkAgentRunner] User message contains images:', turnImages.length);
      }

      logTiming('before pi-ai model resolution', runStartTime);

      // Resolve model via pi-ai
      const runtimeConfig = configStore.getAll();
      if (session.modelLocked && session.model?.trim()) {
        runtimeConfig.model = session.model.trim();
        if (session.provider?.trim()) {
          runtimeConfig.provider = session.provider.trim() as typeof runtimeConfig.provider;
          runtimeConfig.activeProfileKey =
            session.provider.trim() as typeof runtimeConfig.activeProfileKey;
          runtimeConfig.customProtocol =
            session.provider === 'gemini'
              ? 'gemini'
              : session.provider === 'openai'
                ? 'openai'
                : 'anthropic';
          if (isBackendManagedProvider(session.provider)) {
            const creds = applyBackendManagedCredentials({
              provider: session.provider,
              apiKey: '',
              baseUrl: '',
            });
            runtimeConfig.apiKey = creds.apiKey || runtimeConfig.apiKey;
            runtimeConfig.baseUrl = creds.baseUrl || runtimeConfig.baseUrl;
          } else if (session.provider === 'ollama' && session.model?.includes('.gguf')) {
            runtimeConfig.baseUrl = resolveYorkLlmBaseUrl();
            runtimeConfig.apiKey = resolveYorkLlmApiKey() || runtimeConfig.apiKey;
            runtimeConfig.customProtocol = 'openai';
            runtimeConfig.activeProfileKey = 'ollama';
          }
        }
        logCtx(
          '[CoworkAgentRunner] Using locked session model:',
          runtimeConfig.provider,
          runtimeConfig.model
        );
      }
      let modelString = this.getCurrentModelString(runtimeConfig.model);
      let resolvedProvider = runtimeConfig.provider;
      let resolvedCustomProtocol = runtimeConfig.customProtocol;
      let resolvedApiKey = runtimeConfig.apiKey;

      // Extract prompt text for Auto routing heuristics
      const promptTextForAuto =
        typeof prompt === 'string'
          ? prompt
          : lastUserMessage?.content
              ?.map((block) => {
                const b = block as { type?: string; text?: string };
                return b.type === 'text' && typeof b.text === 'string' ? b.text : '';
              })
              .filter(Boolean)
              .join('\n') || '';

      const contextChars = existingMessages.reduce((sum, msg) => {
        for (const block of msg.content || []) {
          const b = block as { type?: string; text?: string };
          if (b.type === 'text' && typeof b.text === 'string') sum += b.text.length;
        }
        return sum;
      }, 0);

      const autoRoute = await resolveAutoModelIfNeeded({
        model: modelString,
        preference: runtimeConfig.autoModelPreference,
        promptText: promptTextForAuto,
        hasImages,
        messageCount: existingMessages.length,
        contextChars,
        division: session,
      });

      if (autoRoute.usedAuto && autoRoute.pick) {
        modelString = autoRoute.modelId;
        resolvedProvider = autoRoute.provider;
        resolvedCustomProtocol = autoRoute.customProtocol;
        resolvedApiKey = autoRoute.apiKey || runtimeConfig.apiKey;
        runtimeConfig.provider = autoRoute.provider;
        runtimeConfig.customProtocol = autoRoute.customProtocol;
        runtimeConfig.baseUrl = autoRoute.baseUrl;
        runtimeConfig.apiKey = resolvedApiKey;
        runtimeConfig.model = autoRoute.modelId;

        const routedLabel = formatAutoRouteLabel(autoRoute.pick);
        this.sendToRenderer({
          type: 'session.autoRoute',
          payload: {
            sessionId: session.id,
            provider: autoRoute.pick.provider,
            modelId: autoRoute.pick.modelId,
            tier: autoRoute.pick.tier,
            score: autoRoute.pick.score,
            reason: autoRoute.pick.reason,
          },
        });
        this.sendToRenderer({
          type: 'session.update',
          payload: {
            sessionId: session.id,
            updates: { model: routedLabel },
          },
        });
      }

      if (isYorkLlmBaseUrl(runtimeConfig.baseUrl) && isRetiredYorkLlmModelId(modelString)) {
        const replacement = await resolveDefaultYorkLlmModelId();
        if (replacement) {
          logCtx(
            '[CoworkAgentRunner] Replacing retired York model',
            modelString || '(empty)',
            'with',
            replacement
          );
          modelString = replacement;
          runtimeConfig.model = replacement;
        }
      }

      // Provider must be set (York proxy gating is FE-owned).
      if (!isProviderAllowedInDivision(resolvedProvider, session)) {
        const msg = modelProviderUnavailableMessage();
        this.sendMessage(session.id, {
          id: uuidv4(),
          sessionId: session.id,
          role: 'assistant',
          content: [{ type: 'text', text: `**Error**: ${msg}` }],
          timestamp: Date.now(),
        });
        this.sendTraceUpdate(session.id, thinkingStepId, {
          status: 'error',
          title: 'Model provider unavailable',
        });
        runOutcome = { kind: 'failed' };
        return runOutcome;
      }

      const configProtocol = resolvePiRouteProtocol(resolvedProvider, resolvedCustomProtocol);

      // Normalize base URL for OpenAI-compatible providers (strips copy-pasted endpoint suffixes)
      const rawBaseUrl = runtimeConfig.baseUrl?.trim() || undefined;
      const effectiveBaseUrl =
        configProtocol === 'openai' && resolvedProvider !== 'ollama'
          ? normalizeOpenAICompatibleBaseUrl(rawBaseUrl) || rawBaseUrl
          : rawBaseUrl;

      let usedSyntheticModel = false;
      let piModel = resolvePiRegistryModel(modelString, {
        configProvider: configProtocol,
        customBaseUrl: effectiveBaseUrl,
        rawProvider: resolvedProvider,
        customProtocol: resolvedCustomProtocol,
      });

      if (!piModel) {
        usedSyntheticModel = true;
        // Synthetic fallback: construct a Model for unknown/custom models.
        // Reads contextWindow/maxTokens from the flat runtime AppConfig; model/provider
        // come from the (possibly auto-routed) resolution above.
        piModel = buildSyntheticPiModelFromRuntimeConfig(
          {
            ...runtimeConfig,
            model: modelString,
            provider: resolvedProvider,
            customProtocol: resolvedCustomProtocol,
          },
          {
            resolvedModelString: modelString,
            routeProtocol: configProtocol,
            effectiveBaseUrl,
          }
        );
        logCtxWarn(
          '[CoworkAgentRunner] Model not in pi-ai registry, using synthetic model:',
          modelString,
          '→',
          piModel.api
        );
      }
      logCtx('[CoworkAgentRunner] Resolved pi-ai model:', piModel.provider, piModel.id);

      if (!piModel) {
        throw new Error('Failed to resolve pi-ai model');
      }
      if (isBackendManagedProvider(resolvedProvider)) {
        piModel = withAppVersionHeader(piModel, getClientAppVersion());
      }
      let activePiModel = piModel;

      // Prefer 1h Anthropic prompt-cache TTL.
      enableLongAnthropicPromptCache();
      if (supportsAnthropicContextEditing(activePiModel.api)) {
        activePiModel = {
          ...activePiModel,
          headers: withAnthropicContextManagementBeta(activePiModel.headers),
        } as typeof activePiModel;
      }

      // For Ollama: query actual context window from /api/show if user hasn't configured one
      const provider = resolvedProvider || 'anthropic';
      const yorkLlmActive = isYorkLlmBaseUrl(effectiveBaseUrl || runtimeConfig.baseUrl);
      const appleLlmActive = isAppleLlmBaseUrl(effectiveBaseUrl || runtimeConfig.baseUrl);
      if (appleLlmActive) {
        // `fm serve` is spawned on demand and dies with the app — re-ensure
        // it on every turn so a persisted Apple selection just works.
        await ensureAppleLlmServer();
        activePiModel = {
          ...activePiModel,
          // On-device and free — never price tokens against Hub budget.
          cost: { ...APPLE_LLM_ZERO_COST },
          contextWindow: APPLE_LLM_CONTEXT_WINDOW,
          // 4K window total — cap replies so input keeps most of it.
          // The helper also budget-fits input (slim instructions, oldest
          // history dropped) so long GrowthOS chats degrade, not error.
          maxTokens: APPLE_LLM_MAX_RESPONSE_TOKENS,
        } as typeof activePiModel;
      }
      if (yorkLlmActive) {
        const yorkLlmApiKey = resolveYorkLlmApiKey();
        if (yorkLlmApiKey) {
          runtimeConfig.apiKey = yorkLlmApiKey;
        }
        activePiModel = {
          ...activePiModel,
          // Org-hosted free endpoint — never price tokens against Hub budget.
          cost: { ...YORK_LLM_ZERO_COST },
          headers: {
            ...(activePiModel.headers || {}),
            [YORK_LLM_SESSION_HEADER]: session.id,
          },
        } as typeof activePiModel;
      }
      if (provider === 'ollama' && !runtimeConfig.contextWindow && !appleLlmActive) {
        const ollamaBaseUrl =
          activePiModel.baseUrl || runtimeConfig.baseUrl || 'http://localhost:11434/v1';
        if (yorkLlmActive) {
          // Optional enrichment only — must not abort the turn if /models is slow.
          const yorkContextWindow = await getYorkLlmModelContextWindow(activePiModel.id);
          if (yorkContextWindow) {
            log(
              '[CoworkAgentRunner] York LLM /models reported contextWindow:',
              yorkContextWindow,
              '(was:',
              activePiModel.contextWindow,
              ')'
            );
            activePiModel = { ...activePiModel, contextWindow: yorkContextWindow };
          }
        } else {
          const ollamaInfo = await fetchOllamaModelInfo({
            baseUrl: ollamaBaseUrl,
            model: activePiModel.id,
            apiKey: runtimeConfig.apiKey,
          });
          if (ollamaInfo.contextWindow) {
            log(
              '[CoworkAgentRunner] Ollama /api/show reported contextWindow:',
              ollamaInfo.contextWindow,
              '(was:',
              activePiModel.contextWindow,
              ')'
            );
            activePiModel = { ...activePiModel, contextWindow: ollamaInfo.contextWindow };
          }
        }
      }

      // Send context window info to renderer for UI display
      this.sendToRenderer({
        type: 'session.contextInfo',
        payload: {
          sessionId: session.id,
          contextWindow: activePiModel.contextWindow || 128000,
        },
      });

      // Set up API keys via AuthStorage (Cognito JWT for backend-managed proxy providers)
      const authStorage = getSharedAuthStorage();
      const apiKey = (
        await resolveBackendClientApiKey({
          provider,
          apiKey: runtimeConfig.apiKey,
        })
      ).trim();
      if (apiKey) {
        // Map our config provider to pi-ai provider name
        const piProvider =
          provider === 'custom' ? runtimeConfig.customProtocol || 'anthropic' : provider;
        authStorage.setRuntimeApiKey(piProvider, apiKey);
        // Also set the key for the model's native provider (e.g. the gemini
        // config provider maps to pi-ai's "google")
        if (activePiModel.provider !== piProvider) {
          authStorage.setRuntimeApiKey(activePiModel.provider, apiKey);
          log(
            '[CoworkAgentRunner] Set runtime API key for model provider:',
            activePiModel.provider
          );
        }
        log('[CoworkAgentRunner] Set runtime API key for config provider:', piProvider);
      } else {
        if (provider === 'ollama') {
          log(
            '[CoworkAgentRunner] Ollama configured without explicit API key; relying on OpenAI-compatible placeholder/env auth path',
            safeStringify({
              provider,
              modelProvider: activePiModel.provider,
              modelId: activePiModel.id,
              baseUrl: activePiModel.baseUrl || runtimeConfig.baseUrl || '',
            })
          );
        } else {
          logWarn('[CoworkAgentRunner] No API key configured for provider:', provider);
        }
      }

      // baseUrl is now embedded in the model object via resolvePiModel()
      logCtx(
        '[CoworkAgentRunner] Model baseUrl:',
        activePiModel.baseUrl,
        'api:',
        activePiModel.api
      );

      logTiming('after pi-ai model resolution', runStartTime);

      // the agent SDK handles path sandboxing via its own tools
      const imageCapable = true; // pi-ai models generally support images; let the model handle unsupported cases
      const effectiveCwd =
        useSandboxIsolation && sandboxPath ? sandboxPath : workingDir || process.cwd();

      // Use app-specific Claude config directory to avoid conflicts with user settings
      // SDK uses CLAUDE_CONFIG_DIR to locate skills
      const userAgentDir = this.getAppAgentDir();

      // Skills directory setup: only run on the first query per runner instance.
      // Symlinks and directories are stable across queries; re-running every time
      // wastes ~10-30 syscalls per query for no benefit. Call invalidateSkillsSetup()
      // to force a re-run after the user installs or removes a skill.
      if (!this._skillsSetupDone) {
        // Set flag at start to prevent re-entrant calls from concurrent queries
        this._skillsSetupDone = true;

        // Ensure app Claude config directory exists
        if (!fs.existsSync(userAgentDir)) {
          fs.mkdirSync(userAgentDir, { recursive: true });
        }

        // Ensure app Claude skills directory exists
        const appSkillsDir = this.getRuntimeSkillsDir();
        if (!fs.existsSync(appSkillsDir)) {
          fs.mkdirSync(appSkillsDir, { recursive: true });
        }

        // Copy built-in skills to app Claude skills directory if they don't exist
        const builtinSkillsPath = this.getBuiltinSkillsPath();
        if (builtinSkillsPath && fs.existsSync(builtinSkillsPath)) {
          // Symlinks into .asar archives don't work at the OS level (ENOTDIR),
          // so always copy when the source is inside an asar archive.
          // Use regex to match .asar/ but NOT .asar.unpacked/ (which is a real directory).
          const sourceInsideAsar = /\.asar[/\\]/.test(builtinSkillsPath);
          const builtinSkills = fs.readdirSync(builtinSkillsPath);
          for (const skillName of builtinSkills) {
            const builtinSkillPath = path.join(builtinSkillsPath, skillName);
            const userSkillPath = path.join(appSkillsDir, skillName);

            // Clean up broken symlinks pointing into .asar from previous versions
            try {
              const lstat = fs.lstatSync(userSkillPath);
              if (lstat.isSymbolicLink()) {
                const linkTarget = fs.readlinkSync(userSkillPath);
                if (/\.asar[/\\]/.test(linkTarget)) {
                  fs.unlinkSync(userSkillPath);
                  log(`[CoworkAgentRunner] Removed broken asar symlink: ${userSkillPath}`);
                }
              }
            } catch {
              // Path doesn't exist — fine, we'll create it below
            }

            // Only set up if it's a directory and doesn't exist in app directory
            if (fs.statSync(builtinSkillPath).isDirectory() && !fs.existsSync(userSkillPath)) {
              if (sourceInsideAsar) {
                // Source is inside .asar — must copy (symlinks to asar paths fail at OS level)
                this.copyDirectorySync(builtinSkillPath, userSkillPath);
                log(`[CoworkAgentRunner] Copied built-in skill from asar: ${skillName}`);
              } else {
                // Source is a real directory — symlink for space efficiency
                try {
                  fs.symlinkSync(builtinSkillPath, userSkillPath, 'dir');
                  log(`[CoworkAgentRunner] Linked built-in skill: ${skillName}`);
                } catch (err) {
                  logWarn(
                    `[CoworkAgentRunner] Failed to symlink ${skillName}, copying instead:`,
                    err
                  );
                  this.copyDirectorySync(builtinSkillPath, userSkillPath);
                }
              }
            }
          }
        }

        this.syncUserSkillsToAppDir(appSkillsDir);
        this.syncConfiguredSkillsToRuntimeDir(appSkillsDir);
      }

      // Build available skills section dynamically — now handled by pi's DefaultResourceLoader
      // via additionalSkillPaths. No custom prompt building needed.

      log('[CoworkAgentRunner] App agent dir:', userAgentDir);
      log('[CoworkAgentRunner] User working directory:', workingDir);

      logTiming('before building conversation context', runStartTime);

      // pi-ai handles auth and model routing natively — no proxy, no env overrides needed.
      logCtx(
        '[CoworkAgentRunner] Using pi-ai native routing for:',
        activePiModel.provider,
        activePiModel.id
      );

      // Resolve thinking level early — needed for session reuse check below
      const enableThinking = configStore.get('enableThinking') ?? false;
      logCtx('[CoworkAgentRunner] Enable thinking mode:', enableThinking);
      const thinkingLevel = resolveThinkingLevel(enableThinking);
      const thinkingModePrompt = buildThinkingModePromptSection(enableThinking);
      const sessionRuntimeSignature = buildPiSessionRuntimeSignature({
        configProvider: runtimeConfig.provider,
        customProtocol: runtimeConfig.customProtocol,
        modelProvider: activePiModel.provider,
        modelApi: activePiModel.api,
        modelBaseUrl: activePiModel.baseUrl,
        effectiveCwd,
        apiKey,
        profileDosPrompt: runtimeConfig.profileDosPrompt,
        profileDontsPrompt: runtimeConfig.profileDontsPrompt,
        profileCustomPrompt: runtimeConfig.profileCustomPrompt,
        subagent: configStore.getAll().subagent,
      });
      const skillsDisabled = session.skillsDisabled === true;
      const skillPaths = skillsDisabled ? [] : await this.resolveSkillPaths(session.id);
      const skillsSignature = JSON.stringify({ skillsDisabled, skillPaths });
      log('[CoworkAgentRunner] Skill paths for pi ResourceLoader:', skillPaths);

      // Build contextual prompt — if reusing an existing SDK session, the SDK
      // already has conversation history so we only pass the new prompt.
      // For cold starts (new SDK session with existing DB history), we inject
      // a token-budgeted summary of recent history as a preamble.
      let cachedSession = this.piSessions.get(session.id);
      if (cachedSession && cachedSession.runtimeSignature !== sessionRuntimeSignature) {
        logCtx('[CoworkAgentRunner] Runtime changed, recreating cached pi session:', session.id);
        try {
          cachedSession.session.dispose();
        } catch (disposeError) {
          logWarn('[CoworkAgentRunner] dispose error while recreating pi session:', disposeError);
        }
        this.piSessions.delete(session.id);
        cachedSession = undefined;
      }
      if (cachedSession && cachedSession.skillsSignature !== skillsSignature) {
        logCtx('[CoworkAgentRunner] Skills changed, recreating cached pi session:', session.id);
        try {
          cachedSession.session.dispose();
        } catch (disposeError) {
          logWarn(
            '[CoworkAgentRunner] dispose error while recreating pi session for skills:',
            disposeError
          );
        }
        this.piSessions.delete(session.id);
        cachedSession = undefined;
      }

      const extensionResult = this.extensionManager
        ? await this.extensionManager.beforeSessionRun({
            session,
            prompt,
            existingMessages,
            isColdStart: !cachedSession,
            sandboxIsolated: useSandboxIsolation,
          })
        : { promptPrefix: undefined, customTools: [] };

      // Bridge MCP tools and apply OpenAI 128-tool budget before session reuse /
      // cold-start history injection so a toolsSignature miss recreates correctly.
      const onProjectScopeViolation = createProjectScopeViolationReporter({
        sessionId: session.id,
        division: session,
        sendToRenderer: this.sendToRenderer,
      });
      // Fresh progress each prompt; tool execute closures look up by session id.
      const onLaunchPadProgress = this.beginLaunchPadProgress(session.id);
      if (this.mcpManager) {
        await prefetchSessionProjectLinkage(this.mcpManager, session);
      }
      const sessionLinkage = linkageForSession(session);
      const mcpCustomTools = this.mcpManager
        ? filterMcpToolsForDivision(
            buildMcpCustomTools(
              this.mcpManager,
              session,
              onProjectScopeViolation,
              session.id,
              onLaunchPadProgress,
              sessionLinkage
            ),
            session
          )
        : [];
      const extensionCustomTools = extensionResult.customTools || [];
      // Coding tools are read/bash/edit/write (4). Wrappers preserve length; we
      // re-check with the real wrapped count before createAgentSession below.
      const toolSelection = selectCustomToolsForModel({
        api: activePiModel.api,
        builtInToolCount: 4,
        mcpManager: this.mcpManager ?? null,
        mcpTools: mcpCustomTools,
        extensionTools: extensionCustomTools,
        useSearchCallMeta: true,
        division: session,
        onProjectScopeViolation,
        sessionId: session.id,
        onLaunchPadProgress,
        linkage: sessionLinkage,
      });
      const withThink = withThinkToolIfEnabled(
        enableThinking,
        toolSelection.customTools,
        toolSelection.toolsSignature
      );
      let customTools = withThink.customTools;
      let mcpToolMode: McpToolExposureMode = toolSelection.mode;
      const toolsSignature = withThink.toolsSignature;

      if (cachedSession && cachedSession.toolsSignature !== toolsSignature) {
        logCtx('[CoworkAgentRunner] MCP tools changed, recreating cached pi session:', session.id);
        try {
          cachedSession.session.dispose();
        } catch (disposeError) {
          logWarn(
            '[CoworkAgentRunner] dispose error while recreating pi session for tools:',
            disposeError
          );
        }
        this.piSessions.delete(session.id);
        cachedSession = undefined;
      }

      if (mcpCustomTools.length > 0) {
        log(
          `[CoworkAgentRunner] MCP tools available (${mcpCustomTools.length}), exposure mode=${mcpToolMode}:`,
          mcpToolMode === 'meta'
            ? `${MCP_SEARCH_TOOLS_NAME}, ${MCP_CALL_TOOL_NAME}`
            : mcpCustomTools.map((t) => t.name).join(', ')
        );
      }
      if (extensionCustomTools.length > 0) {
        log(
          `[CoworkAgentRunner] Registered ${extensionCustomTools.length} extension tools as customTools:`,
          extensionCustomTools.map((t) => t.name).join(', ')
        );
      }

      // Expand /skill-name, /skill:name, or @skill-name mentions BEFORE history /
      // promptPrefix are prepended — pi only expands when the full string starts
      // with `/skill:`. Intent-based LaunchPad / york-os body injection is
      // one-shot per session (not every Project turn) so history doesn't grow
      // by a full SKILL.md each message — pi already lists skills in available_skills.
      let expandedUserPrompt = prompt;
      /** Skills injected this turn before the pi session exists (cold start). */
      const pendingInjectedSkills = new Set<string>();
      if (skillsDisabled) {
        log('[CoworkAgentRunner] Skills disabled for this chat; skipping skill expansion');
      } else {
        try {
          const expandableSkills = discoverSkillsFromPaths(skillPaths);
          const alreadyInjected = cachedSession?.injectedSkillBodies;
          const historyHasSkillBody = (skillName: string): boolean => {
            if (alreadyInjected?.has(skillName)) return true;
            if (pendingInjectedSkills.has(skillName)) return true;
            const needle = `<skill name="${skillName}"`;
            return existingMessages.some((msg) =>
              msg.content.some(
                (c) =>
                  (c as { type?: string; text?: string }).type === 'text' &&
                  String((c as { text?: string }).text || '').includes(needle)
              )
            );
          };
          const markInjected = (skillName: string) => {
            alreadyInjected?.add(skillName);
            pendingInjectedSkills.add(skillName);
          };
          const expansion = expandSlashSkillPrompt(prompt, expandableSkills);
          if (expansion.expanded) {
            expandedUserPrompt = expansion.text;
            log(`[CoworkAgentRunner] Expanded slash skill /${expansion.skillName} before preamble`);
          } else {
            const atExpansion = expandAtSkillMentions(prompt, expandableSkills);
            if (atExpansion.expanded) {
              expandedUserPrompt = atExpansion.text;
              log(
                `[CoworkAgentRunner] Expanded @skill mentions (${atExpansion.skillNames.join(', ')}) before preamble`
              );
            } else {
              // Intent injections are independent (LaunchPad + york-os can both apply).
              // One-shot per session so history doesn't grow by a full SKILL.md each message.
              // Jev Choice routes skill/playbook when available; regex remains the fallback.
              const orbitConnected = this.mcpManager?.isOrbitConnectorConnected() === true;
              const expansions = await resolveSkillIntentExpansions(prompt, expandableSkills, {
                orbitConnected,
              });
              const labels = [
                'LaunchPad delivery',
                'York OS company',
                'HTML artifact',
                'goal-runner',
                'Orbit',
              ];
              const names = [
                LAUNCHPAD_SKILL_NAME,
                YORK_OS_SKILL_NAME,
                HTML_ARTIFACT_SKILL_NAME,
                GOAL_RUNNER_SKILL_NAME,
                ORBIT_SKILL_NAME,
              ];
              for (let i = 0; i < expansions.length; i += 1) {
                const expansion = expansions[i]!;
                const name = names[i]!;
                if (historyHasSkillBody(name)) continue;
                if (!expansion.expanded || !expansion.block) continue;
                expandedUserPrompt = `${expansion.block}\n\n${expandedUserPrompt}`;
                markInjected(name);
                log(
                  `[CoworkAgentRunner] Auto-injected ${labels[i]} skill /${expansion.skillName} (one-shot)`
                );
              }
              if (expansions[3]?.goalTurn && !isGoalTickPrompt(prompt)) {
                expandedUserPrompt = `${expandedUserPrompt}\n\n${GOAL_TURN_MARKER}`;
                log('[CoworkAgentRunner] Auto-detected goal prompt; goal mode for this turn');
              }
            }
          }
        } catch (error) {
          logWarn('[CoworkAgentRunner] Failed to expand skill prompt:', error);
        }
      }

      // Stamp selected Hub/LaunchPad project onto every user turn (after skill
      // expansion so leading /skill: still expands). Not shown in saved chat UI.
      const activeProjectContext =
        buildDivisionActiveProjectContext(session) || buildDivisionActiveClientContext(session);
      if (activeProjectContext) {
        expandedUserPrompt = `${expandedUserPrompt}\n\n${activeProjectContext}`;
      }

      let contextualPrompt = expandedUserPrompt;
      if (!cachedSession) {
        // Cold start: inject recent history into prompt if available
        const conversationMessages = existingMessages.filter(
          (msg) => msg.role === 'user' || msg.role === 'assistant'
        );
        // Filter out messages that contain images (images can't be serialized into text preamble)
        const textOnlyMessages = conversationMessages.filter(
          (msg) => !msg.content.some((c) => (c as { type?: string }).type === 'image')
        );
        // Drop the current turn from the preamble only when that turn itself
        // is the last text-only user message. An image-only (or image+text)
        // turn is excluded above, so slicing the previous user message would
        // delete the last captioned request.
        const currentTurnId = lastUserMessage?.id;
        const lastTextOnly = textOnlyMessages[textOnlyMessages.length - 1];
        const historyMessages =
          textOnlyMessages.length > 0 &&
          lastTextOnly?.role === 'user' &&
          lastTextOnly.id === currentTurnId
            ? textOnlyMessages.slice(0, -1)
            : textOnlyMessages;

        if (historyMessages.length > 0) {
          // Content-aware chars-per-token estimation (CJK text uses ~1.5 chars/token vs ~4 for English)
          const contextWindow = activePiModel.contextWindow || 128000;
          // Anthropic: keep cold-start history lean (tool schemas already large).
          // Ollama tiny contexts: even leaner. Others: ~30%.
          const historyBudgetRatio =
            provider === 'ollama' && contextWindow < 16384
              ? 0.15
              : activePiModel.api === 'anthropic-messages'
                ? 0.15
                : 0.3;
          const historyTokenBudget = Math.floor(contextWindow * historyBudgetRatio);

          // Sample recent messages to estimate chars-per-token ratio. Sampling the
          // full serialized form (text + thinking + tool blocks) gives a better CJK
          // ratio estimate than sampling text only.
          const sampleText = historyMessages
            .slice(-3)
            .map((m) => serializeMessageContentForHistory(m.content))
            .join('');
          const charsPerToken = estimateCharsPerToken(sampleText);
          const historyCharBudget = Math.floor(historyTokenBudget * charsPerToken);

          const historyItems: string[] = [];
          let charCount = 0;
          // Build from newest to oldest, then reverse. We preserve thinking and
          // tool blocks (not just text) so providers requiring reasoning/tool-call
          // replay (DeepSeek V4 Flash, and any thinking-capable model after a
          // cwd switch) continue to function after a cold start. See #162 Bug B.
          for (let i = historyMessages.length - 1; i >= 0; i--) {
            const msg = historyMessages[i];
            const serialized = serializeMessageContentForHistory(msg.content);
            if (serialized.length === 0) continue;
            const roleTag = msg.role === 'user' ? 'user' : 'assistant';
            const entry = `<turn role="${roleTag}">${serialized}</turn>`;
            if (charCount + entry.length > historyCharBudget) break;
            charCount += entry.length;
            historyItems.unshift(entry);
          }

          if (historyItems.length > 0) {
            const trimmedCount = historyMessages.length - historyItems.length;
            let historyNote = '';
            if (trimmedCount > 0) {
              let storedSummary: string | null = null;
              try {
                storedSummary = this.contextSummaries?.get(session.id)?.summary ?? null;
              } catch (error) {
                logWarn('[CoworkAgentRunner] Failed to load compaction summary:', error);
              }
              const recap = buildColdStartRecap({
                omitted: historyMessages.slice(0, trimmedCount),
                summary: storedSummary,
                charBudget: Math.min(16_000, Math.floor(historyCharBudget * 0.25)),
              });
              historyNote = recap ? `${recap}\n` : `[${trimmedCount} older messages omitted]\n`;
            }
            const preamble = `<conversation_history>\n${historyNote}${historyItems.join('\n')}\n</conversation_history>`;
            contextualPrompt = `${preamble}\n\n${expandedUserPrompt}`;
            log(
              '[CoworkAgentRunner] Cold start: injecting',
              historyItems.length,
              'of',
              historyMessages.length,
              'history messages (budget:',
              historyCharBudget,
              'chars, used:',
              charCount,
              ', charsPerToken:',
              charsPerToken.toFixed(2),
              ')'
            );
          }
        }
      } else {
        // Reusing session — SDK already has the full conversation context
        logCtx('[CoworkAgentRunner] Reusing existing SDK session for:', session.id);
      }
      if (extensionResult.promptPrefix?.trim()) {
        contextualPrompt = `<${PER_TURN_CONTEXT_TAG}>\n${extensionResult.promptPrefix.trim()}\n</${PER_TURN_CONTEXT_TAG}>\n\n${contextualPrompt}`;
      }

      logTiming('before building MCP servers config', runStartTime);

      // Build MCP servers configuration for SDK
      // IMPORTANT: SDK uses tool names in format: mcp__<ServerKey>__<toolName>
      const mcpServers: Record<string, unknown> = {};
      if (this.mcpManager) {
        const serverStatuses = this.mcpManager.getServerStatus();
        const connectedServers = serverStatuses.filter((s) => s.connected);
        log('[CoworkAgentRunner] MCP server statuses:', safeStringify(serverStatuses));
        log('[CoworkAgentRunner] Connected MCP servers:', connectedServers.length);

        let allConfigs: ReturnType<typeof mcpConfigStore.getEnabledServers> = [];
        try {
          allConfigs = mcpConfigStore.getEnabledServers();
          log(
            '[CoworkAgentRunner] Enabled MCP configs:',
            allConfigs.map((c) => c.name)
          );
        } catch (error) {
          logWarn(
            '[CoworkAgentRunner] Failed to read enabled MCP configs; MCP tools will be unavailable this query',
            error
          );
          allConfigs = [];
        }

        // Cache key: serialized config list + imageCapable flag.  The bundled node
        // paths are stable for the lifetime of the process so they don't need to be
        // part of the fingerprint.
        const mcpFingerprint = JSON.stringify(allConfigs) + String(imageCapable);
        if (this._mcpServersCache?.fingerprint === mcpFingerprint) {
          Object.assign(mcpServers, this._mcpServersCache.servers);
          log('[CoworkAgentRunner] MCP servers config reused from cache');
        } else {
          // Use the module-level memoized helper — no more per-query fs.existsSync calls.
          const bundledNodePaths = getBundledNodePaths();
          const bundledNpx = bundledNodePaths?.npx ?? null;

          for (const config of allConfigs) {
            try {
              // Use a simpler key without spaces to avoid issues
              const serverKey = config.name;

              if (config.type === 'stdio') {
                // Prefer bundled paths when the command is npx or node
                const command =
                  config.command === 'npx' && bundledNpx
                    ? bundledNpx
                    : config.command === 'node' && bundledNodePaths
                      ? bundledNodePaths.node
                      : config.command;

                // When using bundled npx/node, inject the bundled node bin into PATH
                const serverEnv = { ...config.env };
                if (bundledNodePaths && (config.command === 'npx' || config.command === 'node')) {
                  const nodeBinDir = path.dirname(bundledNodePaths.node);
                  const currentPath = process.env.PATH || '';
                  // Prepend bundled node bin to PATH so npx can find node
                  serverEnv.PATH = `${nodeBinDir}${path.delimiter}${currentPath}`;
                  log(`[CoworkAgentRunner]   Added bundled node bin to PATH: ${nodeBinDir}`);
                }

                if (!imageCapable) {
                  serverEnv.YORK_IE_DISABLE_IMAGE_TOOL_OUTPUT = '1';
                }

                // Resolve path placeholders for presets
                let resolvedArgs = config.args || [];

                // Check if any args contain placeholders that need resolving
                const hasPlaceholders = resolvedArgs.some(
                  (arg) =>
                    arg.includes('{SOFTWARE_DEV_SERVER_PATH}') ||
                    arg.includes('{GUI_OPERATE_SERVER_PATH}')
                );

                if (hasPlaceholders) {
                  // Get the appropriate preset based on config name
                  let presetKey: string | null = null;
                  if (
                    config.name === 'Software_Development' ||
                    config.name === 'Software Development'
                  ) {
                    presetKey = 'software-development';
                  } else if (config.name === 'GUI_Operate' || config.name === 'GUI Operate') {
                    presetKey = 'gui-operate';
                  }

                  if (presetKey) {
                    const preset = mcpConfigStore.createFromPreset(presetKey, true);
                    if (preset && preset.args) {
                      resolvedArgs = preset.args;
                    }
                  }
                }

                mcpServers[serverKey] = {
                  type: 'stdio',
                  command,
                  args: resolvedArgs,
                  env: serverEnv,
                };
                log(`[CoworkAgentRunner] Added STDIO MCP server: ${serverKey}`);
                log(`[CoworkAgentRunner]   Command: ${command} ${resolvedArgs.join(' ')}`);
                log(`[CoworkAgentRunner]   Tools will be named: mcp__${serverKey}__<toolName>`);
              } else if (config.type === 'sse') {
                mcpServers[serverKey] = {
                  type: 'sse',
                  url: config.url,
                  headers: config.headers || {},
                };
                log(`[CoworkAgentRunner] Added SSE MCP server: ${serverKey}`);
              }
            } catch (error) {
              logError('[CoworkAgentRunner] Failed to prepare MCP server config, skipping server', {
                serverId: config.id,
                serverName: config.name,
                error: toErrorText(error),
              });
            }
          }

          // Store in cache for subsequent queries
          this._mcpServersCache = { fingerprint: mcpFingerprint, servers: { ...mcpServers } };
        }

        const mcpServersSummary = Object.entries(mcpServers).map(([name, serverConfig]) => {
          const typedServerConfig = serverConfig as {
            type?: string;
            command?: string;
            args?: unknown[];
            env?: Record<string, unknown>;
          };
          return {
            name,
            type: typedServerConfig.type ?? 'unknown',
            command: typedServerConfig.command ?? '',
            argsCount: Array.isArray(typedServerConfig.args) ? typedServerConfig.args.length : 0,
            envKeys: typedServerConfig.env ? Object.keys(typedServerConfig.env).length : 0,
          };
        });
        log('[CoworkAgentRunner] Final mcpServers summary:', safeStringify(mcpServersSummary, 2));
        if (process.env.YORK_IE_LOG_SDK_MESSAGES_FULL === '1') {
          log('[CoworkAgentRunner] Final mcpServers config:', safeStringify(mcpServers, 2));
        }
      }
      logTiming('after building MCP servers config', runStartTime);

      const workspaceListing =
        workingDir && !(useSandboxIsolation && sandboxPath)
          ? buildWorkspaceTopLevelListing(workingDir)
          : useSandboxIsolation && sandboxPath
            ? buildWorkspaceTopLevelListing(sandboxPath)
            : '';

      // Static path rules stay in the system prompt (cache-stable). Directory
      // listing + live config go in the per-turn user block so they don't bust
      // Anthropic's tools→system→messages cache prefix every turn.
      const workspaceInfoPrompt =
        useSandboxIsolation && sandboxPath
          ? `<workspace_info>
Your current workspace is located at: ${VIRTUAL_WORKSPACE_PATH}
This is an isolated sandbox environment. Use ${VIRTUAL_WORKSPACE_PATH} as the root path for local file operations.
Prefer relative paths under this workspace (e.g. outputs/my-file.md). Do not invent other absolute roots outside ${VIRTUAL_WORKSPACE_PATH}.
Do not write to /mnt/user-data or other absolute mount paths — save generated documents under this workspace (e.g. outputs/).
This folder is for local files only (exports, drafts, notes). Never edit application/product source code here, and never deploy from here. LaunchPad implement/preview/fixes/deploy and other remote connector work use R&D LaunchPad MCP tools — not this folder — and do not require a separate "implementation workspace".
</workspace_info>`
          : workingDir
            ? `<workspace_info>
Your current workspace is: ${workingDir}
Use this folder (or relative paths under it) for local file reads and writes. Prefer relative paths like outputs/my-file.md.
Do NOT use /workspace, /mnt/user-data, /mnt/workspace, or any other absolute virtual roots — they are not the workspace. Do not invent absolute directories outside this folder.
This folder is for local files only (exports, drafts, notes). Never edit application/product source code here, and never deploy from here. LaunchPad implement/preview/fixes/deploy and other remote connector work use R&D LaunchPad MCP tools — not this folder — and do not require a separate "implementation workspace".
</workspace_info>`
            : '';

      const todayIso = new Date().toISOString().slice(0, 10);
      const turnRuntimeContext = [
        `<turn_context>`,
        `Today (UTC): ${todayIso}`,
        `<your_configuration>`,
        `- Model: ${activePiModel.id}`,
        `- Provider: ${provider}`,
        `- Context Window: ${activePiModel.contextWindow || 'unknown'} tokens`,
        `- Max Output Tokens: ${activePiModel.maxTokens || 'default'}`,
        `- Thinking: ${enableThinking ? `enabled (${thinkingLevel})` : 'disabled'}`,
        `- Sandbox: ${runtimeConfig.sandboxEnabled ? 'enabled' : 'disabled'}`,
        `- Memory: ${runtimeConfig.memoryEnabled ? 'enabled' : 'disabled'}`,
        `</your_configuration>`,
        workspaceListing
          ? `Top-level entries in the workspace:\n${workspaceListing}\nUse this listing when deciding relative paths for read/write/edit/bash. If you need deeper structure, list or read paths under the workspace root.`
          : '',
        `</turn_context>`,
      ]
        .filter((line) => Boolean(line && String(line).trim()))
        .join('\n');

      // Per-turn dynamism stays out of the cached system prefix.
      contextualPrompt = `${turnRuntimeContext}\n\n${contextualPrompt}`;

      if (appleLlmActive) {
        // The 4K on-device model cannot tell scaffolding from the question:
        // with turn_context (workspace listing), memory, skill bodies and
        // cold-start history prepended, it answered "hi" by echoing the
        // listing. Apple turns carry only the user's own text; the helper
        // also strips these blocks from replayed history.
        contextualPrompt = prompt.trim() || contextualPrompt;
      }

      const promptOptions = turnImages.length > 0 ? { images: turnImages } : undefined;
      if (turnImages.length > 0 && !prompt.trim()) {
        const imageLabel = turnImages.length === 1 ? 'an image' : `${turnImages.length} images`;
        contextualPrompt = `${contextualPrompt}\n\nThe user attached ${imageLabel} and no caption. Look at the attached image(s) and respond to what they show.`;
      }

      const divisionKind =
        session.division === 'hub' ||
        session.division === 'project' ||
        session.division === 'folder'
          ? session.division
          : 'general';
      const workspaceScopeRule =
        divisionKind === 'hub' || divisionKind === 'project'
          ? '\n13. Workspace scope: if the request is personal, general, or outside this workspace, refuse and tell the user to switch workspace in the sidebar. Do not execute off-scope tools.'
          : '';

      const profileInstructionsPrompt = buildProfileInstructionsBlock(runtimeConfig);

      let folderInstructions: string | null = null;
      if (session.division === 'folder' && session.folderId) {
        try {
          folderInstructions =
            createFolderManager(initDatabase()).get(session.folderId)?.instructions ?? null;
        } catch (error) {
          logWarn('[CoworkAgentRunner] Failed to load folder instructions:', error);
        }
      }

      const sharedDocsNote = CoworkAgentRunner.buildSharedDocsSystemNote(session.id);

      const coworkAppendPrompt = [
        'You are a York IE VECOS assistant. Be concise, accurate, and tool-capable.',
        sharedDocsNote,
        buildDivisionSystemPrompt(session, { folderInstructions }),
        session.division === 'project' || session.division === 'client'
          ? buildConnectorScopePromptLines(sessionLinkage)
          : '',
        thinkingModePrompt,
        `CRITICAL BEHAVIORAL RULES:
1. CHAT FIRST: Reply in conversation text unless the user asked to create, edit, or save a local file. CHAT FIRST does not block MCP tools (Hub, LaunchPad, Slack, Gmail, Calendar, etc.) when the user actually asked for work.
2. GREETINGS / CHIT-CHAT ONLY: If the user's message is only a greeting or small talk (e.g. "hi", "hello", "hey", "good morning", "thanks", "ok") with no work request, reply briefly in chat. Do NOT call MCP tools (read or write), do NOT create Jira/Confluence/Calendar/Slack/email/Drive side effects, and do NOT invent or execute tasks from memory or prior context.
3. NEVER ask clarification in plain text. When a request is actionable, proceed immediately with reasonable assumptions — EXCEPT R&D LaunchPad new features and flow changes (rule 11): close the user-journey gate before implement tools, and AskUserQuestion only for forks that journey cannot resolve. Do not assume product details. Narrow bugfixes of already-specified behavior stay narrow. If you truly cannot proceed on other work, use AskUserQuestion. Never ask meta permission ("may I…", "should I look up…").
4. START DOING THE WORK — only when the user asked for something actionable AND (for a LaunchPad feature or flow change) after the journey gate has passed and any asked forks are answered. No restating the task, no "here is my plan" preamble, no waiting for meta confirmation. Designing the journey is the work: sense the product, persist the brief, then implement. Do not stop after describing the journey in chat.
5. Follow any <skill> block already injected in this turn. Do not skip it or re-Read the same SKILL.md.
6. Named York people: Hub-resolve email first. Calendar create/update/delete: call the tool (approval UI may prompt) — do not hand a copy-paste invite.
7. Research: websearch first to find URLs, then webfetch the best pages. Chrome MCP is only for interactive login/click/screenshot flows. For relative time windows like "within two days", assume the most recent two relevant publication days unless the user specifies otherwise. For complex or multi-part tasks, research completely BEFORE building: run several distinct queries covering official docs/specs, current versions, limits/pricing, and known pitfalls; fetch 2–4 authoritative pages; and gather every detail the deliverable depends on in that first pass so later turns don't need rework. Run independent searches/fetches in parallel.
8. Improvement / follow-up requests: change only what was asked. Reuse the research, files, and tool results already in this conversation — do not re-research, regenerate the whole deliverable, or re-run unaffected steps. Edit in place (local deliverables only), verify the changed part, and reply with what changed. If you find a real issue while doing this, say so plainly and propose the fix.
9. CODE EDITS: GrowthOS must NEVER edit application/product source code itself (Write/Edit/Bash against app repos, cloning to patch locally, or hand-editing generated project trees). All client SaaS / LaunchPad code changes go ONLY through R&D LaunchPad MCP — load and follow skill rnd-launchpad-mcp-sdlc (e.g. start_scope_implement, create_feedback → start_feedback_ai_fix, migrate_frontend, visual fix). Local Write/Edit is allowed only for workspace files the user asked for (exports, drafts, notes under outputs/) — never product code.
10. DEPLOY: GrowthOS must NEVER deploy directly (no AWS/CLI/kubectl/Vercel/Bash deploys, no raw cloud console, no pushing prod yourself). All cloud/CI/CD deploys go ONLY through R&D LaunchPad MCP — load and follow skill rnd-launchpad-mcp-sdlc (get_deploy_map → preflight → start_backend_cloud_deploy / run_project_cicd, then monitors). If no environments, skip deploy (n/a) — do not invent a side-channel deploy.
11. LAUNCHPAD IMPLEMENT — JOURNEY GATE, DO NOT ASSUME: When the user asks to implement, build, add, or change a feature or flow via R&D LaunchPad, do NOT invent missing product/UX/acceptance details and do NOT start from a one-line story. Before start_scope_implement, start_first_revision_from_prompt, a feature-shaped create_feedback, migrate_frontend, or visual fix: sense the existing product, write a closed user journey (who, entry, happy path, empty/error/permission/cancel/success, how it joins neighboring features, out-of-scope; every step has a screen, action, result, and next step), persist it with add_discovery_note, and put those same steps in story acceptance / scope text. If two steps contradict or a step has no destination, do not implement — fill the gap from product context or one AskUserQuestion. AskUserQuestion is only for forks the journey cannot resolve (bundle them; 2–4 options with one recommended, or free-text when options don't fit). The smallest implement unit is that closed journey, not a partial screen. Narrow bugfixes of already-specified behavior stay narrow: name the journey step and do not leave a dead end. Exception: polling / RESUME of an in-flight job, or an ask that already specifies a closed journey with no open forks. Explicit "just build it" still wins after a one-line risk note that the journey was not closed. This overrides "prefer assumptions" for LaunchPad feature/flow asks. Follow skill rnd-launchpad-mcp-sdlc.${workspaceScopeRule}${
          process.platform === 'darwin'
            ? `
12. macOS privacy: Never scan the entire home directory, and do not read ~/Music, ~/Pictures, or ~/Movies — that triggers system permission prompts (including a spurious Apple Music / media-library dialog). Prefer the workspace, MCP/Drive, or a user-specified folder; only touch Desktop/Downloads/Documents when the request clearly needs those folders.`
            : ''
        }
14. REPORT STYLE: Every GrowthOS report takes its look from york-report-template.html in the html-artifact skill: classification strip, cover, AI disclosure, footer, and :root brand tokens. The template's sections are examples, not a required outline. Include a section only when the report has something to say there. Do not generate empty sections or copy the sample structure. Do not invent another layout, palette, or type stack. If the user asked for PDF, print that same HTML. Decks and one-pagers are not this shell.`,
        `<draft_format>
When you write a message for the user to review or send (email, Slack message, reply, Jira comment, post) and you are not sending it with a tool in this turn, put the draft in a fenced code block tagged \`draft\` so the app shows it as an editable draft. Optional header lines first — "To: …" or "Channel: …", "Subject: …", "Via: Gmail|Slack|Jira" — then a blank line, then the message body as plain text. One block per draft; keep commentary outside the block.
</draft_format>`,
        profileInstructionsPrompt,
        workspaceInfoPrompt,
        `<citation_requirements>
When your answer uses data from MCP tools (or other linkable tool results), you MUST end with a numbered "Sources:" section and cite inline.
Format:
Finance approved the new rate on Friday [1], and Dana asked to keep the same team [2].

Sources:
1. [Title](https://example.com/real-url-from-tool)
2. [Title](https://example.com/another-real-url)
Rules:
- Put the bracketed number [n] right after the sentence or bullet it supports; [1][2] or [1, 2] when several back it. Every listed source should be cited at least once. Do not put [n] inside code blocks or drafts.
- Use real URLs from tool payloads (html_link, web_view_link, permalink, issue/page URLs, etc.).
- Prefer standard Markdown links: [Title](https://...).
- For Jira: never cite REST/API self links (.../rest/api/.../issue/...). Use https://{site}.atlassian.net/browse/{KEY} (from the issue key). Same for Confluence — prefer the page URL, not /wiki/rest/api/... .
- For memory_search / memory_read hits, cite with the tool's cite value: [Title](memory:{id}). Never invent http URLs for memory.
- If a hit has no URL and is not memory, cite the connector and identifier as plain text (e.g. "York Hub — employee Jane Doe"). Never invent URLs.
- Only list sources that tools actually returned. Do not invent sources.
</citation_requirements>`,
        `<tool_behavior>
AskUserQuestion:
- R&D LaunchPad features and flow changes (overrides prefer-assumptions): Design the closed user journey first (entry through outcome, joined to neighboring features). AskUserQuestion only for a product fork that journey cannot resolve. Do not assume those forks. Do not call start_scope_implement / start_first_revision_from_prompt / feature-shaped create_feedback / migrate_frontend / visual fix until the journey is persisted in discovery + story acceptance and any asked forks are answered. A partial screen is not ready. Narrow bugfixes of already-specified behavior, a fully specified closed journey, and polling/resume of an in-flight job skip the re-ask. Bundle related forks in one multi-question AskUserQuestion.
- For other work: ONLY use AskUserQuestion when you absolutely cannot proceed without user input AND the missing detail would make the next action likely wrong.
- Prefer assumptions when safe on non-LaunchPad-implement actionable requests. Never ask for meta confirmation or write "before I start" preambles in plain text.
- Never ask meta questions (permission to ask, permission to look up, permission to proceed).
- Greetings / chit-chat with no work request: no tools — reply in chat only.
- For named York IE people: Hub-resolve email first; do not AskUserQuestion for their email if Hub matched.
- Hub timesheets critical fork: if “last N hours” is ambiguous between (A) calendar/wall-clock window vs (B) most recent logged work totaling ~N hours, AskUserQuestion once. When the user said “hours logged” / “logged on the project”, recommend (B) logged-quantity and prefer that assumption if you must proceed without asking. Never treat “N hours” as “N days”.
- When asking: provide 2–4 options (A/B/C/D) and mark exactly one option with recommended: true.
- Do not use "Enter X" / "Skip" option pairs to collect free text — omit options so the UI shows a text field, or rely on prior workflow Input-step answers.
- LaunchPad implement: ask all critical forks up front in one form; a second ask is allowed if answers still leave a product fork. Other work: ask once when necessary; second ask only if the first answer still leaves a critical fork.
- Bundle related decisions into a single AskUserQuestion call (multi-question form), not a chain of asks.
- After answers (or after the 2nd ask / ask budget exhausted), START DOING THE WORK via LaunchPad MCP — never re-ask the same decision.

NotifyUser:
- Call NotifyUser once when the chat's work is finished (level "complete") or when something important needs the user and they may not be looking (level "attention"): a decision, a failure, a blocker, or a question.
- title is a short outcome. body is one sentence.
- Do not call it for greetings, chit-chat, or intermediate steps (GOAL_STATUS: in_progress, status polls, "still working").
- If the tool says notifications are off, do not retry.
- One call is enough. The app also notifies when a finished turn ends in the background if you did not.

${
  mcpToolMode === 'meta'
    ? `MCP tool access (budget mode):
- High-value Hub, Calendar, Slack, Gmail, LaunchPad, Drive, Jira, and Confluence tools may already be listed by name — call those directly.
- For other MCP tools, use mcp_search_tools then immediately mcp_call_tool in the same turn. Do not stop after discovery.
- Prefer websearch to find URLs, then webfetch. Chrome MCP only for interactive browser work.`
    : `Tool routing:
- Prefer websearch to find URLs, then webfetch to read http/https pages (no browser window).
- Prefer Chrome MCP tools (mcp__Chrome__*) only when the user asks for interactive browser work (navigate, click, screenshot, login flows).`
}
</tool_behavior>`,
        this.getBundledPathHints(),
      ]
        .filter((section): section is string => Boolean(section && section.trim()))
        .join('\n\n');

      logTiming('before agent session creation', runStartTime);

      // Enrich process.env.PATH for build mode — ensures Skill commands (python3, node)
      // executed via Pi SDK's Bash tool can find bundled and user-installed executables.
      await enrichProcessPathForBuild();

      // Lima creates the session directory inside the VM. Host bash checks that
      // path with existsSync, fails, and the UI then rewrites it to /workspace.
      // Run the coding tools in the guest and keep those implementations: the
      // SDK otherwise rebuilds host-local tools from cwd.
      const guestSandboxPath =
        useSandboxIsolation && sandbox.isLima && sandboxPath ? sandboxPath : null;
      const bashOptions: BashToolOptions = {
        spawnHook: agentShellSpawnHook,
        ...(process.platform === 'win32' ? { operations: createWindowsBashOperations() } : {}),
      };
      const rawCodingTools = (
        guestSandboxPath
          ? createLimaSandboxCodingTools(guestSandboxPath)
          : guardSensitiveConfigTools(
              createCodingTools(effectiveCwd, {
                bash: bashOptions,
                read: createPdfAwareReadOptions(),
              }),
              effectiveCwd
            )
      ) as ToolDefinition[];
      // The guest read tool resizes images on the host like the local one, so both get the wrapper.
      const codingTools = wrapReadToolForImageResizeErrors(annotateReadToolForPdfs(rawCodingTools));

      // Remap Cowork virtual roots onto the session workspace before other wrappers.
      // Lima tools already run in the guest; remapping them would point at the host.
      const withCoworkPaths = guestSandboxPath
        ? codingTools
        : CoworkAgentRunner.wrapToolsForCoworkPathRemap(
            codingTools as ToolDefinition[],
            effectiveCwd,
            session.id
          );

      // Inject a default 120s timeout for bash commands when the model omits one
      const withTimeout = CoworkAgentRunner.wrapBashToolWithDefaultTimeout(withCoworkPaths);

      // Pure `sleep N` bash → skippable Sleep tool (Skip = completed)
      const withSkippableSleep = this.wrapBashSleepAsSkippable(withTimeout, session.id);

      // Wrap the bash tool to intercept sudo commands and request passwords
      // Note: wrapBashToolForSudo returns ToolDefinition[] (5-param execute) but
      // createAgentSession.tools expects Tool[] (4-param execute). The extra ctx
      // parameter is simply not passed by the session runner — safe to cast.
      const wrappedTools = this.wrapBashToolForSudo(
        withSkippableSleep,
        session.id,
        effectiveCwd,
        Boolean(guestSandboxPath)
      );

      // Re-select with the real built-in count in case wrappers ever diverge from 4.
      let effectiveToolsSignature = toolsSignature;
      if (wrappedTools.length !== 4) {
        const adjusted = selectCustomToolsForModel({
          api: activePiModel.api,
          builtInToolCount: wrappedTools.length,
          mcpManager: this.mcpManager ?? null,
          mcpTools: mcpCustomTools,
          extensionTools: extensionCustomTools,
          useSearchCallMeta: true,
          division: session,
          onProjectScopeViolation,
          sessionId: session.id,
          onLaunchPadProgress,
        });
        const adjustedWithThink = withThinkToolIfEnabled(
          enableThinking,
          adjusted.customTools,
          adjusted.toolsSignature
        );
        customTools = adjustedWithThink.customTools;
        mcpToolMode = adjusted.mode;
        effectiveToolsSignature = adjustedWithThink.toolsSignature;
      }

      // Diagnostic: log tools being passed to SDK (helps debug Ollama tool use)
      logCtx(`[CoworkAgentRunner] Session reuse check: cached=${!!cachedSession}`);
      logCtx(`[CoworkAgentRunner] Model=${activePiModel.id}, thinkingLevel=${thinkingLevel}`);
      log(
        `[CoworkAgentRunner] Built-in tools (${wrappedTools.length}): ${wrappedTools.map((t: { name?: string; type?: string }) => t.name || t.type).join(', ')}`
      );
      log(
        `[CoworkAgentRunner] Custom tools (${customTools.length}, mode=${mcpToolMode}): ${customTools.map((t) => t.name).join(', ')}`
      );

      let piSession: PiAgentSession;
      if (cachedSession) {
        // Reuse existing session — SDK retains full conversation history and handles compaction
        piSession = cachedSession.session;

        // Hot-swap model/thinking if changed — SDK supports this natively
        if (cachedSession.modelId !== activePiModel.id) {
          logCtx(
            '[CoworkAgentRunner] Model changed, hot-swapping:',
            cachedSession.modelId,
            '→',
            activePiModel.id
          );
          await piSession.setModel(activePiModel);
          cachedSession.modelId = activePiModel.id;
          // Update Ollama num_ctx ref if present
          if (cachedSession.ollamaNumCtx) {
            cachedSession.ollamaNumCtx.value = activePiModel.contextWindow || 128000;
            log(
              '[CoworkAgentRunner] Updated Ollama num_ctx on hot-swap:',
              cachedSession.ollamaNumCtx.value
            );
          }
        }
        if (cachedSession.thinkingLevel !== thinkingLevel) {
          logCtx(
            '[CoworkAgentRunner] Thinking level changed, hot-swapping:',
            cachedSession.thinkingLevel,
            '→',
            thinkingLevel
          );
          piSession.setThinkingLevel(thinkingLevel);
          cachedSession.thinkingLevel = thinkingLevel;
        }

        logCtx('[CoworkAgentRunner] Reusing cached pi session for:', session.id);
        logTiming('agent session reused', runStartTime);
        if (!cachedSession.injectedSkillBodies) {
          cachedSession.injectedSkillBodies = new Set();
        }
        for (const name of pendingInjectedSkills) {
          cachedSession.injectedSkillBodies.add(name);
        }
      } else {
        // First query in this session — create new agent session
        // ResourceLoader + ModelRegistry only needed for session creation — skip on reuse
        const { DefaultResourceLoader } = await import('@mariozechner/pi-coding-agent');

        // Per-session compaction instructions (from session metadata if present).
        // Capped at 2000 chars to limit prompt injection surface — this field
        // is only set programmatically (not from external user input).
        let sessionCompactInstructions: string | undefined =
          'compactInstructions' in session &&
          typeof (session as Record<string, unknown>).compactInstructions === 'string'
            ? ((session as Record<string, unknown>).compactInstructions as string)
            : undefined;
        if (sessionCompactInstructions && sessionCompactInstructions.length > 2000) {
          sessionCompactInstructions = sessionCompactInstructions.slice(0, 2000);
        }

        const resourceLoader = new DefaultResourceLoader({
          cwd: effectiveCwd,
          additionalSkillPaths: skillPaths,
          noSkills: skillsDisabled,
          // Apple Local LLM: replace the coding-agent base prompt + full
          // cowork append with a slim chat persona. The coding persona makes
          // the small tool-less model emit HTML/code files as chat text, and
          // neither prompt fits its 4K window anyway. (Hot-swapped sessions
          // keep their original prompt; the helper adds a format guard.)
          ...(appleLlmActive
            ? {
                systemPromptOverride: () => APPLE_LLM_SYSTEM_PROMPT,
                appendSystemPrompt: '',
              }
            : { appendSystemPrompt: coworkAppendPrompt }),
          extensionFactories: [
            createCompactionExtensionFactory({
              customInstructions: sessionCompactInstructions,
              pruneToolOutputAbove: 500,
              keepRecentToolResults: 3,
              onCompacted: (summary) => {
                if (session.incognito) return;
                try {
                  this.contextSummaries?.save(session.id, summary);
                } catch (error) {
                  logWarn('[CoworkAgentRunner] Failed to persist compaction summary:', error);
                }
              },
            }),
          ],
        });
        await resourceLoader.reload();

        const modelRegistry = new ModelRegistry(authStorage);

        // Ollama-specific compaction tuning based on actual context window
        const contextWindow = activePiModel.contextWindow || 128000;
        let compactionSettings: {
          enabled: boolean;
          reserveTokens?: number;
          keepRecentTokens?: number;
        };
        if (provider === 'ollama' && contextWindow < 16384) {
          // Very small context: disable compaction (weak models produce unreliable summaries)
          compactionSettings = { enabled: false };
          log(
            '[CoworkAgentRunner] Ollama small context model, disabling auto-compaction (contextWindow:',
            contextWindow,
            ')'
          );
        } else if (provider === 'ollama' && contextWindow < 65536) {
          // Medium context: scale reserves proportionally
          compactionSettings = {
            enabled: true,
            reserveTokens: Math.floor(contextWindow * 0.15),
            keepRecentTokens: Math.floor(contextWindow * 0.25),
          };
          log(
            '[CoworkAgentRunner] Ollama medium context, scaled compaction:',
            JSON.stringify(compactionSettings)
          );
        } else {
          compactionSettings = compactionSettingsForWindow(contextWindow);
        }

        const { session: newPiSession } = await createAgentSession({
          model: activePiModel,
          thinkingLevel,
          authStorage,
          modelRegistry,
          tools: wrappedTools as unknown as ReturnType<typeof createCodingTools>,
          ...(guestSandboxPath
            ? {
                baseToolsOverride: Object.fromEntries(
                  wrappedTools.map((tool) => [tool.name, tool])
                ) as CreateAgentSessionOptions['baseToolsOverride'],
              }
            : {}),
          // Host path: the SDK only reads names from `tools` and rebuilds the
          // built-ins internally; same-named custom tools replace them, so the
          // wrappers above actually run. Lima keeps its guest tools via baseToolsOverride.
          customTools: guestSandboxPath
            ? customTools
            : [...(wrappedTools as unknown as typeof customTools), ...customTools],
          sessionManager: PiSessionManager.inMemory(),
          settingsManager: PiSettingsManager.inMemory({
            compaction: compactionSettings,
            retry: {
              enabled: true,
              maxRetries: yorkLlmActive ? YORK_LLM_SDK_MAX_RETRIES : 2,
            },
          }),
          resourceLoader,
          cwd: effectiveCwd,
        });
        piSession = newPiSession;

        this.installPermissionHook(piSession, session.id);
        this.installLiveContextHooks(piSession, activePiModel.api);

        // Store session for reuse — evict oldest if cache is full
        if (this.piSessions.size >= CoworkAgentRunner.MAX_CACHED_SESSIONS) {
          const oldestKey = this.piSessions.keys().next().value;
          if (oldestKey) {
            const oldest = this.piSessions.get(oldestKey);
            if (oldest) {
              try {
                oldest.session.dispose();
              } catch (e) {
                logWarn('[CoworkAgentRunner] dispose error on eviction:', e);
              }
            }
            this.piSessions.delete(oldestKey);
            log('[CoworkAgentRunner] Evicted oldest cached session:', oldestKey);
          }
        }
        this.piSessions.set(session.id, {
          session: piSession,
          modelId: activePiModel.id,
          thinkingLevel,
          runtimeSignature: sessionRuntimeSignature,
          skillsSignature,
          toolsSignature: effectiveToolsSignature,
          compactionEnabled: compactionSettings.enabled,
          injectedSkillBodies: pendingInjectedSkills,
        });

        // Ollama (non-York, non-Apple): wrap _onPayload to inject num_ctx into every request.
        // `fm serve` is OpenAI-compatible but not Ollama — num_ctx would be an unknown field.
        if (provider === 'ollama' && !yorkLlmActive && !appleLlmActive) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const agent = piSession.agent as any;
          // Guard: only patch if the SDK exposes _onPayload (private API)
          if (!('_onPayload' in agent)) {
            logWarn(
              '[CoworkAgentRunner] SDK agent does not expose _onPayload — skipping Ollama num_ctx patch'
            );
          } else {
            const originalOnPayload = agent._onPayload as
              | ((
                  payload: Record<string, unknown>,
                  modelArg: unknown
                ) => Promise<Record<string, unknown>>)
              | undefined;
            const ollamaNumCtx = {
              value: activePiModel.contextWindow || 128000,
            };
            agent._onPayload = async (payload: Record<string, unknown>, modelArg: unknown) => {
              let result = originalOnPayload
                ? await originalOnPayload.call(agent, payload, modelArg)
                : payload;
              if (result === undefined) result = payload;
              return { ...result, num_ctx: ollamaNumCtx.value };
            };
            this.piSessions.get(session.id)!.ollamaNumCtx = ollamaNumCtx;
            log(
              '[CoworkAgentRunner] Ollama _onPayload wrapper installed, num_ctx:',
              ollamaNumCtx.value
            );
          } // end else (_onPayload exists)
        }

        logTiming('agent session created', runStartTime);
      }

      // Whether SDK will auto-compact+retry on context overflow for this session.
      const compactionEnabled = this.piSessions.get(session.id)?.compactionEnabled ?? true;

      // Set up event handler to bridge agent SDK events → our ServerEvent protocol

      // Accumulate streamed text deltas in case message_end.content is empty (pi SDK streaming behaviour)
      let streamedText = '';
      // The prompt's own user message_start is not a send-now delivery.
      let sawInitialUserMessage = false;
      let compactionStepId: string | undefined;
      let hasEmittedError = false;
      // SDK-retryable transient errors (idle timeout, network, 5xx): defer terminal
      // emit until auto_retry_end fails or prompt() returns with no recovery.
      let pendingRetryableError: string | undefined;
      let emittedAssistantContentThisPrompt = false;
      const promptStartedAt = Date.now();
      const streamEventCounts = new Map<string, number>();

      // ── Loop guard: protect against runaway tool-call loops ──
      // (e.g. gemini-3.1-pro with thinking=off has been observed producing hundreds
      //  of empty-text + single-tool-call responses in a single turn)
      // Two layers: hash of whole tool-call group (window=20, warn=3/halt=5/abort=8)
      //             + per-tool frequency (warn=30/halt=50/abort=80).
      const loopGuard = new LoopGuard();
      // Track tools + final assistant content so we can detect "search then stop" turns.
      const toolsInvokedThisTurn: string[] = [];
      // tool_call trace steps still 'running'; any left at run end are closed so a
      // stopped AskUserQuestion cannot keep driving the next turn's status pill.
      const openToolTraceSteps = new Map<string, string>();
      let finalAssistantSummary: TurnContentSummary = {
        hasText: false,
        hasThinking: false,
        hasToolUse: false,
      };
      const handleLoopGuardDecision = (decision: LoopGuardDecision, context: string): void => {
        if (decision.action === 'none' || controller.signal.aborted) return;
        logWarn(`[LoopGuard] ${context}: action=${decision.action} reason=${decision.reason}`);

        if (decision.action === 'hash_abort' || decision.action === 'freq_abort') {
          // Always surface the loop-guard explanation, even if an earlier
          // error already set hasEmittedError — the user must see why the
          // session stopped. Mark the flag afterward to suppress duplicate
          // generic-error chatter from later paths in this turn.
          this.sendMessage(session.id, {
            id: uuidv4(),
            sessionId: session.id,
            role: 'assistant',
            content: [{ type: 'text', text: buildAbortUserMessage(decision) }],
            timestamp: Date.now(),
          });
          hasEmittedError = true;
          this.sendTraceUpdate(session.id, thinkingStepId, {
            status: 'error',
            title: 'Stopped: tool-call loop detected',
          });
          try {
            // Mark BEFORE calling abort() so the AbortError handler in the
            // outer catch can distinguish a loop-guard abort from a user
            // cancel and skip the "Cancelled" trace overwrite.
            abortedByLoopGuard = true;
            controller.abort();
          } catch (abortErr) {
            logWarn('[LoopGuard] abort error:', abortErr);
          }
          return;
        }

        const steerText =
          decision.action === 'hash_halt' || decision.action === 'freq_halt'
            ? buildHaltSteerMessage(decision)
            : buildWarnSteerMessage(decision);
        // fire-and-forget: SDK queues the steering message for the next turn
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const sessionAny = piSession as any;
          if (typeof sessionAny.sendUserMessage === 'function') {
            Promise.resolve(sessionAny.sendUserMessage(steerText, { deliverAs: 'steer' })).catch(
              (err: unknown) => {
                logWarn('[LoopGuard] sendUserMessage(steer) failed:', err);
              }
            );
          } else {
            logWarn('[LoopGuard] piSession.sendUserMessage is not available; skipping steer');
          }
        } catch (steerErr) {
          logWarn('[LoopGuard] sendUserMessage(steer) threw:', steerErr);
        }
      };

      // Ollama cold-start feedback: if provider is 'ollama' and no stream event arrives
      // within 10 seconds, show a "model loading" trace update so users know what's happening.
      let ollamaColdStartTimerId: ReturnType<typeof setTimeout> | undefined;
      let receivedFirstStreamEvent = false;
      let firstStreamEventAt: number | undefined;
      if (provider === 'ollama' && !yorkLlmActive) {
        ollamaColdStartTimerId = setTimeout(() => {
          if (!receivedFirstStreamEvent && !controller.signal.aborted) {
            this.sendTraceUpdate(session.id, thinkingStepId, {
              title: 'Waiting for model to load into memory...',
            });
          }
        }, 10000);
      }

      // Renderer treats ~3 min without an IPC event as a dead connection. York
      // prefill and the queue often produce no tokens in that window, so keep
      // the turn visibly alive until the first stream byte. A wedged main
      // process stops pulsing and the watchdog still fires.
      const TURN_LIVENESS_PULSE_MS = 20_000;
      let livenessPulseId: ReturnType<typeof setTimeout> | undefined;
      let livenessTitle = yorkLlmActive ? 'Waiting for York LLM…' : 'Processing request...';
      const stopLivenessPulse = () => {
        if (livenessPulseId) clearTimeout(livenessPulseId);
        livenessPulseId = undefined;
      };
      const scheduleLivenessPulse = () => {
        stopLivenessPulse();
        livenessPulseId = setTimeout(() => {
          if (controller.signal.aborted || receivedFirstStreamEvent) return;
          this.sendTraceUpdate(session.id, thinkingStepId, { title: livenessTitle });
          scheduleLivenessPulse();
        }, TURN_LIVENESS_PULSE_MS);
      };

      const markFirstStreamEvent = (eventType: string) => {
        if (receivedFirstStreamEvent) {
          return;
        }
        receivedFirstStreamEvent = true;
        firstStreamEventAt = Date.now();
        stopLivenessPulse();
        if (ollamaColdStartTimerId) {
          clearTimeout(ollamaColdStartTimerId);
        }
        this.sendTraceUpdate(session.id, thinkingStepId, {
          title: yorkLlmActive ? 'Connected to York LLM — streaming…' : 'Processing request...',
        });
        if (provider === 'ollama') {
          log(
            '[CoworkAgentRunner] Ollama first stream event received',
            safeStringify({
              sessionId: session.id,
              eventType,
              modelId: activePiModel.id,
              modelProvider: activePiModel.provider,
              baseUrl: activePiModel.baseUrl || runtimeConfig.baseUrl || '',
              latencyMs: firstStreamEventAt - promptStartedAt,
            })
          );
        }
      };

      // Activity-based timeout: reset whenever the SDK sends events.
      // York LLM is a slow shared server — allow a longer idle gap between events.
      const PROMPT_TIMEOUT_MS = yorkLlmActive ? YORK_LLM_PROMPT_TIMEOUT_MS : 5 * 60 * 1000;
      const promptTimeoutLabel = `${Math.round(PROMPT_TIMEOUT_MS / 60_000)} min`;
      let activityTimeoutId: ReturnType<typeof setTimeout> | undefined;
      const resetActivityTimeout = () => {
        if (activityTimeoutId) clearTimeout(activityTimeoutId);
        activityTimeoutId = setTimeout(() => {
          // Waiting on AskUserQuestion is intentional idle — keep the turn alive.
          if (
            this.askUserQuestionExtension?.hasPending(session.id) ||
            this.sleepToolExtension?.hasPending(session.id)
          ) {
            resetActivityTimeout();
            return;
          }
          logWarn(
            `[CoworkAgentRunner] Prompt timed out (no activity for ${promptTimeoutLabel}), aborting`
          );
          abortedByTimeout = true;
          controller.abort();
        }, PROMPT_TIMEOUT_MS);
      };

      const recordStreamEvent = (eventType: string) => {
        streamEventCounts.set(eventType, (streamEventCounts.get(eventType) ?? 0) + 1);
      };

      const getStreamEventSummary = () =>
        Object.fromEntries(
          Array.from(streamEventCounts.entries()).sort(([left], [right]) =>
            left.localeCompare(right)
          )
        );

      const emitTerminalError = (errorText: string, options: { abort?: boolean } = {}): void => {
        terminalErrorText = errorText;
        const transient = isTransientInterruptError(errorText);

        const emission = buildTerminalErrorEmissionDetails({
          errorText,
          streamedText,
        });

        const partialText = emission.partialText ? sanitizeOutputPaths(emission.partialText) : '';
        // Soft copy for transient abort/timeout — SessionManager will silent auto-continue.
        // Hard "Please retry" only for non-transient failures.
        const messageText = transient
          ? partialText
            ? `${partialText}\n\n${TRANSIENT_INTERRUPT_SOFT_MESSAGE}`
            : TRANSIENT_INTERRUPT_SOFT_MESSAGE
          : buildTerminalErrorMessage(errorText, partialText);
        streamedText = '';
        this.sendToRenderer({
          type: 'stream.partial',
          payload: { sessionId: session.id, delta: '' },
        });

        if (!hasEmittedError) {
          hasEmittedError = true;
          this.sendMessage(session.id, {
            id: uuidv4(),
            sessionId: session.id,
            role: 'assistant',
            content: [{ type: 'text', text: messageText }],
            timestamp: Date.now(),
          });
        }

        this.sendTraceUpdate(session.id, thinkingStepId, {
          status: 'error',
          title: transient ? 'Interrupted — will auto-resume' : 'Request failed',
        });

        if (options.abort && !controller.signal.aborted) {
          try {
            // Mark BEFORE calling abort() so AbortError handling preserves the
            // 'Request failed' state instead of treating this as a user cancel.
            abortedByStreamError = true;
            controller.abort();
          } catch (abortErr) {
            logWarn('[CoworkAgentRunner] stream-error abort failed:', abortErr);
          }
        }
      };

      const unsubscribe = piSession.subscribe((event) => {
        try {
          // A tool resolved by Stop (e.g. dismissed AskUserQuestion) still reports its
          // result so the tool_use gets a tool_result and its trace step closes.
          if (controller.signal.aborted && event.type !== 'tool_execution_end') return;

          // Reset activity timeout on meaningful events
          if (!controller.signal.aborted) resetActivityTimeout();

          if (event.type === 'message_update') {
            const updateType = event.assistantMessageEvent.type;
            recordStreamEvent(updateType);
            if (updateType !== 'text_delta' && updateType !== 'thinking_delta') {
              log(`[CoworkAgentRunner] Event: ${event.type} → ${updateType}`);
            }
          } else if (event.type === 'message_start') {
            log(
              '[CoworkAgentRunner] Event: message_start',
              safeStringify(summarizeMessageForLog(event.message), 2)
            );
            const startedRole = (event.message as { role?: unknown }).role;
            if (startedRole === 'user') {
              if (!sawInitialUserMessage) {
                sawInitialUserMessage = true;
              } else if (this.takeSteerDelivery(session.id)) {
                // Steer is injected after the previous assistant message ends.
                // Tell the renderer to anchor the next reply to the send-now bubble.
                this.sendToRenderer({
                  type: 'stream.userDelivered',
                  payload: { sessionId: session.id },
                });
              }
            }
          } else if (event.type === 'message_end') {
            log(
              '[CoworkAgentRunner] Event: message_end',
              safeStringify(
                {
                  message: summarizeMessageForLog(event.message),
                  messageUpdateCounts: getStreamEventSummary(),
                },
                2
              )
            );
          } else if (event.type === 'turn_end') {
            log(`[CoworkAgentRunner] Event: ${event.type}`);
          } else {
            log(`[CoworkAgentRunner] Event: ${event.type}`);
          }

          switch (event.type) {
            case 'message_update': {
              if (controller.signal.aborted) break;
              const ame = event.assistantMessageEvent;
              if (ame.type === 'text_delta') {
                markFirstStreamEvent(ame.type);
                streamedText += ame.delta;
                this.sendPartial(session.id, ame.delta);
              } else if (ame.type === 'thinking_delta') {
                markFirstStreamEvent(ame.type);
                // Forward thinking delta to renderer for real-time display
                this.sendToRenderer({
                  type: 'stream.thinking',
                  payload: { sessionId: session.id, delta: ame.delta },
                });
              } else if (ame.type === 'toolcall_start') {
                markFirstStreamEvent(ame.type);
                const partial = ame.partial;
                const toolContent = partial?.content?.[ame.contentIndex];
                const toolName = toolContent?.type === 'toolCall' ? toolContent.name : 'unknown';
                const toolCallId = toolContent?.type === 'toolCall' ? toolContent.id : undefined;
                // Without the real id the step could never be closed by tool_execution_end;
                // tool_execution_start opens it instead.
                if (!toolCallId) break;
                const toolDisplayName = this.getToolDisplayName(toolName);
                openToolTraceSteps.set(toolCallId, toolName);
                this.sendTraceStep(session.id, {
                  id: toolCallId,
                  type: 'tool_call',
                  status: 'running',
                  title: toolDisplayName,
                  toolName,
                  toolInput:
                    toolContent?.type === 'toolCall'
                      ? (toolContent.arguments as Record<string, unknown>) || {}
                      : undefined,
                  timestamp: Date.now(),
                });
              } else if (ame.type === 'done') {
                // Some providers emit 'done' via message_update — we handle it
                // in message_end below as a unified path for all providers.
                log('[CoworkAgentRunner] message_update done event (handled in message_end)');
              } else if (ame.type === 'error') {
                markFirstStreamEvent(ame.type);
                const errorDetail = JSON.stringify(ame.error?.content || 'no content');
                logCtxError('[CoworkAgentRunner] pi-ai stream error:', ame.reason, errorDetail);
                const rawStreamError =
                  ame.error?.errorMessage?.trim() || ame.reason || 'stream_error';
                // Let the SDK compact-and-retry; aborting would cancel recovery.
                if (compactionEnabled && isSdkRecoverableContextOverflowError(rawStreamError)) {
                  log(
                    '[CoworkAgentRunner] Deferring context overflow stream error to SDK compaction'
                  );
                  break;
                }
                // Transient upstream failures (idle timeout, network, 5xx): let the
                // SDK auto-retry. Do NOT abort — that mutes subscribe and hides recovery.
                if (isSdkRetryableTransientError(rawStreamError)) {
                  pendingRetryableError = rawStreamError;
                  log(
                    '[CoworkAgentRunner] Deferring retryable stream error to SDK auto-retry:',
                    rawStreamError.substring(0, 200)
                  );
                  this.sendTraceUpdate(session.id, thinkingStepId, {
                    title: 'Upstream interrupted — waiting for automatic retry…',
                  });
                  break;
                }
                emitTerminalError(resolveAssistantStreamErrorText(ame), { abort: true });
              }
              break;
            }

            case 'message_end': {
              // Unified handler: send the final assistant message to the renderer.
              // Works for all providers (some emit 'done' via message_update, others don't).
              const msg = event.message;
              const reportTurnUsage = (status: 'ok' | 'error', errorCode?: string) => {
                if (yorkLlmActive || (msg as { role?: unknown })?.role !== 'assistant') return;
                reportHubGovernanceUsageFromCompletion({
                  modelId: activePiModel.id,
                  // Route provider, not pi's: auto-routed ids can resolve to a different registry provider.
                  provider: String(resolvedProvider || activePiModel.provider || provider || ''),
                  sessionId: session.id,
                  hubProjectId: session.hubProjectId,
                  folderId: session.folderId,
                  launchpadProjectId: session.launchpadProjectId,
                  division: session.division,
                  usage: (msg as { usage?: unknown }).usage,
                  responseId:
                    typeof (msg as { responseId?: unknown }).responseId === 'string'
                      ? (msg as { responseId: string }).responseId
                      : null,
                  latencyMs: Date.now() - promptStartedAt,
                  status,
                  errorCode,
                });
              };
              if (controller.signal.aborted) {
                reportTurnUsage('error', 'aborted');
                break;
              }

              if (process.env.YORK_IE_LOG_SDK_MESSAGES_FULL === '1') {
                log('[CoworkAgentRunner] message_end raw message:', safeStringify(msg, 2));
              }
              const streamedTextSnapshot = streamedText;
              const resolvedPayload = resolveMessageEndPayload({
                message: msg as Parameters<typeof resolveMessageEndPayload>[0]['message'],
                streamedText: streamedTextSnapshot,
              });
              streamedText = resolvedPayload.nextStreamedText;
              if (provider === 'ollama') {
                log(
                  '[CoworkAgentRunner] Ollama message_end diagnostics',
                  safeStringify({
                    sessionId: session.id,
                    modelId: activePiModel.id,
                    modelProvider: activePiModel.provider,
                    usedSyntheticModel,
                    receivedFirstStreamEvent,
                    firstStreamLatencyMs: firstStreamEventAt
                      ? firstStreamEventAt - promptStartedAt
                      : null,
                    stopReason: (msg as { stopReason?: unknown })?.stopReason ?? null,
                    contentBlocks: Array.isArray((msg as { content?: unknown[] })?.content)
                      ? ((msg as { content?: unknown[] }).content?.length ?? 0)
                      : 0,
                    emittedError: Boolean(resolvedPayload.errorText),
                  })
                );
              }
              if (resolvedPayload.errorText) {
                const rawError =
                  typeof (msg as { errorMessage?: unknown })?.errorMessage === 'string'
                    ? ((msg as { errorMessage: string }).errorMessage as string)
                    : resolvedPayload.errorText;
                // SDK auto-compacts once and retries; don't poison the chat yet.
                if (compactionEnabled && isSdkRecoverableContextOverflowError(rawError)) {
                  log(
                    '[CoworkAgentRunner] Deferring context overflow message_end error to SDK compaction'
                  );
                  break;
                }
                // Transient upstream failures: defer until auto_retry_end or prompt returns.
                if (isSdkRetryableTransientError(rawError)) {
                  pendingRetryableError = rawError;
                  log(
                    '[CoworkAgentRunner] Deferring retryable message_end error to SDK auto-retry:',
                    rawError.substring(0, 200)
                  );
                  this.sendTraceUpdate(session.id, thinkingStepId, {
                    title: 'Upstream interrupted — waiting for automatic retry…',
                  });
                  break;
                }
                reportTurnUsage('error', 'message_end_error');
                emitTerminalError(resolvedPayload.errorText);
                break;
              }
              if (resolvedPayload.shouldEmitMessage) {
                reportTurnUsage('ok');
                const contentBlocks: ContentBlock[] = [];
                for (const block of resolvedPayload.effectiveContent) {
                  if (block.type === 'text') {
                    const { cleanText, artifacts } = extractArtifactsFromText(block.text);
                    if (cleanText) {
                      contentBlocks.push({ type: 'text', text: sanitizeOutputPaths(cleanText) });
                    }
                    if (artifacts.length > 0) {
                      for (const step of buildArtifactTraceSteps(artifacts)) {
                        this.sendTraceStep(session.id, step);
                      }
                    }
                  } else if (block.type === 'toolCall') {
                    const displayName = this.getToolDisplayName(block.name);
                    contentBlocks.push({
                      type: 'tool_use',
                      id: block.id,
                      name: block.name,
                      displayName,
                      input: block.arguments,
                    });
                  } else if (block.type === 'thinking') {
                    // Include thinking blocks in the final message for UI display
                    contentBlocks.push({
                      type: 'thinking',
                      thinking: block.thinking,
                    });
                  } else {
                    // Unknown block type — pass through as text so content isn't silently lost
                    const unknownBlock = block as { type?: string; text?: string };
                    log(`[CoworkAgentRunner] Unknown content block type: ${unknownBlock.type}`);
                    const text = unknownBlock.text || JSON.stringify(block);
                    if (text) contentBlocks.push({ type: 'text', text });
                  }
                }
                // Always clear partial text; send message even if only artifacts were extracted
                this.sendToRenderer({
                  type: 'stream.partial',
                  payload: { sessionId: session.id, delta: '' },
                });

                // ── Loop guard layer 1: hash of this message's tool-call group ──
                const toolUseDescriptors: ToolCallDescriptor[] = [];
                for (const block of resolvedPayload.effectiveContent) {
                  if (block.type === 'toolCall') {
                    toolUseDescriptors.push({
                      name: block.name || '',
                      input: (block.arguments as Record<string, unknown>) || undefined,
                    });
                  }
                }
                if (toolUseDescriptors.length > 0) {
                  handleLoopGuardDecision(
                    loopGuard.recordAssistantMessage(toolUseDescriptors),
                    'message_end'
                  );
                  if (controller.signal.aborted) break;
                }

                if (contentBlocks.length === 0 && streamedTextSnapshot.trim()) {
                  contentBlocks.push({
                    type: 'text',
                    text: sanitizeOutputPaths(streamedTextSnapshot.trim()),
                  });
                }

                if (contentBlocks.length > 0) {
                  finalAssistantSummary = summarizeContentBlocks(contentBlocks);
                  const msgWithUsage = msg as { usage?: unknown };
                  const tokenUsage = normalizeTokenUsage(msgWithUsage.usage);
                  if (msgWithUsage.usage) {
                    log(
                      '[CoworkAgentRunner] normalized usage:',
                      safeStringify(
                        {
                          raw: msgWithUsage.usage,
                          normalized: tokenUsage,
                        },
                        2
                      )
                    );
                  }
                  if (
                    tokenUsage &&
                    ((tokenUsage.cacheRead ?? 0) > 0 || (tokenUsage.cacheWrite ?? 0) > 0)
                  ) {
                    const cacheable =
                      (tokenUsage.input || 0) +
                      (tokenUsage.cacheRead || 0) +
                      (tokenUsage.cacheWrite || 0);
                    const hitPct =
                      cacheable > 0
                        ? Math.round(((tokenUsage.cacheRead || 0) / cacheable) * 100)
                        : 0;
                    log(
                      `[CoworkAgentRunner] Prompt cache: read=${tokenUsage.cacheRead || 0} write=${tokenUsage.cacheWrite || 0} hit~${hitPct}% mode=${mcpToolMode} tools=${customTools.length}`
                    );
                  }
                  const assistantMsg: Message = {
                    id: uuidv4(),
                    sessionId: session.id,
                    role: 'assistant',
                    content: contentBlocks,
                    timestamp: Date.now(),
                    api: activePiModel.api,
                    provider: activePiModel.provider,
                    model: activePiModel.id,
                    tokenUsage,
                  };
                  // Recovery succeeded — clear deferred transient error so the turn
                  // is not marked failed and incomplete-turn steering can still run.
                  pendingRetryableError = undefined;
                  emittedAssistantContentThisPrompt = true;
                  this.sendMessage(session.id, assistantMsg);
                } else {
                  // Artifact extraction stripped all text and no thinking/tool blocks remain.
                  emitTerminalError(toUserFacingErrorText('empty_success_result'));
                }
              }
              break;
            }

            case 'tool_execution_start': {
              logCtx(`[CoworkAgentRunner] Tool execution start: ${event.toolName}`);
              if (typeof event.toolName === 'string' && event.toolName) {
                toolsInvokedThisTurn.push(event.toolName);
              }
              if (event.toolCallId && !openToolTraceSteps.has(event.toolCallId)) {
                const startedToolName =
                  typeof event.toolName === 'string' && event.toolName ? event.toolName : 'unknown';
                openToolTraceSteps.set(event.toolCallId, startedToolName);
                this.sendTraceStep(session.id, {
                  id: event.toolCallId,
                  type: 'tool_call',
                  status: 'running',
                  title: this.getToolDisplayName(startedToolName),
                  toolName: startedToolName,
                  toolInput: (event.args as Record<string, unknown>) || {},
                  timestamp: Date.now(),
                });
              }
              // ── Loop guard layer 2: per-tool cumulative frequency ──
              // LaunchPad status polls (incl. meta mcp_call_tool during LP delivery)
              // may run for hours — do not frequency-abort them.
              const toolNameForGuard =
                typeof event.toolName === 'string' ? event.toolName : 'unknown';
              const lpProgress = this.launchPadProgressBySession.get(session.id);
              const hasLaunchPadActivity = (lpProgress?.getCalls().length ?? 0) > 0;
              const skipLaunchPadPollFreq =
                isLaunchPadPollToolForLoopGuard(toolNameForGuard) ||
                (hasLaunchPadActivity &&
                  toolNameForGuard.toLowerCase() === MCP_CALL_TOOL_NAME.toLowerCase());
              handleLoopGuardDecision(
                loopGuard.recordToolInvocation(toolNameForGuard, {
                  skipFrequency: skipLaunchPadPollFreq,
                }),
                'tool_execution_start'
              );
              break;
            }

            case 'tool_execution_end': {
              const toolCallId = event.toolCallId;
              openToolTraceSteps.delete(toolCallId);
              const isError = event.isError;
              const normalizedToolResult = normalizeToolExecutionResultForUi(event.result);
              const outputText = normalizedToolResult.content;
              const toolDisplayName = this.getToolDisplayName(event.toolName);
              this.sendTraceUpdate(session.id, toolCallId, {
                status: isError ? 'error' : 'completed',
                title: toolDisplayName,
                toolName: event.toolName,
                toolOutput: sanitizeOutputPaths(outputText).slice(0, 800),
              });

              // Send tool result message
              const toolResultMsg: Message = {
                id: uuidv4(),
                sessionId: session.id,
                role: 'assistant',
                content: [
                  {
                    type: 'tool_result',
                    toolUseId: toolCallId,
                    content: sanitizeOutputPaths(outputText),
                    isError,
                    ...(normalizedToolResult.images.length > 0
                      ? { images: normalizedToolResult.images }
                      : {}),
                  },
                ],
                timestamp: Date.now(),
              };
              this.sendMessage(session.id, toolResultMsg);
              break;
            }

            case 'agent_end': {
              logCtx('[CoworkAgentRunner] Agent finished');
              break;
            }

            case 'auto_compaction_start': {
              log('[CoworkAgentRunner] Auto-compaction started, reason:', event.reason);
              compactionStepId = `compaction-${Date.now()}`;
              this.sendTraceStep(session.id, {
                id: compactionStepId,
                type: 'thinking',
                status: 'running',
                title: `Compacting context (${event.reason})...`,
                timestamp: Date.now(),
              });
              break;
            }

            case 'auto_compaction_end': {
              const status = event.aborted ? 'error' : event.errorMessage ? 'error' : 'completed';
              const title = event.aborted
                ? 'Context compaction aborted'
                : event.errorMessage
                  ? `Context compaction failed: ${event.errorMessage}`
                  : 'Context compaction completed';
              log(
                '[CoworkAgentRunner] Auto-compaction ended:',
                title,
                'willRetry:',
                event.willRetry
              );

              // Surface compaction result details to the renderer (skip if retrying)
              if (event.result && !event.willRetry) {
                const compactionDetails = event.result.details as
                  | { readFiles?: string[]; modifiedFiles?: string[] }
                  | undefined;
                this.sendToRenderer({
                  type: 'compaction.result',
                  payload: {
                    sessionId: session.id,
                    summary: event.result.summary,
                    tokensBefore: event.result.tokensBefore,
                    readFiles: compactionDetails?.readFiles || [],
                    modifiedFiles: compactionDetails?.modifiedFiles || [],
                  },
                });
                log(
                  '[CoworkAgentRunner] Compaction result surfaced:',
                  JSON.stringify({
                    summaryLen: event.result.summary.length,
                    tokensBefore: event.result.tokensBefore,
                    readFiles: compactionDetails?.readFiles?.length || 0,
                    modifiedFiles: compactionDetails?.modifiedFiles?.length || 0,
                  })
                );
              }

              if (compactionStepId) {
                this.sendTraceUpdate(session.id, compactionStepId, { status, title });
                compactionStepId = undefined;
              } else {
                // Fallback: no matching start event, send as new step
                this.sendTraceStep(session.id, {
                  id: `compaction-end-${Date.now()}`,
                  type: 'thinking',
                  status,
                  title,
                  timestamp: Date.now(),
                });
              }

              // Overflow was deferred from message_end; surface a clear error if recovery failed.
              if (event.errorMessage && !event.willRetry && !event.aborted) {
                emitTerminalError(toUserFacingErrorText(event.errorMessage));
              }
              break;
            }

            case 'auto_retry_start': {
              log(
                `[CoworkAgentRunner] Auto-retry start: attempt ${event.attempt}/${event.maxAttempts} delayMs=${event.delayMs}`
              );
              if (event.errorMessage) {
                pendingRetryableError = event.errorMessage;
              }
              this.sendTraceUpdate(session.id, thinkingStepId, {
                title: `Retrying after upstream error (${event.attempt}/${event.maxAttempts})…`,
              });
              break;
            }

            case 'auto_retry_end': {
              log(
                `[CoworkAgentRunner] Auto-retry end: success=${event.success} attempt=${event.attempt}`
              );
              if (event.success) {
                pendingRetryableError = undefined;
                this.sendTraceUpdate(session.id, thinkingStepId, {
                  title: 'Processing request...',
                });
              } else {
                const finalRaw =
                  (typeof event.finalError === 'string' && event.finalError.trim()) ||
                  pendingRetryableError ||
                  'upstream_retry_exhausted';
                pendingRetryableError = undefined;
                emitTerminalError(toUserFacingErrorText(finalRaw));
              }
              break;
            }
          }
        } catch (subscribeErr) {
          logError('[CoworkAgentRunner] Error in subscribe callback:', subscribeErr);
          if (compactionStepId) {
            this.sendTraceUpdate(session.id, compactionStepId, {
              status: 'error',
              title: 'Error during context compaction',
            });
            compactionStepId = undefined;
          }
          if (!hasEmittedError) {
            hasEmittedError = true;
            const errorText = toUserFacingErrorText(toErrorText(subscribeErr));
            this.sendMessage(session.id, {
              id: uuidv4(),
              sessionId: session.id,
              role: 'assistant',
              content: [{ type: 'text', text: `**Error**: ${errorText}` }],
              timestamp: Date.now(),
            });
          }
        }
      });

      // Execute the prompt — unsubscribe in finally to prevent event listener leak
      let yorkQueueUnsub: (() => void) | undefined;
      let yorkSlotRelease: (() => void) | undefined;
      scheduleLivenessPulse();
      if (yorkLlmActive) {
        yorkQueueUnsub = subscribeYorkLlmQueue((event) => {
          if (event.sessionId !== session.id) return;
          if (event.status === 'waiting') {
            livenessTitle = `Waiting for York LLM (position ${event.position} — ${event.activeCount}/${event.maxConcurrent} slots in use)…`;
            this.sendTraceUpdate(session.id, thinkingStepId, {
              title: livenessTitle,
            });
          } else if (event.status === 'active') {
            livenessTitle = 'York LLM — generating response…';
            this.sendTraceUpdate(session.id, thinkingStepId, {
              title: livenessTitle,
            });
          }
        });
        // Gate at the turn level (not per HTTP request). The OpenAI SDK used by
        // pi-ai does not reliably finish a wrapped fetch body, which leaked slots
        // and made subsequent chats wait minutes for a free slot.
        try {
          const ticket = await acquireYorkLlmSlot({
            sessionId: session.id,
            label: 'agent-turn',
            signal: controller.signal,
          });
          yorkSlotRelease = ticket.release;
        } catch (queueErr) {
          stopLivenessPulse();
          yorkQueueUnsub?.();
          yorkQueueUnsub = undefined;
          if (queueErr instanceof Error && queueErr.name === 'AbortError') {
            throw queueErr;
          }
          throw queueErr;
        }
      }
      try {
        resetActivityTimeout();
        if (provider === 'ollama') {
          log(
            '[CoworkAgentRunner] Starting Ollama prompt',
            safeStringify({
              sessionId: session.id,
              modelId: activePiModel.id,
              modelProvider: activePiModel.provider,
              baseUrl: activePiModel.baseUrl || runtimeConfig.baseUrl || '',
              usedSyntheticModel,
              hasExplicitApiKey: Boolean(apiKey),
              thinkingLevel,
              yorkLlmActive,
            })
          );
        }
        const idleOutcome = await waitForPiSessionIdle(piSession, {
          signal: controller.signal,
          timeoutMs: 30_000,
          onWait: () => {
            log('[CoworkAgentRunner] pi session still busy (compaction/retry); waiting for idle');
            this.sendTraceUpdate(session.id, thinkingStepId, {
              title: 'Finishing previous step...',
            });
          },
        });
        if (idleOutcome === 'aborted_stale') {
          logWarn('[CoworkAgentRunner] Aborted stale pi run before new prompt');
        }
        resetActivityTimeout();
        const promptResult = await piSession.prompt(contextualPrompt, promptOptions);
        log(
          '[CoworkAgentRunner] prompt() returned:',
          JSON.stringify(promptResult ?? 'void').substring(0, 1000)
        );
        // Background compaction-retry is real work for this turn; the activity
        // timeout (via controller.signal) bounds it instead of a fixed cap.
        await waitForPiSessionIdle(piSession, {
          signal: controller.signal,
          timeoutMs: Number.POSITIVE_INFINITY,
          onWait: () => {
            log('[CoworkAgentRunner] prompt() returned while pi session busy; waiting for idle');
          },
        });

        // Safety net: deferred retryable error never cleared (SDK retry disabled,
        // or auto_retry_end missed) and no assistant content was recovered.
        if (pendingRetryableError && !emittedAssistantContentThisPrompt && !hasEmittedError) {
          const raw = pendingRetryableError;
          pendingRetryableError = undefined;
          logWarn(
            '[CoworkAgentRunner] Emitting deferred retryable error after prompt returned:',
            raw.substring(0, 200)
          );
          emitTerminalError(toUserFacingErrorText(raw));
        } else if (pendingRetryableError && emittedAssistantContentThisPrompt) {
          // Recovered mid-turn; do not fail the turn.
          pendingRetryableError = undefined;
        }

        // ── Incomplete-turn recovery ──
        // search-then-stop / thinking-only / tools-without-answer / LaunchPad chat-only refuse,
        // wrong implement target, async job still running, next SDLC step.
        // Wait/next-step reasons may multi-steer; discovery reasons steer once.
        const canAttemptIncompleteRecovery =
          !controller.signal.aborted &&
          !abortedByTimeout &&
          !abortedByLoopGuard &&
          !abortedByStreamError &&
          !hasEmittedError;

        if (canAttemptIncompleteRecovery) {
          const evaluateIncomplete = () =>
            detectIncompleteTurnAsync({
              userPrompt: prompt,
              toolsInvoked: toolsInvokedThisTurn,
              finalAssistant: finalAssistantSummary,
              launchPadProgress: this.getLaunchPadProgressSnapshot(session.id, prompt),
            });

          let incomplete = await evaluateIncomplete();
          if (incomplete.incomplete) {
            const multiSteer = MULTI_STEER_INCOMPLETE_REASONS.has(incomplete.reason);
            const maxSteers = multiSteer ? INCOMPLETE_TURN_MULTI_STEER_MAX : 1;
            let steers = 0;
            while (incomplete.incomplete && steers < maxSteers) {
              steers += 1;
              logWarn(
                `[IncompleteTurn] Detected ${incomplete.reason}; steer ${steers}/${maxSteers}`
              );
              const lpSnap = this.getLaunchPadProgressSnapshot(session.id, prompt);
              const steerText = buildIncompleteTurnSteerMessage(incomplete.reason, lpSnap);
              finalAssistantSummary = {
                hasText: false,
                hasThinking: false,
                hasToolUse: false,
              };
              this.sendTraceUpdate(session.id, thinkingStepId, {
                title:
                  incomplete.reason === 'async_job_in_progress'
                    ? 'Waiting for LaunchPad job...'
                    : incomplete.reason === 'sdlc_next_step'
                      ? 'Continuing LaunchPad next step...'
                      : incomplete.reason === 'tools_without_answer'
                        ? 'Writing answer from gathered results...'
                        : 'Continuing incomplete action...',
              });
              resetActivityTimeout();
              try {
                await waitForPiSessionIdle(piSession, {
                  signal: controller.signal,
                  timeoutMs: Number.POSITIVE_INFINITY,
                });
                if (controller.signal.aborted) break;
                const continueResult = await piSession.prompt(steerText);
                log(
                  '[IncompleteTurn] continuation prompt() returned:',
                  JSON.stringify(continueResult ?? 'void').substring(0, 500)
                );
              } catch (continueErr) {
                if (continueErr instanceof Error && continueErr.name === 'AbortError') {
                  break;
                }
                throw continueErr;
              }

              if (
                controller.signal.aborted ||
                abortedByTimeout ||
                abortedByLoopGuard ||
                abortedByStreamError ||
                hasEmittedError
              ) {
                break;
              }
              incomplete = await evaluateIncomplete();
              if (!multiSteer) break;
            }

            if (
              incomplete.incomplete &&
              !controller.signal.aborted &&
              !abortedByTimeout &&
              !abortedByLoopGuard &&
              !abortedByStreamError &&
              !hasEmittedError
            ) {
              const failureText = incompleteTurnFailureMessage(incomplete.reason);
              logWarn(
                `[IncompleteTurn] Still incomplete after ${steers} steer(s) (${incomplete.reason}); surfacing failure`
              );
              this.sendMessage(session.id, {
                id: uuidv4(),
                sessionId: session.id,
                role: 'assistant',
                content: [{ type: 'text', text: failureText }],
                timestamp: Date.now(),
              });
              hasEmittedError = true;
              terminalErrorText = failureText;
            }
          }
        }
      } finally {
        try {
          unsubscribe();
        } catch (e) {
          logWarn('[CoworkAgentRunner] unsubscribe error:', e);
        }
        for (const [openToolCallId, openToolName] of openToolTraceSteps) {
          this.sendTraceUpdate(session.id, openToolCallId, {
            status: 'error',
            title: `${this.getToolDisplayName(openToolName)} (cancelled)`,
            toolName: openToolName,
          });
        }
        openToolTraceSteps.clear();
        yorkSlotRelease?.();
        yorkSlotRelease = undefined;
        yorkQueueUnsub?.();
        if (activityTimeoutId) clearTimeout(activityTimeoutId);
        if (ollamaColdStartTimerId) clearTimeout(ollamaColdStartTimerId);
        stopLivenessPulse();
      }

      logTiming('agent prompt completed', runStartTime);

      // If the SDK swallowed the AbortError and returned void, detect timeout here
      if (controller.signal.aborted && abortedByTimeout) {
        logCtx('[CoworkAgentRunner] Aborted due to timeout (detected after prompt returned)');
        // Soft user-facing notice + silent re-queue happen in SessionManager.
        this.sendTraceUpdate(session.id, thinkingStepId, {
          status: 'error',
          title: 'Interrupted — will auto-resume',
        });
        runOutcome = { kind: 'transient_interrupt', reason: 'timeout' };
        return runOutcome;
      }
      // If the SDK swallowed the AbortError after a loop-guard abort, preserve
      // the 'error' trace status that handleLoopGuardDecision already published.
      // The user-facing message and trace step are already set; do not overwrite
      // them with the default "Task completed" below.
      const abortDisposition = resolveAbortDisposition({
        abortedByTimeout,
        abortedByLoopGuard,
        abortedByStreamError,
      });
      if (controller.signal.aborted && shouldPreserveExistingTrace(abortDisposition)) {
        logCtx(
          `[CoworkAgentRunner] Aborted by ${abortDisposition === 'loop_guard' ? 'loop guard' : 'stream error'} (detected after prompt returned)`
        );
        if (
          abortDisposition === 'stream_error' &&
          terminalErrorText &&
          isTransientInterruptError(terminalErrorText)
        ) {
          runOutcome = {
            kind: 'transient_interrupt',
            reason: classifyTransientInterruptReason(terminalErrorText),
          };
        } else {
          runOutcome = { kind: 'failed' };
        }
        return runOutcome;
      }
      // Complete - update the initial thinking step
      this.sendTraceUpdate(session.id, thinkingStepId, {
        status: terminalErrorText ? 'error' : 'completed',
        title: terminalErrorText ? 'Request failed' : 'Task completed',
      });
      if (terminalErrorText && isTransientInterruptError(terminalErrorText)) {
        runOutcome = {
          kind: 'transient_interrupt',
          reason: classifyTransientInterruptReason(terminalErrorText),
        };
      } else if (terminalErrorText) {
        runOutcome = { kind: 'failed' };
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        const abortDisposition = resolveAbortDisposition({
          abortedByTimeout,
          abortedByLoopGuard,
          abortedByStreamError,
        });
        if (abortDisposition === 'timeout') {
          logCtx('[CoworkAgentRunner] Aborted due to timeout');
          // Soft user-facing notice + silent re-queue happen in SessionManager.
          this.sendTraceUpdate(session.id, thinkingStepId, {
            status: 'error',
            title: 'Interrupted — will auto-resume',
          });
          runOutcome = { kind: 'transient_interrupt', reason: 'timeout' };
        } else if (abortDisposition === 'loop_guard') {
          // Loop guard already published the user-facing assistant message and
          // an 'error' trace step with the loop-detected title. Do NOT overwrite
          // them here with a 'completed/Cancelled' state.
          logCtx('[CoworkAgentRunner] Aborted by loop guard');
          runOutcome = { kind: 'failed' };
        } else if (abortDisposition === 'stream_error') {
          // Stream-error handling already published the user-facing assistant
          // message and the 'Request failed' trace state. Preserve them.
          logCtx('[CoworkAgentRunner] Aborted by stream error');
          if (terminalErrorText && isTransientInterruptError(terminalErrorText)) {
            runOutcome = {
              kind: 'transient_interrupt',
              reason: classifyTransientInterruptReason(terminalErrorText),
            };
          } else {
            runOutcome = { kind: 'failed' };
          }
        } else {
          logCtx('[CoworkAgentRunner] Aborted by user');
          this.sendTraceUpdate(session.id, thinkingStepId, {
            status: 'completed',
            title: 'Cancelled',
          });
          runOutcome = { kind: 'cancelled' };
        }
      } else {
        logCtxError('[CoworkAgentRunner] Error:', error);

        const errorText = toUserFacingErrorText(toErrorText(error));
        const errorMsg: Message = {
          id: uuidv4(),
          sessionId: session.id,
          role: 'assistant',
          content: [{ type: 'text', text: `**Error**: ${errorText}` }],
          timestamp: Date.now(),
        };
        this.sendMessage(session.id, errorMsg);

        this.sendTraceStep(session.id, {
          id: uuidv4(),
          type: 'thinking',
          status: 'error',
          title: 'Error occurred',
          timestamp: Date.now(),
        });

        // Mark so session-manager doesn't report again
        if (error instanceof Error) {
          (error as Error & { alreadyReportedToUser?: boolean }).alreadyReportedToUser = true;
        }
        runOutcome = isTransientInterruptError(errorText)
          ? {
              kind: 'transient_interrupt',
              reason: classifyTransientInterruptReason(errorText),
            }
          : { kind: 'failed' };
      }
    } finally {
      this.activeControllers.delete(session.id);
      this.pathResolver.unregisterSession(session.id);

      // Sync changes from sandbox back to host OS (but don't cleanup - sandbox persists)
      if (useSandboxIsolation && sandboxPath) {
        try {
          const sandbox = getSandboxAdapter();

          if (sandbox.isWSL) {
            log('[CoworkAgentRunner] Syncing sandbox changes to Windows...');
            const syncResult = await SandboxSync.syncToWindows(session.id);
            if (syncResult.success) {
              log('[CoworkAgentRunner] Sync completed successfully');
            } else {
              logError('[CoworkAgentRunner] Sync failed:', syncResult.error);
            }
          } else if (sandbox.isLima) {
            log('[CoworkAgentRunner] Syncing sandbox changes to macOS...');
            const { LimaSync } = await import('../sandbox/lima-sync');
            const syncResult = await LimaSync.syncToMac(session.id);
            if (syncResult.success) {
              log('[CoworkAgentRunner] Sync completed successfully');
            } else {
              logError('[CoworkAgentRunner] Sync failed:', syncResult.error);
            }
          }
        } catch (syncErr) {
          logError('[CoworkAgentRunner] Sandbox sync error:', syncErr);
          this.sendMessage(session.id, {
            id: uuidv4(),
            sessionId: session.id,
            role: 'assistant',
            content: [
              {
                type: 'text',
                text: `**Warning**: Sandbox sync failed: ${syncErr instanceof Error ? syncErr.message : String(syncErr)}`,
              },
            ],
            timestamp: Date.now(),
          });
        }
      }
    }

    return runOutcome;
  }

  /**
   * Manually trigger context compaction for a session.
   * Delegates to the SDK's AgentSession.compact() method.
   *
   * @returns CompactionResult if successful, null if no session cached
   */
  async compact(
    sessionId: string,
    customInstructions?: string
  ): Promise<{
    summary: string;
    firstKeptEntryId: string;
    tokensBefore: number;
    details?: unknown;
  } | null> {
    const cached = this.piSessions.get(sessionId);
    if (!cached) {
      logWarn('[CoworkAgentRunner] No cached pi session for compact:', sessionId);
      return null;
    }
    log('[CoworkAgentRunner] Manual compact triggered for session:', sessionId);
    try {
      const result = await cached.session.compact(customInstructions);
      log(
        '[CoworkAgentRunner] Manual compact completed:',
        JSON.stringify({
          summaryLen: result.summary.length,
          tokensBefore: result.tokensBefore,
        })
      );
      const compactionDetails = result.details as
        | { readFiles?: string[]; modifiedFiles?: string[] }
        | undefined;
      this.sendToRenderer({
        type: 'compaction.result',
        payload: {
          sessionId,
          summary: result.summary,
          tokensBefore: result.tokensBefore,
          isManual: true,
          readFiles: compactionDetails?.readFiles || [],
          modifiedFiles: compactionDetails?.modifiedFiles || [],
        },
      });
      return result;
    } catch (err) {
      logError('[CoworkAgentRunner] compact error:', err);
      return null;
    }
  }

  /**
   * Get current context usage for a session.
   * Delegates to the SDK's AgentSession.getContextUsage() method.
   *
   * @returns ContextUsage { tokens, contextWindow, percent } or null
   */
  getContextUsage(
    sessionId: string
  ): { tokens: number | null; contextWindow: number; percent: number | null } | null {
    const cached = this.piSessions.get(sessionId);
    if (!cached) {
      return null;
    }
    try {
      const usage = cached.session.getContextUsage();
      log('[CoworkAgentRunner] getContextUsage:', sessionId, JSON.stringify(usage));
      return usage ?? null;
    } catch (err) {
      logError('[CoworkAgentRunner] getContextUsage error:', err);
      return null;
    }
  }

  cancel(sessionId: string): void {
    this.steerDeliveriesPending.delete(sessionId);
    const controller = this.activeControllers.get(sessionId);
    if (controller) controller.abort();
    // Host AbortController only silences subscribe handlers — abort the real
    // pi agent loop so prompt() returns and Stop cannot leave a ghost run.
    const cached = this.piSessions.get(sessionId);
    if (cached) {
      void cached.session.abort().catch((err) => {
        logWarn('[CoworkAgentRunner] piSession.abort failed:', err);
      });
    }
  }

  /**
   * Inject a queued follow-up into the live turn at the next safe boundary
   * (pi-coding-agent deliverAs: 'steer'). Returns false when no live session
   * can accept the message (caller should keep / re-prioritize the queue item).
   */
  steer(sessionId: string, prompt: string, content?: ContentBlock[]): boolean {
    const cached = this.piSessions.get(sessionId);
    if (!cached) {
      logWarn('[CoworkAgentRunner] steer: no cached pi session', sessionId);
      return false;
    }
    const payload = buildSteerUserMessagePayload(prompt, content);
    if (
      (typeof payload === 'string' && !payload.trim()) ||
      (Array.isArray(payload) && payload.length === 0)
    ) {
      logWarn('[CoworkAgentRunner] steer: empty payload', sessionId);
      return false;
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const sessionAny = cached.session as any;
      if (typeof sessionAny.sendUserMessage !== 'function') {
        logWarn('[CoworkAgentRunner] steer: sendUserMessage unavailable', sessionId);
        return false;
      }
      this.noteSteerQueued(sessionId);
      Promise.resolve(sessionAny.sendUserMessage(payload, { deliverAs: 'steer' })).catch(
        (err: unknown) => {
          this.noteSteerFailed(sessionId);
          logWarn('[CoworkAgentRunner] sendUserMessage(steer) failed:', err);
        }
      );
      log('[CoworkAgentRunner] Steered live session:', sessionId);
      return true;
    } catch (err) {
      this.noteSteerFailed(sessionId);
      logWarn('[CoworkAgentRunner] steer threw:', err);
      return false;
    }
  }

  private noteSteerQueued(sessionId: string): void {
    this.steerDeliveriesPending.set(
      sessionId,
      (this.steerDeliveriesPending.get(sessionId) ?? 0) + 1
    );
  }

  private noteSteerFailed(sessionId: string): void {
    const next = (this.steerDeliveriesPending.get(sessionId) ?? 0) - 1;
    if (next <= 0) this.steerDeliveriesPending.delete(sessionId);
    else this.steerDeliveriesPending.set(sessionId, next);
  }

  /** True when this user message_start is a send-now steer we queued. */
  private takeSteerDelivery(sessionId: string): boolean {
    const pending = this.steerDeliveriesPending.get(sessionId) ?? 0;
    if (pending <= 0) return false;
    if (pending === 1) this.steerDeliveriesPending.delete(sessionId);
    else this.steerDeliveriesPending.set(sessionId, pending - 1);
    return true;
  }

  private sendTraceStep(sessionId: string, step: TraceStep): void {
    log(`[Trace] ${step.type}: ${step.title}`);
    this.sendToRenderer({ type: 'trace.step', payload: { sessionId, step } });
  }

  private sendTraceUpdate(sessionId: string, stepId: string, updates: Partial<TraceStep>): void {
    log(`[Trace] Update step ${stepId}:`, updates);
    this.sendToRenderer({ type: 'trace.update', payload: { sessionId, stepId, updates } });
  }

  private sendMessage(sessionId: string, message: Message): void {
    // Save message to database for persistence
    if (this.saveMessage) {
      this.saveMessage(message);
    }
    // Send to renderer for UI update
    this.sendToRenderer({ type: 'stream.message', payload: { sessionId, message } });
  }

  private sendPartial(sessionId: string, delta: string): void {
    this.sendToRenderer({ type: 'stream.partial', payload: { sessionId, delta } });
  }
}
