export type InteractiveSessionOwner = 'main' | 'popout';

/**
 * Which window receives interactive prompts (permission/question/sleep/sudo) when a pop-out exists.
 * Stream/trace events are mirrored to both windows regardless.
 */
export class SessionInteractiveOwnerStore {
  private readonly bySession = new Map<string, InteractiveSessionOwner>();

  resolve(sessionId: string, hasPopout: boolean): InteractiveSessionOwner {
    if (!hasPopout) return 'main';
    return this.bySession.get(sessionId) ?? 'popout';
  }

  set(sessionId: string, owner: InteractiveSessionOwner): void {
    this.bySession.set(sessionId, owner);
  }

  delete(sessionId: string): void {
    this.bySession.delete(sessionId);
  }
}
