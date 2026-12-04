import {
  extractYorkLlmContextWindow,
  formatYorkLlmModelName,
  isYorkLlmV1ModelId,
  resolveYorkLlmApiKey,
  resolveYorkLlmBaseUrl,
  YORK_LLM_DISPLAY_NAME,
  YORK_LLM_V1_MODEL_ID,
  yorkLlmSelectionPayload,
} from '../../shared/york-llm-config';
import type { ProviderModelInfo } from '../../renderer/types';
import type { AppConfig } from './config-store';
import { logWarn } from '../utils/logger';
import { fetchOllamaModelIndex } from './ollama-api';

export interface YorkLlmModelInfo extends ProviderModelInfo {
  contextWindow?: number;
}

/** Shared llama.cpp /models can be slow when the server is busy serving chat. */
export const YORK_LLM_MODELS_TIMEOUT_MS = 180_000;
const MODELS_CACHE_TTL_MS = 60_000;
let modelsCache: { expiresAt: number; models: YorkLlmModelInfo[] } | null = null;

export async function listYorkLlmModels(options?: {
  forceRefresh?: boolean;
}): Promise<YorkLlmModelInfo[]> {
  const now = Date.now();
  if (!options?.forceRefresh && modelsCache && modelsCache.expiresAt > now) {
    return modelsCache.models;
  }

  const baseUrl = resolveYorkLlmBaseUrl();
  const apiKey = resolveYorkLlmApiKey();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/models`, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(YORK_LLM_MODELS_TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(text || `HTTP ${response.status}`);
  }
  const data = text ? JSON.parse(text) : {};
  const rows = Array.isArray(data?.data) ? data.data : [];
  const models: YorkLlmModelInfo[] = [];
  const seenIds = new Set<string>();
  for (const item of rows) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    models.push({
      id,
      name: formatYorkLlmModelName(id),
      contextWindow: extractYorkLlmContextWindow(row),
    });
  }
  if (models.length === 0) {
    // Fallback to shared OpenAI-compatible parser if response shape differs slightly.
    const index = await fetchOllamaModelIndex({ baseUrl, apiKey });
    for (const model of index.models) {
      if (seenIds.has(model.id)) continue;
      seenIds.add(model.id);
      models.push({
        ...model,
        name: formatYorkLlmModelName(model.id),
      });
    }
  }

  const pinned = models.find((model) => isYorkLlmV1ModelId(model.id));
  const offered: YorkLlmModelInfo[] = [
    {
      id: YORK_LLM_V1_MODEL_ID,
      name: YORK_LLM_DISPLAY_NAME,
      ...(pinned?.contextWindow ? { contextWindow: pinned.contextWindow } : {}),
    },
  ];

  modelsCache = {
    expiresAt: now + MODELS_CACHE_TTL_MS,
    models: offered,
  };
  return offered;
}

export async function getYorkLlmModelContextWindow(modelId: string): Promise<number | undefined> {
  try {
    const models = await listYorkLlmModels();
    return models.find((model) => model.id === modelId)?.contextWindow;
  } catch (error) {
    // Never fail a chat turn because /models was slow or unreachable.
    logWarn('[YorkLlm] Context window lookup failed:', error);
    return undefined;
  }
}

/**
 * Route an internal one-shot (Matter, meeting prep, transcript translation) to York LLM,
 * regardless of the user's selected chat model.
 */
export async function resolveYorkLlmOneShotConfig(config: AppConfig): Promise<AppConfig> {
  return { ...config, ...yorkLlmSelectionPayload(YORK_LLM_V1_MODEL_ID) };
}

export function resetYorkLlmModelsCacheForTests(): void {
  modelsCache = null;
}
