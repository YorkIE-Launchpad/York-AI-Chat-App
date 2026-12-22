/**
 * @module main/config/config-store
 *
 * Persistent application configuration (1373 lines).
 *
 * Responsibilities:
 * - electron-store backed config persistence (API keys, model presets, settings)
 * - Config set management: create, rename, delete, switch between config profiles
 * - API key validation and provider credential resolution
 * - Model preset definitions (Anthropic, OpenAI, Gemini, Ollama)
 *
 * Dependencies: electron-store, auth-utils, api-model-presets
 */
import * as fs from 'fs';
import * as path from 'path';
import Store, { type Options as StoreOptions } from 'electron-store';
import { log, logWarn } from '../utils/logger';
import {
  DEFAULT_SCREEN_SNAP_SHORTCUT,
  DEFAULT_SCREEN_SNAP_WIGGLE,
  type ScreenSnapMode,
} from '../../shared/screen-snap';
import {
  createEncryptedStoreWithKeyRotation,
  getLegacyDerivedKeyHexes,
} from '../utils/store-encryption';
import {
  isOpenAIProvider,
  isOllamaLegacyCustomOpenAIConfig,
  normalizeAnthropicBaseUrl,
  normalizeOllamaBaseUrl,
  resolveOllamaCredentials,
  resolveOpenAICredentials,
  shouldAllowEmptyOllamaApiKey,
  shouldAllowEmptyAnthropicApiKey,
  shouldAllowEmptyGeminiApiKey,
  shouldUseAnthropicAuthToken,
} from './auth-utils';
import { API_PROVIDER_PRESETS, PI_AI_CURATED_PRESETS } from '../../shared/api-model-presets';
import {
  isAutoModelPreference,
  normalizeAutoModelPreference,
  type AutoModelPreference,
} from '../../shared/auto-model';
import { DEFAULT_MATTER_RUNTIME, type MatterRuntimeConfig } from '../../shared/matter';
import {
  DEFAULT_LOOPS_RUNTIME,
  normalizeLoopsRuntimeConfig,
  type LoopsRuntimeConfig,
} from '../../shared/loops';
import {
  DEFAULT_VOICE_CONTROL,
  normalizeVoiceControlConfig,
  type VoiceControlConfig,
} from '../../shared/voice-control';
import {
  DEFAULT_VOICE_BUTTONS_CONFIG,
  normalizeVoiceButtonsConfig,
  type VoiceButtonsConfig,
} from '../../shared/voice-buttons';
import { normalizeChatPopoutBoundsConfig } from '../windows/chat-popout-bounds-store';
import { normalizeMatterRuntimeConfig } from '../matter/matter-config';
import {
  applyBackendManagedCredentials,
  backendProviderForProfileKey,
  BACKEND_PROXY_PLACEHOLDER_KEY,
  getBackendProxyBaseUrl,
  isBackendManagedProvider,
} from '../../shared/backend-config';
import {
  LEGACY_PROVIDER_IDS,
  resolveYorkLlmApiKey,
  resolveYorkLlmBaseUrl,
  YORK_LLM_PROVIDER,
} from '../../shared/york-llm-config';
import { normalizeSubagentConfig, type SubagentConfig } from '../../shared/subagent-config';

/**
 * Application configuration schema
 */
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
export type CreateSetMode = 'blank' | 'clone';

export interface CreateConfigSetPayload {
  name: string;
  mode?: CreateSetMode;
  fromSetId?: string;
}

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

export interface AppConfig {
  subagent?: SubagentConfig;
  subagentConfigError?: string;
  // API Provider
  provider: ProviderType;

  // API credentials
  apiKey: string;
  baseUrl?: string;
  customProtocol?: CustomProtocolType;

  // Model selection
  model: string;
  contextWindow?: number;
  maxTokens?: number;

  /** Cost vs quality bias when model === 'auto'. */
  autoModelPreference: AutoModelPreference;

  // Active profile
  activeProfileKey: ProviderProfileKey;
  profiles: Partial<Record<ProviderProfileKey, ProviderProfile>>;

  // Active config set
  activeConfigSetId: ConfigSetId;
  configSets: ApiConfigSet[];

  // Optional: Claude Code CLI path override
  agentCliPath?: string;

  // Optional: Default working directory
  defaultWorkdir?: string;

  // Optional: Global skills storage directory
  globalSkillsPath?: string;

  // Developer logs
  enableDevLogs: boolean;

  /** Pop-out chat windows. Default off. */
  multiWindowChat: boolean;

  /** Per-account saved pop-out bounds (session id → bounds). Not exported to public config. */
  chatPopoutBounds?: import('../windows/chat-popout-bounds-store').ChatPopoutBoundsConfig;

  // UI theme preference
  theme: AppTheme;

  /** Global accelerator for Screen Snap (macOS). `null` disables the shortcut. */
  screenSnapShortcut?: string | null;

  /** Start Screen Snap by quickly shaking the mouse pointer (macOS). */
  screenSnapWiggle?: boolean;

  /** Last-used Screen Snap composer mode; drives what the shortcut captures. */
  screenSnapMode?: ScreenSnapMode;

  // Sandbox mode (WSL/Lima isolation)
  sandboxEnabled: boolean;

  // Global memory toggle
  memoryEnabled: boolean;

  /**
   * SuperContext pre-turn scout mode (M2).
   * off | cold_intent (default) | always
   */
  superContextMode: 'off' | 'cold_intent' | 'always';

  /**
   * Global kill-switch for mutating MCP connector tools.
   * When false, all connector writes are hard-denied. Default: true.
   */
  mcpWriteAccessEnabled: boolean;

  // Dedicated memory runtime config
  memoryRuntime: MemoryRuntimeConfig;

  /**
   * TypeSafe API key for Jev (System One) decisions.
   * Falls back to TYPESAFE_API_KEY env. Never export to plaintext config.
   */
  typesafeApiKey?: string;

  /**
   * When false, skip Jev and use heuristic/LLM decision paths.
   * Default true; calls still no-op without an API key.
   */
  jevEnabled: boolean;

  // Meeting capture toggle
  meetingsEnabled: boolean;

  // Meeting capture runtime config
  meetingsRuntime: MeetingsRuntimeConfig;

  /** Matter personal radar toggle (mirrors matterRuntime.enabled). */
  matterEnabled: boolean;

  /** Matter scan window, sources, sensitivity. */
  matterRuntime: MatterRuntimeConfig;

  /** Loops auto-capture settings (meetings, Matter threshold). */
  loopsRuntime?: LoopsRuntimeConfig;

  /** Hands-free voice control (Siri trigger, hotkey). */
  voiceControl?: VoiceControlConfig;

  /** In-app voice buttons (dictation presets). Off until the user enables them. */
  voiceButtons?: VoiceButtonsConfig;

  // Enable thinking mode (show thinking steps)
  enableThinking: boolean;

  /**
   * Desktop notifications when a chat finishes or needs attention.
   * Default true. The user can turn this off in Settings.
   */
  desktopNotificationsEnabled: boolean;

  /**
   * Slack DM copy of NotifyUser notices, using the connected Slack account.
   * Default true. The user can turn this off in Settings.
   */
  slackNotificationsEnabled: boolean;

  /**
   * User profile instructions injected as MUST rules into main chat and
   * child/subagent system prompts. Empty string = unset.
   */
  profileDosPrompt: string;
  profileDontsPrompt: string;
  profileCustomPrompt: string;

