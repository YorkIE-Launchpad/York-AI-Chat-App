import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resetSlackUserNotifyCacheForTests,
  sendSlackUserNotification,
  type SlackUserNotifyAuth,
  type SlackUserNotifyClient,
} from '../../main/notifications/slack-user-notify';

function auth(overrides: Partial<SlackUserNotifyAuth> = {}): SlackUserNotifyAuth {
  return {
    isConnected: () => true,
    getAccountId: () => 'U123',
    getToken: async () => ({ accessToken: 'xoxp-test', scope: ['chat:write', 'im:write'] }),
    ...overrides,
  };
}

describe('sendSlackUserNotification', () => {
  beforeEach(() => {
    resetSlackUserNotifyCacheForTests();
  });

  it('does nothing when Slack is not connected', async () => {
    const createClient = vi.fn();
    const result = await sendSlackUserNotification(
      { title: 'Done', body: 'Ready' },
      { auth: auth({ isConnected: () => false }), createClient }
    );
    expect(result).toEqual({ status: 'not_connected' });
    expect(createClient).not.toHaveBeenCalled();
  });

  it('opens a self DM and posts the notice, then reuses the channel', async () => {
    const openDm = vi.fn(async () => 'D999');
    const postMessage = vi.fn(async () => undefined);
    const createClient = vi.fn(
      (): SlackUserNotifyClient => ({
        openDm,
        postMessage,
      })
    );
    const deps = { auth: auth(), createClient };

    const first = await sendSlackUserNotification({ title: 'Done', body: 'Ready.' }, deps);
    const second = await sendSlackUserNotification({ title: 'Next', body: 'Also ready.' }, deps);

    expect(first).toEqual({ status: 'sent' });
    expect(second).toEqual({ status: 'sent' });
    expect(openDm).toHaveBeenCalledTimes(1);
    expect(openDm).toHaveBeenCalledWith('U123');
    expect(postMessage).toHaveBeenNthCalledWith(1, 'D999', '*Done*\nReady.');
    expect(postMessage).toHaveBeenNthCalledWith(2, 'D999', '*Next*\nAlso ready.');
    expect(createClient).toHaveBeenCalledWith('xoxp-test');
  });

  it('asks the user to reconnect when Slack rejects the DM scope', async () => {
    const postMessage = vi.fn();
    const createClient = vi.fn(
      (): SlackUserNotifyClient => ({
        openDm: async () => {
          throw Object.assign(new Error('An API error occurred: missing_scope'), {
            data: { error: 'missing_scope' },
          });
        },
        postMessage,
      })
    );
    const result = await sendSlackUserNotification(
      { title: 'Done', body: 'Ready' },
      { auth: auth(), createClient }
    );
    expect(result).toEqual({ status: 'failed', reconnect: true });
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('asks for a reconnect when the stored token is missing im:write', async () => {
    const createClient = vi.fn();
    const result = await sendSlackUserNotification(
      { title: 'Done', body: 'Ready' },
      {
        auth: auth({
          getToken: async () => ({ accessToken: 'xoxp-test', scope: ['chat:write'] }),
        }),
        createClient,
      }
    );
    expect(result).toEqual({ status: 'failed', reconnect: true });
    expect(createClient).not.toHaveBeenCalled();
  });
});
