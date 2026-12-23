import { describe, expect, it, beforeEach } from 'vitest';
import { PromptResponseGuard } from '../../../main/windows/prompt-response-guard';
import { SessionUiMirrorStore } from '../../../main/windows/session-ui-mirror';

describe('PromptResponseGuard', () => {
  let mirror: SessionUiMirrorStore;
  let guard: PromptResponseGuard;

  beforeEach(() => {
    mirror = new SessionUiMirrorStore();
    guard = new PromptResponseGuard();
    mirror.applyOutboundEvent({
      type: 'permission.request',
      payload: { toolUseId: 't1', toolName: 'bash', input: {}, sessionId: 's1' },
    });
  });

  it('rejects missing sessionId', () => {
    expect(guard.validatePermissionResponse(mirror, undefined, 't1').ok).toBe(false);
  });

  it('rejects wrong sessionId', () => {
    expect(guard.validatePermissionResponse(mirror, 's2', 't1')).toEqual({
      ok: false,
      reason: 'WRONG_SESSION',
    });
  });

  it('accepts first response and rejects duplicate after consumed', () => {
    expect(guard.validatePermissionResponse(mirror, 's1', 't1').ok).toBe(true);
    guard.markPermissionConsumed('t1');
    expect(guard.validatePermissionResponse(mirror, 's1', 't1')).toEqual({
      ok: false,
      reason: 'ALREADY_CONSUMED',
    });
  });
});
