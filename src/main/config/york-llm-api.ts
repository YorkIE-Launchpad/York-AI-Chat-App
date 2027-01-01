import {
  compareYorkLlmModelIdsForDisplay,
  extractYorkLlmContextWindow,
  formatYorkLlmModelName,
  pickDefaultYorkLlmModelId,
  resolveYorkLlmApiKey,
  resolveYorkLlmBaseUrl,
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

async function fetchYorkLlmModelCatalog(): Promise<YorkLlmModelInfo[]> {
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
  const models: YorkLlmModelInfo[] = [];
  const seenIds = new Set<string>();

  if (Array.isArray(data?.data)) {
    for (const item of data.data) {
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
  } else {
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
  models.sort((a, b) => compareYorkLlmModelIdsForDisplay(a.id, b.id));
  return models;
}

export async function listYorkLlmModels(options?: {
  forceRefresh?: boolean;
}): Promise<YorkLlmModelInfo[]> {
  const now = Date.now();
  if (!options?.forceRefresh && modelsCache && modelsCache.expiresAt > now) {
    return modelsCache.models;
  }

  const models = await fetchYorkLlmModelCatalog();
  modelsCache = {
    expiresAt: now + MODELS_CACHE_TTL_MS,
    models,
  };
  return models;
}

/** Primary Qwen4 id for bootstrap, auto-route, and legacy migration. */
export async function resolveDefaultYorkLlmModelId(options?: {
  forceRefresh?: boolean;
}): Promise<string> {
  try {
    const models = await listYorkLlmModels(options);
    return pickDefaultYorkLlmModelId(models.map((model) => model.id));
  } catch (error) {
    logWarn('[YorkLlm] Default model lookup failed:', error);
    return '';
  }
}

export async function getYorkLlmModelContextWindow(modelId: string): Promise<number | undefined> {
  try {
    const models = await listYorkLlmModels();
    return models.find((model) => model.id === modelId)?.contextWindow;
  } catch (error) {
    logWarn('[YorkLlm] Context window lookup failed:', error);
    return undefined;
  }
}

/**
 * Route an internal one-shot (Matter, meeting prep, transcript translation) to York LLM,
 * regardless of the user's selected chat model.
 */
export async function resolveYorkLlmOneShotConfig(config: AppConfig): Promise<AppConfig> {
  const modelId = (await resolveDefaultYorkLlmModelId()) || config.model?.trim() || '';
  if (!modelId) return config;
  return { ...config, ...yorkLlmSelectionPayload(modelId) };
}

export function resetYorkLlmModelsCacheForTests(): void {
  modelsCache = null;
}