  // First run flag
  isConfigured: boolean;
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

export interface MeetingsRuntimeConfig {
  realtimeTranscriptionDelay: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
  allowChatReference: boolean;
  ingestIntoGlobalMemory: boolean;
  recentMeetingCount: number;
  processDetectEnabled: boolean;
  storageRoot?: string;
  /** Default instructions when Live Assist is enabled for a meeting. */
  liveAssistInstructions?: string;
  /** Debounce interval between automatic suggestion turns (ms). */
  liveAssistIntervalMs?: number;
}

const DEFAULT_CONFIG_SET_ID = 'default';
const MAX_CONFIG_SET_COUNT = 20;
const LOCAL_ANTHROPIC_PLACEHOLDER_KEY = 'sk-ant-local-proxy';
const DIRECT_READ_KEYS = new Set<keyof AppConfig>([
  'provider',
  'apiKey',
  'baseUrl',
  'customProtocol',
  'activeProfileKey',
  'activeConfigSetId',
  'agentCliPath',
  'defaultWorkdir',
  'globalSkillsPath',
  'enableDevLogs',
  'multiWindowChat',
  'theme',
  'screenSnapShortcut',
  'screenSnapWiggle',
  'screenSnapMode',
  'sandboxEnabled',
  'memoryEnabled',
  'superContextMode',
  'mcpWriteAccessEnabled',
  'jevEnabled',
  'meetingsEnabled',
  'matterEnabled',
  'enableThinking',
  'desktopNotificationsEnabled',
  'slackNotificationsEnabled',
  'autoModelPreference',
  'profileDosPrompt',
  'profileDontsPrompt',
  'profileCustomPrompt',
  'isConfigured',
]);

/**
 * Fields that must never be written to or read from config.public.json.
 *
 * The public file sits next to the default workspace and is writable with
 * ordinary write/bash tools. The file watcher applies it with no config_write
 * approval, so these fields would bypass the always-ask gate:
 * sandbox and MCP write access (security boundary), default workspace and
 * skills path (path hijack), and profile prompts (persistent prompt injection).
 * Change them through Settings or the always-ask config_write tool.
 */
export const PUBLIC_CONFIG_NON_IMPORTABLE_FIELDS: readonly (keyof AppConfig)[] = [
  'sandboxEnabled',
  'mcpWriteAccessEnabled',
  'defaultWorkdir',
  'globalSkillsPath',
  'profileDosPrompt',
  'profileDontsPrompt',
  'profileCustomPrompt',
];

/**
 * Fields safe to expose in the plaintext config file.
 * NEVER include API keys, tokens, or other secrets, and never include
 * PUBLIC_CONFIG_NON_IMPORTABLE_FIELDS.
 */
export const EXPORTABLE_FIELDS: (keyof AppConfig)[] = [
  'theme',
  'screenSnapShortcut',
  'screenSnapWiggle',
  'screenSnapMode',
  'enableDevLogs',
  'enableThinking',
  'desktopNotificationsEnabled',
  'slackNotificationsEnabled',
  'memoryEnabled',
  'superContextMode',
  'jevEnabled',
  'meetingsEnabled',
  'matterEnabled',
  'model',
  'autoModelPreference',
  'provider',
  'contextWindow',
  'maxTokens',
];

/**
 * True for a finite number greater than zero. Rejects NaN/Infinity so callers
 * that claim "valid positive number" cannot persist non-finite overrides.
 */
function isValidPositiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Assign an optional positive numeric field, or drop it. electron-store/conf
 * throws if a present key is explicitly `undefined`, and spreading a previous
 * config can leak a stale override when the next profile omits the field.
 */
function assignOptionalPositiveNumber<K extends 'contextWindow' | 'maxTokens'>(
  result: { contextWindow?: number; maxTokens?: number },
  key: K,
  value: unknown
): void {
  if (isValidPositiveNumber(value)) {
    result[key] = value;
  } else {
    delete result[key];
  }
}

/**
 * Per-field type/value validators shared by config_write and config.public.json
 * import. Fields not listed here are rejected.
 */
export const FIELD_VALIDATORS: Record<string, (v: unknown) => boolean> = {
  defaultWorkdir: (v) => typeof v === 'string',
  globalSkillsPath: (v) => typeof v === 'string',
  theme: (v) => v === 'dark' || v === 'light' || v === 'system',
  screenSnapShortcut: (v) => v === null || typeof v === 'string',
  screenSnapWiggle: (v) => typeof v === 'boolean',
  screenSnapMode: (v) => v === 'chat' || v === 'write',
  enableDevLogs: (v) => typeof v === 'boolean',
  multiWindowChat: (v) => typeof v === 'boolean',
  sandboxEnabled: (v) => typeof v === 'boolean',
  enableThinking: (v) => typeof v === 'boolean',
  desktopNotificationsEnabled: (v) => typeof v === 'boolean',
  slackNotificationsEnabled: (v) => typeof v === 'boolean',
  memoryEnabled: (v) => typeof v === 'boolean',
  superContextMode: (v) => v === 'off' || v === 'cold_intent' || v === 'always',
  mcpWriteAccessEnabled: (v) => typeof v === 'boolean',
  jevEnabled: (v) => typeof v === 'boolean',
  meetingsEnabled: (v) => typeof v === 'boolean',
  matterEnabled: (v) => typeof v === 'boolean',
  model: (v) => typeof v === 'string',
  autoModelPreference: (v) => v === 'eco' || v === 'balanced' || v === 'max',
  provider: (v) =>
    typeof v === 'string' && ['anthropic', 'custom', 'openai', 'gemini', 'ollama'].includes(v),
  contextWindow: isValidPositiveNumber,
  maxTokens: isValidPositiveNumber,
  profileDosPrompt: (v) => typeof v === 'string',
  profileDontsPrompt: (v) => typeof v === 'string',
  profileCustomPrompt: (v) => typeof v === 'string',
};

const NON_IMPORTABLE_PUBLIC_FIELDS = new Set<string>(PUBLIC_CONFIG_NON_IMPORTABLE_FIELDS);

export function isNonImportablePublicConfigField(key: string): boolean {
  return NON_IMPORTABLE_PUBLIC_FIELDS.has(key);
}

/**
 * Same value check config_write uses before persisting a field.
 * Unknown fields fail closed so a new setting is not imported or written
 * until it has an explicit validator.
 */
export function isValidConfigFieldValue(key: string, value: unknown): boolean {
  const validator = FIELD_VALIDATORS[key];
  return typeof validator === 'function' && validator(value);
}

export interface PublicConfigImportResult {
  applied: boolean;
  /** File contained keys or values that must not live in config.public.json. */
  droppedNonImportable: boolean;
}

/**
 * Values from a parsed config.public.json object that are allowed to enter
 * the encrypted store. Security, workspace, skills, and profile-prompt fields
 * are ignored even if they are later added back to EXPORTABLE_FIELDS.
 */
export function selectPublicConfigUpdates(parsed: Record<string, unknown>): Partial<AppConfig> {
  const updates: Partial<AppConfig> = {};
  for (const key of EXPORTABLE_FIELDS) {
    if (!(key in parsed) || parsed[key] === undefined) continue;
    if (isNonImportablePublicConfigField(key)) continue;
    if (!isValidConfigFieldValue(key, parsed[key])) continue;
    (updates as Record<string, unknown>)[key] = parsed[key];
  }
  return updates;
}

const defaultProfiles: Record<ProviderProfileKey, ProviderProfile> = {
  anthropic: {
    apiKey: '',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-5',
  },
  openai: {
    apiKey: '',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-5.4',
  },
  ollama: {
    apiKey: resolveYorkLlmApiKey(),
    baseUrl: resolveYorkLlmBaseUrl(),
    model: '',
  },
  gemini: {
    apiKey: '',
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-3.6-flash',
  },
  'custom:anthropic': {
    apiKey: '',
    baseUrl: 'https://open.bigmodel.cn/api/anthropic',
    model: 'glm-5',
  },
  'custom:openai': {
    apiKey: '',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-5.4',
  },
  'custom:gemini': {
    apiKey: '',
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-3.6-flash',
  },
};

/** Fresh default config set starts on York LLM; other provider presets stay concrete models. */
const defaultConfigSetProfiles: Record<ProviderProfileKey, ProviderProfile> = Object.fromEntries(
  Object.entries(defaultProfiles).map(([key, profile]) => [key, { ...profile }])
) as Record<ProviderProfileKey, ProviderProfile>;

const defaultConfigSet: ApiConfigSet = {
  id: DEFAULT_CONFIG_SET_ID,
  name: 'Default profile',
  isSystem: true,
  provider: YORK_LLM_PROVIDER,
  customProtocol: 'openai',
  activeProfileKey: YORK_LLM_PROVIDER,
  profiles: defaultConfigSetProfiles,
  enableThinking: false,
  updatedAt: '1970-01-01T00:00:00.000Z',
};

const defaultConfig: AppConfig = {
  provider: defaultConfigSet.provider,
  apiKey: defaultProfiles.ollama.apiKey,
  baseUrl: defaultProfiles.ollama.baseUrl,
  customProtocol: defaultConfigSet.customProtocol,
  model: defaultProfiles.ollama.model,
  autoModelPreference: 'balanced',
  activeProfileKey: defaultConfigSet.activeProfileKey,
  profiles: defaultConfigSetProfiles,
  activeConfigSetId: DEFAULT_CONFIG_SET_ID,
  configSets: [defaultConfigSet],
  agentCliPath: '',
  defaultWorkdir: '',
  globalSkillsPath: '',
  enableDevLogs: false,
  multiWindowChat: false,
  theme: 'light',
  screenSnapShortcut: DEFAULT_SCREEN_SNAP_SHORTCUT,
  screenSnapWiggle: DEFAULT_SCREEN_SNAP_WIGGLE,
  screenSnapMode: 'chat',
  sandboxEnabled: false,
  memoryEnabled: true,
  superContextMode: 'cold_intent',
  mcpWriteAccessEnabled: true,
  typesafeApiKey: '',
  jevEnabled: true,
  memoryRuntime: {
    llm: {
      inheritFromActive: true,
      provider: undefined,
      customProtocol: undefined,
      apiKey: '',
      baseUrl: '',
      model: '',
      timeoutMs: 180000,
    },
    embedding: {
      inheritFromActive: true,
      provider: undefined,
      customProtocol: undefined,
      apiKey: '',
      baseUrl: '',
      model: 'text-embedding-3-small',
      timeoutMs: 180000,
    },
    useEmbedding: false,
    maxNavSteps: 2,
    ingestionConcurrency: 4,
    storageRoot: '',
    evalEnabled: false,
    evalWorkspaces: [],
    evalMaxRounds: 12,
    evalArtifactsRoot: '',
    promptIterationRounds: 2,
  },
  meetingsEnabled: true,
  meetingsRuntime: {
    realtimeTranscriptionDelay: 'low',
    allowChatReference: true,
    ingestIntoGlobalMemory: true,
    recentMeetingCount: 5,
    processDetectEnabled: true,
    storageRoot: '',
    liveAssistInstructions: '',
    liveAssistIntervalMs: 120_000,
  },
  matterEnabled: true,
  matterRuntime: {
    ...DEFAULT_MATTER_RUNTIME,
    sources: { ...DEFAULT_MATTER_RUNTIME.sources },
    sourcePrompts: { ...DEFAULT_MATTER_RUNTIME.sourcePrompts },
  },
  loopsRuntime: { ...DEFAULT_LOOPS_RUNTIME },
  voiceControl: { ...DEFAULT_VOICE_CONTROL },
  voiceButtons: { ...DEFAULT_VOICE_BUTTONS_CONFIG },
  enableThinking: false,
  desktopNotificationsEnabled: true,
  slackNotificationsEnabled: true,
  profileDosPrompt: '',
  profileDontsPrompt: '',
  profileCustomPrompt: '',
  isConfigured: false,
};

export const PROVIDER_PRESETS = API_PROVIDER_PRESETS;
const PI_AI_CURATED: Record<string, { piProvider: string; pick: string[] }> = PI_AI_CURATED_PRESETS;

// Cached dynamic presets — populated once by async import.
let cachedDynamicPresets: typeof PROVIDER_PRESETS | null = null;

/**
 * Build model presets dynamically from pi-ai registry.
 * Returns PROVIDER_PRESETS with models arrays replaced by registry data where available.
 * Uses async import() because pi-ai is ESM-only.
 */
export async function getPiAiModelPresets(): Promise<typeof PROVIDER_PRESETS> {
  if (cachedDynamicPresets) return cachedDynamicPresets;

  try {
    const { getModels } = (await import('@mariozechner/pi-ai')) as {
      getModels: (provider: string) => Array<{ id: string; name: string }> | undefined;
    };

    const result = { ...PROVIDER_PRESETS } as Record<
      string,
      (typeof PROVIDER_PRESETS)[keyof typeof PROVIDER_PRESETS]
    >;

    for (const [providerKey, curated] of Object.entries(PI_AI_CURATED)) {
      const preset = PROVIDER_PRESETS[providerKey as keyof typeof PROVIDER_PRESETS];
      if (!preset) continue;

      const registryModels = getModels(curated.piProvider);
      if (!registryModels || registryModels.length === 0) continue;

      const registryIds = new Set(registryModels.map((m) => m.id));
      const picked = curated.pick
        .filter((id) => registryIds.has(id))
        .map((id) => {
          const reg = registryModels.find((m) => m.id === id);
          return { id, name: reg?.name || id };
        });

      if (picked.length > 0) {
        result[providerKey] = { ...preset, models: picked };
      }
    }

    cachedDynamicPresets = result as unknown as typeof PROVIDER_PRESETS;
    return cachedDynamicPresets;
  } catch (err) {
    logWarn('[ConfigStore] Failed to load pi-ai model presets, using hardcoded fallback:', err);
    return PROVIDER_PRESETS;
  }
}

const PROFILE_KEYS: ProviderProfileKey[] = [
  'anthropic',
  'openai',
  'gemini',
  'ollama',
  'custom:anthropic',
  'custom:openai',
  'custom:gemini',
];
const VALID_THEMES: AppTheme[] = ['dark', 'light', 'system'];

function isProviderType(value: unknown): value is ProviderType {
  return (
    value === 'anthropic' ||
    value === 'custom' ||
    value === 'openai' ||
    value === 'gemini' ||
    value === 'ollama'
  );
}

function isCustomProtocol(value: unknown): value is CustomProtocolType {
  return value === 'anthropic' || value === 'openai' || value === 'gemini';
}

function isProfileKey(value: unknown): value is ProviderProfileKey {
  return typeof value === 'string' && PROFILE_KEYS.includes(value as ProviderProfileKey);
}

function isAppTheme(value: unknown): value is AppTheme {
  return typeof value === 'string' && VALID_THEMES.includes(value as AppTheme);
}

function isMemoryModelRuntimeConfig(value: unknown): value is Partial<MemoryModelRuntimeConfig> {
  return typeof value === 'object' && value !== null;
}

function normalizeMemoryModelRuntimeConfig(
  raw: unknown,
  fallback: MemoryModelRuntimeConfig
): MemoryModelRuntimeConfig {
  const value = isMemoryModelRuntimeConfig(raw) ? raw : {};
  return {
    inheritFromActive: toBoolean(value.inheritFromActive, fallback.inheritFromActive),
    provider: isProviderType(value.provider) ? value.provider : fallback.provider,
    customProtocol: isCustomProtocol(value.customProtocol)
      ? value.customProtocol
      : fallback.customProtocol,
    apiKey: typeof value.apiKey === 'string' ? value.apiKey : fallback.apiKey,
    baseUrl: typeof value.baseUrl === 'string' ? value.baseUrl : fallback.baseUrl,
    model: typeof value.model === 'string' ? value.model : fallback.model,
    timeoutMs:
      typeof value.timeoutMs === 'number' && Number.isFinite(value.timeoutMs)
        ? Math.max(5000, Math.round(value.timeoutMs))
        : fallback.timeoutMs,
  };
}

function normalizeMemoryRuntimeConfig(raw: unknown): MemoryRuntimeConfig {
  const value =
    typeof raw === 'object' && raw !== null ? (raw as Partial<MemoryRuntimeConfig>) : {};
  return {
    llm: normalizeMemoryModelRuntimeConfig(value.llm, defaultConfig.memoryRuntime.llm),
    embedding: normalizeMemoryModelRuntimeConfig(
      value.embedding,
      defaultConfig.memoryRuntime.embedding
    ),
    useEmbedding: toBoolean(value.useEmbedding, defaultConfig.memoryRuntime.useEmbedding),
    maxNavSteps:
      typeof value.maxNavSteps === 'number' && Number.isFinite(value.maxNavSteps)
        ? Math.max(0, Math.min(4, Math.round(value.maxNavSteps)))
        : defaultConfig.memoryRuntime.maxNavSteps,
    ingestionConcurrency:
      typeof value.ingestionConcurrency === 'number' && Number.isFinite(value.ingestionConcurrency)
        ? Math.max(1, Math.min(16, Math.round(value.ingestionConcurrency)))
        : defaultConfig.memoryRuntime.ingestionConcurrency,
    storageRoot:
      typeof value.storageRoot === 'string'
        ? value.storageRoot
        : defaultConfig.memoryRuntime.storageRoot,
    evalEnabled: toBoolean(value.evalEnabled, defaultConfig.memoryRuntime.evalEnabled ?? false),
    evalWorkspaces: Array.isArray(value.evalWorkspaces)
      ? value.evalWorkspaces.filter((item): item is string => typeof item === 'string')
      : defaultConfig.memoryRuntime.evalWorkspaces,
    evalMaxRounds:
      typeof value.evalMaxRounds === 'number' && Number.isFinite(value.evalMaxRounds)
        ? Math.max(1, Math.min(100, Math.round(value.evalMaxRounds)))
        : defaultConfig.memoryRuntime.evalMaxRounds,
    evalArtifactsRoot:
      typeof value.evalArtifactsRoot === 'string'
        ? value.evalArtifactsRoot
        : defaultConfig.memoryRuntime.evalArtifactsRoot,
    promptIterationRounds:
      typeof value.promptIterationRounds === 'number' &&
      Number.isFinite(value.promptIterationRounds)
        ? Math.max(0, Math.min(10, Math.round(value.promptIterationRounds)))
        : defaultConfig.memoryRuntime.promptIterationRounds,
  };
}

function normalizeMeetingsRuntimeConfig(raw: unknown): MeetingsRuntimeConfig {
  const value =
    typeof raw === 'object' && raw !== null
      ? (raw as Partial<MeetingsRuntimeConfig> & {
          injectIntoChat?: boolean;
          transcriptionModel?: string;
        })
      : {};
  const delayOptions = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;
  const delay =
    delayOptions.find((option) => option === value.realtimeTranscriptionDelay) ??
    (value.transcriptionModel === 'whisper-1' || value.transcriptionModel === 'gpt-4o-transcribe'
      ? 'low'
      : defaultConfig.meetingsRuntime.realtimeTranscriptionDelay);
  // Migrate legacy injectIntoChat → allowChatReference
  const allowChatReference =
    value.allowChatReference !== undefined
      ? toBoolean(value.allowChatReference, defaultConfig.meetingsRuntime.allowChatReference)
      : value.injectIntoChat !== undefined
        ? toBoolean(value.injectIntoChat, defaultConfig.meetingsRuntime.allowChatReference)
        : defaultConfig.meetingsRuntime.allowChatReference;
  return {
    realtimeTranscriptionDelay: delay,
    allowChatReference,
    ingestIntoGlobalMemory: toBoolean(
      value.ingestIntoGlobalMemory,
      defaultConfig.meetingsRuntime.ingestIntoGlobalMemory
    ),
    recentMeetingCount:
      typeof value.recentMeetingCount === 'number' && Number.isFinite(value.recentMeetingCount)
        ? Math.max(0, Math.min(20, Math.round(value.recentMeetingCount)))
        : defaultConfig.meetingsRuntime.recentMeetingCount,
    processDetectEnabled: toBoolean(
      value.processDetectEnabled,
      defaultConfig.meetingsRuntime.processDetectEnabled
    ),
    storageRoot:
      typeof value.storageRoot === 'string'
        ? value.storageRoot
        : defaultConfig.meetingsRuntime.storageRoot,
    liveAssistInstructions:
      typeof value.liveAssistInstructions === 'string'
        ? value.liveAssistInstructions
        : (defaultConfig.meetingsRuntime.liveAssistInstructions ?? ''),
    liveAssistIntervalMs:
      typeof value.liveAssistIntervalMs === 'number' && Number.isFinite(value.liveAssistIntervalMs)
        ? Math.max(30_000, Math.min(300_000, Math.round(value.liveAssistIntervalMs)))
        : (defaultConfig.meetingsRuntime.liveAssistIntervalMs ?? 90_000),
  };
}

function profileKeyFromProvider(
  provider: ProviderType,
  customProtocol: CustomProtocolType = 'anthropic'
): ProviderProfileKey {
  if (provider !== 'custom') {
    return provider;
  }
  if (customProtocol === 'openai') {
    return 'custom:openai';
  }
  if (customProtocol === 'gemini') {
    return 'custom:gemini';
  }
  return 'custom:anthropic';
}

function profileKeyToProvider(profileKey: ProviderProfileKey): {
  provider: ProviderType;
  customProtocol: CustomProtocolType;
} {
  if (profileKey === 'custom:openai') {
    return { provider: 'custom', customProtocol: 'openai' };
  }
  if (profileKey === 'custom:gemini') {
    return { provider: 'custom', customProtocol: 'gemini' };
  }
  if (profileKey === 'custom:anthropic') {
    return { provider: 'custom', customProtocol: 'anthropic' };
  }
  if (profileKey === 'openai') {
    return { provider: 'openai', customProtocol: 'openai' };
  }
  if (profileKey === 'gemini') {
    return { provider: 'gemini', customProtocol: 'gemini' };
  }
  if (profileKey === 'ollama') {
    return { provider: 'ollama', customProtocol: 'openai' };
  }
  return { provider: profileKey, customProtocol: 'anthropic' };
}

function toBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function toNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function nowISO(): string {
  return new Date().toISOString();
}

function normalizeCustomProtocol(
  value: CustomProtocolType | undefined,
  fallback: CustomProtocolType = 'anthropic'
): CustomProtocolType {
  if (value === 'openai' || value === 'gemini' || value === 'anthropic') {
    return value;
  }
  return fallback;
}

function defaultProtocolForProvider(provider: ProviderType): CustomProtocolType {
  if (provider === 'openai' || provider === 'ollama') {
    return 'openai';
  }
  if (provider === 'gemini') {
    return 'gemini';
  }
  return 'anthropic';
}

export class ConfigStore {
  private store: Store<AppConfig>;

