/**
 * One-shot migration / bootstrap: legacy openrouter/free (and empty model)
 * → York LLM. Does not force-migrate intentional Auto / Claude / GPT / Gemini picks.
 */
import {
  isYorkLlmBaseUrl,
  isYorkLlmV1ModelId,
  needsConcreteYorkLlmModel,
  shouldMigrateToYorkLlmDefault,
  YORK_LLM_PROVIDER,
  YORK_LLM_V1_MODEL_ID,
  yorkLlmSelectionPayload,
} from '../../shared/york-llm-config';
import { log } from '../utils/logger';
import { configStore } from './config-store';

let bootstrapStarted = false;

export async function bootstrapYorkLlmDefault(): Promise<void> {
  if (bootstrapStarted) return;
  bootstrapStarted = true;

  const current = configStore.getAll();
  if (!shouldMigrateToYorkLlmDefault(current.model, current.provider)) {
    return;
  }

  configStore.update({
    ...yorkLlmSelectionPayload(YORK_LLM_V1_MODEL_ID),
    isConfigured: true,
  });
  log(`[Config] Migrated default model to York LLM: ${YORK_LLM_V1_MODEL_ID}`);
}

/**
 * Fill an empty York LLM selection, or retarget an older York host model,
 * to the pinned Qwen4 file. Returns true when config was updated.
 */
export async function ensureConcreteYorkLlmModel(): Promise<boolean> {
  const current = configStore.getAll();
  const model = current.model?.trim() ?? '';
  const onYorkHost = current.provider === YORK_LLM_PROVIDER && isYorkLlmBaseUrl(current.baseUrl);
  const needsPin = onYorkHost && Boolean(model) && !isYorkLlmV1ModelId(model);
  if (!needsConcreteYorkLlmModel(current) && !needsPin) return false;

  configStore.update({
    ...yorkLlmSelectionPayload(YORK_LLM_V1_MODEL_ID),
    isConfigured: true,
  });
  log(`[Config] Selected York LLM V1 model ${YORK_LLM_V1_MODEL_ID}`);
  return true;
}
