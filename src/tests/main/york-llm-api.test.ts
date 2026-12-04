import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getYorkLlmModelContextWindow,
  listYorkLlmModels,
  resetYorkLlmModelsCacheForTests,
  resolveYorkLlmOneShotConfig,
  YORK_LLM_MODELS_TIMEOUT_MS,
} from '../../main/config/york-llm-api';
import type { AppConfig } from '../../main/config/config-store';

describe('york-llm-api', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    resetYorkLlmModelsCacheForTests();
    global.fetch = vi.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetYorkLlmModelsCacheForTests();
  });

  it('parses llama.cpp model list with context metadata', async () => {
    vi.stubEnv('YORK_LLM_API_KEY', 'test-york-llm-key');
    vi.mocked(global.fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            {
              id: 'Qwen/Qwen4-35B-A3B-FP8',
              meta: { n_ctx: 125184 },
            },
            {
              id: '/Users/dhavalj/models/Qwen3.6-35B-A3B/Qwen3.6-35B-A3B-UD-IQ2_M.gguf',
              meta: { n_ctx: 4096 },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const models = await listYorkLlmModels();
    expect(models).toEqual([
      {
        id: 'Qwen/Qwen4-35B-A3B-FP8',
        name: 'York LLM V1',
        contextWindow: 125184,
      },
    ]);
    expect(vi.mocked(global.fetch).mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer test-york-llm-key',
        }),
        signal: expect.any(AbortSignal),
      })
    );
    expect(YORK_LLM_MODELS_TIMEOUT_MS).toBe(180_000);
  });

  it('offers York LLM V1 as the server alias even when older models are listed', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [{ id: 'Qwen3.8-Flash-Next' }, { id: 'Qwen/Qwen4-35B-A3B-FP8' }],
        }),
        { status: 200 }
      )
    );

    const models = await listYorkLlmModels();
    expect(models).toEqual([{ id: 'Qwen/Qwen4-35B-A3B-FP8', name: 'York LLM V1' }]);
  });

  it('still offers the pinned alias when the server list only has the retired model', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [{ id: 'Qwen3.8-Flash-Next' }] }), {
        status: 200,
      })
    );

    await expect(listYorkLlmModels()).resolves.toEqual([
      { id: 'Qwen/Qwen4-35B-A3B-FP8', name: 'York LLM V1' },
    ]);
  });

  it('returns undefined when /models times out so chat can continue', async () => {
    vi.mocked(global.fetch).mockRejectedValueOnce(
      new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    );

    await expect(
      getYorkLlmModelContextWindow(
        '/Users/dhavalj/models/Qwen3.6-35B-A3B/Qwen3.6-35B-A3B-UD-IQ2_M.gguf'
      )
    ).resolves.toBeUndefined();
  });

  describe('resolveYorkLlmOneShotConfig', () => {
    const baseConfig = {
      provider: 'openai',
      customProtocol: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-openai',
      model: 'gpt-5.4',
    } as unknown as AppConfig;

    it('uses the pinned alias instead of a retired York model', async () => {
      const config = {
        ...baseConfig,
        provider: 'ollama',
        baseUrl: 'http://llm.yorkdevs.link:2222/v1',
        model: 'Qwen3.8-Flash-Next',
      } as unknown as AppConfig;

      const resolved = await resolveYorkLlmOneShotConfig(config);
      expect(resolved).toMatchObject({
        provider: 'ollama',
        customProtocol: 'openai',
        model: 'Qwen/Qwen4-35B-A3B-FP8',
      });
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('uses the pinned alias when the active model is not York', async () => {
      const resolved = await resolveYorkLlmOneShotConfig(baseConfig);
      expect(resolved.provider).toBe('ollama');
      expect(resolved.model).toBe('Qwen/Qwen4-35B-A3B-FP8');
      expect(resolved.baseUrl).toContain('llm.yorkdevs.link');
      expect(resolved.apiKey).not.toBe('sk-openai');
      expect(global.fetch).not.toHaveBeenCalled();
    });
  });
});