  constructor() {
    const storeOptions: StoreOptions<AppConfig> & { projectName?: string } = {
      name: 'config',
      projectName: 'york-ie',
      defaults: defaultConfig,
    };

    // Cast to satisfy the Record<string, unknown> constraint of the encrypted store utility;
    // AppConfig is a structurally compatible object type at runtime.
    type AppConfigRecord = AppConfig & Record<string, unknown>;
    this.store = createEncryptedStoreWithKeyRotation<AppConfigRecord>({
      stableKey: 'york-ie-config-stable-v1',
      legacyKeys: [
        'york-ie-config-v1',
        ...getLegacyDerivedKeyHexes({
          moduleDirname: __dirname,
          stableSeed: 'york-ie-config-stable-v1',
          legacySeed: 'york-ie-config-v1',
          salt: 'york-ie-config-salt',
        }),
      ],
      storeOptions: storeOptions as StoreOptions<AppConfigRecord> & { projectName?: string },
      logPrefix: '[ConfigStore]',
      log,
      warn: logWarn,
    }) as unknown as Store<AppConfig>;
    this.ensureNormalized();
  }

  private ensureNormalized(): void {
    this.saveConfig(this.store.store as Partial<AppConfig>);
  }

  /**
   * Auto-fix model IDs that don't match pi-ai registry format.
   * Non-destructive: only applies known safe transformations at read time.
   */
  private normalizeModelIds(config: AppConfig): void {
    // Fix legacy "gemini/gemini-*" → "gemini-*" for gemini profiles
    // (pi-ai google provider uses bare model IDs, not prefixed)
    for (const key of ['gemini', 'custom:gemini'] as const) {
      const profile = config.profiles?.[key];
      if (profile?.model?.startsWith('gemini/')) {
        profile.model = profile.model.slice('gemini/'.length);
      }
    }
    // Fix York Gemini proxy baseUrl: /gemini → /gemini/v1beta (pi-ai omits apiVersion)
    const rewriteGeminiProxyBase = (url: string | undefined): string | undefined => {
      if (!url) return url;
      const trimmed = url.replace(/\/+$/, '');
      if (/\/gemini$/i.test(trimmed)) {
        return `${trimmed}/v1beta`;
      }
      return url;
    };
    for (const key of ['gemini', 'custom:gemini'] as const) {
      const profile = config.profiles?.[key];
      if (profile?.baseUrl) {
        const next = rewriteGeminiProxyBase(profile.baseUrl);
        if (next) profile.baseUrl = next;
      }
    }
    if (config.baseUrl) {
      const next = rewriteGeminiProxyBase(config.baseUrl);
      if (next) config.baseUrl = next;
    }
    // Also fix the flat model field (legacy compat)
    if (config.model?.startsWith('gemini/')) {
      config.model = config.model.slice('gemini/'.length);
    }
    // Retired Gemini models → current GA IDs
    const retireGeminiModel = (model: string | undefined): string | undefined => {
      if (!model) return model;
      const map: Record<string, string> = {
        'gemini-3.1-flash-lite-preview': 'gemini-3.1-flash-lite',
        'google/gemini-3.1-flash-lite-preview': 'google/gemini-3.1-flash-lite',
        'gemini-2.5-flash': 'gemini-3.6-flash',
        'google/gemini-2.5-flash': 'google/gemini-3.6-flash',
        'gemini-2.5-pro': 'gemini-3.1-pro-preview',
        'google/gemini-2.5-pro': 'google/gemini-3.1-pro-preview',
        'gemini-3-flash-preview': 'gemini-3.6-flash',
        'google/gemini-3-flash-preview': 'google/gemini-3.6-flash',
      };
      return map[model] || model;
    };
    if (config.model) {
      config.model = retireGeminiModel(config.model) || config.model;
    }
    for (const key of Object.keys(config.profiles || {}) as ProviderProfileKey[]) {
      const profile = config.profiles?.[key];
      if (profile?.model) {
        profile.model = retireGeminiModel(profile.model) || profile.model;
      }
    }
  }

