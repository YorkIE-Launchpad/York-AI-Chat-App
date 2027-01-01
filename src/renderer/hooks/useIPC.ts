import { useEffect, useCallback } from 'react';
import { useAppStore } from '../store';
import type {
  AppConfig,
  ClientEvent,
  ServerEvent,
  PermissionResult,
  Session,
  Message,
  TraceStep,
  ContentBlock,
} from '../types';
import { handleSubagentProgressEvent } from './useSubagentProgress';
import { clearTurnStateOnServerError } from '../utils/clear-turn-on-error';
import {
  findLatestUserMessageId,
  isCompactionTraceStep,
  shouldActivatePendingTurn,
  shouldClearActiveTurnOnStreamMessage,
} from '../utils/active-turn';
import { clearSteerAnchor, consumeSteerAnchor, rememberSteerAnchor } from '../utils/steer-anchor';
import {
  STALE_TURN_WATCHDOG_INTERVAL_MS,
  applyStaleTurnDecision,
  decideStaleTurnAction,
  findStaleActiveTurnSessionIds,
  resolveMainSessionStatus,
} from '../utils/stale-turn-watchdog';
import i18n from '../i18n/config';
import {
  divisionPayloadFromActiveDivision,
  type SessionDivisionFields,
} from '../../shared/workspace-division';
import { readStoredUser } from '../auth/auth-storage';
import { FIND_IN_CHAT_EVENT } from '../utils/chat-find';

/** Kept in sync with `SNAP_OPEN_SESSION_WINDOW_EVENT` in useSnapOpenSession (avoids a circular import). */
const SNAP_OPEN_SESSION_WINDOW_EVENT = 'growthos:snap-open-session';

function sharedChatAuthor(sessionId: string): { authorName: string } | undefined {
  const session = useAppStore.getState().sessions.find((item) => item.id === sessionId);
  if (!session?.collabRoomId) return undefined;
  const user = readStoredUser();
  const authorName = user?.name?.trim() || user?.email?.trim();
  if (!authorName) return undefined;
  return { authorName };
}

function sessionIdFromServerEvent(event: ServerEvent): string | undefined {
  if (!('payload' in event) || event.payload == null || typeof event.payload !== 'object') {
    return undefined;
  }
  const payload = event.payload as { sessionId?: unknown };
  return typeof payload.sessionId === 'string' ? payload.sessionId : undefined;
}

// Check if running in Electron
const isElectron = typeof window !== 'undefined' && window.electronAPI !== undefined;

// Module-level singleton guard so only the FIRST useIPC() caller installs the
// server-event listener. Other callers (PermissionDialog, Sidebar, ChatView,
// etc.) still get the callback API but must NOT re-register the listener —
// the preload's `on()` is a "single-slot" bridge and re-registering (or
// unmounting a subsequent useIPC caller) tears down the single shared
// listener, silently dropping subsequent events from main.
let ipcListenerInstalled = false;

/** Thinking step id received before optimistic activateNextTurn (session.start race). */
const pendingThinkingStepIds: Record<string, string> = {};

/** Per-session last activity timestamp for stale-turn recovery (shared with respondToQuestion). */
const lastServerEventAt: Record<string, number> = {};

function bindPendingThinkingStep(sessionId: string): void {
  const stepId = pendingThinkingStepIds[sessionId];
  if (!stepId) return;
  delete pendingThinkingStepIds[sessionId];
  const ss = useAppStore.getState().sessionStates[sessionId];
  if (ss?.activeTurn) {
    useAppStore.getState().updateActiveTurnStep(sessionId, stepId);
  }
}

