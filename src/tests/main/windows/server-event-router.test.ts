import { describe, expect, it } from 'vitest';
import { resolveEventTargets } from '../../../main/windows/server-event-router';
import type { ServerEvent } from '../../../renderer/types';

describe('resolveEventTargets', () => {
  const popouts = new Set(['session-a', 'session-b']);

  it('routes stream events to the bound pop-out only when multi-window is enabled', () => {
    const event: ServerEvent = {
      type: 'stream.partial',
      payload: { sessionId: 'session-a', delta: 'hi' },
    };
    expect(resolveEventTargets(event, popouts, { multiWindowChat: true })).toEqual({
      deliverToMain: true,
      popoutSessionIds: ['session-a'],
    });
  });

  it('keeps stream events on main when multi-window is disabled', () => {
    const event: ServerEvent = {
      type: 'stream.partial',
      payload: { sessionId: 'session-a', delta: 'hi' },
    };
    expect(resolveEventTargets(event, popouts, { multiWindowChat: false })).toEqual({
      deliverToMain: true,
      popoutSessionIds: [],
    });
  });

  it('does not route stream events to pop-outs for other sessions', () => {
    const event: ServerEvent = {
      type: 'stream.partial',
      payload: { sessionId: 'session-c', delta: 'hi' },
    };
    expect(resolveEventTargets(event, popouts).popoutSessionIds).toEqual([]);
  });

  it('routes subagent progress by parentSessionId', () => {
    const event: ServerEvent = {
      type: 'subagent.progress',
      payload: {
        parentSessionId: 'session-b',
        subagentId: 'sub-1',
        event: 'text_delta',
        text: 'x',
      },
    };
    expect(resolveEventTargets(event, popouts, { multiWindowChat: true }).popoutSessionIds).toEqual(
      ['session-b']
    );
  });

  it('routes permission prompts to main when main owns the interactive session', () => {
    const event: ServerEvent = {
      type: 'permission.request',
      payload: {
        toolUseId: 't1',
        toolName: 'bash',
        input: {},
        sessionId: 'session-a',
      },
    };
    expect(
      resolveEventTargets(event, popouts, {
        multiWindowChat: true,
        interactiveOwnerForSession: () => 'main',
      })
    ).toEqual({
      deliverToMain: true,
      popoutSessionIds: [],
    });
  });

  it('fans permission dismiss to main and pop-out so both UIs clear stale prompts', () => {
    const event: ServerEvent = {
      type: 'permission.dismiss',
      payload: { toolUseId: 't1' },
    };
    expect(
      resolveEventTargets(event, popouts, {
        multiWindowChat: true,
        interactiveSessionId: 'session-a',
      })
    ).toEqual({
      deliverToMain: true,
      popoutSessionIds: ['session-a'],
    });
  });

  it('routes permission prompts to the pop-out owner when multi-window is enabled', () => {
    const event: ServerEvent = {
      type: 'permission.request',
      payload: {
        toolUseId: 't1',
        toolName: 'bash',
        input: {},
        sessionId: 'session-a',
      },
    };
    expect(resolveEventTargets(event, popouts, { multiWindowChat: true })).toEqual({
      deliverToMain: false,
      popoutSessionIds: ['session-a'],
    });
  });

  it('keeps permission prompts on main when multi-window is disabled', () => {
    const event: ServerEvent = {
      type: 'permission.request',
      payload: {
        toolUseId: 't1',
        toolName: 'bash',
        input: {},
        sessionId: 'session-a',
      },
    };
    expect(
      resolveEventTargets(event, popouts, { multiWindowChat: false }).popoutSessionIds
    ).toEqual([]);
  });

  it('routes session-scoped error events like stream events', () => {
    const event: ServerEvent = {
      type: 'error',
      payload: { message: 'fail', sessionId: 'session-a' },
    };
    expect(resolveEventTargets(event, popouts, { multiWindowChat: true })).toEqual({
      deliverToMain: true,
      popoutSessionIds: ['session-a'],
    });
  });

  it('keeps global errors on main only', () => {
    const event: ServerEvent = {
      type: 'error',
      payload: { message: 'fail' },
    };
    expect(resolveEventTargets(event, popouts, { multiWindowChat: true })).toEqual({
      deliverToMain: true,
      popoutSessionIds: [],
    });
  });

  it('broadcasts config.status to all pop-outs', () => {
    const routed = resolveEventTargets(
      {
        type: 'config.status',
        payload: {
          isConfigured: true,
          config: {
            provider: 'ollama',
            apiKey: '',
            model: 'm',
            activeProfileKey: 'ollama',
            profiles: {},
            activeConfigSetId: 'default',
            configSets: [],
            theme: 'light',
            autoModelPreference: 'balanced',
            isConfigured: true,
          } as import('../../../renderer/types').AppConfig,
        },
      },
      popouts
    );
    expect(routed.popoutSessionIds.sort()).toEqual(['session-a', 'session-b']);
  });
});
