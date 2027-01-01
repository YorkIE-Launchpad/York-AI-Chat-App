import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getYorkLlmModelContextWindow,
  listYorkLlmModels,
  resetYorkLlmModelsCacheForTests,
  resolveDefaultYorkLlmModelId,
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
              id: 'qwen4-35b-a3b-nvfp4',
              meta: { n_ctx: 125184 },
            },
            {
              id: 'nemotron-decision-8b',
              meta: { n_ctx: 8192 },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const models = await listYorkLlmModels();
    expect(models).toEqual([
      {
        id: 'qwen4-35b-a3b-nvfp4',
        name: 'York LLM V1',
        contextWindow: 125184,
      },
      {
        id: 'nemotron-decision-8b',
        name: 'York LLM Decision',
        contextWindow: 8192,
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

  it('returns an empty list when the server has no models', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [] }), { status: 200 })
    );

    await expect(listYorkLlmModels()).resolves.toEqual([]);
  });

  it('resolveDefaultYorkLlmModelId picks Qwen4 from the live catalog', async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [{ id: 'nemotron-decision-8b' }, { id: 'qwen4-35b-a3b-nvfp4' }],
        }),
        { status: 200 }
      )
    );

    await expect(resolveDefaultYorkLlmModelId()).resolves.toBe('qwen4-35b-a3b-nvfp4');
  });

  it('returns undefined when /models times out so chat can continue', async () => {
    vi.mocked(global.fetch).mockRejectedValueOnce(
      new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    );

    await expect(getYorkLlmModelContextWindow('qwen4-35b-a3b-nvfp4')).resolves.toBeUndefined();
  });

  describe('resolveYorkLlmOneShotConfig', () => {
    const baseConfig = {
      provider: 'openai',
      customProtocol: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-openai',
      model: 'gpt-5.4',
    } as unknown as AppConfig;

    it('uses the live default instead of a retired York model', async () => {
      vi.mocked(global.fetch).mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ id: 'qwen4-35b-a3b-nvfp4' }],
          }),
          { status: 200 }
        )
      );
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
        model: 'qwen4-35b-a3b-nvfp4',
      });
    });

    it('uses the live default when the active model is not York', async () => {
      vi.mocked(global.fetch).mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ id: 'qwen4-35b-a3b-nvfp4' }],
          }),
          { status: 200 }
        )
      );
      const resolved = await resolveYorkLlmOneShotConfig(baseConfig);
      expect(resolved.provider).toBe('ollama');
      expect(resolved.model).toBe('qwen4-35b-a3b-nvfp4');
      expect(resolved.baseUrl).toContain('llm.yorkdevs.link');
      expect(resolved.apiKey).not.toBe('sk-openai');
    });
  });
});