export function useIPC() {
  // Handle incoming server events - only setup once across all useIPC() callers.
  // See module-level `ipcListenerInstalled` guard above for the full reason.
  useEffect(() => {
    if (!isElectron) {
      console.log('[useIPC] Not in Electron, skipping IPC setup');
      return;
    }

    if (ipcListenerInstalled) {
      // A previous useIPC() caller already installed the shared listener.
      // Do nothing here — and crucially return no cleanup, so unmounting
      // this component does NOT tear down the shared listener.
      return;
    }
    ipcListenerInstalled = true;

    console.log('[useIPC] Setting up IPC listener (once)');

    // --- RAF batching for high-frequency events ---
    const pendingPartials: Record<string, string[]> = {};
    let partialRafId: number | null = null;

    const pendingThinking: Record<string, string[]> = {};
    let thinkingRafId: number | null = null;

    const flushPartials = () => {
      partialRafId = null;
      const store = useAppStore.getState();
      for (const sessionId in pendingPartials) {
        const chunks = pendingPartials[sessionId];
        if (chunks.length > 0) {
          store.setPartialMessage(sessionId, chunks.join(''));
          pendingPartials[sessionId] = [];
        }
      }
    };

    const bufferPartial = (sessionId: string, delta: string) => {
      if (!pendingPartials[sessionId]) pendingPartials[sessionId] = [];
      pendingPartials[sessionId].push(delta);
      if (partialRafId === null) {
        partialRafId = requestAnimationFrame(flushPartials);
      }
    };

    const flushThinking = () => {
      thinkingRafId = null;
      const store = useAppStore.getState();
      for (const sessionId in pendingThinking) {
        const chunks = pendingThinking[sessionId];
        if (chunks.length > 0) {
          store.setPartialThinking(sessionId, chunks.join(''));
          pendingThinking[sessionId] = [];
        }
      }
    };

    const bufferThinking = (sessionId: string, delta: string) => {
      if (!pendingThinking[sessionId]) pendingThinking[sessionId] = [];
      pendingThinking[sessionId].push(delta);
      if (thinkingRafId === null) {
        thinkingRafId = requestAnimationFrame(flushThinking);
      }
    };

    type TraceAction =
      | { kind: 'add'; sessionId: string; step: TraceStep }
      | { kind: 'update'; sessionId: string; stepId: string; updates: Partial<TraceStep> };
    let pendingTraces: TraceAction[] = [];
    let traceRafId: number | null = null;

    const flushTraces = () => {
      traceRafId = null;
      const store = useAppStore.getState();
      for (const action of pendingTraces) {
        if (action.kind === 'add') {
          store.addTraceStep(action.sessionId, action.step);
        } else {
          store.updateTraceStep(action.sessionId, action.stepId, action.updates);
        }
      }
      pendingTraces = [];
    };

    const bufferTrace = (action: TraceAction) => {
      pendingTraces.push(action);
      if (traceRafId === null) {
        traceRafId = requestAnimationFrame(flushTraces);
      }
    };

    const applyConfigSnapshot = (config: AppConfig, isConfigured: boolean) => {
      const store = useAppStore.getState();
      const isInitialConfigStatus = !store.hasSeenInitialConfigStatus;
      store.setIsConfigured(isConfigured);
      store.setAppConfig(config);
      store.setSettings({ theme: config.theme || 'light' });
      if (isInitialConfigStatus) {
        store.markInitialConfigStatusSeen();
      }
    };

    const cleanup = window.electronAPI.on((event: ServerEvent) => {
      const store = useAppStore.getState();
      if (event.type !== 'stream.partial' && event.type !== 'stream.thinking') {
        console.log('[useIPC] Received event:', event.type);
      }

      const eventSessionId = sessionIdFromServerEvent(event);
      if (eventSessionId) {
        lastServerEventAt[eventSessionId] = Date.now();
      }

      try {
        switch (event.type) {
          case 'session.list':
            store.setSessions(event.payload.sessions);
            break;

          case 'brainstorm.updated':
            store.upsertBrainstorm(event.payload.brainstorm);
            break;

          case 'brainstorm.deleted':
            store.removeBrainstorm(event.payload.id);
            break;

          case 'session.status':
            store.updateSession(event.payload.sessionId, {
              status: event.payload.status,
              ...(event.payload.updatedAt !== undefined
                ? { updatedAt: event.payload.updatedAt }
                : {}),
            });
            if (event.payload.status !== 'running') {
              clearSteerAnchor(event.payload.sessionId);
              store.finishExecutionClock(event.payload.sessionId);
              store.setLoading(false);
              store.clearActiveTurn(event.payload.sessionId);
              store.clearPendingTurns(event.payload.sessionId);
              store.clearQueuedMessages(event.payload.sessionId);
              store.clearPendingQuestion(event.payload.sessionId);
              store.clearPendingSleep(event.payload.sessionId);
            }
            break;

          case 'session.update':
            store.updateSession(event.payload.sessionId, event.payload.updates);
            break;

          case 'stream.message':
            console.log(
              '[useIPC] stream.message received:',
              event.payload.message.role,
              Array.isArray(event.payload.message.content)
                ? event.payload.message.content.map((block) => block.type).join(',')
                : ''
            );
            if (event.payload.message.role === 'user') {
              if (event.payload.remote) {
                store.addMessage(event.payload.sessionId, event.payload.message, {
                  remote: true,
                });
              } else {
                store.ingestCommittedUserMessage(event.payload.sessionId, event.payload.message);
              }
              break;
            }
            // Clear pending partial buffer to prevent RAF from appending stale chunks
            delete pendingPartials[event.payload.sessionId];
            // Clear thinking buffer too — final thinking is in the message content blocks
            delete pendingThinking[event.payload.sessionId];
            store.addMessage(event.payload.sessionId, event.payload.message, {
              remote: event.payload.remote,
            });
            // Keep activeTurn across text+tool_use rounds so later partials still render.
            if (
              !event.payload.remote &&
              shouldClearActiveTurnOnStreamMessage(event.payload.message)
            ) {
              delete pendingThinkingStepIds[event.payload.sessionId];
              store.clearActiveTurn(event.payload.sessionId);
            }
            break;

          case 'stream.messageUpdate':
            store.updateMessage(event.payload.sessionId, event.payload.message.id, {
              content: event.payload.message.content,
              ...(event.payload.message.authorName
                ? { authorName: event.payload.message.authorName }
                : {}),
              ...(event.payload.message.authorSub
                ? { authorSub: event.payload.message.authorSub }
                : {}),
            });
            break;

          case 'stream.partial':
            bufferPartial(event.payload.sessionId, event.payload.delta);
            break;

          case 'stream.userDelivered': {
            const sessionId = event.payload.sessionId;
            const messageId = consumeSteerAnchor(sessionId);
            if (!messageId) break;
            delete pendingPartials[sessionId];
            delete pendingThinking[sessionId];
            store.rebindActiveTurn(sessionId, messageId);
            break;
          }

          case 'stream.thinking':
            bufferThinking(event.payload.sessionId, event.payload.delta);
            break;

          case 'trace.step': {
            const step = event.payload.step;
            // Compaction steps must not rebind activeTurn.stepId (would break gated clears).
            if (
              step.type === 'thinking' &&
              step.status === 'running' &&
              !isCompactionTraceStep(step)
            ) {
              const currentState = useAppStore.getState();
              const ss = currentState.sessionStates[event.payload.sessionId];
              const pending = ss?.pendingTurns || [];
              const activeTurn = ss?.activeTurn;
              if (shouldActivatePendingTurn(Boolean(activeTurn)) && pending.length > 0) {
                store.activateNextTurn(event.payload.sessionId, step.id);
              } else if (activeTurn) {
                // Bind the real stepId so a mock stepId does not prevent cleanup
                store.updateActiveTurnStep(event.payload.sessionId, step.id);
              } else {
                const lastUserId = findLatestUserMessageId(ss?.messages ?? []);
                if (lastUserId) {
                  store.beginActiveTurn(event.payload.sessionId, step.id, lastUserId);
                } else {
                  pendingThinkingStepIds[event.payload.sessionId] = step.id;
                }
              }
            }
            bufferTrace({
              kind: 'add',
              sessionId: event.payload.sessionId,
              step,
            });
            break;
          }

          case 'trace.update':
            if (
              event.payload.updates.status &&
              (event.payload.updates.status === 'completed' ||
                event.payload.updates.status === 'error')
            ) {
              store.clearActiveTurn(event.payload.sessionId, event.payload.stepId);
            }
            bufferTrace({
              kind: 'update',
              sessionId: event.payload.sessionId,
              stepId: event.payload.stepId,
              updates: event.payload.updates,
            });
            break;

          case 'permission.request':
            store.enqueuePermission(event.payload);
            store.rememberAskedPermissionTool(
              event.payload.sessionId,
              event.payload.canonicalToolName || event.payload.toolName
            );
            break;

          case 'permission.dismiss': {
            store.dequeuePermission(event.payload.toolUseId);
            if (event.payload.reason === 'transferred') {
              break;
            }
            if (
              typeof document !== 'undefined' &&
              document.hasFocus() &&
              event.payload.reason === 'timeout'
            ) {
              store.setGlobalNotice({
                id: `permission-timeout-${event.payload.toolUseId}`,
                type: 'warning',
                message: '',
                messageKey: 'permission.timedOut',
              });
            } else if (
              typeof document !== 'undefined' &&
              document.hasFocus() &&
              event.payload.reason === 'auto_approved'
            ) {
              store.setGlobalNotice({
                id: `permission-auto-approved-${event.payload.toolUseId}`,
                type: 'info',
                message: '',
                messageKey: 'permission.autoApproved',
              });
            }
            break;
          }

          case 'permission.sessionAlwaysAllow':
            store.setSessionAlwaysAllow(event.payload.sessionId, event.payload.tools);
            break;

          case 'permission.rulesUpdated':
            store.setSettings({ permissionRules: event.payload.permissionRules });
            break;

          case 'question.request':
            store.setPendingQuestion(event.payload);
            break;

          case 'question.dismiss':
            store.clearPendingQuestion(event.payload.sessionId, event.payload.questionId);
            break;
          case 'sleep.request':
            store.setPendingSleep(event.payload);
            break;
          case 'sleep.dismiss':
            store.clearPendingSleep(event.payload.sessionId, event.payload.sleepId);
            break;

          case 'chat.window.popoutChanged':
            store.setPopoutSessionOpen(event.payload.sessionId, event.payload.open);
            break;

          case 'chat.notification':
            store.setGlobalNotice({
              id: `chat-notify-${event.payload.sessionId}-${Date.now()}`,
              type: event.payload.level === 'attention' ? 'warning' : 'success',
              message: `${event.payload.title}: ${event.payload.body}`,
              durationMs: 8000,
            });
            break;

          case 'stream.executionTime':
            store.updateMessage(event.payload.sessionId, event.payload.messageId, {
              executionTimeMs: event.payload.executionTimeMs,
            });
            break;

          case 'sudo.password.request':
            store.setPendingSudoPassword(event.payload);
            break;

          case 'sudo.password.dismiss': {
            const currentSudo = useAppStore.getState().pendingSudoPassword;
            if (currentSudo?.toolUseId === event.payload.toolUseId) {
              store.setPendingSudoPassword(null);
            }
            break;
          }

          case 'config.status': {
            console.log('[useIPC] config.status received:', event.payload.isConfigured);
            applyConfigSnapshot(event.payload.config, event.payload.isConfigured);
            break;
          }

          case 'sandbox.progress':
            console.log(
              '[useIPC] sandbox.progress received:',
              event.payload.phase,
              event.payload.message
            );
            store.setSandboxSetupProgress(event.payload);
            break;

          case 'sandbox.sync':
            console.log(
              '[useIPC] sandbox.sync received:',
              event.payload.phase,
              event.payload.message
            );
            store.setSandboxSyncStatus(event.payload);
            break;

          case 'skills.storageChanged':
            console.log(
              '[useIPC] skills.storageChanged received:',
              event.payload.path,
              event.payload.reason
            );
            store.setSkillsStorageChangeEvent(event.payload);
            store.setSkillsStorageChangedAt(Date.now());
            break;

          case 'workdir.changed':
            console.log('[useIPC] workdir.changed received:', event.payload.path);
            {
              const nextPath = event.payload.path || null;
              store.setWorkingDir(nextPath);
              // Pin the app default from main initialization (userData/default_working_dir).
              if (event.payload.isDefault && nextPath) {
                store.setDefaultWorkingDir(nextPath);
              }
            }
            break;

          case 'session.contextInfo':
            store.setSessionContextWindow(event.payload.sessionId, event.payload.contextWindow);
            break;

          case 'session.autoRoute':
            console.log(
              '[useIPC] Auto routed to',
              `${event.payload.provider}/${event.payload.modelId}`,
              `(tier=${event.payload.tier}, score=${event.payload.score})`
            );
            store.updateSession(event.payload.sessionId, {
              model: `${event.payload.provider}/${event.payload.modelId}`,
            });
            break;

          case 'error': {
            console.error('[useIPC] Server error:', event.payload.message);
            clearTurnStateOnServerError(store);
            const errorSessionId =
              typeof event.payload.sessionId === 'string' ? event.payload.sessionId : undefined;
            const showErrorToast = !errorSessionId || store.activeSessionId === errorSessionId;
            if (!showErrorToast) break;
            if (event.payload.code === 'CONFIG_REQUIRED_ACTIVE_SET') {
              store.setGlobalNotice({
                id: `notice-config-required-${Date.now()}`,
                type: 'warning',
                message: i18n.t('api.configRequiredActiveSet'),
                messageKey: 'api.configRequiredActiveSet',
              });
            } else if (event.payload.code === 'AUTH_REQUIRED') {
              store.setGlobalNotice({
                id: `notice-auth-required-${Date.now()}`,
                type: 'error',
                message: event.payload.message,
              });
            } else {
              store.setGlobalNotice({
                id: `notice-error-${Date.now()}`,
                type: 'error',
                message: event.payload.message,
              });
            }
            break;
          }

          case 'chat-loop.update':
            store.setChatLoopStatus(event.payload.sessionId, event.payload.status);
            break;

          case 'yorkLlm.queue': {
            const sessionId = event.payload.sessionId;
            if (!sessionId) break;
            if (event.payload.status === 'done') {
              store.setYorkLlmQueueStatus(sessionId, null);
            } else {
              store.setYorkLlmQueueStatus(sessionId, {
                status: event.payload.status,
                position: event.payload.position,
                activeCount: event.payload.activeCount,
                maxConcurrent: event.payload.maxConcurrent,
                waitingCount: event.payload.waitingCount,
              });
            }
            break;
          }

          case 'liveAssist.sessionStarted': {
            const existing = store.sessions.find((s) => s.id === event.payload.sessionId);
            if (existing) {
              store.updateSession(event.payload.sessionId, event.payload.session);
            } else {
              store.addSession(event.payload.session);
            }
            store.openSessionWithDivision(event.payload.sessionId);
            store.setShowSettings(false);
            store.setShowMatter(false);
            store.setAskGrowthOSOpen(false);
            break;
          }

          case 'notice': {
            const noticeType = event.payload.noticeType || 'warning';
            if (event.payload.code === 'PROJECT_SCOPE_VIOLATION') {
              const projectName = event.payload.projectName || 'this project';
              store.setGlobalNotice({
                id: `notice-project-scope-${Date.now()}`,
                type: noticeType,
                message: event.payload.message,
                messageKey: 'workspace.projectScopeViolation',
                messageValues: { projectName },
                durationMs: 10000,
              });
            } else {
              store.setGlobalNotice({
                id: `notice-${Date.now()}`,
                type: noticeType,
                message: event.payload.message,
              });
            }
            break;
          }

          case 'native-theme.changed':
            store.setSystemDarkMode(event.payload.shouldUseDarkColors);
            break;

          case 'new-session':
            store.setActiveSession(null);
            store.setShowSettings(false);
            store.setAskGrowthOSOpen(false);
            break;

          case 'open-ask-growthos':
            store.setAskGrowthOSOpen(true);
            break;

          case 'open-ask-growthos-toggle':
            store.toggleAskGrowthOS();
            break;

          case 'snap-open-session':
            window.dispatchEvent(new Event(SNAP_OPEN_SESSION_WINDOW_EVENT));
            break;

          case 'navigate':
            if (event.payload === 'settings') {
              store.setShowSettings(true);
            }
            break;

          case 'find-in-chat':
            window.dispatchEvent(
              new CustomEvent(FIND_IN_CHAT_EVENT, {
                detail:
                  event.payload === 'next' || event.payload === 'previous' ? event.payload : 'open',
              })
            );
            break;

          case 'subagent.progress':
            handleSubagentProgressEvent(event.payload);
            break;

          case 'compaction.result': {
            const { sessionId, summary, tokensBefore, readFiles, modifiedFiles, isManual } =
              event.payload;
            store.addCompactionEvent(sessionId, {
              id: `compact-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              timestamp: Date.now(),
              tokensBefore,
              tokensAfter: null,
              summary,
              readFiles,
              modifiedFiles,
              type: isManual ? 'manual' : 'auto',
            });
            break;
          }

          default:
            console.log('[useIPC] Unknown server event:', event);
        }
      } catch (err) {
        console.error('[useIPC] Error handling server event:', event.type, err);
      }
    });

    let disposed = false;

    const runStaleTurnWatchdog = async () => {
      if (disposed) return;
      const store = useAppStore.getState();
      const now = Date.now();
      const staleIds = findStaleActiveTurnSessionIds({
        now,
        lastServerEventAt,
        sessionStates: store.sessionStates,
      });
      if (staleIds.length === 0) return;

      let sessions: Session[] | null = null;
      try {
        sessions = await window.electronAPI.invoke<Session[]>({
          type: 'session.list',
          payload: {},
        });
      } catch (err) {
        console.warn('[useIPC] Stale-turn watchdog failed to list sessions:', err);
        return;
      }
      if (disposed) return;

      const latest = useAppStore.getState();
      for (const sessionId of staleIds) {
        if (!latest.sessionStates[sessionId]?.activeTurn) continue;
        const lastAt = lastServerEventAt[sessionId] ?? 0;
        const quietMs = Date.now() - lastAt;
        const mainStatus = resolveMainSessionStatus(sessions ?? undefined, sessionId);
        const awaitingUserInput = Boolean(
          latest.pendingQuestionsBySessionId[sessionId] ||
          latest.pendingPermission?.sessionId === sessionId ||
          latest.permissionQueue.some((p) => p.sessionId === sessionId)
        );
        const decision = decideStaleTurnAction({ quietMs, mainStatus, awaitingUserInput });
        if (decision.action === 'none') continue;
        console.warn(
          '[useIPC] Stale-turn watchdog recovering session',
          sessionId,
          decision.action,
          `quietMs=${quietMs}`
        );
        applyStaleTurnDecision(latest, sessionId, decision, { now: Date.now() });
        // Avoid immediately re-triggering for the same quiet window.
        lastServerEventAt[sessionId] = Date.now();
      }
    };

    const staleTurnWatchdogId = window.setInterval(() => {
      void runStaleTurnWatchdog();
    }, STALE_TURN_WATCHDOG_INTERVAL_MS);

    void (async () => {
      try {
        const [config, isConfigured, systemTheme] = await Promise.all([
          window.electronAPI.config.get(),
          window.electronAPI.config.isConfigured(),
          window.electronAPI.getSystemTheme(),
        ]);
        if (disposed) {
          return;
        }
        const store = useAppStore.getState();
        store.setSystemDarkMode(Boolean(systemTheme?.shouldUseDarkColors));
        applyConfigSnapshot(config, Boolean(isConfigured));

        // Hydrate active chat loops/goals so sidebar can show type icons.
        try {
          const loops = await window.electronAPI.loop.list();
          if (!disposed && Array.isArray(loops)) {
            const storeAfter = useAppStore.getState();
            for (const status of loops) {
              if (status?.sessionId && !status.stopReason) {
                storeAfter.setChatLoopStatus(status.sessionId, status);
              }
            }
          }
        } catch (loopErr) {
          console.warn('[useIPC] Failed to hydrate chat loops:', loopErr);
        }

        // Hydrate main-process permission rules from the renderer's (possibly
        // persisted) settings so the agent has them before the first tool call.
        // Re-read the store after applyConfigSnapshot so we send the latest
        // persisted rules, not a stale pre-hydration snapshot.
        try {
          const latest = useAppStore.getState();
          window.electronAPI.send({
            type: 'settings.update',
            payload: { permissionRules: latest.settings.permissionRules } as Record<
              string,
              unknown
            >,
          });
        } catch (syncErr) {
          console.warn('[useIPC] Failed to sync permissionRules to main:', syncErr);
        }
      } catch (error) {
        console.error('[useIPC] Failed to bootstrap config/theme state:', error);
      }
    })();

    // Cleanup on unmount only
    return () => {
      disposed = true;
      window.clearInterval(staleTurnWatchdogId);
      console.log('[useIPC] Cleaning up IPC listener');
      // Flush any pending RAF batches before cancelling to avoid lost updates
      if (partialRafId !== null) {
        cancelAnimationFrame(partialRafId);
        flushPartials();
      }
      if (thinkingRafId !== null) {
        cancelAnimationFrame(thinkingRafId);
        flushThinking();
      }
      if (traceRafId !== null) {
        cancelAnimationFrame(traceRafId);
        flushTraces();
      }
      cleanup?.();
      // Reset guard so a subsequent mount (e.g., React Strict Mode double-
      // invoke in dev) re-installs the listener instead of silently running
      // with a torn-down bridge.
      ipcListenerInstalled = false;
    };
  }, []); // Empty deps - setup listener only once!

  // Get actions for the rest of the hook
  const addSession = useAppStore((s) => s.addSession);
  const replacePendingSession = useAppStore((s) => s.replacePendingSession);
  const removeSession = useAppStore((s) => s.removeSession);
  const updateSession = useAppStore((s) => s.updateSession);
  const addMessage = useAppStore((s) => s.addMessage);
  const setLoading = useAppStore((s) => s.setLoading);
  const dequeuePermission = useAppStore((s) => s.dequeuePermission);
  const clearPendingQuestion = useAppStore((s) => s.clearPendingQuestion);
  const clearPendingSleep = useAppStore((s) => s.clearPendingSleep);
  const clearActiveTurn = useAppStore((s) => s.clearActiveTurn);
  const activateNextTurn = useAppStore((s) => s.activateNextTurn);
  const clearPendingTurns = useAppStore((s) => s.clearPendingTurns);
  const cancelQueuedMessages = useAppStore((s) => s.cancelQueuedMessages);
  const removeQueuedMessageFromStore = useAppStore((s) => s.removeQueuedMessage);
  const promoteQueuedMessageFromStore = useAppStore((s) => s.promoteQueuedMessage);
  const startExecutionClock = useAppStore((s) => s.startExecutionClock);
  const finishExecutionClock = useAppStore((s) => s.finishExecutionClock);

  // Send event to main process
  const send = useCallback((event: ClientEvent) => {
    if (!isElectron) {
      console.log('[useIPC] Browser mode - would send:', event.type);
      return;
    }
    console.log('[useIPC] Sending:', event.type);
    window.electronAPI.send(event);
  }, []);

  // Invoke and wait for response
  const invoke = useCallback(async <T>(event: ClientEvent): Promise<T> => {
    if (!isElectron) {
      console.log('[useIPC] Browser mode - would invoke:', event.type);
      return null as T;
    }
    console.log('[useIPC] Invoking:', event.type);
    return window.electronAPI.invoke<T>(event);
  }, []);

  // Start a new session
  const startSession = useCallback(
    async (
      title: string,
      promptOrContent: string | ContentBlock[],
      cwd?: string,
      options?: {
        incognito?: boolean;
        /**
         * Force workspace division for this session (e.g. Matter → Hub).
         * Also switches the UI active division so the chat shows in that workspace.
         */
        division?: 'general' | 'hub';
      }
    ) => {
      setLoading(true);
      console.log('[useIPC] Starting session:', title, options?.incognito ? '(incognito)' : '');

      if (options?.division === 'hub' || options?.division === 'general') {
        useAppStore.getState().setActiveDivision({ kind: options.division });
      }

      const activeDivision = useAppStore.getState().activeDivision;
      const divisionPayload = divisionPayloadFromActiveDivision(activeDivision);

      const incognito =
        options?.incognito === true || useAppStore.getState().incognitoDraft === true;
      const skillsDisabled = useAppStore.getState().skillsOffDraft === true;

      // Normalize input to ContentBlock array
      const content: ContentBlock[] =
        typeof promptOrContent === 'string'
          ? [{ type: 'text', text: promptOrContent }]
          : promptOrContent;

      // Extract text for legacy backend and session title (if needed)
      const textContent = content.find((block) => block.type === 'text');
      const prompt = textContent && 'text' in textContent ? textContent.text : '';

      // Browser mode mock
      if (!isElectron) {
        const sessionId = `mock-session-${Date.now()}`;
        const session: Session = {
          id: sessionId,
          title: title || (incognito ? 'Incognito' : 'New Session'),
          status: 'running',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          cwd: cwd || '',
          mountedPaths: [],
          allowedTools: [
            'webfetch',
            'websearch',
            'read',
            'write',
            'edit',
            'list_directory',
            'glob',
            'grep',
          ],
          memoryEnabled: !incognito,
          incognito: incognito || undefined,
          ...divisionPayload,
        };

        addSession(session);
        useAppStore.getState().setActiveSession(sessionId);

        const userMessage: Message = {
          id: `msg-user-${Date.now()}`,
          sessionId,
          role: 'user',
          content,
          timestamp: Date.now(),
        };
        addMessage(sessionId, userMessage);
        startExecutionClock(sessionId, userMessage.timestamp);
        const mockStepId = `mock-step-${Date.now()}`;
        activateNextTurn(sessionId, mockStepId);

        await new Promise((resolve) => setTimeout(resolve, 500));

        const assistantMessage: Message = {
          id: `msg-assistant-${Date.now()}`,
          sessionId,
          role: 'assistant',
          content: [{ type: 'text', text: `Mock response to: "${prompt}"` }],
          timestamp: Date.now(),
        };
        addMessage(sessionId, assistantMessage);

        updateSession(sessionId, { status: 'idle' });
        clearActiveTurn(sessionId, mockStepId);
        setLoading(false);

        return session;
      }

      // Electron mode — open chat immediately with a pending session, then reconcile.
      const pendingId = `pending-session-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
      const now = Date.now();
      const optimisticSession: Session = {
        id: pendingId,
        title: title || (incognito ? 'Incognito' : 'New Session'),
        status: 'running',
        createdAt: now,
        updatedAt: now,
        cwd: cwd || '',
        mountedPaths: [],
        allowedTools: [
          'webfetch',
          'websearch',
          'read',
          'write',
          'edit',
          'list_directory',
          'glob',
          'grep',
        ],
        memoryEnabled: !incognito,
        incognito: incognito || undefined,
        skillsDisabled: skillsDisabled || undefined,
        ...divisionPayload,
      };

      addSession(optimisticSession);
      useAppStore.getState().setActiveSession(pendingId);

      const userMessage: Message = {
        id: `msg-user-${now}`,
        sessionId: pendingId,
        role: 'user',
        content,
        timestamp: now,
      };
      addMessage(pendingId, userMessage);
      startExecutionClock(pendingId, userMessage.timestamp);
      const mockStepId = `pending-step-${now}`;
      activateNextTurn(pendingId, mockStepId);

      try {
        const session = await invoke<Session>({
          type: 'session.start',
          payload: {
            title,
            prompt,
            cwd,
            content, // Send full content blocks including images
            incognito: incognito || undefined,
            skillsDisabled: skillsDisabled || undefined,
            memoryEnabled: incognito ? false : undefined,
            ...divisionPayload,
          },
        });
        if (session) {
          replacePendingSession(pendingId, session);
          bindPendingThinkingStep(session.id);
          return session;
        }

        removeSession(pendingId);
        useAppStore.getState().setGlobalNotice({
          id: `notice-session-start-${Date.now()}`,
          type: 'error',
          message: i18n.t('chat.startFailed'),
          messageKey: 'chat.startFailed',
        });
        setLoading(false);
        return null;
      } catch (e) {
        removeSession(pendingId);
        clearTurnStateOnServerError(useAppStore.getState());
        useAppStore.getState().setGlobalNotice({
          id: `notice-session-start-${Date.now()}`,
          type: 'error',
          message: e instanceof Error ? e.message : i18n.t('chat.startFailed'),
          messageKey: e instanceof Error ? undefined : 'chat.startFailed',
        });
        setLoading(false);
        return null;
      }
    },
    [
      invoke,
      addSession,
      replacePendingSession,
      removeSession,
      addMessage,
      updateSession,
      setLoading,
      activateNextTurn,
      clearActiveTurn,
      startExecutionClock,
    ]
  );

  /**
   * Create an idle session (no prompt / no agent turn). Used by Matter Chat so the
   * user can provide guidance before any LLM usage.
   */
  const createSession = useCallback(
    async (
      title: string,
      cwd?: string,
      options?: {
        incognito?: boolean;
        division?: 'general' | 'hub';
      }
    ) => {
      console.log(
        '[useIPC] Creating idle session:',
        title,
        options?.incognito ? '(incognito)' : ''
      );

      if (options?.division === 'hub' || options?.division === 'general') {
        useAppStore.getState().setActiveDivision({ kind: options.division });
      }

      const activeDivision = useAppStore.getState().activeDivision;
      const divisionPayload = divisionPayloadFromActiveDivision(activeDivision);

      const incognito =
        options?.incognito === true || useAppStore.getState().incognitoDraft === true;

      if (!isElectron) {
        const sessionId = `mock-session-${Date.now()}`;
        const session: Session = {
          id: sessionId,
          title: title || (incognito ? 'Incognito' : 'New Session'),
          status: 'idle',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          cwd: cwd || '',
          mountedPaths: [],
          allowedTools: [
            'webfetch',
            'websearch',
            'read',
            'write',
            'edit',
            'list_directory',
            'glob',
            'grep',
          ],
          memoryEnabled: !incognito,
          incognito: incognito || undefined,
          ...divisionPayload,
        };

        addSession(session);
        useAppStore.getState().setActiveSession(sessionId);
        return session;
      }

      try {
        const session = await invoke<Session>({
          type: 'session.create',
          payload: {
            title,
            cwd,
            incognito: incognito || undefined,
            memoryEnabled: incognito ? false : undefined,
            ...divisionPayload,
          },
        });
        if (session) {
          addSession(session);
          useAppStore.getState().setActiveSession(session.id);
        }
        return session;
      } catch (e) {
        useAppStore.getState().setGlobalNotice({
          id: `notice-session-create-${Date.now()}`,
          type: 'error',
          message: e instanceof Error ? e.message : i18n.t('chat.startFailed'),
          messageKey: e instanceof Error ? undefined : 'chat.startFailed',
        });
        return null;
      }
    },
    [invoke, addSession]
  );

  // Optimistic user bubble + turn clock, then send continue or edit-last.
  const submitSessionPrompt = useCallback(
    async (
      sessionId: string,
      promptOrContent: string | ContentBlock[],
      eventType: 'session.continue' | 'session.editLast'
    ) => {
      setLoading(true);
      console.log('[useIPC] Submitting session prompt:', eventType, sessionId);

      const content: ContentBlock[] =
        typeof promptOrContent === 'string'
          ? [{ type: 'text', text: promptOrContent }]
          : promptOrContent;

      const textContent = content.find((block) => block.type === 'text');
      const prompt = textContent && 'text' in textContent ? textContent.text : '';

      const store = useAppStore.getState();
      const isSessionRunning =
        store.sessions.find((session) => session.id === sessionId)?.status === 'running';
      const ss = store.sessionStates[sessionId];
      const hasActiveTurn = Boolean(ss?.activeTurn);
      const hasPending = (ss?.pendingTurns?.length ?? 0) > 0;
      const shouldQueue = isSessionRunning || hasActiveTurn || hasPending;
      const userMessage: Message = {
        id: `msg-user-${Date.now()}`,
        sessionId,
        role: 'user',
        content,
        timestamp: Date.now(),
        localStatus: shouldQueue ? 'queued' : undefined,
        ...sharedChatAuthor(sessionId),
      };
      addMessage(sessionId, userMessage);
      if (!shouldQueue) {
        startExecutionClock(sessionId, userMessage.timestamp);
      }

      if (!isElectron) {
        updateSession(sessionId, { status: 'running' });
        const mockStepId = `mock-step-${Date.now()}`;
        activateNextTurn(sessionId, mockStepId);

        await new Promise((resolve) => setTimeout(resolve, 500));

        const assistantMessage: Message = {
          id: `msg-assistant-${Date.now()}`,
          sessionId,
          role: 'assistant',
          content: [{ type: 'text', text: `Mock response to: "${prompt}"` }],
          timestamp: Date.now(),
        };
        addMessage(sessionId, assistantMessage);

        updateSession(sessionId, { status: 'idle' });
        clearActiveTurn(sessionId, mockStepId);
        clearPendingTurns(sessionId);
        setLoading(false);
        return;
      }

      if (!shouldQueue) {
        const mockStepId = `pending-step-${Date.now()}`;
        activateNextTurn(sessionId, mockStepId);
        bindPendingThinkingStep(sessionId);
      }

      try {
        send({
          type: eventType,
          payload: {
            sessionId,
            prompt,
            content,
          },
        });
      } catch (e) {
        clearTurnStateOnServerError(useAppStore.getState());
        useAppStore.getState().setGlobalNotice({
          id: `notice-session-continue-${Date.now()}`,
          type: 'error',
          message: e instanceof Error ? e.message : i18n.t('chat.startFailed'),
          messageKey: e instanceof Error ? undefined : 'chat.startFailed',
        });
      }
    },
    [
      send,
      addMessage,
      updateSession,
      setLoading,
      activateNextTurn,
      clearActiveTurn,
      clearPendingTurns,
      startExecutionClock,
    ]
  );

  const continueSession = useCallback(
    (sessionId: string, promptOrContent: string | ContentBlock[]) =>
      submitSessionPrompt(sessionId, promptOrContent, 'session.continue'),
    [submitSessionPrompt]
  );

  const editLastPrompt = useCallback(
    async (sessionId: string, promptOrContent: string | ContentBlock[]) => {
      const store = useAppStore.getState();
      const messages = store.sessionStates[sessionId]?.messages ?? [];
      let lastUserIndex = -1;
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i]?.role === 'user') {
          lastUserIndex = i;
          break;
        }
      }
      if (lastUserIndex >= 0) {
        store.setMessages(sessionId, messages.slice(0, lastUserIndex));
      }
      await submitSessionPrompt(sessionId, promptOrContent, 'session.editLast');
    },
    [submitSessionPrompt]
  );

  const regenerateLastResponse = useCallback(
    async (sessionId: string) => {
      const store = useAppStore.getState();
      const messages = store.sessionStates[sessionId]?.messages ?? [];
      let lastUser: Message | undefined;
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i]?.role === 'user') {
          lastUser = messages[i];
          break;
        }
      }
      if (!lastUser) return;

      const text = lastUser.content
        .map((block) => (block.type === 'text' && 'text' in block ? String(block.text) : ''))
        .join('\n')
        .trim();
      const hasRichContent = lastUser.content.some((block) => block.type !== 'text');
      if (!hasRichContent && !text) return;

      await editLastPrompt(sessionId, hasRichContent ? lastUser.content : text);
    },
    [editLastPrompt]
  );

  const sendImageTurn = useCallback(
    async (
      modelId: string,
      prompt: string,
      content: ContentBlock[],
      options?: {
        sessionId?: string;
        title?: string;
        cwd?: string;
        incognito?: boolean;
        division?: 'general' | 'hub';
      }
    ): Promise<Session | null> => {
      setLoading(true);
      const trimmedPrompt = prompt.trim();
      if (!trimmedPrompt) {
        setLoading(false);
        return null;
      }

      if (options?.division === 'hub' || options?.division === 'general') {
        useAppStore.getState().setActiveDivision({ kind: options.division });
      }

      const activeDivision = useAppStore.getState().activeDivision;
      const divisionPayload = divisionPayloadFromActiveDivision(activeDivision);
      const incognito =
        options?.incognito === true || useAppStore.getState().incognitoDraft === true;

      const sessionId = options?.sessionId;
      if (sessionId) {
        const store = useAppStore.getState();
        const isSessionRunning =
          store.sessions.find((session) => session.id === sessionId)?.status === 'running';
        const ss = store.sessionStates[sessionId];
        const hasActiveTurn = Boolean(ss?.activeTurn);
        const hasPending = (ss?.pendingTurns?.length ?? 0) > 0;
        const shouldQueue = isSessionRunning || hasActiveTurn || hasPending;
        const userMessage: Message = {
          id: `msg-user-${Date.now()}`,
          sessionId,
          role: 'user',
          content,
          timestamp: Date.now(),
          localStatus: shouldQueue ? 'queued' : undefined,
          ...sharedChatAuthor(sessionId),
        };
        addMessage(sessionId, userMessage);
        if (!shouldQueue) {
          startExecutionClock(sessionId, userMessage.timestamp);
        }

        if (!isElectron) {
          updateSession(sessionId, { status: 'running' });
          const mockStepId = `mock-step-${Date.now()}`;
          activateNextTurn(sessionId, mockStepId);
          await new Promise((resolve) => setTimeout(resolve, 500));
          const assistantMessage: Message = {
            id: `msg-assistant-${Date.now()}`,
            sessionId,
            role: 'assistant',
            content: [
              { type: 'text', text: 'Image generation is only available in the desktop app.' },
            ],
            timestamp: Date.now(),
          };
          addMessage(sessionId, assistantMessage);
          updateSession(sessionId, { status: 'idle' });
          clearActiveTurn(sessionId, mockStepId);
          setLoading(false);
          return null;
        }

        if (!shouldQueue) {
          const mockStepId = `pending-step-${Date.now()}`;
          activateNextTurn(sessionId, mockStepId);
        }

        send({
          type: 'session.imageTurn',
          payload: {
            sessionId,
            modelId,
            prompt: trimmedPrompt,
            content,
          },
        });
        return null;
      }

      if (!isElectron) {
        setLoading(false);
        return null;
      }

      const pendingId = `pending-session-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
      const now = Date.now();
      const optimisticSession: Session = {
        id: pendingId,
        title: options?.title || (incognito ? 'Incognito' : 'New Session'),
        status: 'running',
        createdAt: now,
        updatedAt: now,
        cwd: options?.cwd || '',
        mountedPaths: [],
        allowedTools: [
          'webfetch',
          'websearch',
          'read',
          'write',
          'edit',
          'list_directory',
          'glob',
          'grep',
        ],
        memoryEnabled: !incognito,
        incognito: incognito || undefined,
        ...divisionPayload,
      };

      addSession(optimisticSession);
      useAppStore.getState().setActiveSession(pendingId);

      const userMessage: Message = {
        id: `msg-user-${now}`,
        sessionId: pendingId,
        role: 'user',
        content,
        timestamp: now,
      };
      addMessage(pendingId, userMessage);
      startExecutionClock(pendingId, userMessage.timestamp);
      const mockStepId = `pending-step-${now}`;
      activateNextTurn(pendingId, mockStepId);

      try {
        const session = await invoke<Session>({
          type: 'session.imageTurn',
          payload: {
            modelId,
            prompt: trimmedPrompt,
            content,
            title: options?.title,
            cwd: options?.cwd,
            incognito: incognito || undefined,
            memoryEnabled: incognito ? false : undefined,
            ...divisionPayload,
          },
        });
        if (session) {
          replacePendingSession(pendingId, session);
          bindPendingThinkingStep(session.id);
          return session;
        }
        removeSession(pendingId);
        useAppStore.getState().setGlobalNotice({
          id: `notice-image-start-${Date.now()}`,
          type: 'error',
          message: i18n.t('composer.imageFailed'),
          messageKey: 'composer.imageFailed',
        });
        setLoading(false);
        return null;
      } catch (e) {
        removeSession(pendingId);
        clearTurnStateOnServerError(useAppStore.getState());
        useAppStore.getState().setGlobalNotice({
          id: `notice-image-start-${Date.now()}`,
          type: 'error',
          message: e instanceof Error ? e.message : i18n.t('composer.imageFailed'),
          messageKey: e instanceof Error ? undefined : 'composer.imageFailed',
        });
        setLoading(false);
        return null;
      }
    },
    [
      send,
      invoke,
      addSession,
      replacePendingSession,
      removeSession,
      addMessage,
      updateSession,
      setLoading,
      activateNextTurn,
      clearActiveTurn,
      startExecutionClock,
    ]
  );

  const stopSession = useCallback(
    (sessionId: string) => {
      cancelQueuedMessages(sessionId);
      clearPendingTurns(sessionId);
      clearActiveTurn(sessionId);
      finishExecutionClock(sessionId);
      clearPendingQuestion(sessionId);
      clearPendingSleep(sessionId);
      if (!isElectron) {
        updateSession(sessionId, { status: 'idle' });
        setLoading(false);
        return;
      }
      send({ type: 'session.stop', payload: { sessionId } });
      setLoading(false);
    },
    [
      send,
      updateSession,
      setLoading,
      cancelQueuedMessages,
      clearPendingTurns,
      clearActiveTurn,
      finishExecutionClock,
      clearPendingQuestion,
      clearPendingSleep,
    ]
  );

  const removeQueuedMessage = useCallback(
    (sessionId: string, messageId: string) => {
      const queueIndex = removeQueuedMessageFromStore(sessionId, messageId);
      if (queueIndex === null) return;
      if (!isElectron) return;
      send({
        type: 'session.dequeue',
        payload: { sessionId, queueIndex },
      });
    },
    [removeQueuedMessageFromStore, send]
  );

  /** Send a queued follow-up now — steers the live agent turn toward it. */
  const steerQueuedMessage = useCallback(
    (sessionId: string, messageId: string) => {
      const queueIndex = promoteQueuedMessageFromStore(sessionId, messageId);
      if (queueIndex === null) return;
      if (!isElectron) {
        useAppStore.getState().rebindActiveTurn(sessionId, messageId);
        return;
      }
      // Rebind only once the backend delivers this follow-up. Doing it now would
      // attach the previous turn's in-flight reply to the new bubble.
      rememberSteerAnchor(sessionId, messageId);
      send({
        type: 'session.steer-queued',
        payload: { sessionId, queueIndex },
      });
    },
    [promoteQueuedMessageFromStore, send]
  );

  const deleteSession = useCallback(
    (sessionId: string) => {
      useAppStore.getState().removeSession(sessionId);
      if (isElectron) {
        send({ type: 'session.delete', payload: { sessionId } });
      }
    },
    [send]
  );

  const renameSession = useCallback(
    async (session: Session, title: string) => {
      useAppStore.getState().updateSession(session.id, { title });
      if (!isElectron) return;
      try {
        await invoke({ type: 'session.rename', payload: { sessionId: session.id, title } });
      } catch (error) {
        console.error('[useIPC] Failed to rename session:', session.id, error);
        const store = useAppStore.getState();
        // A later rename or an authoritative session.update may have replaced
        // this title; only undo the value this call wrote.
        if (store.sessions.find((item) => item.id === session.id)?.title !== title) return;
        store.updateSession(session.id, { title: session.title });
        store.setGlobalNotice({
          id: `notice-rename-failed-${Date.now()}`,
          type: 'error',
          message: i18n.t('sidebar.renameFailed'),
          messageKey: 'sidebar.renameFailed',
        });
      }
    },
    [invoke]
  );

  const batchDeleteSessions = useCallback(
    (sessionIds: string[]) => {
      useAppStore.getState().removeSessions(sessionIds);
      if (isElectron) {
        send({ type: 'session.batchDelete', payload: { sessionIds } });
      }
    },
    [send]
  );

  const setSessionPinned = useCallback(
    (sessionId: string, pinned: boolean) => {
      useAppStore.getState().updateSession(sessionId, { pinned });
      if (isElectron) {
        send({ type: 'session.setPinned', payload: { sessionId, pinned } });
      }
    },
    [send]
  );

  const setSessionSkillsDisabled = useCallback(
    (sessionId: string, skillsDisabled: boolean) => {
      useAppStore.getState().updateSession(sessionId, { skillsDisabled });
      if (isElectron) {
        send({ type: 'session.setSkillsDisabled', payload: { sessionId, skillsDisabled } });
      }
    },
    [send]
  );

  const setSessionTitle = useCallback(
    (sessionId: string, title: string) => {
      const trimmed = title.trim();
      if (!trimmed) return;
      useAppStore.getState().updateSession(sessionId, { title: trimmed });
      if (isElectron) {
        send({ type: 'session.setTitle', payload: { sessionId, title: trimmed } });
      }
    },
    [send]
  );

  const listSessions = useCallback(() => {
    if (!isElectron) return;
    send({ type: 'session.list', payload: {} });
  }, [send]);

  // Get messages for a session (from persistent storage)
  const getSessionMessages = useCallback(
    async (sessionId: string): Promise<Message[]> => {
      if (!isElectron) {
        console.log('[useIPC] Browser mode - no persistent messages');
        return [];
      }
      console.log('[useIPC] Getting messages for session:', sessionId);
      const messages = await invoke<Message[]>({
        type: 'session.getMessages',
        payload: { sessionId },
      });
      return messages || [];
    },
    [invoke]
  );

  const getSessionTraceSteps = useCallback(
    async (sessionId: string): Promise<TraceStep[]> => {
      if (!isElectron) {
        console.log('[useIPC] Browser mode - no persistent trace steps');
        return [];
      }
      return (
        (await invoke<TraceStep[]>({ type: 'session.getTraceSteps', payload: { sessionId } })) || []
      );
    },
    [invoke]
  );

  const exportSession = useCallback(
    async (
      sessionId: string
    ): Promise<{ success: boolean; path?: string; error?: string; cancelled?: boolean }> => {
      if (!isElectron) {
        return { success: false, error: 'Export is only available in the desktop app' };
      }
      return window.electronAPI.session.export(sessionId);
    },
    []
  );

  const importSession = useCallback(
    async (
      destination?: SessionDivisionFields
    ): Promise<{
      success: boolean;
      session?: Session;
      sessions?: Session[];
      importedCount?: number;
      skippedCount?: number;
      memoryMerged?: boolean;
      memoryPresent?: boolean;
      memoryChanged?: boolean;
      source?: string;
      error?: string;
      cancelled?: boolean;
    }> => {
      if (!isElectron) {
        return { success: false, error: 'Import is only available in the desktop app' };
      }
      const result = await window.electronAPI.session.import(destination);
      if (!result.success) {
        return result;
      }

      const sessions =
        result.sessions && result.sessions.length > 0
          ? result.sessions
          : result.session
            ? [result.session]
            : [];
      if (result.source === 'york-backup') {
        for (const session of sessions) {
          const existing = useAppStore.getState().sessions.some((s) => s.id === session.id);
          if (!existing) {
            addSession(session);
          }
        }
        return {
          ...result,
          sessions,
          session: sessions[sessions.length - 1],
          importedCount: result.importedCount ?? sessions.length,
        };
      }
      if (sessions.length === 0) {
        return { success: false, error: result.error || 'Import failed' };
      }

      for (const session of sessions) {
        const existing = useAppStore.getState().sessions.some((s) => s.id === session.id);
        if (!existing) {
          addSession(session);
        }
      }

      const active = sessions[sessions.length - 1];
      useAppStore.getState().openSessionWithDivision(active.id);
      useAppStore.getState().setShowSettings(false);
      useAppStore.getState().setShowMatter(false);
      useAppStore.getState().setShowWorkflows(false);

      try {
        const [messages, traceSteps] = await Promise.all([
          invoke<Message[]>({ type: 'session.getMessages', payload: { sessionId: active.id } }),
          invoke<TraceStep[]>({ type: 'session.getTraceSteps', payload: { sessionId: active.id } }),
        ]);
        useAppStore.getState().setMessages(active.id, messages || []);
        useAppStore.getState().setTraceSteps(active.id, traceSteps || []);
      } catch (err) {
        console.error('[useIPC] Failed to load imported session history:', err);
      }

      return {
        ...result,
        session: active,
        sessions,
        importedCount: sessions.length,
      };
    },
    [addSession, invoke]
  );

  const moveSession = useCallback(
    async (
      sessionId: string,
      destination: SessionDivisionFields
    ): Promise<{ success: boolean; session?: Session; error?: string }> => {
      if (!isElectron) {
        return { success: false, error: 'Move is only available in the desktop app' };
      }
      const result = await window.electronAPI.session.move(sessionId, destination);
      if (result.success && result.session) {
        useAppStore.getState().updateSession(sessionId, result.session);
      }
      return result;
    },
    []
  );

  const shareCollabSession = useCallback(async (sessionId: string) => {
    if (!isElectron) {
      return { success: false as const, error: 'Share is only available in the desktop app' };
    }
    return window.electronAPI.collab.shareSession(sessionId);
  }, []);

  const shareArtifactDoc = useCallback(
    async (input: {
      sessionId: string;
      cwd: string;
      localPath: string;
      title?: string;
      permission?: 'view' | 'edit';
    }) => {
      if (!isElectron) {
        return { success: false as const, error: 'Share is only available in the desktop app' };
      }
      return window.electronAPI.sharedDocs.shareArtifact(input);
    },
    []
  );

  const listSharedDocs = useCallback(async (sessionId: string, cwd?: string) => {
    if (!isElectron) return { success: false as const, error: 'Not available' };
    return window.electronAPI.sharedDocs.list(sessionId, cwd);
  }, []);

  const openSharedDoc = useCallback(
    async (input: {
      sessionId: string;
      cwd: string;
      docId: string;
      doc?: import('../../shared/shared-docs/types').SharedDocWithAccess;
    }) => {
      if (!isElectron) return { success: false as const, error: 'Not available' };
      const result = await window.electronAPI.sharedDocs.open(input);
      if (!result.success || !result.localPath || !result.doc) {
        return result;
      }
      useAppStore.getState().openHtmlPreview(result.localPath, result.doc.title, result.doc.kind, {
        docId: result.doc.id,
        permission: result.doc.permission,
        s3UpdatedAt: result.doc.s3UpdatedAt,
      });
      return result;
    },
    []
  );

  const joinSharedDoc = useCallback(
    async (inviteToken: string, sessionId: string, cwd: string) => {
      if (!isElectron) {
        return { success: false as const, error: 'Not available' };
      }
      const joined = await window.electronAPI.sharedDocs.join(inviteToken);
      if (!joined.success || !joined.doc) {
        return joined;
      }
      return openSharedDoc({ sessionId, cwd, docId: joined.doc.id, doc: joined.doc });
    },
    [openSharedDoc]
  );

  const joinCollabSession = useCallback(
    async (inviteToken: string) => {
      if (!isElectron) {
        return { success: false as const, error: 'Join is only available in the desktop app' };
      }
      const result = await window.electronAPI.collab.joinSession(inviteToken);
      if (!result.success || !result.sessionId) {
        return result;
      }
      await listSessions();
      useAppStore.getState().openSessionWithDivision(result.sessionId);
      try {
        const [messages, traceSteps] = await Promise.all([
          invoke<Message[]>({
            type: 'session.getMessages',
            payload: { sessionId: result.sessionId },
          }),
          invoke<TraceStep[]>({
            type: 'session.getTraceSteps',
            payload: { sessionId: result.sessionId },
          }),
        ]);
        useAppStore.getState().setMessages(result.sessionId, messages || []);
        useAppStore.getState().setTraceSteps(result.sessionId, traceSteps || []);
      } catch (err) {
        console.error('[useIPC] Failed to load joined collab session:', err);
      }
      return result;
    },
    [invoke, listSessions]
  );

  const leaveCollabSession = useCallback(async (sessionId: string) => {
    if (!isElectron) return { success: false as const, error: 'Not available' };
    return window.electronAPI.collab.leaveSession(sessionId);
  }, []);

  const getCollabState = useCallback(async (sessionId: string) => {
    if (!isElectron) return null;
    return window.electronAPI.collab.getState(sessionId);
  }, []);

  const acquireCollabTurn = useCallback(async (sessionId: string) => {
    if (!isElectron) return { success: false as const, error: 'Not available' };
    return window.electronAPI.collab.acquireTurn(sessionId);
  }, []);

  const releaseCollabTurn = useCallback(async (sessionId: string) => {
    if (!isElectron) return { success: false as const, error: 'Not available' };
    return window.electronAPI.collab.releaseTurn(sessionId);
  }, []);

  const holdPermission = useCallback(
    (toolUseId: string) => {
      send({ type: 'permission.hold', payload: { toolUseId } });
    },
    [send]
  );

  const respondToPermission = useCallback(
    (
      sessionId: string,
      toolUseId: string,
      result: PermissionResult,
      editedInput?: Record<string, unknown>
    ) => {
      const state = useAppStore.getState();
      const stillPending =
        state.pendingPermission?.toolUseId === toolUseId ||
        state.permissionQueue.some((p) => p.toolUseId === toolUseId);

      const base = { toolUseId, sessionId, result };
      send({
        type: 'permission.response',
        payload: editedInput ? { ...base, editedInput } : base,
      });

      if (stillPending) {
        dequeuePermission(toolUseId);
      } else if (result === 'allow' || result === 'allow_always') {
        useAppStore.getState().setGlobalNotice({
          id: `permission-expired-${toolUseId}`,
          type: 'warning',
          message: '',
          messageKey: 'permission.requestExpired',
        });
      }
    },
    [send, dequeuePermission]
  );

  const respondToQuestion = useCallback(
    (sessionId: string, questionId: string, answer: string) => {
      send({
        type: 'question.response',
        payload: { questionId, sessionId, answer },
      });
      clearPendingQuestion(sessionId, questionId);
      // User answer is a client event — refresh quiet clock so a long pre-submit
      // wait cannot immediately force-clear after the question is answered.
      lastServerEventAt[sessionId] = Date.now();
    },
    [send, clearPendingQuestion]
  );

  const skipSleep = useCallback(
    (sessionId: string, sleepId: string) => {
      send({
        type: 'sleep.skip',
        payload: { sleepId, sessionId },
      });
      clearPendingSleep(sessionId, sleepId);
      lastServerEventAt[sessionId] = Date.now();
    },
    [send, clearPendingSleep]
  );

  const setPendingSudoPassword = useAppStore((s) => s.setPendingSudoPassword);

  const respondToSudoPassword = useCallback(
    (sessionId: string, toolUseId: string, password: string | null) => {
      send({
        type: 'sudo.password.response',
        payload: { toolUseId, sessionId, password },
      });
      setPendingSudoPassword(null);
    },
    [send, setPendingSudoPassword]
  );

  const selectFolder = useCallback(async (): Promise<string | null> => {
    if (!isElectron) {
      return '/mock/folder/path';
    }
    return invoke<string | null>({ type: 'folder.select', payload: {} });
  }, [invoke]);

  const getWorkingDir = useCallback(async (): Promise<string | null> => {
    if (!isElectron) {
      return '/mock/working/dir';
    }
    return invoke<string | null>({ type: 'workdir.get', payload: {} });
  }, [invoke]);

  const changeWorkingDir = useCallback(
    async (
      sessionId?: string,
      currentPath?: string
    ): Promise<{ success: boolean; path: string; error?: string }> => {
      if (!isElectron) {
        return { success: true, path: '/mock/working/dir' };
      }
      return invoke<{ success: boolean; path: string; error?: string }>({
        type: 'workdir.select',
        payload: { sessionId, currentPath },
      });
    },
    [invoke]
  );

  const getMCPServers = useCallback(async () => {
    if (!isElectron) {
      return [];
    }
    // Use the exposed mcp.getServerStatus method
    return window.electronAPI.mcp.getServerStatus();
  }, []);

  return {
    send,
    invoke,
    startSession,
    createSession,
    continueSession,
    editLastPrompt,
    regenerateLastResponse,
    sendImageTurn,
    stopSession,
    removeQueuedMessage,
    steerQueuedMessage,
    deleteSession,
    renameSession,
    batchDeleteSessions,
    setSessionPinned,
    setSessionSkillsDisabled,
    setSessionTitle,
    listSessions,
    getSessionMessages,
    getSessionTraceSteps,
    exportSession,
    importSession,
    moveSession,
    shareCollabSession,
    shareArtifactDoc,
    listSharedDocs,
    openSharedDoc,
    joinSharedDoc,
    joinCollabSession,
    leaveCollabSession,
    getCollabState,
    acquireCollabTurn,
    releaseCollabTurn,
    respondToPermission,
    holdPermission,
    respondToQuestion,
    skipSleep,
    respondToSudoPassword,
    selectFolder,
    getWorkingDir,
    changeWorkingDir,
    getMCPServers,
    isElectron,
  };
}