  private getDefaultProfile(profileKey: ProviderProfileKey): ProviderProfile {
    const fallback = defaultProfiles[profileKey];
    return {
      apiKey: fallback.apiKey,
      baseUrl: fallback.baseUrl,
      model: fallback.model,
    };
  }

  private normalizeProfile(
    profileKey: ProviderProfileKey,
    profile: Partial<ProviderProfile> | undefined
  ): ProviderProfile {
    const fallback = this.getDefaultProfile(profileKey);
    const model =
      typeof profile?.model === 'string' && profile.model.trim()
        ? profile.model.trim()
        : fallback.model;
    const rawBaseUrl =
      typeof profile?.baseUrl === 'string' && profile.baseUrl.trim()
        ? profile.baseUrl.trim()
        : fallback.baseUrl;
    const baseUrl =
      profileKey === 'ollama' ? normalizeOllamaBaseUrl(rawBaseUrl) || fallback.baseUrl : rawBaseUrl;
    const result: ProviderProfile = {
      apiKey: typeof profile?.apiKey === 'string' ? profile.apiKey : '',
      baseUrl,
      model,
    };
    // Preserve optional numeric fields so callers don't silently lose user-set values
    assignOptionalPositiveNumber(result, 'contextWindow', profile?.contextWindow);
    assignOptionalPositiveNumber(result, 'maxTokens', profile?.maxTokens);
    const backendProvider = backendProviderForProfileKey(profileKey);
    if (backendProvider) {
      result.apiKey = BACKEND_PROXY_PLACEHOLDER_KEY;
      result.baseUrl = getBackendProxyBaseUrl(backendProvider);
    }
    return result;
  }

  private cloneProfiles(
    profiles: Partial<Record<ProviderProfileKey, ProviderProfile>> | undefined
  ): Record<ProviderProfileKey, ProviderProfile> {
    const cloned = {} as Record<ProviderProfileKey, ProviderProfile>;
    for (const key of PROFILE_KEYS) {
      cloned[key] = this.normalizeProfile(key, profiles?.[key]);
    }
    return cloned;
  }

  private normalizeLegacyProjection(raw: Partial<AppConfig>): {
    provider: ProviderType;
    customProtocol: CustomProtocolType;
    activeProfileKey: ProviderProfileKey;
    profiles: Record<ProviderProfileKey, ProviderProfile>;
    enableThinking: boolean;
  } {
    const provider = isProviderType(raw.provider) ? raw.provider : defaultConfig.provider;
    const customProtocol: CustomProtocolType = isCustomProtocol(raw.customProtocol)
      ? raw.customProtocol
      : defaultProtocolForProvider(provider);
    const derivedProfileKey = profileKeyFromProvider(provider, customProtocol);

    const hasAnyRawProfiles = Boolean(raw.profiles && Object.keys(raw.profiles).length > 0);
    const hasProfileUserData = PROFILE_KEYS.some((key) => {
      const rawProfile = raw.profiles?.[key];
      if (!rawProfile) {
        return false;
      }
      const fallback = this.getDefaultProfile(key);
      if (typeof rawProfile.apiKey === 'string' && rawProfile.apiKey.trim()) {
        return true;
      }
      if (
        typeof rawProfile.baseUrl === 'string' &&
        rawProfile.baseUrl.trim() &&
        rawProfile.baseUrl.trim() !== fallback.baseUrl
      ) {
        return true;
      }
      if (
        typeof rawProfile.model === 'string' &&
        rawProfile.model.trim() &&
        rawProfile.model.trim() !== fallback.model
      ) {
        return true;
      }
      return false;
    });
    const shouldUseLegacyProjection = !hasAnyRawProfiles || !hasProfileUserData;

    let activeProfileKey: ProviderProfileKey = shouldUseLegacyProjection
      ? derivedProfileKey
      : isProfileKey(raw.activeProfileKey)
        ? raw.activeProfileKey
        : derivedProfileKey;

    const profiles = this.cloneProfiles(raw.profiles);
    const rawProviderRetired =
      typeof raw.provider === 'string' && LEGACY_PROVIDER_IDS.has(raw.provider);
    const hasLegacyProjection =
      !rawProviderRetired &&
      (typeof raw.apiKey === 'string' ||
        typeof raw.baseUrl === 'string' ||
        typeof raw.model === 'string');

    if (shouldUseLegacyProjection && hasLegacyProjection) {
      profiles[derivedProfileKey] = this.normalizeProfile(derivedProfileKey, {
        apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
        baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : undefined,
        model: typeof raw.model === 'string' ? raw.model : undefined,
      });
      activeProfileKey = derivedProfileKey;
    }

    if (
      activeProfileKey === 'custom:openai' &&
      isOllamaLegacyCustomOpenAIConfig({
        provider,
        customProtocol,
        baseUrl: profiles['custom:openai']?.baseUrl,
      })
    ) {
      profiles.ollama = this.normalizeProfile('ollama', profiles['custom:openai']);
    }

    if (!profiles[activeProfileKey]) {
      activeProfileKey = derivedProfileKey;
    }

    return {
      provider,
      customProtocol,
      activeProfileKey,
      profiles,
      enableThinking: toBoolean(raw.enableThinking, defaultConfig.enableThinking),
    };
  }

  private projectFromConfigSet(configSet: ApiConfigSet): {
    provider: ProviderType;
    customProtocol: CustomProtocolType;
    activeProfileKey: ProviderProfileKey;
    profiles: Record<ProviderProfileKey, ProviderProfile>;
    apiKey: string;
    baseUrl?: string;
    model: string;
    contextWindow?: number;
    maxTokens?: number;
    enableThinking: boolean;
  } {
    const profiles = this.cloneProfiles(configSet.profiles);
    const activeProfileKey = isProfileKey(configSet.activeProfileKey)
      ? configSet.activeProfileKey
      : profileKeyFromProvider(configSet.provider, configSet.customProtocol);
    const activeProfile = profiles[activeProfileKey] || this.getDefaultProfile(activeProfileKey);

    return {
      provider: configSet.provider,
      customProtocol: configSet.customProtocol,
      activeProfileKey,
      profiles,
      apiKey: activeProfile.apiKey,
      baseUrl: activeProfile.baseUrl,
      model: activeProfile.model,
      contextWindow: activeProfile.contextWindow,
      maxTokens: activeProfile.maxTokens,
      enableThinking: toBoolean(configSet.enableThinking, false),
    };
  }

  private normalizeConfigSet(
    rawSet: Partial<ApiConfigSet> | undefined,
    fallback: {
      id: string;
      name: string;
      provider: ProviderType;
      customProtocol: CustomProtocolType;
      activeProfileKey: ProviderProfileKey;
      profiles: Record<ProviderProfileKey, ProviderProfile>;
      enableThinking: boolean;
      isSystem?: boolean;
    }
  ): ApiConfigSet {
    const provider = isProviderType(rawSet?.provider) ? rawSet.provider : fallback.provider;
    const customProtocol: CustomProtocolType = isCustomProtocol(rawSet?.customProtocol)
      ? rawSet.customProtocol
      : defaultProtocolForProvider(provider);

    const derivedProfileKey = profileKeyFromProvider(provider, customProtocol);
    const activeProfileKey = isProfileKey(rawSet?.activeProfileKey)
      ? rawSet.activeProfileKey
      : fallback.activeProfileKey || derivedProfileKey;

    const profiles = this.cloneProfiles(rawSet?.profiles || fallback.profiles);

    if (!profiles[activeProfileKey]) {
      profiles[activeProfileKey] = this.getDefaultProfile(activeProfileKey);
    }

    const id = toNonEmptyString(rawSet?.id) || fallback.id;
    const name = toNonEmptyString(rawSet?.name) || fallback.name;
    const updatedAt = toNonEmptyString(rawSet?.updatedAt) || nowISO();

    return {
      id,
      name,
      isSystem: toBoolean(rawSet?.isSystem, Boolean(fallback.isSystem)),
      provider,
      customProtocol,
      activeProfileKey,
      profiles,
      enableThinking: toBoolean(rawSet?.enableThinking, fallback.enableThinking),
      updatedAt,
    };
  }

