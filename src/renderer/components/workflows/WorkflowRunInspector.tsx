/**
 * Single workflow-run inspector drawer (OpenHuman FlowRunInspectorDrawer).
 * Live-updates via workflows:run-progress / input-request; shows step timeline + cancel.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronUp,
  Eye,
  HelpCircle,
  Loader2,
  MessageSquare,
  RotateCcw,
  Workflow,
  X,
} from 'lucide-react';
import type { CheckpointRun } from '../../../shared/orchestration';
import type { WorkflowInputField } from '../../../shared/workflows';
import {
  getWorkflowRunSteps,
  isWorkflowRunTerminal,
  type WorkflowRunStep,
} from '../../../shared/workflows';
import { diffWorkflowGraphs } from '../../../shared/workflow-graph-diff';
import { sessionIdsFromWorkflowRun } from '../../../shared/workflow-graph-edit';
import {
  formatWorkflowDurationMs,
  runWallClockDurationMs,
} from '../../../shared/workflow-run-metrics';
import type { WorkflowGraph } from '../../../shared/workflows';
import {
  assessWorkflowRetryFromStep,
  parseWorkflowGraphSnapshot,
  workflowDefinitionUpdatedAt,
} from '../../../shared/workflow-run';
import {
  formatWorkflowSlackTriggerLabel,
  parseWorkflowSlackTrigger,
} from '../../../shared/workflow-slack';
import { activeDivisionFromSession } from '../../../shared/workspace-division';
import { useAppStore } from '../../store';
import {
  relativeTime,
  runDisplayStatus,
  runStatusDotClass,
  runStatusLabel,
  runStatusPillClass,
  stepStatusDotClass,
} from './WorkflowRunStatus';
import { TooltipButton } from '../ui/Tooltip';
import { WorkflowRightDrawer } from './WorkflowRightDrawer';
import { NODE_META } from './canvas/nodeMeta';
import { workflowActionChipAccentClass, workflowActionChipClass } from './workflowUi';
import { WorkflowSessionCaptureDialog } from './WorkflowSessionCaptureDialog';
import { useNavigation } from '../../hooks/useNavigation';

export interface WorkflowRunInspectorProps {
  runId: string | null;
  /** Current saved definition for diff vs run snapshot. */
  currentGraph?: WorkflowGraph | null;
  definitionUpdatedAt?: number | null;
  onClose: () => void;
  /** Called after resume/cancel so parent lists can refresh. */
  onMutated?: () => void;
  /** Highlight matching canvas node while inspecting steps. */
  onHighlightStep?: (nodeId: string | null) => void;
}

function formatTs(ts: number | null | undefined): string | null {
  if (!ts) return null;
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

function stepDurationLabel(startedAt?: number | null, finishedAt?: number | null): string | null {
  if (!startedAt || !finishedAt || finishedAt < startedAt) return null;
  return formatWorkflowDurationMs(finishedAt - startedAt);
}

function stepSessionId(step: WorkflowRunStep): string | null {
  if (step.output && typeof step.output === 'object' && step.output !== null) {
    const sid = (step.output as { sessionId?: unknown }).sessionId;
    if (typeof sid === 'string' && sid.trim()) return sid.trim();
  }
  return null;
}

function formatTriggerSource(raw: unknown, payload?: CheckpointRun['payload']): string | null {
  if (raw === 'manual') return 'Manual';
  if (raw === 'schedule') return 'Scheduled';
  if (raw === 'slack_channel') {
    const ctx = payload ? parseWorkflowSlackTrigger(payload) : null;
    return ctx ? formatWorkflowSlackTriggerLabel(ctx) : 'Slack channel';
  }
  return null;
}

function stepOutputRecord(output: unknown): Record<string, unknown> | null {
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    return output as Record<string, unknown>;
  }
  return null;
}

function readInputFields(payload: CheckpointRun['payload']): WorkflowInputField[] {
  const raw = payload.inputFields;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (f): f is WorkflowInputField =>
      typeof f === 'object' &&
      f !== null &&
      typeof (f as WorkflowInputField).key === 'string' &&
      typeof (f as WorkflowInputField).label === 'string' &&
      ((f as WorkflowInputField).kind === 'text' || (f as WorkflowInputField).kind === 'choice')
  );
}

