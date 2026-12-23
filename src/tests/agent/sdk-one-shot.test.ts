import { DEFAULT_MATTER_OPPORTUNITIES } from '../../shared/matter';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const completeSimpleMock = vi.hoisted(() => vi.fn());

vi.mock('@mariozechner/pi-ai', () => ({
  completeSimple: completeSimpleMock,
  getModel: vi.fn(() => undefined),
}));

vi.mock('../../main/agent/shared-auth', () => ({
  getSharedAuthStorage: () => ({
    setRuntimeApiKey: vi.fn(),
  }),
  ModelRegistry: vi.fn(),
}));

import type { AppConfig } from '../../main/config/config-store';
import { buildOneShotUserMessage, runPiAiOneShot } from '../../main/agent/sdk-one-shot';

describe('buildOneShotUserMessage', () => {
  it('keeps a plain string prompt when there are no images', () => {
    expect(buildOneShotUserMessage('hi').content).toBe('hi');
    expect(buildOneShotUserMessage('hi', []).content).toBe('hi');
  });

  it('puts images before the text part', () => {
    const message = buildOneShotUserMessage('summarize', [{ data: 'AAA', mimeType: 'image/png' }]);
    expect(message.content).toEqual([
      { type: 'image', data: 'AAA', mimeType: 'image/png' },
      { type: 'text', text: 'summarize' },
    ]);
  });
});

function makeConfig(): AppConfig {
  return {
    provider: 'custom',
    customProtocol: 'openai',
    apiKey: 'test-key',
    baseUrl: 'https://example.test/v1',
    model: 'test-model',
    autoModelPreference: 'balanced',
    activeProfileKey: 'custom:openai',
    profiles: {},
    activeConfigSetId: 'default',
    configSets: [],
    agentCliPath: '',
    defaultWorkdir: '',
    globalSkillsPath: '',
    enableDevLogs: false,
    multiWindowChat: false,
    theme: 'light',
    sandboxEnabled: false,
    memoryEnabled: true,
    superContextMode: 'cold_intent',
    mcpWriteAccessEnabled: true,
    memoryRuntime: {
      llm: {
        inheritFromActive: true,
        apiKey: '',
        baseUrl: '',
        model: '',
        timeoutMs: 180000,
      },
      embedding: {
        inheritFromActive: true,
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
    },
    matterEnabled: true,
    jevEnabled: true,
    typesafeApiKey: '',
    matterRuntime: {
      enabled: true,
      windowStartHour: 8,
      windowEndHour: 21,
      intervalMinutes: 60,
      meetingsIntervalMinutes: 15,
      sensitivity: 'balanced' as const,
      minConfidence: 0,
      maxActiveItems: 25,
      morningBriefEnabled: true,
      endOfDayWrapEnabled: false,
      autoOpenOnLaunch: false,
      sources: {
        calendar: true,
        slack: true,
        gmail: true,
        jira: true,
        hub: true,
        meeting: true,
        launchpad: true,
      },
      sourcePrompts: {
        calendar: '',
        slack: '',
        gmail: '',
        jira: '',
        hub: '',
        meeting: '',
        launchpad: '',
      },
      opportunities: DEFAULT_MATTER_OPPORTUNITIES,
    },
    enableThinking: false,
    desktopNotificationsEnabled: true,
    slackNotificationsEnabled: true,
    profileDosPrompt: '',
    profileDontsPrompt: '',
    profileCustomPrompt: '',
    isConfigured: true,
  };
}

describe('runPiAiOneShot', () => {
  beforeEach(() => {
    completeSimpleMock.mockReset();
    completeSimpleMock.mockResolvedValue({
      content: [{ type: 'text', text: 'ok' }],
      stopReason: 'stop',
    });
  });

  it('passes generation options through to completeSimple', async () => {
    await runPiAiOneShot('hello', 'system', makeConfig(), {
      temperature: 0.2,
      maxTokens: 1234,
    });

    expect(completeSimpleMock).toHaveBeenCalledTimes(1);
    expect(completeSimpleMock.mock.calls[0][2]).toMatchObject({
      apiKey: 'test-key',
      temperature: 0.2,
      maxTokens: 1234,
    });
  });

  it('omits temperature for Claude Fable models', async () => {
    await runPiAiOneShot(
      'hello',
      'system',
      { ...makeConfig(), model: 'anthropic/claude-fable-5' },
      {
        temperature: 0,
        maxTokens: 1000,
      }
    );

    expect(completeSimpleMock).toHaveBeenCalledTimes(1);
    const passed = completeSimpleMock.mock.calls[0][2] as Record<string, unknown>;
    expect(passed.maxTokens).toBe(1000);
    expect(passed).not.toHaveProperty('temperature');
  });

  it('omits temperature for GPT-5 and o-series models', async () => {
    for (const model of ['gpt-5.6', 'gpt-5.6-sol', 'o3', 'o4-mini']) {
      completeSimpleMock.mockClear();
      await runPiAiOneShot(
        'hello',
        'system',
        { ...makeConfig(), model },
        {
          temperature: 0,
          maxTokens: 1000,
        }
      );

      expect(completeSimpleMock).toHaveBeenCalledTimes(1);
      const passed = completeSimpleMock.mock.calls[0][2] as Record<string, unknown>;
      expect(passed).not.toHaveProperty('temperature');
      expect(passed.maxTokens).toBe(1000);
    }
  });

  it('retries without temperature when the provider rejects it', async () => {
    completeSimpleMock
      .mockResolvedValueOnce({
        content: [],
        stopReason: 'error',
        errorMessage: '`temperature` is deprecated for this model.',
      })
      .mockResolvedValueOnce({
        content: [{ type: 'text', text: 'ok' }],
        stopReason: 'stop',
      });

    await runPiAiOneShot('hello', 'system', makeConfig(), {
      temperature: 0.2,
      maxTokens: 50,
    });

    expect(completeSimpleMock).toHaveBeenCalledTimes(2);
    expect(completeSimpleMock.mock.calls[0][2]).toMatchObject({ temperature: 0.2 });
    expect(completeSimpleMock.mock.calls[1][2]).not.toHaveProperty('temperature');
    expect(completeSimpleMock.mock.calls[1][2]).toMatchObject({ maxTokens: 50 });
  });
});