  private makeDefaultConfigSetFromLegacy(legacy: {
    provider: ProviderType;
    customProtocol: CustomProtocolType;
    activeProfileKey: ProviderProfileKey;
    profiles: Record<ProviderProfileKey, ProviderProfile>;
    enableThinking: boolean;
  }): ApiConfigSet {
    return this.normalizeConfigSet(
      {
        id: DEFAULT_CONFIG_SET_ID,
        name: defaultConfigSet.name,
        isSystem: true,
        provider: legacy.provider,
        customProtocol: legacy.customProtocol,
        activeProfileKey: legacy.activeProfileKey,
        profiles: legacy.profiles,
        enableThinking: legacy.enableThinking,
        updatedAt: nowISO(),
      },
      {
        id: DEFAULT_CONFIG_SET_ID,
        name: defaultConfigSet.name,
        isSystem: true,
        provider: legacy.provider,
        customProtocol: legacy.customProtocol,
        activeProfileKey: legacy.activeProfileKey,
        profiles: legacy.profiles,
        enableThinking: legacy.enableThinking,
      }
    );
  }

  private normalizeConfigSets(
    rawSets: unknown,
    legacy: {
      provider: ProviderType;
      customProtocol: CustomProtocolType;
      activeProfileKey: ProviderProfileKey;
      profiles: Record<ProviderProfileKey, ProviderProfile>;
      enableThinking: boolean;
    }
  ): ApiConfigSet[] {
    const list = Array.isArray(rawSets) ? rawSets : [];
    if (list.length === 0) {
      return [this.makeDefaultConfigSetFromLegacy(legacy)];
    }

    const normalized: ApiConfigSet[] = [];
    const usedIds = new Set<string>();

    for (let index = 0; index < list.length; index += 1) {
      const rawSet = (list[index] || {}) as Partial<ApiConfigSet>;
      const seedId = toNonEmptyString(rawSet.id) || `set-${index + 1}`;
      let nextId = seedId;
      let suffix = 2;
      while (usedIds.has(nextId)) {
        nextId = `${seedId}-${suffix}`;
        suffix += 1;
      }
      usedIds.add(nextId);

      const normalizedSet = this.normalizeConfigSet(rawSet, {
        id: nextId,
        name: toNonEmptyString(rawSet.name) || `Profile ${index + 1}`,
        provider: legacy.provider,
        customProtocol: legacy.customProtocol,
        activeProfileKey: legacy.activeProfileKey,
        profiles: legacy.profiles,
        enableThinking: legacy.enableThinking,
        isSystem: Boolean(rawSet.isSystem),
      });
      normalizedSet.id = nextId;
      normalized.push(normalizedSet);
    }

    const hasSystemSet = normalized.some((set) => set.isSystem);
    if (!hasSystemSet) {
      normalized.unshift(this.makeDefaultConfigSetFromLegacy(legacy));
    }

    return normalized;
  }

  private hasLegacySignal(legacy: {
    provider: ProviderType;
    customProtocol: CustomProtocolType;
    activeProfileKey: ProviderProfileKey;
    profiles: Record<ProviderProfileKey, ProviderProfile>;
    enableThinking: boolean;
  }): boolean {
    if (
      legacy.provider !== defaultConfig.provider ||
      legacy.customProtocol !== (defaultConfig.customProtocol || 'anthropic') ||
      legacy.activeProfileKey !== defaultConfig.activeProfileKey ||
      legacy.enableThinking !== defaultConfig.enableThinking
    ) {
      return true;
    }

    const activeProfile = legacy.profiles[legacy.activeProfileKey];
    const fallbackActive = this.getDefaultProfile(legacy.activeProfileKey);
    return Boolean(
      activeProfile.apiKey.trim() ||
      (activeProfile.baseUrl || '') !== (fallbackActive.baseUrl || '') ||
      activeProfile.model !== fallbackActive.model
    );
  }

  private shouldPreferLegacyConfigSetProjection(
    normalizedSets: ApiConfigSet[],
    legacy: {
      provider: ProviderType;
      customProtocol: CustomProtocolType;
      activeProfileKey: ProviderProfileKey;
      profiles: Record<ProviderProfileKey, ProviderProfile>;
      enableThinking: boolean;
    }
  ): boolean {
    if (!this.hasLegacySignal(legacy)) {
      return false;
    }
    if (normalizedSets.length !== 1) {
      return false;
    }

    const onlySet = normalizedSets[0];
    if (!(onlySet.id === DEFAULT_CONFIG_SET_ID && onlySet.isSystem)) {
      return false;
    }

    const projected = this.projectFromConfigSet(onlySet);
    const legacyActive = legacy.profiles[legacy.activeProfileKey];
    return !(
      projected.provider === legacy.provider &&
      projected.customProtocol === legacy.customProtocol &&
      projected.activeProfileKey === legacy.activeProfileKey &&
      projected.enableThinking === legacy.enableThinking &&
      projected.apiKey === legacyActive.apiKey &&
      (projected.baseUrl || '') === (legacyActive.baseUrl || '') &&
      projected.model === legacyActive.model
    );
  }

  private normalizeConfig(rawConfig: Partial<AppConfig> | undefined): AppConfig {
    const raw = rawConfig || {};
    const legacy = this.normalizeLegacyProjection(raw);
    const normalizedFromRaw = this.normalizeConfigSets(raw.configSets, legacy);
    const configSets = this.shouldPreferLegacyConfigSetProjection(normalizedFromRaw, legacy)
      ? [this.makeDefaultConfigSetFromLegacy(legacy)]
      : normalizedFromRaw;

    const requestedActiveSetId = toNonEmptyString(raw.activeConfigSetId);
    const activeConfigSetId = configSets.some((set) => set.id === requestedActiveSetId)
      ? (requestedActiveSetId as string)
      : configSets[0].id;

    const activeConfigSet = configSets.find((set) => set.id === activeConfigSetId) || configSets[0];
    const projected = this.projectFromConfigSet(activeConfigSet);

    let subagent: SubagentConfig | undefined;
    let subagentConfigError: string | undefined;
    try {
      subagent = normalizeSubagentConfig(raw.subagent);
    } catch (error) {
      subagentConfigError = error instanceof Error ? error.message : String(error);
    }

    const result: AppConfig = {
      provider: projected.provider,
      customProtocol: projected.customProtocol,
      apiKey: projected.apiKey,
      baseUrl: projected.baseUrl,
      model: projected.model,
      activeProfileKey: projected.activeProfileKey,
      profiles: projected.profiles,
      activeConfigSetId,
      configSets,
      agentCliPath:
        typeof raw.agentCliPath === 'string' ? raw.agentCliPath : defaultConfig.agentCliPath,
      defaultWorkdir:
        typeof raw.defaultWorkdir === 'string' ? raw.defaultWorkdir : defaultConfig.defaultWorkdir,
      globalSkillsPath:
        typeof raw.globalSkillsPath === 'string'
          ? raw.globalSkillsPath
          : defaultConfig.globalSkillsPath,
      enableDevLogs: toBoolean(raw.enableDevLogs, defaultConfig.enableDevLogs),
      multiWindowChat: toBoolean(raw.multiWindowChat, defaultConfig.multiWindowChat),
      chatPopoutBounds: normalizeChatPopoutBoundsConfig(raw.chatPopoutBounds),
      theme: isAppTheme(raw.theme) ? raw.theme : defaultConfig.theme,
      screenSnapShortcut:
        raw.screenSnapShortcut === null || typeof raw.screenSnapShortcut === 'string'
          ? raw.screenSnapShortcut
          : defaultConfig.screenSnapShortcut,
      screenSnapWiggle:
        typeof raw.screenSnapWiggle === 'boolean'
          ? raw.screenSnapWiggle
          : defaultConfig.screenSnapWiggle,
      screenSnapMode:
        raw.screenSnapMode === 'chat' || raw.screenSnapMode === 'write'
          ? raw.screenSnapMode
          : defaultConfig.screenSnapMode,
      sandboxEnabled: toBoolean(raw.sandboxEnabled, defaultConfig.sandboxEnabled),
      memoryEnabled: toBoolean(raw.memoryEnabled, defaultConfig.memoryEnabled),
      superContextMode:
        raw.superContextMode === 'off' ||
        raw.superContextMode === 'always' ||
        raw.superContextMode === 'cold_intent'
          ? raw.superContextMode
          : defaultConfig.superContextMode,
      mcpWriteAccessEnabled: toBoolean(
        raw.mcpWriteAccessEnabled,
        defaultConfig.mcpWriteAccessEnabled
      ),
      memoryRuntime: normalizeMemoryRuntimeConfig(raw.memoryRuntime),
      typesafeApiKey:
        typeof raw.typesafeApiKey === 'string' ? raw.typesafeApiKey : defaultConfig.typesafeApiKey,
      jevEnabled: toBoolean(raw.jevEnabled, defaultConfig.jevEnabled),
      meetingsEnabled: toBoolean(raw.meetingsEnabled, defaultConfig.meetingsEnabled),
      meetingsRuntime: normalizeMeetingsRuntimeConfig(raw.meetingsRuntime),
      matterEnabled: toBoolean(
        raw.matterEnabled ??
          (typeof raw.matterRuntime === 'object' &&
          raw.matterRuntime !== null &&
          'enabled' in raw.matterRuntime
            ? (raw.matterRuntime as { enabled?: boolean }).enabled
            : undefined),
        defaultConfig.matterEnabled
      ),
      matterRuntime: (() => {
        const normalized = normalizeMatterRuntimeConfig(raw.matterRuntime);
        const enabled = toBoolean(
          raw.matterEnabled ?? normalized.enabled,
          defaultConfig.matterEnabled
        );
        return { ...normalized, enabled };
      })(),
      loopsRuntime: normalizeLoopsRuntimeConfig(raw.loopsRuntime),
      voiceControl: normalizeVoiceControlConfig(raw.voiceControl),
      voiceButtons: normalizeVoiceButtonsConfig(raw.voiceButtons),
      subagent,
      ...(subagentConfigError ? { subagentConfigError } : {}),
      enableThinking: projected.enableThinking,
      desktopNotificationsEnabled: toBoolean(
        raw.desktopNotificationsEnabled,
        defaultConfig.desktopNotificationsEnabled
      ),
      slackNotificationsEnabled: toBoolean(
        raw.slackNotificationsEnabled,
        defaultConfig.slackNotificationsEnabled
      ),
      autoModelPreference: normalizeAutoModelPreference(raw.autoModelPreference),
      profileDosPrompt:
        typeof raw.profileDosPrompt === 'string'
          ? raw.profileDosPrompt
          : defaultConfig.profileDosPrompt,
      profileDontsPrompt:
        typeof raw.profileDontsPrompt === 'string'
          ? raw.profileDontsPrompt
          : defaultConfig.profileDontsPrompt,
      profileCustomPrompt:
        typeof raw.profileCustomPrompt === 'string'
          ? raw.profileCustomPrompt
          : defaultConfig.profileCustomPrompt,
      isConfigured: toBoolean(raw.isConfigured, defaultConfig.isConfigured),
    };
    assignOptionalPositiveNumber(result, 'contextWindow', projected.contextWindow);
    assignOptionalPositiveNumber(result, 'maxTokens', projected.maxTokens);
    this.normalizeModelIds(result);
    return result;
  }