export function WorkflowRunInspector({
  runId,
  currentGraph,
  definitionUpdatedAt,
  onClose,
  onMutated,
  onHighlightStep,
}: WorkflowRunInspectorProps) {
  const { t } = useTranslation();
  const [run, setRun] = useState<CheckpointRun | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [expandedStepId, setExpandedStepId] = useState<string | null>(null);
  const [chatHint, setChatHint] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [choiceSelections, setChoiceSelections] = useState<Record<string, string[]>>({});
  const [inputError, setInputError] = useState<string | null>(null);
  const [showGraphDiff, setShowGraphDiff] = useState(false);
  const [captureSessionId, setCaptureSessionId] = useState<string | null>(null);

  const nav = useNavigation();
  const sessions = useAppStore((s) => s.sessions);
  const pendingQuestionsBySessionId = useAppStore((s) => s.pendingQuestionsBySessionId);
  const setActiveSession = useAppStore((s) => s.setActiveSession);
  const setActiveDivision = useAppStore((s) => s.setActiveDivision);

  const load = useCallback(async () => {
    if (!runId || !window.electronAPI?.workflows?.getRun) return;
    try {
      const next = await window.electronAPI.workflows.getRun(runId);
      setRun(next);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [runId]);

  useEffect(() => {
    if (!runId) {
      setRun(null);
      return;
    }
    setLoading(true);
    void load().finally(() => setLoading(false));
  }, [runId, load]);

  useEffect(() => {
    if (!runId || !run || isWorkflowRunTerminal(run.status)) return undefined;
    const unsubProgress = window.electronAPI?.workflows?.onRunProgress?.((event) => {
      if (event.runId === runId) void load();
    });
    const unsubInput = window.electronAPI?.workflows?.onInputRequest?.((event) => {
      if (event.runId === runId) void load();
    });
    return () => {
      unsubProgress?.();
      unsubInput?.();
    };
  }, [runId, run?.status, load]);

  const sessionIds = useMemo(() => (run ? sessionIdsFromWorkflowRun(run.payload) : []), [run]);
  const primarySessionId = sessionIds[sessionIds.length - 1] || null;

  const sessionAwaitingQuestion = useMemo(() => {
    for (const id of [...sessionIds].reverse()) {
      if (pendingQuestionsBySessionId[id]) return id;
    }
    return null;
  }, [sessionIds, pendingQuestionsBySessionId]);

  const inputFields = useMemo(() => (run ? readInputFields(run.payload) : []), [run]);
  const inputFieldsRef = useRef(inputFields);
  inputFieldsRef.current = inputFields;
  // Polling replaces `run` every few seconds. Key the draft reset on the field
  // schema, not the array identity, so typed answers survive those refreshes.
  const inputFieldsSignature = inputFields
    .map((field) =>
      [
        field.kind,
        field.key,
        field.multiSelect ? '1' : '0',
        (field.options || []).join('\u001f'),
      ].join(':')
    )
    .join('\n');
  const inputNodeId =
    run && typeof run.payload.inputNodeId === 'string' ? run.payload.inputNodeId : null;
  const inputPrompt =
    run && typeof run.payload.inputPrompt === 'string' ? run.payload.inputPrompt : null;

  useEffect(() => {
    if (run?.status !== 'paused_for_input') {
      setAnswers({});
      setChoiceSelections({});
      setInputError(null);
      return;
    }
    const fields = inputFieldsRef.current;
    setAnswers((prev) => {
      const next: Record<string, string> = {};
      for (const field of fields) {
        if (field.kind === 'choice') continue;
        next[field.key] = prev[field.key] ?? '';
      }
      return next;
    });
    setChoiceSelections((prev) => {
      const next: Record<string, string[]> = {};
      for (const field of fields) {
        if (field.kind !== 'choice') continue;
        next[field.key] = prev[field.key] ?? [];
      }
      return next;
    });
    setInputError(null);
  }, [run?.status, run?.id, inputFieldsSignature]);

  const openChat = useCallback(
    (sessionId: string) => {
      const session = sessions.find((s) => s.id === sessionId);
      if (!session) {
        setChatHint('Chat still starting… try again in a moment.');
        return;
      }
      setChatHint(null);
      setActiveDivision(activeDivisionFromSession(session));
      setActiveSession(sessionId);
      onClose();
    },
    [sessions, setActiveDivision, setActiveSession, onClose]
  );

  const runSnapshotGraph = useMemo(
    () => (run ? parseWorkflowGraphSnapshot(run.payload) : null),
    [run]
  );
  const runDefUpdatedAt = useMemo(
    () => (run ? workflowDefinitionUpdatedAt(run.payload) : null),
    [run]
  );
  const graphStale = Boolean(
    run &&
    currentGraph &&
    runDefUpdatedAt != null &&
    definitionUpdatedAt != null &&
    definitionUpdatedAt > runDefUpdatedAt
  );
  const graphDiff = useMemo(() => {
    if (!graphStale || !runSnapshotGraph || !currentGraph) return [];
    return diffWorkflowGraphs(runSnapshotGraph, currentGraph);
  }, [graphStale, runSnapshotGraph, currentGraph]);

  useEffect(() => {
    setShowGraphDiff(false);
  }, [runId]);

  const resume = async () => {
    if (!run) return;
    setBusy(true);
    try {
      await window.electronAPI.checkpoints.resume(run.id);
      await load();
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const retryFromStep = async (nodeId: string, stepLabel: string) => {
    if (!run || !window.electronAPI?.workflows?.retryFromStep) return;
    const verdict = assessWorkflowRetryFromStep(run, nodeId);
    if (!verdict.ok) {
      setError(verdict.reason);
      return;
    }
    const ok = window.confirm(
      `Retry from “${stepLabel}”? Steps from here onward will run again. Agent, tool, and notify actions may repeat side effects (e.g. Slack messages).`
    );
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await window.electronAPI.workflows.retryFromStep({ runId: run.id, nodeId });
      await load();
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!run) return;
    setBusy(true);
    try {
      await window.electronAPI.checkpoints.cancel(run.id);
      await load();
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const buildSubmittedAnswers = (): Record<string, string> | null => {
    const result: Record<string, string> = {};
    for (const field of inputFields) {
      const required = field.required !== false;
      if (field.kind === 'choice') {
        const selected = choiceSelections[field.key] || [];
        if (required && selected.length === 0) {
          setInputError(`Select an option for “${field.label}”.`);
          return null;
        }
        result[field.key] = selected.join(', ');
      } else {
        const value = (answers[field.key] || '').trim();
        if (required && !value) {
          setInputError(`Fill in “${field.label}”.`);
          return null;
        }
        result[field.key] = value;
      }
    }
    setInputError(null);
    return result;
  };

  const submitInput = async () => {
    if (!run || !inputNodeId) return;
    const payloadAnswers = buildSubmittedAnswers();
    if (!payloadAnswers) return;
    setBusy(true);
    try {
      await window.electronAPI.workflows.submitInput({
        runId: run.id,
        nodeId: inputNodeId,
        answers: payloadAnswers,
      });
      await load();
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const cancelInput = async () => {
    if (!run || !inputNodeId) return;
    setBusy(true);
    try {
      await window.electronAPI.workflows.cancelInput({
        runId: run.id,
        nodeId: inputNodeId,
      });
      await load();
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!runId) return null;

  const display = run ? runDisplayStatus(run.status) : 'running';
  const steps: WorkflowRunStep[] = run ? getWorkflowRunSteps(run.payload) : [];
  const approvalMessage =
    run && typeof run.payload.approvalMessage === 'string' ? run.payload.approvalMessage : null;
  const startedAt = formatTs(run?.createdAt);
  const finishedAt = formatTs(run?.completedAt ?? undefined);
  const runDuration = run ? formatWorkflowDurationMs(runWallClockDurationMs(run)) : null;
  const nonTerminal = run && !isWorkflowRunTerminal(run.status);
  const triggerSourceLabel = run
    ? formatTriggerSource(run.payload.triggerSource, run.payload)
    : null;
  const footer =
    run && nonTerminal ? (
      <div className="flex gap-2 border-t border-border-muted px-4 py-3">
        {(run.status === 'running' || run.status === 'stuck') && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void resume()}
            className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
          >
            Resume
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void cancel()}
          className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-text-secondary hover:bg-surface-hover disabled:opacity-50"
        >
          Cancel
        </button>
      </div>
    ) : null;

  return (
    <>
      <WorkflowRightDrawer open onClose={onClose} ariaLabel="Workflow run details" footer={footer}>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border-muted px-4 py-3.5">
            <div className="min-w-0 space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-text-muted">
                Run details
              </p>
              <p className="text-[11px] leading-4 text-text-muted">
                Timeline, errors, and recovery actions for this execution.
              </p>
              {run ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${runStatusDotClass(display)}`} />
                  <span
                    className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-medium ${runStatusPillClass(display)}`}
                  >
                    {runStatusLabel(display)}
                  </span>
                  <span className="font-mono text-[11px] text-text-muted" title={run.id}>
                    {run.id.slice(0, 8)}
                  </span>
                </div>
              ) : null}
              {primarySessionId ? (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => openChat(primarySessionId)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2 py-1 text-[11px] font-medium text-text-secondary hover:bg-surface-hover"
                  >
                    <MessageSquare className="h-3 w-3" />
                    Open chat
                  </button>
                  <button
                    type="button"
                    onClick={() => setCaptureSessionId(primarySessionId)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2 py-1 text-[11px] font-medium text-text-secondary hover:bg-surface-hover"
                  >
                    <Workflow className="h-3 w-3" />
                    New workflow from chat
                  </button>
                </div>
              ) : null}
              {chatHint ? <p className="text-[11px] text-text-muted">{chatHint}</p> : null}
            </div>
            <TooltipButton
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-text-muted hover:bg-surface-hover hover:text-text-primary"
              tooltip={t('common.close')}
              aria-label={t('common.close')}
            >
              <X className="h-4 w-4" />
            </TooltipButton>
          </header>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
            {loading && !run ? (
              <div className="flex items-center justify-center gap-2 py-12 text-sm text-text-muted">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading…
              </div>
            ) : null}

            {error ? (
              <p className="rounded-xl border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">
                {error}
              </p>
            ) : null}

            {run ? (
              <>
                <div className="space-y-1 text-xs text-text-secondary">
                  {startedAt ? (
                    <p>
                      <span className="text-text-muted">Started:</span> {startedAt}
                      <span className="text-text-muted"> · {relativeTime(run.createdAt)}</span>
                    </p>
                  ) : null}
                  {finishedAt ? (
                    <p>
                      <span className="text-text-muted">Finished:</span> {finishedAt}
                    </p>
                  ) : nonTerminal ? (
                    <p className="text-accent">Still running…</p>
                  ) : null}
                  {runDuration ? (
                    <p>
                      <span className="text-text-muted">Duration:</span> {runDuration}
                    </p>
                  ) : null}
                  {run.costUsd != null && Number.isFinite(run.costUsd) ? (
                    <p>
                      <span className="text-text-muted">Est. cost:</span> ${run.costUsd.toFixed(4)}
                    </p>
                  ) : null}
                  {run.title ? (
                    <p>
                      <span className="text-text-muted">Workflow:</span> {run.title}
                    </p>
                  ) : null}
                  {triggerSourceLabel ? (
                    <p>
                      <span className="text-text-muted">Triggered by:</span> {triggerSourceLabel}
                    </p>
                  ) : null}
                </div>

                {run.error ? (
                  <div className="rounded-xl border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">
                    <p className="font-medium">Error</p>
                    <p className="mt-1 whitespace-pre-wrap">{run.error}</p>
                  </div>
                ) : null}

                {graphStale ? (
                  <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-3 text-xs text-text-primary">
                    <p className="font-semibold text-amber-800 dark:text-amber-200">
                      Automation changed since this run
                    </p>
                    <p className="mt-1 leading-5 text-text-secondary">
                      This run used an older graph snapshot. Resume and retry-from-step are disabled
                      until you start a new run from the current graph.
                    </p>
                    {graphDiff.length > 0 ? (
                      <button
                        type="button"
                        className={`mt-2 ${workflowActionChipClass}`}
                        onClick={() => setShowGraphDiff((v) => !v)}
                      >
                        {showGraphDiff
                          ? 'Hide revision diff'
                          : `Show ${graphDiff.length} change(s)`}
                      </button>
                    ) : null}
                    {showGraphDiff && graphDiff.length > 0 ? (
                      <ul className="mt-2 max-h-36 space-y-1 overflow-y-auto rounded-lg border border-border-muted bg-background/80 px-2 py-1.5 text-[11px] text-text-secondary">
                        {graphDiff.map((entry, i) => (
                          <li key={`${entry.kind}-${entry.summary}-${i}`}>{entry.summary}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}

                {sessionAwaitingQuestion ? (
                  <div className="rounded-xl border border-accent/35 bg-accent/10 px-3 py-3 text-xs text-text-primary">
                    <p className="inline-flex items-center gap-1.5 font-semibold text-accent">
                      <HelpCircle className="h-3.5 w-3.5" />
                      Agent needs your answer
                    </p>
                    <p className="mt-1 leading-5 text-text-secondary">
                      An agent step asked a clarifying question in chat. Answer there to continue
                      this step.
                    </p>
                    <button
                      type="button"
                      onClick={() => openChat(sessionAwaitingQuestion)}
                      className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-accent px-2.5 py-1.5 text-[11px] font-medium text-white"
                    >
                      <MessageSquare className="h-3 w-3" />
                      Answer in chat
                    </button>
                  </div>
                ) : null}

                {run.status === 'paused_for_approval' ? (
                  <div className="rounded-xl border border-accent/35 bg-accent/10 px-3 py-3 text-xs text-text-primary">
                    <p className="font-semibold text-accent">Needs approval</p>
                    <p className="mt-1 leading-5 text-text-secondary">
                      {approvalMessage || 'This run is waiting for you to allow a gated step.'}
                    </p>
                    <p className="mt-2 text-[11px] leading-4 text-text-secondary">
                      Allow or deny in the permission banner at the top of this app. With desktop
                      notifications enabled in Settings, macOS also shows an alert you can click to
                      open Automations.
                    </p>
                  </div>
                ) : null}

                {run.status === 'paused_for_input' ? (
                  <div className="rounded-xl border border-accent/35 bg-accent/10 px-3 py-3 text-xs text-text-primary">
                    <p className="font-semibold text-accent">Needs input</p>
                    <p className="mt-1 leading-5 text-text-secondary">
                      {inputPrompt || 'Provide the information needed to continue this workflow.'}
                    </p>
                    <div className="mt-3 space-y-3">
                      {inputFields.map((field) => (
                        <div key={field.key} className="space-y-1.5">
                          <p className="text-[11px] font-medium text-text-primary">
                            {field.label}
                            {field.required === false ? (
                              <span className="ml-1 font-normal text-text-muted">(optional)</span>
                            ) : null}
                          </p>
                          {field.kind === 'choice' ? (
                            <div className="flex flex-wrap gap-1.5">
                              {(field.options || []).map((option) => {
                                const selected = (choiceSelections[field.key] || []).includes(
                                  option
                                );
                                return (
                                  <button
                                    key={option}
                                    type="button"
                                    disabled={busy}
                                    onClick={() => {
                                      setChoiceSelections((prev) => {
                                        const current = prev[field.key] || [];
                                        if (field.multiSelect) {
                                          return {
                                            ...prev,
                                            [field.key]: selected
                                              ? current.filter((o) => o !== option)
                                              : [...current, option],
                                          };
                                        }
                                        return { ...prev, [field.key]: [option] };
                                      });
                                      setInputError(null);
                                    }}
                                    className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                                      selected
                                        ? 'border-accent bg-accent text-white'
                                        : 'border-border bg-background text-text-secondary hover:bg-surface-hover'
                                    } disabled:opacity-50`}
                                  >
                                    {option}
                                  </button>
                                );
                              })}
                            </div>
                          ) : (
                            <input
                              type="text"
                              value={answers[field.key] || ''}
                              disabled={busy}
                              placeholder={field.placeholder || ''}
                              onChange={(e) => {
                                const value = e.target.value;
                                setAnswers((prev) => ({ ...prev, [field.key]: value }));
                                setInputError(null);
                              }}
                              className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-text-primary focus:border-accent/40 focus:outline-none focus:ring-2 focus:ring-accent/15 disabled:opacity-60"
                            />
                          )}
                        </div>
                      ))}
                    </div>
                    {inputError ? (
                      <p className="mt-2 text-[11px] text-error">{inputError}</p>
                    ) : null}
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy || !inputNodeId}
                        onClick={() => void submitInput()}
                        className="rounded-lg bg-accent px-3 py-1.5 text-[11px] font-medium text-white disabled:opacity-50"
                      >
                        Submit answers
                      </button>
                      <button
                        type="button"
                        disabled={busy || !inputNodeId}
                        onClick={() => void cancelInput()}
                        className="rounded-lg border border-border px-3 py-1.5 text-[11px] font-medium text-text-secondary hover:bg-surface-hover disabled:opacity-50"
                      >
                        Cancel input
                      </button>
                    </div>
                  </div>
                ) : null}

                <div>
                  <div className="mb-2 space-y-1">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-text-muted">
                      Step timeline
                    </p>
                    <p className="text-[11px] leading-4 text-text-muted">
                      Use <span className="font-medium text-text-secondary">View step log</span> on
                      any step to see what ran. Chat steps open in a separate window.
                    </p>
                  </div>
                  {steps.length === 0 ? (
                    <p className="text-xs text-text-muted">
                      No step timeline recorded for this run (older runs may lack details).
                    </p>
                  ) : (
                    <ol className="space-y-2">
                      {steps.map((step, index) => {
                        const expanded = expandedStepId === step.nodeId;
                        const sessionId = stepSessionId(step);
                        const stepHasPendingQuestion =
                          sessionId != null && Boolean(pendingQuestionsBySessionId[sessionId]);
                        const outputRec = stepOutputRecord(step.output);
                        const canRetry =
                          run &&
                          !graphStale &&
                          step.type !== 'trigger' &&
                          assessWorkflowRetryFromStep(run, step.nodeId).ok;
                        const typeLabel =
                          NODE_META[step.type]?.label ??
                          step.type.charAt(0).toUpperCase() + step.type.slice(1);
                        const hasLog = step.output != null || Boolean(step.error);
                        const toggleExpanded = () => {
                          const next = expanded ? null : step.nodeId;
                          setExpandedStepId(next);
                          onHighlightStep?.(next);
                        };
                        return (
                          <li
                            key={step.nodeId}
                            className={`rounded-xl border bg-background-secondary/40 px-3 py-2.5 ${
                              expanded
                                ? 'border-accent/35 ring-1 ring-accent/15'
                                : 'border-border-muted'
                            }`}
                          >
                            <div className="flex items-start gap-2.5">
                              <span
                                className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${stepStatusDotClass(step.status)}`}
                                aria-hidden
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="rounded-md bg-surface-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-text-muted">
                                    {index + 1} · {typeLabel}
                                  </span>
                                  <span className="truncate text-sm font-medium text-text-primary">
                                    {step.label}
                                  </span>
                                </div>
                                {step.startedAt || step.finishedAt ? (
                                  <p className="mt-0.5 text-[10px] text-text-muted">
                                    {stepDurationLabel(step.startedAt, step.finishedAt)
                                      ? `Step time ${stepDurationLabel(step.startedAt, step.finishedAt)}`
                                      : step.startedAt
                                        ? `Started ${formatTs(step.startedAt)}`
                                        : null}
                                  </p>
                                ) : null}
                                {step.summary ? (
                                  <p
                                    className={`mt-0.5 text-xs leading-5 ${
                                      step.status === 'failed'
                                        ? 'text-error'
                                        : step.status === 'success'
                                          ? 'text-text-secondary'
                                          : 'italic text-text-muted'
                                    }`}
                                  >
                                    {step.status === 'success'
                                      ? '✓ '
                                      : step.status === 'failed'
                                        ? '✗ '
                                        : ''}
                                    {step.summary}
                                  </p>
                                ) : null}
                                {step.error && step.error !== step.summary ? (
                                  <p className="mt-0.5 text-xs leading-5 text-error">
                                    {step.error}
                                  </p>
                                ) : null}
                                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                  {hasLog ? (
                                    <button
                                      type="button"
                                      onClick={toggleExpanded}
                                      className={workflowActionChipClass}
                                      aria-expanded={expanded}
                                    >
                                      {expanded ? (
                                        <ChevronUp className="h-3 w-3" aria-hidden />
                                      ) : (
                                        <Eye className="h-3 w-3" aria-hidden />
                                      )}
                                      {expanded ? 'Hide step log' : 'View step log'}
                                    </button>
                                  ) : null}
                                  {sessionId ? (
                                    <button
                                      type="button"
                                      onClick={() => openChat(sessionId)}
                                      className={
                                        stepHasPendingQuestion
                                          ? workflowActionChipAccentClass
                                          : workflowActionChipClass
                                      }
                                    >
                                      <MessageSquare className="h-3 w-3" aria-hidden />
                                      {stepHasPendingQuestion
                                        ? 'Answer in chat'
                                        : 'Open agent chat'}
                                    </button>
                                  ) : null}
                                  {canRetry ? (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void retryFromStep(step.nodeId, step.label)}
                                      className={workflowActionChipClass}
                                    >
                                      <RotateCcw className="h-3 w-3" aria-hidden />
                                      Retry from here
                                    </button>
                                  ) : null}
                                </div>
                                {expanded ? (
                                  <div className="mt-2 space-y-2 rounded-lg border border-border-muted bg-background/80 px-2 py-2 text-[10px]">
                                    {step.summary ? (
                                      <div>
                                        <p className="font-semibold uppercase tracking-wide text-text-muted">
                                          Summary
                                        </p>
                                        <p className="mt-0.5 leading-4 text-text-secondary">
                                          {step.summary}
                                        </p>
                                      </div>
                                    ) : null}
                                    {step.error ? (
                                      <div>
                                        <p className="font-semibold uppercase tracking-wide text-text-muted">
                                          Error
                                        </p>
                                        <p className="mt-0.5 whitespace-pre-wrap leading-4 text-error">
                                          {step.error}
                                        </p>
                                      </div>
                                    ) : null}
                                    {outputRec?.args != null ? (
                                      <div>
                                        <p className="font-semibold uppercase tracking-wide text-text-muted">
                                          Tool args
                                        </p>
                                        <pre className="mt-0.5 max-h-32 overflow-auto font-mono leading-4 text-text-secondary">
                                          {JSON.stringify(outputRec.args, null, 2)}
                                        </pre>
                                      </div>
                                    ) : null}
                                    {step.output != null ? (
                                      <div>
                                        <p className="font-semibold uppercase tracking-wide text-text-muted">
                                          Output
                                        </p>
                                        <p className="mt-0.5 text-[9px] text-text-muted">
                                          Large tool results may be truncated in the recorder.
                                        </p>
                                        <pre className="mt-0.5 max-h-40 overflow-auto font-mono leading-4 text-text-secondary">
                                          {typeof step.output === 'string'
                                            ? step.output
                                            : JSON.stringify(step.output, null, 2)}
                                        </pre>
                                      </div>
                                    ) : null}
                                  </div>
                                ) : null}
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </div>
              </>
            ) : null}
          </div>
        </div>
      </WorkflowRightDrawer>
      {captureSessionId ? (
        <WorkflowSessionCaptureDialog
          open
          sessionId={captureSessionId}
          sessionTitle={sessions.find((s) => s.id === captureSessionId)?.title}
          onClose={() => setCaptureSessionId(null)}
          onSaved={(workflowId) => {
            void window.electronAPI?.workflows?.focus(workflowId);
            nav.openAutomations('workflows');
          }}
        />
      ) : null}
    </>
  );
}
