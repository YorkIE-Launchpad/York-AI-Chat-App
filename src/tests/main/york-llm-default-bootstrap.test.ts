import { describe, expect, it, vi, beforeEach } from 'vitest';

const listYorkLlmModels = vi.fn();
const resolveDefaultYorkLlmModelId = vi.fn();
const update = vi.fn();
const getAll = vi.fn();

vi.mock('../../main/config/york-llm-api', () => ({
  listYorkLlmModels: (...args: unknown[]) => listYorkLlmModels(...args),
  resolveDefaultYorkLlmModelId: (...args: unknown[]) => resolveDefaultYorkLlmModelId(...args),
}));

vi.mock('../../main/config/config-store', () => ({
  configStore: {
    getAll: () => getAll(),
    update: (...args: unknown[]) => update(...args),
  },
}));

vi.mock('../../main/utils/logger', () => ({
  log: vi.fn(),
  logWarn: vi.fn(),
}));

import { DEFAULT_YORK_LLM_BASE_URL, YORK_LLM_PROVIDER } from '../../shared/york-llm-config';

const LIVE_QWEN = 'qwen4-35b-a3b-nvfp4';

describe('bootstrapYorkLlmDefault', () => {
  beforeEach(() => {
    vi.resetModules();
    listYorkLlmModels.mockReset();
    resolveDefaultYorkLlmModelId.mockReset();
    resolveDefaultYorkLlmModelId.mockResolvedValue(LIVE_QWEN);
    update.mockReset();
    getAll.mockReset();
  });

  it('migrates openrouter/free to the live York default from /v1/models', async () => {
    getAll.mockReturnValue({
      provider: 'openrouter',
      model: 'openrouter/free',
    });

    const { bootstrapYorkLlmDefault } =
      await import('../../main/config/york-llm-default-bootstrap');
    await bootstrapYorkLlmDefault();

    expect(resolveDefaultYorkLlmModelId).toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: YORK_LLM_PROVIDER,
        baseUrl: DEFAULT_YORK_LLM_BASE_URL,
        model: LIVE_QWEN,
        isConfigured: true,
      })
    );
  });

  it('does not migrate intentional Auto picks', async () => {
    getAll.mockReturnValue({
      provider: 'anthropic',
      model: 'auto',
    });
    const { bootstrapYorkLlmDefault } =
      await import('../../main/config/york-llm-default-bootstrap');
    await bootstrapYorkLlmDefault();
    expect(resolveDefaultYorkLlmModelId).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('fills an empty York selection with the default model', async () => {
    getAll.mockReturnValue({
      provider: YORK_LLM_PROVIDER,
      baseUrl: DEFAULT_YORK_LLM_BASE_URL,
      model: '',
    });
    const { ensureConcreteYorkLlmModel } =
      await import('../../main/config/york-llm-default-bootstrap');
    await expect(ensureConcreteYorkLlmModel()).resolves.toBe(true);
    expect(resolveDefaultYorkLlmModelId).toHaveBeenCalledWith({ forceRefresh: true });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: YORK_LLM_PROVIDER,
        model: LIVE_QWEN,
        isConfigured: true,
      })
    );
  });

  it('leaves a live decision model selected on the York host', async () => {
    listYorkLlmModels.mockResolvedValue([
      { id: LIVE_QWEN, name: 'York LLM V1' },
      { id: 'nemotron-decision-8b', name: 'York LLM Decision' },
    ]);
    getAll.mockReturnValue({
      provider: YORK_LLM_PROVIDER,
      baseUrl: DEFAULT_YORK_LLM_BASE_URL,
      model: 'nemotron-decision-8b',
    });
    const { ensureConcreteYorkLlmModel } =
      await import('../../main/config/york-llm-default-bootstrap');
    await expect(ensureConcreteYorkLlmModel()).resolves.toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it('does not fill empty local Ollama', async () => {
    getAll.mockReturnValue({
      provider: YORK_LLM_PROVIDER,
      baseUrl: 'http://localhost:11434/v1',
      model: '',
    });
    const { ensureConcreteYorkLlmModel } =
      await import('../../main/config/york-llm-default-bootstrap');
    await expect(ensureConcreteYorkLlmModel()).resolves.toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it('retargets retired York host models to the live default', async () => {
    getAll.mockReturnValue({
      provider: YORK_LLM_PROVIDER,
      baseUrl: DEFAULT_YORK_LLM_BASE_URL,
      model: 'Qwen3.8-Flash-Next',
    });

    const { ensureConcreteYorkLlmModel } =
      await import('../../main/config/york-llm-default-bootstrap');
    await expect(ensureConcreteYorkLlmModel()).resolves.toBe(true);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: YORK_LLM_PROVIDER,
        model: LIVE_QWEN,
        isConfigured: true,
      })
    );
  });

  it('migrates legacy pinned alias off the retired id', async () => {
    getAll.mockReturnValue({
      provider: YORK_LLM_PROVIDER,
      baseUrl: DEFAULT_YORK_LLM_BASE_URL,
      model: 'Qwen/Qwen4-35B-A3B-FP8',
    });
    const { ensureConcreteYorkLlmModel } =
      await import('../../main/config/york-llm-default-bootstrap');
    await expect(ensureConcreteYorkLlmModel()).resolves.toBe(true);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        model: LIVE_QWEN,
      })
    );
  });

  it('does not migrate intentional Claude picks', async () => {
    getAll.mockReturnValue({
      provider: 'anthropic',
      model: 'claude-sonnet-5',
    });
    const { bootstrapYorkLlmDefault } =
      await import('../../main/config/york-llm-default-bootstrap');
    await bootstrapYorkLlmDefault();
    expect(resolveDefaultYorkLlmModelId).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});