  private cloneConfigSet(configSet: ApiConfigSet): ApiConfigSet {
    return {
      ...configSet,
      profiles: this.cloneProfiles(configSet.profiles),
      updatedAt: toNonEmptyString(configSet.updatedAt) || nowISO(),
    };
  }

  private saveConfig(config: Partial<AppConfig>): void {
    const { subagent, subagentConfigError, ...rest } = this.normalizeConfig(config);
    // Merge other fields while preserving the invalid persisted subagent for repair.
    this.store.set({
      ...rest,
      ...(config.subagentConfigError || subagentConfigError ? {} : { subagent }),
    });
  }

  private composeProjectedConfig(
    base: AppConfig,
    nextConfigSets: ApiConfigSet[],
    requestedActiveConfigSetId: string
  ): AppConfig {
    const activeConfigSet =
      nextConfigSets.find((set) => set.id === requestedActiveConfigSetId) || nextConfigSets[0];
    const projected = this.projectFromConfigSet(activeConfigSet);
    const result: AppConfig = {
      ...base,
      provider: projected.provider,
      customProtocol: projected.customProtocol,
      apiKey: projected.apiKey,
      baseUrl: projected.baseUrl,
      model: projected.model,
      activeProfileKey: projected.activeProfileKey,
      profiles: projected.profiles,
      enableThinking: projected.enableThinking,
      activeConfigSetId: activeConfigSet.id,
      configSets: nextConfigSets,
    };
    // Clear rather than leave stale: `...base` can carry the previous set's value.
    assignOptionalPositiveNumber(result, 'contextWindow', projected.contextWindow);
    assignOptionalPositiveNumber(result, 'maxTokens', projected.maxTokens);
    return result;
  }

  private buildUniqueConfigSetName(
    name: string,
    existingSets: ApiConfigSet[],
    excludeId?: string
  ): string {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new Error('Config set name is required');
    }

    const usedNames = new Set(
      existingSets.filter((set) => set.id !== excludeId).map((set) => set.name)
    );

    if (!usedNames.has(trimmed)) {
      return trimmed;
    }

    let suffix = 2;
    let candidate = `${trimmed} (${suffix})`;
    while (usedNames.has(candidate) && suffix <= 100) {
      suffix += 1;
      candidate = `${trimmed} (${suffix})`;
    }
    return candidate;
  }

  private generateConfigSetId(existingSets: ApiConfigSet[]): ConfigSetId {
    let index = existingSets.length + 1;
    let candidate = `set-${index}`;
    const used = new Set(existingSets.map((set) => set.id));
    while (used.has(candidate)) {
      index += 1;
      candidate = `set-${index}`;
    }
    return candidate;
  }

  private buildBlankConfigSet(payload: {
    id: ConfigSetId;
    name: string;
    provider: ProviderType;
    customProtocol: CustomProtocolType;
  }): ApiConfigSet {
    const activeProfileKey = profileKeyFromProvider(payload.provider, payload.customProtocol);
    const profiles = this.cloneProfiles(undefined);
    const defaultProfile = this.getDefaultProfile(activeProfileKey);
    profiles[activeProfileKey] = this.normalizeProfile(activeProfileKey, {
      apiKey: '',
      baseUrl: defaultProfile.baseUrl,
      model: defaultProfile.model,
    });

    return {
      id: payload.id,
      name: payload.name,
      isSystem: false,
      provider: payload.provider,
      customProtocol: payload.customProtocol,
      activeProfileKey,
      profiles,
      enableThinking: false,
      updatedAt: nowISO(),
    };
  }

  /**
   * Get all config
   */
  getAll(): AppConfig {
    return this.normalizeConfig(this.store.store as Partial<AppConfig>);
  }

  /**
   * Get a specific config value
   */
  get<K extends keyof AppConfig>(key: K): AppConfig[K] {
    if (DIRECT_READ_KEYS.has(key)) {
      const rawValue = this.store.get(key as string) as AppConfig[K] | undefined;
      if (rawValue !== undefined) {
        // Per-field guards: reject raw values that fail type/range checks
        if (key === 'provider' && !isProviderType(rawValue)) {
          return defaultConfig[key];
        }
        if (key === 'customProtocol' && !isCustomProtocol(rawValue)) {
          return defaultConfig[key];
        }
        if (key === 'activeProfileKey' && !isProfileKey(rawValue)) {
          return defaultConfig[key];
        }
        if (key === 'theme' && !isAppTheme(rawValue)) {
          return defaultConfig[key];
        }
        if (key === 'autoModelPreference' && !isAutoModelPreference(rawValue)) {
          return defaultConfig[key];
        }
        if (
          (key === 'enableDevLogs' ||
            key === 'multiWindowChat' ||
            key === 'sandboxEnabled' ||
            key === 'memoryEnabled' ||
            key === 'mcpWriteAccessEnabled' ||
            key === 'meetingsEnabled' ||
            key === 'enableThinking' ||
            key === 'desktopNotificationsEnabled' ||
            key === 'slackNotificationsEnabled' ||
            key === 'isConfigured') &&
          typeof rawValue !== 'boolean'
        ) {
          return defaultConfig[key];
        }
        return rawValue;
      }
      return defaultConfig[key];
    }
    return this.getAll()[key];
  }

  /**
   * Set a specific config value
   */
  set<K extends keyof AppConfig>(key: K, value: AppConfig[K]): void {
    this.update({ [key]: value } as Partial<AppConfig>);
  }

  /**
   * Create a new named config set.
   * - mode=blank: create a fresh set from current provider/protocol defaults
   * - mode=clone: clone current/selected set
   */
  createSet(payload: CreateConfigSetPayload): AppConfig {
    const current = this.getAll();
    if (current.configSets.length >= MAX_CONFIG_SET_COUNT) {
      throw new Error(`Config set limit reached: max ${MAX_CONFIG_SET_COUNT}`);
    }

    const id = this.generateConfigSetId(current.configSets);
    const name = this.buildUniqueConfigSetName(payload.name, current.configSets);
    const mode: CreateSetMode = payload.mode === 'blank' ? 'blank' : 'clone';
    let newSet: ApiConfigSet;

    if (mode === 'blank') {
      const activeSet =
        current.configSets.find((set) => set.id === current.activeConfigSetId) ||
        current.configSets[0];
      const seedProvider = activeSet?.provider || current.provider;
      const seedProtocol: CustomProtocolType = normalizeCustomProtocol(
        activeSet?.customProtocol,
        defaultProtocolForProvider(seedProvider)
      );
      newSet = this.buildBlankConfigSet({
        id,
        name,
        provider: seedProvider,
        customProtocol: seedProtocol,
      });
    } else {
      const source =
        current.configSets.find((set) => set.id === payload.fromSetId) ||
        current.configSets.find((set) => set.id === current.activeConfigSetId) ||
        current.configSets[0];

      if (!source) {
        throw new Error('Config set clone source not found');
      }

      const cloned = this.cloneConfigSet(source);
      newSet = {
        ...cloned,
        id,
        name,
        isSystem: false,
        updatedAt: nowISO(),
      };
    }

    this.saveConfig({
      ...this.composeProjectedConfig(current, [...current.configSets, newSet], id),
    } as AppConfig);

    return this.getAll();
  }

  renameSet(payload: { id: string; name: string }): AppConfig {
    const current = this.getAll();
    const target = current.configSets.find((set) => set.id === payload.id);
    if (!target) {
      throw new Error('Config set not found');
    }

    const nextName = this.buildUniqueConfigSetName(payload.name, current.configSets, payload.id);
    const nextSets = current.configSets.map((set) => {
      if (set.id !== payload.id) {
        return this.cloneConfigSet(set);
      }
      return {
        ...this.cloneConfigSet(set),
        name: nextName,
        updatedAt: nowISO(),
      };
    });

    this.saveConfig(this.composeProjectedConfig(current, nextSets, current.activeConfigSetId));

    return this.getAll();
  }

  deleteSet(payload: { id: string }): AppConfig {
    const current = this.getAll();
    const target = current.configSets.find((set) => set.id === payload.id);
    if (!target) {
      throw new Error('Config set not found');
    }
    if (target.isSystem) {
      throw new Error('System config set cannot be deleted');
    }
    if (current.configSets.length <= 1) {
      throw new Error('At least one config set must be kept');
    }

    const nextSets = current.configSets
      .filter((set) => set.id !== payload.id)
      .map((set) => this.cloneConfigSet(set));

    const fallbackActive = nextSets.find((set) => set.isSystem)?.id || nextSets[0]?.id;
    const nextActiveConfigSetId =
      current.activeConfigSetId === payload.id ? fallbackActive : current.activeConfigSetId;

    this.saveConfig(this.composeProjectedConfig(current, nextSets, nextActiveConfigSetId));

    return this.getAll();
  }

  switchSet(payload: { id: string }): AppConfig {
    const current = this.getAll();
    if (!current.configSets.some((set) => set.id === payload.id)) {
      throw new Error('Config set not found');
    }

    this.saveConfig(this.composeProjectedConfig(current, current.configSets, payload.id));

    return this.getAll();
  }

