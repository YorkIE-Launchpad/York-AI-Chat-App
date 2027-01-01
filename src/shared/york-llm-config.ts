import { BACKEND_PROXY_PLACEHOLDER_KEY } from './backend-config';

export const DEFAULT_YORK_LLM_BASE_URL = 'http://llm.yorkdevs.link:2222/v1';
export const DEFAULT_YORK_LLM_MAX_CONCURRENT = 4;
export const YORK_LLM_DISPLAY_NAME = 'York LLM V1';
export const YORK_LLM_DECISION_DISPLAY_NAME = 'York LLM Decision';
export const YORK_LLM_THINKING_DISPLAY_NAME = 'York LLM Thinking';
/**
 * Retired pinned alias (404 on current server). Migrated via `/v1/models`.
 * @deprecated Use ids returned from `listYorkLlmModels()`.
 */
export const LEGACY_YORK_LLM_V1_MODEL_ID = 'Qwen/Qwen4-35B-A3B-FP8';
/** @deprecated Use `LEGACY_YORK_LLM_V1_MODEL_ID` or `resolveDefaultYorkLlmModelId()`. */
export const YORK_LLM_V1_MODEL_ID = LEGACY_YORK_LLM_V1_MODEL_ID;

/** Ids that must be remapped to a live `/v1/models` entry before chat. */
export const RETIRED_YORK_LLM_MODEL_IDS = new Set([
  LEGACY_YORK_LLM_V1_MODEL_ID.toLowerCase(),
  'qwen3.8-flash-next',
]);
/** Slack model-picker value; the real gguf id is resolved when the user selects it. */
export const YORK_LLM_SLACK_MODEL_ID = 'york-llm';
export const YORK_LLM_SESSION_HEADER = 'X-York-Llm-Session-Id';
/** Provider key used when York LLM is selected in the model picker. */
export const YORK_LLM_PROVIDER = 'ollama' as const;
/**
 * Legacy system defaults that should migrate to York LLM (not intentional user picks).
 * `auto` is a first-class Smart Auto selection and must not migrate away.
 */
export const LEGACY_DEFAULT_MODEL_IDS = new Set(['openrouter/free']);
/** Retired providers; stored selections for these fall back to York LLM. */
export const LEGACY_PROVIDER_IDS = new Set(['openrouter']);

/** Activity timeout for York turns (slow shared llama.cpp). Cloud stays at 5 min. */
export const YORK_LLM_PROMPT_TIMEOUT_MS = 60 * 60 * 1000;
/** SDK auto-retries for idle/network blips on the shared York server. */
export const YORK_LLM_SDK_MAX_RETRIES = 3;

const YORK_LLM_HOST_PATTERN = /(?:^|\.)llm\.yorkdevs\.link$/i;

function readEnv(name: string): string {
  if (typeof process !== 'undefined' && process.env?.[name]) {
    return process.env[name]!.trim();
  }
  return '';
}

export function resolveYorkLlmBaseUrl(): string {
  const fromEnv = readEnv('YORK_LLM_BASE_URL');
  return fromEnv || DEFAULT_YORK_LLM_BASE_URL;
}

/** `YORK_LLM_VIA_BACKEND=0|1` overrides; otherwise on when a backend URL is configured. */
export function isYorkLlmViaBackendEnabled(): boolean {
  const flag = readEnv('YORK_LLM_VIA_BACKEND').toLowerCase();
  if (flag === '0' || flag === 'false') return false;
  if (flag === '1' || flag === 'true') return true;
  return Boolean(readEnv('YORK_IE_BACKEND_URL'));
}

/**
 * llama.cpp `--api-key` for direct (dev) access via `YORK_LLM_API_KEY`. Packaged builds
 * route through the backend, which injects the real key, so they only get the proxy placeholder.
 */
export function resolveYorkLlmApiKey(): string {
  const direct = readEnv('YORK_LLM_API_KEY');
  if (direct) return direct;
  return isYorkLlmViaBackendEnabled() ? BACKEND_PROXY_PLACEHOLDER_KEY : '';
}

/** True when stored model is empty or a retired system default (openrouter/free). */
export function shouldMigrateToYorkLlmDefault(
  model: string | undefined | null,
  _provider?: string | null
): boolean {
  const trimmed = model?.trim() ?? '';
  if (!trimmed) return true;
  if (LEGACY_DEFAULT_MODEL_IDS.has(trimmed.toLowerCase())) return true;
  return false;
}

/**
 * York provider is selected, but the stored model is empty.
 * The picker then shows the "York LLM" category title, and session start
 * rejects the turn until a concrete model id is chosen.
 * A local Ollama base URL is left alone.
 */
export function needsConcreteYorkLlmModel(config: {
  provider?: string | null;
  baseUrl?: string | null;
  model?: string | null;
}): boolean {
  if (config.provider !== YORK_LLM_PROVIDER) return false;
  if (config.model?.trim()) return false;
  const baseUrl = config.baseUrl?.trim() ?? '';
  if (baseUrl && !isYorkLlmBaseUrl(baseUrl)) return false;
  return true;
}

/** Config fields applied when selecting York LLM (model id filled by listing/bootstrap). */
export function yorkLlmSelectionPayload(modelId: string): {
  provider: typeof YORK_LLM_PROVIDER;
  activeProfileKey: typeof YORK_LLM_PROVIDER;
  customProtocol: 'openai';
  baseUrl: string;
  model: string;
  apiKey: string;
} {
  return {
    provider: YORK_LLM_PROVIDER,
    activeProfileKey: YORK_LLM_PROVIDER,
    customProtocol: 'openai',
    baseUrl: resolveYorkLlmBaseUrl(),
    model: modelId,
    apiKey: resolveYorkLlmApiKey(),
  };
}

