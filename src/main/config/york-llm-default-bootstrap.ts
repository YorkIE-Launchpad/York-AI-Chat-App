/**
 * One-shot migration / bootstrap: legacy openrouter/free (and empty model)
 * → York LLM. Does not force-migrate intentional Auto / Claude / GPT / Gemini picks.
 */
import {
  isRetiredYorkLlmModelId,
  isYorkLlmBaseUrl,
  needsConcreteYorkLlmModel,
  shouldMigrateToYorkLlmDefault,
  YORK_LLM_PROVIDER,
  yorkLlmSelectionPayload,
} from '../../shared/york-llm-config';
import { log } from '../utils/logger';
import { configStore } from './config-store';
import { listYorkLlmModels, resolveDefaultYorkLlmModelId } from './york-llm-api';

let bootstrapStarted = false;

export async function bootstrapYorkLlmDefault(): Promise<void> {
  if (bootstrapStarted) return;
  bootstrapStarted = true;

  const current = configStore.getAll();
  if (!shouldMigrateToYorkLlmDefault(current.model, current.provider)) {
    return;
  }

  const modelId = await resolveDefaultYorkLlmModelId();
  if (!modelId) return;

  configStore.update({
    ...yorkLlmSelectionPayload(modelId),
    isConfigured: true,
  });
  log(`[Config] Migrated default model to York LLM: ${modelId}`);
}

/**
 * Fill an empty York LLM selection, or retarget a retired / unknown id on the York host.
 * Returns true when config was updated.
 */
export async function ensureConcreteYorkLlmModel(): Promise<boolean> {
  const current = configStore.getAll();
  const model = current.model?.trim() ?? '';
  const onYorkHost = current.provider === YORK_LLM_PROVIDER && isYorkLlmBaseUrl(current.baseUrl);

  let needsRemap =
    needsConcreteYorkLlmModel(current) || (onYorkHost && isRetiredYorkLlmModelId(model));
  if (onYorkHost && model && !needsRemap) {
    try {
      const catalog = await listYorkLlmModels();
      const known = new Set(catalog.map((row) => row.id));
      if (catalog.length > 0 && !known.has(model)) {
        needsRemap = true;
      }
    } catch {
      // Keep stored model when the catalog is unreachable.
    }
  }
  if (!needsRemap) return false;

  const modelId = await resolveDefaultYorkLlmModelId({ forceRefresh: true });
  if (!modelId) return false;

  configStore.update({
    ...yorkLlmSelectionPayload(modelId),
    isConfigured: true,
  });
  log(`[Config] Selected York LLM model ${modelId}`);
  return true;
}