  /**
   * Update multiple config values
   */
  update(updates: Partial<AppConfig>): void {
    const current = this.getAll();
    let nextConfigSets = current.configSets.map((set) => this.cloneConfigSet(set));

    if (Array.isArray(updates.configSets) && updates.configSets.length > 0) {
      const normalizedSets = this.normalizeConfigSets(updates.configSets, {
        provider: current.provider,
        customProtocol: normalizeCustomProtocol(
          current.customProtocol,
          defaultProtocolForProvider(current.provider)
        ),
        activeProfileKey: current.activeProfileKey,
        profiles: this.cloneProfiles(current.profiles),
        enableThinking: current.enableThinking,
      });
      nextConfigSets = normalizedSets;
    }

    const requestedActiveConfigSetId =
      toNonEmptyString(updates.activeConfigSetId) || current.activeConfigSetId;
    const activeConfigSetId = nextConfigSets.some((set) => set.id === requestedActiveConfigSetId)
      ? requestedActiveConfigSetId
      : nextConfigSets[0].id;

    const targetIndex = nextConfigSets.findIndex((set) => set.id === activeConfigSetId);
    const targetSet =
      targetIndex >= 0
        ? this.cloneConfigSet(nextConfigSets[targetIndex])
        : this.cloneConfigSet(nextConfigSets[0]);

    const nextProfiles = this.cloneProfiles(targetSet.profiles);
    let nextActiveProfileKey = targetSet.activeProfileKey;
    let nextProvider = targetSet.provider;
    let nextCustomProtocol: CustomProtocolType = normalizeCustomProtocol(
      targetSet.customProtocol,
      defaultProtocolForProvider(targetSet.provider)
    );

    const mutatesActiveSet =
      updates.profiles !== undefined ||
      updates.activeProfileKey !== undefined ||
      updates.provider !== undefined ||
      updates.customProtocol !== undefined ||
      updates.apiKey !== undefined ||
      updates.baseUrl !== undefined ||
      updates.model !== undefined ||
      updates.enableThinking !== undefined;

    if (mutatesActiveSet) {
      if (updates.profiles) {
        for (const key of PROFILE_KEYS) {
          if (updates.profiles[key]) {
            nextProfiles[key] = this.normalizeProfile(key, updates.profiles[key]);
          }
        }
      }

      if (isProfileKey(updates.activeProfileKey)) {
        nextActiveProfileKey = updates.activeProfileKey;
        const fromProfile = profileKeyToProvider(nextActiveProfileKey);
        nextProvider = fromProfile.provider;
        nextCustomProtocol = fromProfile.customProtocol;
      }

      if (updates.provider || updates.customProtocol) {
        const requestedProvider = isProviderType(updates.provider)
          ? updates.provider
          : nextProvider;
        const requestedProtocol =
          requestedProvider === 'custom'
            ? isCustomProtocol(updates.customProtocol)
              ? updates.customProtocol
              : nextCustomProtocol
            : defaultProtocolForProvider(requestedProvider);
        nextActiveProfileKey = profileKeyFromProvider(requestedProvider, requestedProtocol);
        const fromProfile = profileKeyToProvider(nextActiveProfileKey);
        nextProvider = fromProfile.provider;
        nextCustomProtocol = fromProfile.customProtocol;
      }

      const nextActiveProfile = {
        ...nextProfiles[nextActiveProfileKey],
      };
      if (updates.apiKey !== undefined) {
        nextActiveProfile.apiKey = updates.apiKey;
      }
      if (updates.baseUrl !== undefined) {
        const baseUrl = updates.baseUrl?.trim();
        nextActiveProfile.baseUrl = baseUrl ?? '';
      }
      if (updates.model !== undefined) {
        const model = updates.model?.trim();
        nextActiveProfile.model = model ?? '';
      }
      nextProfiles[nextActiveProfileKey] = this.normalizeProfile(
        nextActiveProfileKey,
        nextActiveProfile
      );

      const updatedSet: ApiConfigSet = {
        ...targetSet,
        provider: nextProvider,
        customProtocol: nextCustomProtocol,
        activeProfileKey: nextActiveProfileKey,
        profiles: nextProfiles,
        enableThinking:
          updates.enableThinking !== undefined ? updates.enableThinking : targetSet.enableThinking,
        updatedAt: nowISO(),
      };

      if (targetIndex >= 0) {
        nextConfigSets[targetIndex] = updatedSet;
      }
    }

    const projectedConfig = this.composeProjectedConfig(current, nextConfigSets, activeConfigSetId);
    this.saveConfig({
      ...projectedConfig,
      agentCliPath:
        updates.agentCliPath !== undefined ? updates.agentCliPath : current.agentCliPath,
      defaultWorkdir:
        updates.defaultWorkdir !== undefined ? updates.defaultWorkdir : current.defaultWorkdir,
      globalSkillsPath:
        updates.globalSkillsPath !== undefined
          ? updates.globalSkillsPath
          : current.globalSkillsPath,
      enableDevLogs:
        updates.enableDevLogs !== undefined ? updates.enableDevLogs : current.enableDevLogs,
      multiWindowChat:
        updates.multiWindowChat !== undefined ? updates.multiWindowChat : current.multiWindowChat,
      chatPopoutBounds:
        updates.chatPopoutBounds !== undefined
          ? normalizeChatPopoutBoundsConfig(updates.chatPopoutBounds)
          : current.chatPopoutBounds,
      theme: updates.theme !== undefined ? updates.theme : current.theme,
      sandboxEnabled:
        updates.sandboxEnabled !== undefined ? updates.sandboxEnabled : current.sandboxEnabled,
      memoryEnabled:
        updates.memoryEnabled !== undefined ? updates.memoryEnabled : current.memoryEnabled,
      desktopNotificationsEnabled:
        updates.desktopNotificationsEnabled !== undefined
          ? Boolean(updates.desktopNotificationsEnabled)
          : current.desktopNotificationsEnabled,
      slackNotificationsEnabled:
        updates.slackNotificationsEnabled !== undefined
          ? Boolean(updates.slackNotificationsEnabled)
          : current.slackNotificationsEnabled,
      superContextMode:
        updates.superContextMode !== undefined
          ? updates.superContextMode
          : current.superContextMode,
      mcpWriteAccessEnabled:
        updates.mcpWriteAccessEnabled !== undefined
          ? updates.mcpWriteAccessEnabled
          : current.mcpWriteAccessEnabled,
      memoryRuntime:
        updates.memoryRuntime !== undefined
          ? normalizeMemoryRuntimeConfig(updates.memoryRuntime)
          : current.memoryRuntime,
      typesafeApiKey:
        updates.typesafeApiKey !== undefined ? updates.typesafeApiKey : current.typesafeApiKey,
      jevEnabled: updates.jevEnabled !== undefined ? updates.jevEnabled : current.jevEnabled,
      meetingsEnabled:
        updates.meetingsEnabled !== undefined ? updates.meetingsEnabled : current.meetingsEnabled,
      meetingsRuntime:
        updates.meetingsRuntime !== undefined
          ? normalizeMeetingsRuntimeConfig(updates.meetingsRuntime)
          : current.meetingsRuntime,
      matterEnabled:
        updates.matterEnabled !== undefined
          ? updates.matterEnabled
          : updates.matterRuntime !== undefined
            ? normalizeMatterRuntimeConfig(updates.matterRuntime).enabled
            : current.matterEnabled,
      matterRuntime: (() => {
        const base =
          updates.matterRuntime !== undefined
            ? normalizeMatterRuntimeConfig(updates.matterRuntime)
            : current.matterRuntime;
        const enabled = updates.matterEnabled !== undefined ? updates.matterEnabled : base.enabled;
        return { ...base, enabled };
      })(),
      loopsRuntime:
        updates.loopsRuntime !== undefined
          ? normalizeLoopsRuntimeConfig(updates.loopsRuntime)
          : normalizeLoopsRuntimeConfig(current.loopsRuntime),
      voiceControl:
        updates.voiceControl !== undefined
          ? normalizeVoiceControlConfig({
              ...normalizeVoiceControlConfig(current.voiceControl),
              ...updates.voiceControl,
            })
          : normalizeVoiceControlConfig(current.voiceControl),
      voiceButtons:
        updates.voiceButtons !== undefined
          ? normalizeVoiceButtonsConfig({
              ...normalizeVoiceButtonsConfig(current.voiceButtons),
              ...updates.voiceButtons,
            })
          : normalizeVoiceButtonsConfig(current.voiceButtons),
      autoModelPreference:
        updates.autoModelPreference !== undefined
          ? normalizeAutoModelPreference(updates.autoModelPreference)
          : current.autoModelPreference,
      profileDosPrompt:
        updates.profileDosPrompt !== undefined
          ? typeof updates.profileDosPrompt === 'string'
            ? updates.profileDosPrompt
            : current.profileDosPrompt
          : current.profileDosPrompt,
      profileDontsPrompt:
        updates.profileDontsPrompt !== undefined
          ? typeof updates.profileDontsPrompt === 'string'
            ? updates.profileDontsPrompt
            : current.profileDontsPrompt
          : current.profileDontsPrompt,
      profileCustomPrompt:
        updates.profileCustomPrompt !== undefined
          ? typeof updates.profileCustomPrompt === 'string'
            ? updates.profileCustomPrompt
            : current.profileCustomPrompt
          : current.profileCustomPrompt,
      screenSnapShortcut:
        updates.screenSnapShortcut !== undefined
          ? updates.screenSnapShortcut
          : current.screenSnapShortcut,
      screenSnapWiggle:
        updates.screenSnapWiggle !== undefined
          ? updates.screenSnapWiggle
          : current.screenSnapWiggle,
      screenSnapMode:
        updates.screenSnapMode !== undefined ? updates.screenSnapMode : current.screenSnapMode,
      subagent:
        updates.subagent === undefined
          ? current.subagent
          : normalizeSubagentConfig(updates.subagent),
      subagentConfigError: updates.subagent === undefined ? current.subagentConfigError : undefined,
      isConfigured:
        updates.isConfigured !== undefined ? updates.isConfigured : current.isConfigured,
    });
  }

  /**
   * Check if the app is configured (has API key)
   */
  isConfigured(): boolean {
    return this.hasAnyUsableCredentials(this.getAll());
  }

  private hasUsableCredentialsForProjection(projection: {
    provider: ProviderType;
    customProtocol?: CustomProtocolType;
    apiKey?: string;
    baseUrl?: string;
    model?: string;
  }): boolean {
    if (isBackendManagedProvider(projection.provider)) {
      return Boolean(projection.model?.trim());
    }
    if (projection.provider === 'ollama' && !projection.model?.trim()) {
      return false;
    }
    const apiKey = projection.apiKey?.trim();
    if (apiKey) {
      return true;
    }
    if (
      shouldAllowEmptyAnthropicApiKey({
        provider: projection.provider,
        customProtocol: projection.customProtocol,
        baseUrl: projection.baseUrl,
      })
    ) {
      return true;
    }
    if (
      shouldAllowEmptyGeminiApiKey({
        provider: projection.provider,
        customProtocol: projection.customProtocol,
        baseUrl: projection.baseUrl,
      })
    ) {
      return true;
    }
    if (
      shouldAllowEmptyOllamaApiKey({
        provider: projection.provider,
        customProtocol: projection.customProtocol,
        baseUrl: projection.baseUrl,
      })
    ) {
      return true;
    }
    const protocol: CustomProtocolType = normalizeCustomProtocol(
      projection.customProtocol,
      defaultProtocolForProvider(projection.provider)
    );
    if (!isOpenAIProvider({ provider: projection.provider, customProtocol: protocol })) {
      return false;
    }
    return (
      (projection.provider === 'ollama'
        ? resolveOllamaCredentials({
            provider: projection.provider,
            customProtocol: protocol,
            apiKey: projection.apiKey ?? '',
            baseUrl: projection.baseUrl,
          })
        : resolveOpenAICredentials({
            provider: projection.provider,
            customProtocol: protocol,
            apiKey: projection.apiKey ?? '',
            baseUrl: projection.baseUrl,
          })) !== null
    );
  }

