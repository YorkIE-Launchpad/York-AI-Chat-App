import { useEffect } from 'react';
import { useAppStore } from '../store';

const isElectron = typeof window !== 'undefined' && window.electronAPI !== undefined;

/**
 * While a session has a pop-out, route permission/question UI to the window the user is in.
 */
export function useClaimInteractiveOwnerOnFocus(options: {
  owner: 'main' | 'popout';
  /** Pop-out: fixed session. Main: read active + poppedOut at focus time. */
  sessionId?: string;
  enabled?: boolean;
}): void {
  const { owner, sessionId, enabled = true } = options;

  useEffect(() => {
    if (!enabled || !isElectron) return;

    const claim = () => {
      const api = window.electronAPI;
      if (!api?.invoke) return;

      let targetId = sessionId;
      if (owner === 'main') {
        const state = useAppStore.getState();
        const activeId = state.activeSessionId;
        if (!activeId || !state.poppedOutSessionIds[activeId]) return;
        targetId = activeId;
      }
      if (!targetId) return;

      void api.invoke({ type: 'window.claimSession', payload: { sessionId: targetId, owner } });
    };

    claim();
    window.addEventListener('focus', claim);
    return () => window.removeEventListener('focus', claim);
  }, [owner, sessionId, enabled]);
}