export function resolveYorkLlmMaxConcurrent(): number {
  const raw = readEnv('YORK_LLM_MAX_CONCURRENT');
  if (!raw) {
    return DEFAULT_YORK_LLM_MAX_CONCURRENT;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return DEFAULT_YORK_LLM_MAX_CONCURRENT;
  }
  return Math.min(32, parsed);
}

export function isYorkLlmHost(hostname: string): boolean {
  const trimmed = hostname.trim().toLowerCase();
  if (!trimmed) return false;
  return YORK_LLM_HOST_PATTERN.test(trimmed);
}

export function isYorkLlmBaseUrl(baseUrl: string | undefined | null): boolean {
  const trimmed = baseUrl?.trim();
  if (!trimmed) return false;
  try {
    return isYorkLlmHost(new URL(trimmed).hostname);
  } catch {
    return trimmed.includes('llm.yorkdevs.link');
  }
}

/** York LLM is org-hosted and free — never ingest cost into Hub AI Governance. */
export function shouldSkipHubUsageForYorkLlm(baseUrl: string | undefined | null): boolean {
  return isYorkLlmBaseUrl(baseUrl);
}

export const YORK_LLM_ZERO_COST = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
} as const;

export function isYorkLlmChatCompletionUrl(
  url: string | URL,
  baseUrl: string = resolveYorkLlmBaseUrl()
): boolean {
  try {
    const parsed = typeof url === 'string' ? new URL(url) : url;
    if (!isYorkLlmHost(parsed.hostname)) {
      return false;
    }
    const normalizedPath = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    if (!normalizedPath.endsWith('/chat/completions')) {
      return false;
    }
    if (baseUrl) {
      const expected = new URL(baseUrl.replace(/\/+$/, ''));
      if (parsed.hostname !== expected.hostname) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/** Picker label from the live server model id. */
export function formatYorkLlmModelName(id: string): string {
  const trimmed = id.trim();
  if (!trimmed) return YORK_LLM_DISPLAY_NAME;
  const lower = trimmed.toLowerCase();
  if (lower.includes('decision') || lower.includes('nemotron-decision')) {
    return YORK_LLM_DECISION_DISPLAY_NAME;
  }
  if (lower.includes('think')) {
    return YORK_LLM_THINKING_DISPLAY_NAME;
  }
  if (lower.startsWith('qwen4') || lower.includes('qwen4-')) {
    return YORK_LLM_DISPLAY_NAME;
  }
  return trimmed;
}

export function compareYorkLlmModelIdsForDisplay(a: string, b: string): number {
  const rank = (id: string): number => {
    const lower = id.toLowerCase();
    if (lower.startsWith('qwen4') || lower.includes('qwen4-')) return 0;
    if (lower.includes('decision') || lower.includes('nemotron-decision')) return 1;
    if (lower.includes('think')) return 2;
    return 3;
  };
  const delta = rank(a) - rank(b);
  if (delta !== 0) return delta;
  return a.localeCompare(b);
}

/** Default routine-chat model from a `/v1/models` id list. */
export function pickDefaultYorkLlmModelId(catalogIds: string[]): string {
  if (catalogIds.length === 0) return '';
  const ranked = [...catalogIds].sort(compareYorkLlmModelIdsForDisplay);
  return ranked[0] ?? '';
}

export function isRetiredYorkLlmModelId(id: string | null | undefined): boolean {
  const trimmed = (id ?? '').trim().toLowerCase();
  if (!trimmed) return false;
  return RETIRED_YORK_LLM_MODEL_IDS.has(trimmed);
}

/** True for the primary Qwen4 chat model id (live server alias). */
export function isYorkLlmPrimaryChatModelId(id: string | null | undefined): boolean {
  const trimmed = (id ?? '').trim().toLowerCase();
  if (!trimmed) return false;
  if (isRetiredYorkLlmModelId(trimmed)) return false;
  return trimmed.startsWith('qwen4') || trimmed.includes('qwen4-');
}

/** @deprecated Prefer `isYorkLlmPrimaryChatModelId` or `isRetiredYorkLlmModelId`. */
export function isYorkLlmV1ModelId(id: string | null | undefined): boolean {
  return isYorkLlmPrimaryChatModelId(id);
}

export function extractYorkLlmContextWindow(modelPayload: unknown): number | undefined {
  if (!modelPayload || typeof modelPayload !== 'object') {
    return undefined;
  }
  const row = modelPayload as Record<string, unknown>;
  const meta = row.meta;
  if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
    const nCtx = (meta as Record<string, unknown>).n_ctx;
    if (typeof nCtx === 'number' && Number.isFinite(nCtx) && nCtx > 0) {
      return Math.round(nCtx);
    }
  }
  return undefined;
}

export interface YorkLlmQueueEventPayload {
  sessionId?: string;
  ticketId: string;
  status: 'waiting' | 'active' | 'done';
  position: number;
  activeCount: number;
  maxConcurrent: number;
  waitingCount: number;
}

export interface YorkLlmGateSnapshot {
  maxConcurrent: number;
  activeCount: number;
  waitingCount: number;
  tickets: Array<{
    ticketId: string;
    sessionId?: string;
    position: number;
    status: 'waiting' | 'active';
  }>;
}
