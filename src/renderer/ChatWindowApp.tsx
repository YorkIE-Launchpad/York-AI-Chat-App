import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from './auth/AuthContext';
import { ChatView } from './components/ChatView';
import { ChatSessionDialogs } from './components/ChatSessionDialogs';
import { applyChatWindowReplay, type ChatWindowReplayState } from './utils/apply-chat-replay';
import { useIPC } from './hooks/useIPC';
import { useDocumentTheme } from './hooks/useDocumentTheme';
import { useClaimInteractiveOwnerOnFocus } from './hooks/useClaimInteractiveOwnerOnFocus';
import { useAppStore } from './store';
import type { Session } from './types';

export function ChatWindowApp({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const { user, loading: authLoading } = useAuth();
  useDocumentTheme();
  // Install the shared server-event listener before history hydration (see useIPC singleton).
  const { invoke, getSessionMessages, getSessionTraceSteps } = useIPC();
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const session = useAppStore((s) => s.sessions.find((item) => item.id === sessionId));

  useClaimInteractiveOwnerOnFocus({ owner: 'popout', sessionId, enabled: ready });

  useEffect(() => {
    useAppStore.getState().initializeChatPopoutSession(sessionId);
  }, [sessionId]);

  useEffect(() => {
    if (!ready || typeof window === 'undefined' || !window.electronAPI) return;
    window.electronAPI.send({
      type: 'app.foregroundSession',
      payload: { sessionId },
    });
  }, [sessionId, ready]);

  useEffect(() => {
    let disposed = false;
    void (async () => {
      try {
        await Promise.resolve();
        const replay = await invoke<ChatWindowReplayState | null>({
          type: 'window.getChatReplayState',
          payload: { sessionId },
        });
        if (!disposed && replay) {
          applyChatWindowReplay(replay);
        }

        const sessions = await invoke<Session[]>({ type: 'session.list', payload: {} });
        if (disposed) return;
        if (!Array.isArray(sessions) || !sessions.some((item) => item.id === sessionId)) {
          setLoadError(t('chat.popoutLoadFailed'));
          return;
        }
        useAppStore.getState().setSessions(sessions);
        useAppStore.getState().openSessionWithDivision(sessionId);
        const [messages, traceSteps] = await Promise.all([
          getSessionMessages(sessionId),
          getSessionTraceSteps(sessionId),
        ]);
        if (disposed) return;
        useAppStore.getState().mergeHydratedMessages(sessionId, messages);
        useAppStore.getState().mergeHydratedTraceSteps(sessionId, traceSteps);
        setReady(true);
      } catch (error) {
        if (!disposed) {
          setLoadError(error instanceof Error ? error.message : t('chat.popoutLoadFailed'));
        }
      }
    })();
    return () => {
      disposed = true;
    };
  }, [sessionId, invoke, getSessionMessages, getSessionTraceSteps, t]);

  if (authLoading) {
    return (
      <div className="flex h-screen items-center justify-center bg-background text-sm text-text-muted">
        {t('common.loading')}
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex h-screen items-center justify-center bg-background px-6 text-center text-sm text-text-secondary">
        {t('chat.popoutSignedOut')}
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex h-screen items-center justify-center bg-background px-6 text-center text-sm text-text-secondary">
        {loadError}
      </div>
    );
  }

  if (!ready || !session) {
    return (
      <div className="flex h-screen items-center justify-center bg-background text-sm text-text-muted">
        {t('common.loading')}
      </div>
    );
  }

  return (
    <div className="flex h-screen min-h-0 flex-col overflow-hidden">
      <ChatView />
      <ChatSessionDialogs />
    </div>
  );
}