  hasUsableCredentials(config: AppConfig = this.getAll()): boolean {
    return this.hasUsableCredentialsForActiveSet(config);
  }

  hasUsableCredentialsForActiveSet(config: AppConfig = this.getAll()): boolean {
    const normalized = this.normalizeConfig(config);
    return this.hasUsableCredentialsForProjection({
      provider: normalized.provider,
      customProtocol: normalized.customProtocol,
      apiKey: normalized.apiKey,
      baseUrl: normalized.baseUrl,
      model: normalized.model,
    });
  }

  hasAnyUsableCredentials(config: AppConfig = this.getAll()): boolean {
    const normalized = this.normalizeConfig(config);
    return normalized.configSets.some((configSet) => {
      const projected = this.projectFromConfigSet(configSet);
      return this.hasUsableCredentialsForProjection({
        provider: projected.provider,
        customProtocol: projected.customProtocol,
        apiKey: projected.apiKey,
        baseUrl: projected.baseUrl,
        model: projected.model,
      });
    });
  }

  /**
   * Apply config to environment variables
   * This should be called before creating sessions
   *
   * Environment variable mapping:
   * - OpenAI direct: OPENAI_API_KEY = apiKey, OPENAI_BASE_URL optional
   * - Anthropic direct: ANTHROPIC_API_KEY = apiKey
   * - Custom Anthropic: ANTHROPIC_API_KEY = apiKey
   * - Proxy mode: ANTHROPIC_AUTH_TOKEN = apiKey, ANTHROPIC_API_KEY = ''
   */
  applyToEnv(): void {
    const config = this.getAll();
    const activeProfile = config.profiles?.[config.activeProfileKey] || {
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      model: config.model,
    };
    let projectedConfig: AppConfig = {
      ...config,
      apiKey: activeProfile.apiKey || '',
      baseUrl: activeProfile.baseUrl,
      model: activeProfile.model || '',
    };
    projectedConfig = applyBackendManagedCredentials(projectedConfig);

    // Clear all API-related env vars first to ensure clean state when switching providers
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    delete process.env.ANTHROPIC_BASE_URL;
    delete process.env.CLAUDE_MODEL;
    delete process.env.ANTHROPIC_DEFAULT_SONNET_MODEL;
    delete process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_BASE_URL;
    delete process.env.OPENAI_MODEL;
    delete process.env.OPENAI_API_MODE;
    delete process.env.OPENAI_ACCOUNT_ID;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_BASE_URL;
    delete process.env.AGENT_CLI_PATH;
    delete process.env.YORK_IE_WORKDIR;
    // Prefer 1h Anthropic prompt-cache TTL for long agent loops (pi-ai reads this).
    // Cleared only when explicitly set to "none" by the user/environment.
    if (process.env.PI_CACHE_RETENTION !== 'none') {
      process.env.PI_CACHE_RETENTION = 'long';
    }

    const useOpenAI =
      projectedConfig.provider === 'openai' ||
      projectedConfig.provider === 'ollama' ||
      (projectedConfig.provider === 'custom' && projectedConfig.customProtocol === 'openai');
    const useGemini =
      projectedConfig.provider === 'gemini' ||
      (projectedConfig.provider === 'custom' && projectedConfig.customProtocol === 'gemini');

    if (useOpenAI) {
      const resolvedOpenAI =
        projectedConfig.provider === 'ollama'
          ? resolveOllamaCredentials(projectedConfig)
          : resolveOpenAICredentials(projectedConfig);
      if (resolvedOpenAI?.apiKey) {
        process.env.OPENAI_API_KEY = resolvedOpenAI.apiKey;
      }
      const openAIBaseUrl = resolvedOpenAI?.baseUrl || projectedConfig.baseUrl;
      if (openAIBaseUrl) {
        process.env.OPENAI_BASE_URL = openAIBaseUrl;
      }
      if (resolvedOpenAI?.accountId) {
        process.env.OPENAI_ACCOUNT_ID = resolvedOpenAI.accountId;
      }
      if (projectedConfig.model) {
        process.env.OPENAI_MODEL = projectedConfig.model;
      }
    } else if (useGemini) {
      const trimmedApiKey = projectedConfig.apiKey?.trim();
      if (trimmedApiKey) {
        process.env.GEMINI_API_KEY = trimmedApiKey;
      }
      const normalizedGeminiBaseUrl = projectedConfig.baseUrl?.trim().replace(/\/+$/, '');
      if (normalizedGeminiBaseUrl) {
        process.env.GEMINI_BASE_URL = normalizedGeminiBaseUrl;
      }
      if (projectedConfig.model) {
        process.env.CLAUDE_MODEL = projectedConfig.model;
      }
    } else {
      const effectiveAnthropicApiKey =
        projectedConfig.apiKey?.trim() ||
        (shouldAllowEmptyAnthropicApiKey(projectedConfig) ? LOCAL_ANTHROPIC_PLACEHOLDER_KEY : '');
      if (
        projectedConfig.provider === 'anthropic' ||
        (projectedConfig.provider === 'custom' && projectedConfig.customProtocol !== 'openai')
      ) {
        const useAuthToken = shouldUseAnthropicAuthToken({
          ...projectedConfig,
          apiKey: effectiveAnthropicApiKey,
        });
        if (effectiveAnthropicApiKey) {
          if (useAuthToken) {
            process.env.ANTHROPIC_AUTH_TOKEN = effectiveAnthropicApiKey;
          } else {
            process.env.ANTHROPIC_API_KEY = effectiveAnthropicApiKey;
          }
        }
        const normalizedAnthropicBaseUrl = normalizeAnthropicBaseUrl(projectedConfig.baseUrl);
        if (normalizedAnthropicBaseUrl) {
          process.env.ANTHROPIC_BASE_URL = normalizedAnthropicBaseUrl;
        }
        if (useAuthToken) {
          delete process.env.ANTHROPIC_API_KEY;
        } else {
          delete process.env.ANTHROPIC_AUTH_TOKEN;
        }
      } else {
        // Proxy mode: use ANTHROPIC_AUTH_TOKEN for authentication
        if (effectiveAnthropicApiKey) {
          process.env.ANTHROPIC_AUTH_TOKEN = effectiveAnthropicApiKey;
        }
        const normalizedAnthropicBaseUrl = normalizeAnthropicBaseUrl(projectedConfig.baseUrl);
        if (normalizedAnthropicBaseUrl) {
          process.env.ANTHROPIC_BASE_URL = normalizedAnthropicBaseUrl;
        }
        // ANTHROPIC_API_KEY must be absent to prevent SDK from using it
        delete process.env.ANTHROPIC_API_KEY;
      }

      if (projectedConfig.model) {
        process.env.CLAUDE_MODEL = projectedConfig.model;
        process.env.ANTHROPIC_DEFAULT_SONNET_MODEL = projectedConfig.model;
      }
    }

    // agentCliPath is no longer used (the agent SDK handles model routing natively)

    if (projectedConfig.defaultWorkdir) {
      process.env.YORK_IE_WORKDIR = projectedConfig.defaultWorkdir;
    }

    log('[Config] Applied env vars for provider:', projectedConfig.provider, {
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ? '✓ Set' : '(empty/unset)',
      ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN ? '✓ Set' : '(empty/unset)',
      ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL || '(default)',
      OPENAI_API_KEY: process.env.OPENAI_API_KEY ? '✓ Set' : '(empty/unset)',
      OPENAI_BASE_URL: process.env.OPENAI_BASE_URL || '(default)',
      OPENAI_MODEL: process.env.OPENAI_MODEL || '(not set)',
      OPENAI_API_MODE: process.env.OPENAI_API_MODE || '(default)',
      OPENAI_ACCOUNT_ID: process.env.OPENAI_ACCOUNT_ID || '(not set)',
      GEMINI_API_KEY: process.env.GEMINI_API_KEY ? '✓ Set' : '(empty/unset)',
      GEMINI_BASE_URL: process.env.GEMINI_BASE_URL || '(default)',
    });
  }

  /**
   * Export non-sensitive config to a plaintext JSON file.
   * File location: {userData}/config.public.json
   */
  exportSafeConfig(): void {
    const config = this.getAll();
    const safeSubset: Partial<AppConfig> = {};
    for (const key of EXPORTABLE_FIELDS) {
      if (config[key] !== undefined) {
        (safeSubset as Record<string, unknown>)[key] = config[key];
      }
    }
    const filePath = this.getPublicConfigPath();
    fs.writeFileSync(filePath, JSON.stringify(safeSubset, null, 2), 'utf-8');
    log('[ConfigStore] Exported safe config to:', filePath);
  }

  /**
   * Import config from the plaintext JSON file.
   * Applies only fields selected by `selectPublicConfigUpdates` (the same
   * validators as config_write, minus security/prompt/skills fields).
   */
  importSafeConfig(): PublicConfigImportResult {
    const empty: PublicConfigImportResult = { applied: false, droppedNonImportable: false };
    const filePath = this.getPublicConfigPath();
    if (!fs.existsSync(filePath)) return empty;

    let raw: string;
    try {
      raw = fs.readFileSync(filePath, 'utf-8');
    } catch (err) {
      logWarn('[ConfigStore] Failed to read public config file:', err);
      return empty;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      logWarn('[ConfigStore] Public config file contains malformed JSON, skipping import:', err);
      return empty;
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      logWarn('[ConfigStore] Public config file root is not an object, skipping import');
      return empty;
    }

    const updates = selectPublicConfigUpdates(parsed);
    const droppedNonImportable = Object.keys(parsed).some((key) => {
      if (parsed[key] === undefined) return false;
      return !Object.prototype.hasOwnProperty.call(updates, key);
    });
    if (droppedNonImportable) {
      const dropped = Object.keys(parsed).filter(
        (key) => !Object.prototype.hasOwnProperty.call(updates, key)
      );
      logWarn('[ConfigStore] Ignored non-importable public config fields:', dropped);
    }

    if (Object.keys(updates).length > 0) {
      this.update(updates);
      log('[ConfigStore] Imported safe config from:', filePath, 'fields:', Object.keys(updates));
      return { applied: true, droppedNonImportable };
    }
    return { applied: false, droppedNonImportable };
  }

  /**
   * Get the path to the public plaintext config file.
   */
  getPublicConfigPath(): string {
    return path.join(path.dirname(this.getPath()), 'config.public.json');
  }

  /**
   * Reset config to defaults
   */
  reset(): void {
    this.store.clear();
    this.ensureNormalized();
  }

  /**
   * Get the store file path (for debugging)
   */
  getPath(): string {
    return this.store.path;
  }
}

// Singleton instance
export const configStore = new ConfigStore();
