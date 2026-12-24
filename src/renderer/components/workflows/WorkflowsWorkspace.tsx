/**
 * Workflow review body — propose drafts, graph canvas, run history.
 * Used by WorkflowsPage (first-class sidebar surface).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Check,
  CirclePlay,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { BackendModelInfo } from '../../../shared/backend-config';
import type { CheckpointRun } from '../../../shared/orchestration';
import type {
  WorkflowBinding,
  WorkflowDefinition,
  WorkflowGraph,
  WorkflowInputField,
  WorkflowNode,
  WorkflowRunStep,
  WorkflowStatus,
} from '../../../shared/workflows';
import {
  defaultWorkflowInputFields,
  getWorkflowRunSteps,
  topologicalOrder,
  workflowWorkspaceLabel,
} from '../../../shared/workflows';
import {
  collectWorkflowGraphValidationIssues,
  workflowGraphHasBlockingIssues,
  type WorkflowGraphValidationIssue,
} from '../../../shared/workflow-graph-validation';
import {
  insertAgentAfter,
  removeAgentNode,
  removeNode,
  splitAgentPrompt,
  updateNodeFields,
} from '../../../shared/workflow-graph-edit';
import {
  computeWorkflowRunMetrics,
  formatWorkflowRunMetricsLine,
} from '../../../shared/workflow-run-metrics';
import { ensureGraphPositions } from '../../../shared/workflow-graph-xyflow';
import {
  activeDivisionFromUnifiedProject,
  sessionFieldsFromActiveDivision,
  type PersonalFolder,
} from '../../../shared/workspace-division';
import type { UnifiedCompanyProject } from '../../../shared/unified-company-projects';
import { cn } from '../../lib/cn';
import { useAppStore } from '../../store';
import { NODE_META } from './canvas/nodeMeta';
import { WorkflowGraphCanvas } from './canvas/WorkflowGraphCanvas';
import { WorkflowRunInspector } from './WorkflowRunInspector';
import { WorkflowRightDrawer } from './WorkflowRightDrawer';
import { WorkflowComposerPanel } from './WorkflowComposerPanel';
import { WorkflowLibraryPanel } from './WorkflowLibraryPanel';
import { WorkflowRunsPanel } from './WorkflowRunsPanel';
import { useWorkflowRunsLiveRefresh } from './useWorkflowRunsLiveRefresh';
import {
  readProjectCatalogCache,
  writeProjectCatalogCache,
} from '../../utils/project-catalog-cache';
import { rememberRecentProject } from '../../utils/recent-projects';
import { AppSelect } from '../ui/AppSelect';
import { TooltipButton } from '../ui/Tooltip';
import { IntegrationAppIcon } from '../integrations/IntegrationAppIcon';

const STATUS_STYLES: Record<WorkflowStatus, string> = {
  draft: 'bg-surface-muted text-text-secondary ring-1 ring-border-muted',
  enabled: 'bg-accent/12 text-accent ring-1 ring-accent/25',
  disabled: 'bg-surface text-text-muted ring-1 ring-border',
};

function nodeSummary(node: WorkflowNode): string {
  if (node.type === 'trigger') {
    if (node.trigger === 'cron' && node.cron?.times?.length) {
      const days =
        node.cron.weekdays && node.cron.weekdays.length
          ? ` · days ${node.cron.weekdays.join(',')}`
          : '';
      return `${node.cron.times.join(', ')}${days}`;
    }
    if (node.trigger === 'channel') {
      const ch = node.channel?.trim();
      return ch ? `Slack · ${ch}` : 'Slack channel trigger';
    }
    return 'Manual run';
  }
  if (node.type === 'agent') return node.prompt?.trim() || 'Agent step';
  if (node.type === 'tool') return node.toolName || 'Tool';
  if (node.type === 'approval') return node.message || 'Requires approval';
  if (node.type === 'input') {
    const prompt = node.prompt?.trim();
    if (prompt) return prompt;
    const count = node.fields?.length ?? 0;
    return count === 1 ? '1 field' : `${count} fields`;
  }
  if (node.type === 'notify') return node.message || 'Notify';
  return (node as WorkflowNode).label || (node as WorkflowNode).id;
}

function statusLabel(status: WorkflowStatus): string {
  if (status === 'enabled') return 'Enabled';
  if (status === 'disabled') return 'Disabled';
  return 'Draft';
}

function WorkflowStatusBadge({ status }: { status: WorkflowStatus }) {
  return (
    <span
      className={`inline-flex h-6 shrink-0 items-center rounded-md px-2 text-[11px] font-medium leading-none ${STATUS_STYLES[status]}`}
    >
      {statusLabel(status)}
    </span>
  );
}

function workflowDetailMetaLine(updatedAt: string | number, runMetricsLine: string | null): string {
  const updated = new Date(updatedAt).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const parts = [`Updated ${updated}`];
  if (runMetricsLine) parts.push(runMetricsLine);
  return parts.join(' · ');
}

function WorkflowRunMetricsTip({
  updatedAt,
  runMetricsLine,
}: {
  updatedAt: string | number;
  runMetricsLine: string | null;
}) {
  const summary = workflowDetailMetaLine(updatedAt, runMetricsLine);
  return (
    <TooltipButton
      type="button"
      tooltip={summary}
      tooltipSide="bottom"
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-muted ring-1 ring-border-subtle transition hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/20"
      aria-label={`Workflow run summary: ${summary}`}
    >
      <Activity className="h-3.5 w-3.5" aria-hidden />
    </TooltipButton>
  );
}

function shortModelLabel(modelId: string): string {
  const parts = modelId.split('/');
  return parts[parts.length - 1] || modelId;
}

export function WorkflowsWorkspace() {
  const activeDivision = useAppStore((s) => s.activeDivision);
  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  /** Local editable draft graph (Save/Discard). */
  const [draftGraph, setDraftGraph] = useState<WorkflowGraph | null>(null);
  const draftGraphRef = useRef<WorkflowGraph | null>(null);
  const flushActiveStepRef = useRef<(() => Promise<boolean>) | null>(null);
  const [graphDirty, setGraphDirty] = useState(false);
  /** Bumps when persisted graph changes — remounts React Flow if viewport desyncs. */
  const [canvasEpoch, setCanvasEpoch] = useState(0);
  const [proposeText, setProposeText] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [runs, setRuns] = useState<CheckpointRun[]>([]);
  const [runsLoading, setRunsLoading] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [runInspectorHighlightNodeId, setRunInspectorHighlightNodeId] = useState<string | null>(
    null
  );
  const [editName, setEditName] = useState('');
  const [projects, setProjects] = useState<UnifiedCompanyProject[]>(
    () => readProjectCatalogCache()?.projects ?? []
  );
  const [folders, setFolders] = useState<PersonalFolder[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);

  const refresh = useCallback(async () => {
    if (!window.electronAPI?.workflows) return;
    setWorkflows(await window.electronAPI.workflows.list());
  }, []);

  const refreshRuns = useCallback(async () => {
    if (!selectedId || !window.electronAPI?.workflows?.listRuns) {
      setRuns([]);
      return;
    }
    setRunsLoading(true);
    try {
      setRuns(await window.electronAPI.workflows.listRuns(selectedId, 40));
    } finally {
      setRunsLoading(false);
    }
  }, [selectedId]);

  const loadWorkspaceOptions = useCallback(async () => {
    const cached = readProjectCatalogCache();
    if (cached?.fresh) {
      setProjects(cached.projects);
      setProjectsLoading(false);
    } else {
      if (cached?.projects.length) setProjects(cached.projects);
      setProjectsLoading(!cached?.projects.length);
    }
    try {
      const api = window.electronAPI?.projects;
      if (!cached?.fresh && api?.listUnified) {
        const result = await api.listUnified();
        const loaded = result.projects || [];
        if (loaded.length > 0) {
          setProjects(loaded);
          writeProjectCatalogCache(loaded);
        } else if (!cached?.projects.length) {
          setProjects([]);
        }
      } else if (!cached?.projects.length) {
        setProjects([]);
      }
      const foldersApi = window.electronAPI?.folders;
      if (foldersApi?.list) {
        const result = await foldersApi.list();
        setFolders(result.folders || []);
      } else {
        setFolders([]);
      }
    } catch {
      if (!readProjectCatalogCache()?.projects.length) setProjects([]);
      setFolders([]);
    } finally {
      setProjectsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    void loadWorkspaceOptions();
  }, [refresh, loadWorkspaceOptions]);

  useEffect(() => {
    if (!selectedId) return;
    void window.electronAPI?.workflows?.focus(selectedId);
  }, [selectedId]);

  useEffect(() => {
    const onChanged = window.electronAPI?.workflows?.onChanged;
    if (!onChanged) return;
    return onChanged((event) => {
      if (event.deleted && event.id === selectedId) {
        setSelectedId(null);
        setDraftGraph(null);
        setGraphDirty(false);
        setStatus('Workflow deleted.');
      } else if (event.id === selectedId && graphDirty) {
        setStatus('This automation was updated in chat. Discard local graph edits to see it.');
      }
      void refresh();
    });
  }, [graphDirty, refresh, selectedId]);

  useEffect(() => {
    void refreshRuns();
    setSelectedRunId(null);
  }, [refreshRuns]);

  useWorkflowRunsLiveRefresh(runs, refreshRuns);

  const selected = useMemo(
    () => workflows.find((w) => w.id === selectedId) || null,
    [workflows, selectedId]
  );

  const selectedRunSteps: WorkflowRunStep[] = useMemo(() => {
    if (!selectedRunId) return [];
    const run = runs.find((r) => r.id === selectedRunId);
    return run ? getWorkflowRunSteps(run.payload) : [];
  }, [runs, selectedRunId]);

  const activeGraph = draftGraph ?? selected?.graph ?? null;

  const graphValidationIssues = useMemo((): WorkflowGraphValidationIssue[] => {
    if (!activeGraph) return [];
    return collectWorkflowGraphValidationIssues(activeGraph);
  }, [activeGraph]);

  const validationSeverityByNodeId = useMemo(() => {
    const map: Record<string, 'error' | 'warning'> = {};
    for (const issue of graphValidationIssues) {
      if (!issue.nodeId) continue;
      const prev = map[issue.nodeId];
      if (issue.severity === 'error' || prev !== 'error') {
        map[issue.nodeId] = issue.severity;
      }
    }
    return map;
  }, [graphValidationIssues]);

  const runMetricsLine = useMemo(
    () => formatWorkflowRunMetricsLine(computeWorkflowRunMetrics(runs)),
    [runs]
  );

  const activeStepNode = useMemo(() => {
    if (!activeGraph || !activeNodeId) return null;
    return activeGraph.nodes.find((n) => n.id === activeNodeId) ?? null;
  }, [activeGraph, activeNodeId]);

  useEffect(() => {
    if (!selected) {
      setActiveNodeId(null);
      setEditName('');
      setDraftGraph(null);
      setGraphDirty(false);
      return;
    }
    setEditName(selected.name);
    // Reset draft only when switching workflows or after successful save refresh (not dirty).
    setDraftGraph((prev) => {
      if (graphDirty && prev) return prev;
      const synced = ensureGraphPositions(selected.graph);
      draftGraphRef.current = synced;
      return synced;
    });
    setActiveNodeId((prev) =>
      prev && selected.graph.nodes.some((n) => n.id === prev) ? prev : null
    );
  }, [selected, graphDirty]);

  const selectWorkflow = (id: string | null) => {
    if (id === selectedId) return;
    if (graphDirty) {
      const ok = window.confirm('Discard unsaved graph changes?');
      if (!ok) return;
    }
    setGraphDirty(false);
    setDraftGraph(null);
    setSelectedId(id);
  };

  const reviseSelected = async () => {
    if (!selected || !proposeText.trim()) return;
    if (graphDirty) {
      const ok = window.confirm('Discard unsaved graph changes and update this automation?');
      if (!ok) return;
    }
    setBusy(true);
    try {
      const updated = await window.electronAPI.workflows.revise(selected.id, proposeText.trim());
      setGraphDirty(false);
      setDraftGraph(null);
      setSelectedId(updated.id);
      setProposeText('');
      const nodeKinds = updated.graph.nodes.map((n) =>
        n.type === 'trigger' ? `trigger:${n.trigger}` : n.type
      );
      setStatus(
        `Updated · ${updated.name} · ${nodeKinds.join(' → ')}. Same workflow, graph replaced from your note.`
      );
      await refresh();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const propose = async () => {
    if (!proposeText.trim()) return;
    setBusy(true);
    try {
      const binding = sessionFieldsFromActiveDivision(activeDivision) as Partial<WorkflowBinding>;
      const draft = await window.electronAPI.workflows.propose(proposeText.trim(), binding);
      setGraphDirty(false);
      setDraftGraph(null);
      setSelectedId(draft.id);
      setProposeText('');
      const nodeKinds = draft.graph.nodes.map((n) =>
        n.type === 'trigger' ? `trigger:${n.trigger}` : n.type
      );
      setStatus(
        `Draft ready · ${draft.name} · ${workflowWorkspaceLabel(draft)} · ${nodeKinds.join(' → ')}. Review graph, then enable when right.`
      );
      await refresh();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const saveName = async () => {
    if (!selected || !editName.trim() || editName.trim() === selected.name) return;
    setBusy(true);
    try {
      await window.electronAPI.workflows.update(selected.id, { name: editName.trim() });
      setStatus('Title updated.');
      await refresh();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const updateBinding = async (binding: Partial<WorkflowBinding>) => {
    if (!selected) return;
    setBusy(true);
    try {
      const updated = await window.electronAPI.workflows.update(selected.id, binding);
      if (!updated) {
        setStatus('Could not update workspace — workflow not found. Refresh and try again.');
        return;
      }
      setWorkflows((prev) =>
        prev.map((w) => {
          if (w.id !== updated.id) return w;
          return graphDirty ? { ...updated, graph: w.graph } : updated;
        })
      );
      if (!graphDirty) {
        const synced = ensureGraphPositions(updated.graph);
        draftGraphRef.current = synced;
        setDraftGraph(synced);
      }
      setCanvasEpoch((n) => n + 1);
      setStatus(
        `Workspace set to ${workflowWorkspaceLabel(updated)}. Graph and runs are unchanged; new runs use this workspace.`
      );
      await refresh();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const setStatusFlag = async (statusValue: WorkflowStatus) => {
    if (!selected) return;
    setBusy(true);
    try {
      await window.electronAPI.workflows.update(selected.id, { status: statusValue });
      const cron =
        selected.graph.nodes.find((n) => n.type === 'trigger' && n.trigger === 'cron') || null;
      const channelTrig =
        selected.graph.nodes.find((n) => n.type === 'trigger' && n.trigger === 'channel') || null;
      setStatus(
        statusValue === 'enabled'
          ? cron
            ? `Workflow enabled in ${workflowWorkspaceLabel(selected)}. Cron armed as schedule (local time).`
            : channelTrig && channelTrig.type === 'trigger'
              ? `Workflow enabled. Slack channel trigger armed for ${channelTrig.channel || 'channel'}.`
              : `Workflow enabled. Runs create chats in ${workflowWorkspaceLabel(selected)}.`
          : statusValue === 'disabled'
            ? 'Workflow disabled; linked schedule removed if any.'
            : 'Saved as draft.'
      );
      await refresh();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    if (!selected) return;
    if (selected.status === 'draft') {
      const ok = window.confirm(
        'Run this draft once for testing? Enable the workflow when you are ready for schedules and production use.'
      );
      if (!ok) return;
    }
    setBusy(true);
    try {
      const result = await window.electronAPI.workflows.run(selected.id, {
        confirmDraft: selected.status === 'draft',
      });
      if (result.alreadyRunning) {
        setStatus(
          `A run is already active · ${result.runId.slice(0, 8)}… · open Run details to follow it`
        );
      } else {
        setStatus(
          `Run started · ${result.runId.slice(0, 8)}… · chats in ${workflowWorkspaceLabel(selected)}`
        );
      }
      setSelectedRunId(result.runId);
      await refreshRuns();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!selected) return;
    if (!window.confirm(`Delete “${selected.name}”? This cannot be undone.`)) return;
    setBusy(true);
    try {
      await window.electronAPI.workflows.delete(selected.id);
      void window.electronAPI.workflows.focus(null);
      setSelectedId(null);
      setDraftGraph(null);
      setGraphDirty(false);
      setStatus('Workflow deleted.');
      await refresh();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const applyDraftGraph = (graph: WorkflowGraph, nextActiveId?: string | null) => {
    const positioned = ensureGraphPositions(graph);
    draftGraphRef.current = positioned;
    setDraftGraph(positioned);
    setGraphDirty(true);
    if (nextActiveId !== undefined) {
      if (nextActiveId) setActiveNodeId(nextActiveId);
    }
  };

  const discardGraph = () => {
    if (!selected) return;
    const restored = ensureGraphPositions(selected.graph);
    draftGraphRef.current = restored;
    setDraftGraph(restored);
    setGraphDirty(false);
    setStatus('Graph changes discarded.');
    const order = topologicalOrder(selected.graph);
    setActiveNodeId((prev) =>
      prev && selected.graph.nodes.some((n) => n.id === prev) ? prev : order[0] || null
    );
  };

  const saveGraph = async (graph?: WorkflowGraph, toast?: string) => {
    if (!selected) return;
    setBusy(true);
    try {
      if (flushActiveStepRef.current) {
        const stepOk = await flushActiveStepRef.current();
        if (!stepOk) {
          setStatus('Fix step settings (or click Save step) before saving the graph.');
          return;
        }
      }
      const raw = graph ?? draftGraphRef.current ?? draftGraph;
      if (!raw) return;
      const toSave = ensureGraphPositions(raw);
      if (workflowGraphHasBlockingIssues(toSave)) {
        const first = collectWorkflowGraphValidationIssues(toSave).find(
          (i) => i.severity === 'error'
        );
        setStatus(
          first ? `Graph not saved: ${first.message}` : 'Graph not saved: fix errors first.'
        );
        return;
      }
      const updated = await window.electronAPI.workflows.update(selected.id, { graph: toSave });
      if (!updated) {
        setStatus('Could not save graph — workflow not found. Refresh the list and try again.');
        return;
      }
      const positioned = ensureGraphPositions(updated.graph);
      const saved = { ...updated, graph: positioned };
      setWorkflows((prev) => prev.map((w) => (w.id === saved.id ? saved : w)));
      draftGraphRef.current = positioned;
      setDraftGraph(positioned);
      setGraphDirty(false);
      setCanvasEpoch((n) => n + 1);
      setStatus(toast || 'Graph saved.');
      void refresh();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStatus(message ? `Graph not saved: ${message}` : 'Graph not saved.');
    } finally {
      setBusy(false);
    }
  };

  const mutateGraph = (
    mutator: (graph: WorkflowGraph) => WorkflowGraph,
    toast?: string,
    nextActiveId?: string | null
  ): WorkflowGraph | null => {
    if (!selected || !activeGraph) return null;
    try {
      const next = mutator(activeGraph);
      applyDraftGraph(next, nextActiveId);
      if (toast) setStatus(toast);
      return next;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
      return null;
    }
  };

  return (
    <div className="space-y-6">
      <WorkflowComposerPanel
        selected={selected}
        value={proposeText}
        busy={busy}
        onChange={setProposeText}
        onRevise={() => void reviseSelected()}
        onPropose={() => void propose()}
      />

      {/* Workspace */}
      <div className="grid min-h-[28rem] gap-3 lg:grid-cols-[minmax(220px,280px)_1fr]">
        <WorkflowLibraryPanel
          workflows={workflows}
          selectedId={selectedId}
          onSelect={selectWorkflow}
          onRefresh={() => void refresh()}
        />

        {/* Detail */}
        <section className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border-muted bg-background">
          {!selected ? (
            <EmptyDetail />
          ) : (
            <>
              <header className="border-b border-border-muted">
                <div className="grid gap-3 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:px-5">
                  <div className="flex min-h-8 min-w-0 items-center gap-2.5">
                    <input
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      onBlur={() => void saveName()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void saveName();
                        }
                      }}
                      disabled={busy}
                      className="h-8 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1.5 text-base font-semibold leading-8 tracking-tight text-text-primary hover:border-border-muted focus:border-accent/40 focus:outline-none focus:ring-2 focus:ring-accent/15 disabled:opacity-60 sm:text-lg sm:leading-8"
                      aria-label="Workflow title"
                    />
                    <div className="shrink-0">
                      <WorkflowStatusBadge status={selected.status} />
                    </div>
                  </div>
                  <div
                    className="flex flex-wrap items-center gap-1 sm:justify-end"
                    role="toolbar"
                    aria-label="Workflow actions"
                  >
                    {graphDirty ? (
                      <div className="flex items-center gap-1 rounded-lg border border-border-muted bg-surface-muted/50 p-0.5">
                        <ActionButton
                          onClick={() => void saveGraph(undefined, 'Graph saved.')}
                          disabled={busy}
                          variant="primary"
                          icon={Save}
                          label="Save graph"
                        />
                        <ActionButton
                          onClick={discardGraph}
                          disabled={busy}
                          variant="ghost"
                          icon={RotateCcw}
                          label="Discard"
                        />
                      </div>
                    ) : null}
                    <div className="flex items-center gap-1 rounded-lg border border-border-muted bg-surface-muted/50 p-0.5">
                      {selected.status !== 'enabled' ? (
                        <ActionButton
                          onClick={() => void setStatusFlag('enabled')}
                          disabled={busy || graphDirty}
                          variant="primary"
                          icon={Check}
                          label="Enable"
                          title={
                            graphDirty
                              ? 'Save the graph before enabling'
                              : busy
                                ? 'Busy…'
                                : undefined
                          }
                        />
                      ) : (
                        <ActionButton
                          onClick={() => void setStatusFlag('disabled')}
                          disabled={busy}
                          variant="ghost"
                          icon={Pause}
                          label="Disable"
                        />
                      )}
                      <ActionButton
                        onClick={() => void run()}
                        disabled={busy || graphDirty}
                        variant="secondary"
                        icon={Play}
                        label="Run now"
                        title={
                          graphDirty ? 'Save the graph before running' : busy ? 'Busy…' : undefined
                        }
                      />
                    </div>
                    <div className="ml-0.5 flex items-center border-l border-border-subtle pl-1.5 sm:ml-1 sm:pl-2">
                      <ActionButton
                        onClick={() => void remove()}
                        disabled={busy}
                        variant="danger"
                        icon={Trash2}
                        label="Delete"
                      />
                    </div>
                  </div>
                </div>
                <div className="flex flex-col gap-2 border-t border-border-subtle bg-surface-muted/25 px-4 py-2 sm:flex-row sm:items-center sm:gap-4 sm:px-5">
                  {selected.description ? (
                    <p
                      className="min-w-0 flex-1 truncate text-xs leading-7 text-text-secondary"
                      title={selected.description}
                    >
                      {selected.description}
                    </p>
                  ) : null}
                  <div className="flex shrink-0 items-center gap-2 sm:ml-auto">
                    <WorkflowWorkspaceBinder
                      workflow={selected}
                      projects={projects}
                      folders={folders}
                      loading={projectsLoading}
                      disabled={busy}
                      onChange={(binding) => {
                        if (binding.division === 'project' && binding.hubProjectId) {
                          const project = projects.find(
                            (p) =>
                              p.hubProjectId === binding.hubProjectId ||
                              (binding.launchpadProjectId != null &&
                                p.launchpadProjectId === binding.launchpadProjectId)
                          );
                          if (project) rememberRecentProject(project);
                        }
                        void updateBinding(binding);
                      }}
                      onRefreshOptions={() => void loadWorkspaceOptions()}
                    />
                    <WorkflowRunMetricsTip
                      updatedAt={selected.updatedAt}
                      runMetricsLine={runMetricsLine}
                    />
                  </div>
                </div>
              </header>

              <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
                {busy ? (
                  <div className="flex items-center gap-2 rounded-xl border border-accent/30 bg-accent/10 px-3 py-2 text-xs text-accent">
                    <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                    Saving or running… fields are temporarily locked.
                  </div>
                ) : null}
                {graphDirty ? (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                    Unsaved graph changes — click <strong>Save graph</strong> before Enable or Run
                    now.
                  </div>
                ) : null}
                {activeGraph ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-text-muted">
                        Graph
                      </p>
                      <p className="text-[11px] text-text-muted">
                        {activeGraph.nodes.length} nodes · {activeGraph.edges.length} edges
                        {graphDirty ? ' · unsaved' : ''}
                        {graphValidationIssues.some((i) => i.severity === 'error')
                          ? ' · fix errors'
                          : graphValidationIssues.some((i) => i.severity === 'warning')
                            ? ' · review warnings'
                            : ''}
                      </p>
                    </div>
                    {graphValidationIssues.length > 0 ? (
                      <div className="rounded-xl border border-border-muted bg-background-secondary/50 px-3 py-2 text-xs">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-text-muted">
                          Graph check
                        </p>
                        <ul className="mt-1.5 max-h-28 space-y-1 overflow-y-auto">
                          {graphValidationIssues.map((issue, idx) => (
                            <li key={`${issue.message}-${idx}`} className="flex gap-2 leading-4">
                              <span
                                className={
                                  issue.severity === 'error'
                                    ? 'text-error'
                                    : 'text-amber-600 dark:text-amber-300'
                                }
                              >
                                {issue.severity === 'error' ? '●' : '○'}
                              </span>
                              <button
                                type="button"
                                className="rounded-md px-1 py-0.5 text-left text-text-secondary hover:bg-surface-hover hover:text-text-primary"
                                onClick={() => {
                                  if (issue.nodeId) setActiveNodeId(issue.nodeId);
                                }}
                              >
                                {issue.message}
                                <span className="ml-1 text-[10px] font-medium text-accent">
                                  · Jump to step
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    <WorkflowGraphCanvas
                      key={`${selected.id}:${canvasEpoch}`}
                      graph={activeGraph}
                      selectedNodeId={
                        selectedRunId ? (runInspectorHighlightNodeId ?? activeNodeId) : activeNodeId
                      }
                      runSteps={selectedRunSteps}
                      validationSeverityByNodeId={validationSeverityByNodeId}
                      editable
                      busy={busy}
                      onSelectNode={(id) => {
                        setActiveNodeId(id);
                        if (id) setSelectedRunId(null);
                      }}
                      onGraphChange={(g) => applyDraftGraph(g)}
                      onError={(message) => setStatus(message)}
                    />
                    <p className="text-[11px] leading-4 text-text-muted">
                      Drag nodes, connect handles, or use the palette. Click a step to edit it in
                      the side panel. Save before enable or run.
                    </p>
                  </div>
                ) : null}

                <WorkflowRunsPanel
                  runs={runs}
                  selectedRunId={selectedRunId}
                  loading={runsLoading}
                  onRefresh={() => void refreshRuns()}
                  onSelect={(id) => {
                    setSelectedRunId(id);
                    if (id) setActiveNodeId(null);
                  }}
                />
              </div>
            </>
          )}
        </section>
      </div>

      {status ? (
        <p
          className="rounded-xl border border-border-muted bg-surface-muted/60 px-3 py-2 text-xs text-text-secondary"
          role="status"
        >
          {status}
        </p>
      ) : null}

      <WorkflowRunInspector
        runId={selectedRunId}
        currentGraph={selected && !graphDirty ? selected.graph : null}
        definitionUpdatedAt={selected?.updatedAt ?? null}
        onClose={() => {
          setSelectedRunId(null);
          setRunInspectorHighlightNodeId(null);
        }}
        onMutated={() => void refreshRuns()}
        onHighlightStep={setRunInspectorHighlightNodeId}
      />

      <WorkflowRightDrawer
        open={Boolean(selected && activeStepNode && activeGraph)}
        onClose={() => setActiveNodeId(null)}
        ariaLabel="Step settings"
        panelClassName="max-w-lg"
      >
        {selected && activeStepNode && activeGraph ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border-muted px-4 py-3">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-text-muted">
                  Step settings
                </p>
                <p className="truncate text-sm font-medium text-text-primary">
                  {activeStepNode.label || NODE_META[activeStepNode.type]?.label || 'Step'}
                </p>
              </div>
              <TooltipButton
                type="button"
                onClick={() => setActiveNodeId(null)}
                className="rounded-lg p-1.5 text-text-muted hover:bg-surface-hover hover:text-text-primary"
                tooltip="Close"
                aria-label="Close step settings"
              >
                <X className="h-4 w-4" />
              </TooltipButton>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <NodeInspector
                layout="drawer"
                node={activeStepNode}
                graph={activeGraph}
                busy={busy}
                registerStepFlush={(fn) => {
                  flushActiveStepRef.current = fn;
                }}
                onSaveFields={async (nodeId, fields) => {
                  mutateGraph(
                    (g) => updateNodeFields(g, nodeId, fields),
                    'Step updated (unsaved).'
                  );
                }}
                onAddAfter={async (afterId) => {
                  const next = insertAgentAfter(activeGraph, afterId);
                  const added = next.nodes.find(
                    (n) => n.type === 'agent' && !activeGraph.nodes.some((o) => o.id === n.id)
                  );
                  applyDraftGraph(next, added?.id || afterId);
                  setStatus('Agent step added (unsaved).');
                }}
                onRemove={async (nodeId) => {
                  const target = activeGraph.nodes.find((n) => n.id === nodeId);
                  try {
                    const next =
                      target?.type === 'agent'
                        ? removeAgentNode(activeGraph, nodeId)
                        : removeNode(activeGraph, nodeId);
                    applyDraftGraph(
                      next,
                      topologicalOrder(next).find((nid) => nid !== nodeId) ||
                        next.nodes.find((n) => n.type !== 'trigger')?.id ||
                        null
                    );
                    setStatus('Step removed (unsaved).');
                  } catch (error) {
                    setStatus(error instanceof Error ? error.message : String(error));
                  }
                }}
                onSplit={async (nodeId) => {
                  try {
                    const next = splitAgentPrompt(activeGraph, nodeId);
                    applyDraftGraph(next);
                    setStatus('Agent split into sequential steps (unsaved).');
                  } catch (error) {
                    setStatus(error instanceof Error ? error.message : String(error));
                  }
                }}
              />
            </div>
          </div>
        ) : null}
      </WorkflowRightDrawer>
    </div>
  );
}

function ActionButton({
  onClick,
  disabled,
  variant,
  icon: Icon,
  label,
  title,
}: {
  onClick: () => void;
  disabled?: boolean;
  variant: 'primary' | 'secondary' | 'ghost' | 'danger';
  icon: typeof Play;
  label: string;
  title?: string;
}) {
  const styles =
    variant === 'primary'
      ? 'bg-accent text-white hover:opacity-95'
      : variant === 'secondary'
        ? 'border border-border bg-surface text-text-primary hover:bg-surface-hover'
        : variant === 'danger'
          ? 'border border-transparent text-error hover:bg-error/10'
          : 'border border-border text-text-secondary hover:bg-surface-hover';
  return (
    <TooltipButton
      type="button"
      onClick={onClick}
      disabled={disabled}
      tooltip={title ?? label}
      className={`inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${styles}`}
    >
      <Icon className="h-3.5 w-3.5" />
      {label}
    </TooltipButton>
  );
}

function WorkflowWorkspaceBinder({
  workflow,
  projects,
  folders,
  loading,
  disabled,
  className,
  onChange,
  onRefreshOptions,
}: {
  workflow: WorkflowDefinition;
  projects: UnifiedCompanyProject[];
  folders: PersonalFolder[];
  loading: boolean;
  disabled?: boolean;
  className?: string;
  onChange: (binding: Partial<WorkflowBinding>) => void;
  onRefreshOptions: () => void;
}) {
  const kindValue =
    workflow.division === 'project'
      ? workflow.canonicalKey
        ? `project:${workflow.canonicalKey}`
        : workflow.hubProjectId
          ? `project:hub:${workflow.hubProjectId}`
          : workflow.launchpadProjectId != null
            ? `project:lp:${workflow.launchpadProjectId}`
            : 'general'
      : workflow.division === 'folder' && workflow.folderId
        ? `folder:${workflow.folderId}`
        : workflow.division;

  return (
    <div className={cn('flex h-7 shrink-0 items-center gap-2', className)}>
      <label
        className="shrink-0 text-[10px] font-medium uppercase leading-7 tracking-wide text-text-muted"
        htmlFor={`wf-space-${workflow.id}`}
      >
        Workspace
      </label>
      <AppSelect
        id={`wf-space-${workflow.id}`}
        disabled={disabled}
        className="w-[11rem] text-xs"
        triggerClassName="h-7 min-h-7 border-border-muted bg-background px-2 text-xs font-medium shadow-none"
        value={kindValue}
        onFocus={onRefreshOptions}
        onValueChange={(value) => {
          if (value === 'general' || value === 'hub') {
            onChange({
              division: value,
              hubProjectId: null,
              hubProjectName: null,
              launchpadProjectId: null,
              launchpadProjectName: null,
              folderId: null,
              folderName: null,
              canonicalKey: null,
            });
            return;
          }
          if (value.startsWith('folder:')) {
            const folderId = value.slice('folder:'.length);
            const folder = folders.find((f) => f.id === folderId);
            onChange({
              division: 'folder',
              folderId,
              folderName: folder?.name || folderId,
              hubProjectId: null,
              hubProjectName: null,
              launchpadProjectId: null,
              launchpadProjectName: null,
              canonicalKey: null,
            });
            return;
          }
          if (value.startsWith('project:')) {
            const key = value.slice('project:'.length);
            const project =
              projects.find((p) => p.canonicalKey === key) ||
              projects.find((p) => `hub:${p.hubProjectId}` === key) ||
              projects.find(
                (p) => p.launchpadProjectId != null && `lp:${p.launchpadProjectId}` === key
              );
            if (project) {
              const fields = sessionFieldsFromActiveDivision(
                activeDivisionFromUnifiedProject(project)
              );
              onChange(fields);
            }
          }
        }}
        options={[
          { value: 'general', label: 'General' },
          { value: 'hub', label: 'Hub' },
        ]}
        groups={[
          {
            label: loading ? 'Projects…' : 'Projects',
            options: projects.map((p) => ({
              value: `project:${p.canonicalKey}`,
              label: p.name,
            })),
          },
          {
            label: loading ? 'Folders…' : 'Folders',
            options: folders.map((f) => ({
              value: `folder:${f.id}`,
              label: f.name,
            })),
          },
        ]}
      />
    </div>
  );
}

function EmptyDetail() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-accent/10 text-accent">
        <CirclePlay className="h-7 w-7" />
      </div>
      <div className="max-w-xs space-y-1">
        <p className="text-sm font-medium text-text-primary">Select a workflow</p>
        <p className="text-xs leading-5 text-text-muted">
          Review the step graph, inspect approval gates, then enable when you trust the graph.
        </p>
      </div>
    </div>
  );
}

type McpToolOption = {
  name: string;
  serverName?: string;
};

function formatToolArgs(args: Record<string, unknown> | undefined): string {
  if (!args || Object.keys(args).length === 0) return '';
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return '';
  }
}

const MCP_TOOL_LIST_CAP = 60;

function McpToolStepPicker({
  toolName,
  toolFilter,
  mcpTools,
  filteredMcpTools,
  busy,
  onFilterChange,
  onSelectTool,
  onManualNameChange,
  onClearTool,
}: {
  toolName: string;
  toolFilter: string;
  mcpTools: McpToolOption[];
  filteredMcpTools: McpToolOption[];
  busy?: boolean;
  onFilterChange: (value: string) => void;
  onSelectTool: (name: string) => void;
  onManualNameChange: (value: string) => void;
  onClearTool: () => void;
}) {
  const list = filteredMcpTools.slice(0, MCP_TOOL_LIST_CAP);
  const hiddenCount = Math.max(0, filteredMcpTools.length - list.length);
  const catalogSelected = mcpTools.some((t) => t.name === toolName);

  return (
    <fieldset className="space-y-2.5" disabled={busy}>
      <legend className="text-[10px] font-semibold uppercase tracking-[0.1em] text-text-muted">
        MCP tool
      </legend>
      {toolName ? (
        <div className="flex items-start gap-2 rounded-xl border border-accent/35 bg-accent/[0.06] px-3 py-2.5">
          <IntegrationAppIcon
            source={{
              name: mcpTools.find((t) => t.name === toolName)?.serverName || toolName,
            }}
            size={22}
            className="mt-0.5 rounded-md"
          />
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-text-muted">
              Selected
            </p>
            <p className="mt-0.5 break-all font-mono text-xs leading-5 text-text-primary">
              {toolName}
            </p>
          </div>
          <button
            type="button"
            onClick={onClearTool}
            className="shrink-0 rounded-lg border border-border px-2 py-1 text-[11px] font-medium text-text-secondary hover:bg-surface-hover"
            aria-label="Clear selected tool"
          >
            Clear
          </button>
        </div>
      ) : (
        <p className="text-xs leading-5 text-text-muted">
          Pick a connected tool below, or enter a name manually if it is not listed yet.
        </p>
      )}
      <label className="block space-y-1.5">
        <span className="sr-only">Search MCP tools</span>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-muted"
            aria-hidden
          />
          <input
            value={toolFilter}
            disabled={busy}
            placeholder={
              mcpTools.length > 0
                ? 'Search by tool or server name…'
                : 'Search unavailable — connectors still loading'
            }
            onChange={(e) => onFilterChange(e.target.value)}
            className="w-full rounded-xl border border-border bg-background py-2.5 pl-9 pr-3 text-sm text-text-primary placeholder:text-text-muted focus:border-accent/40 focus:outline-none focus:ring-2 focus:ring-accent/15 disabled:opacity-60"
          />
        </div>
      </label>
      <div
        className="max-h-44 overflow-y-auto rounded-xl border border-border-muted bg-background"
        role="listbox"
        aria-label="MCP tools"
      >
        {mcpTools.length === 0 ? (
          <p className="px-3 py-3 text-xs leading-5 text-text-muted">
            No MCP tools loaded. Open Settings → Connectors, then return here.
          </p>
        ) : list.length === 0 ? (
          <p className="px-3 py-3 text-xs leading-5 text-text-muted">
            No tools match your search. Try fewer words or use manual entry below.
          </p>
        ) : (
          list.map((t) => {
            const active = toolName === t.name;
            return (
              <button
                key={`${t.serverName || 'mcp'}:${t.name}`}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => onSelectTool(t.name)}
                className={`flex w-full items-start gap-2 border-b border-border-muted/60 px-3 py-2.5 text-left last:border-b-0 ${
                  active ? 'bg-accent/10' : 'hover:bg-surface-hover'
                }`}
              >
                <IntegrationAppIcon
                  source={{ name: t.serverName || t.name }}
                  size={20}
                  className="mt-0.5 rounded-md"
                />
                <span className="min-w-0 flex-1">
                  <span className="block break-all font-mono text-xs leading-5 text-text-primary">
                    {t.name}
                  </span>
                  {t.serverName ? (
                    <span className="text-[11px] text-text-muted">{t.serverName}</span>
                  ) : null}
                </span>
              </button>
            );
          })
        )}
        {hiddenCount > 0 ? (
          <p className="border-t border-border-muted/60 px-3 py-2 text-[11px] text-text-muted">
            Showing {list.length} of {filteredMcpTools.length}. Narrow your search to see more.
          </p>
        ) : null}
      </div>
      <details className="rounded-xl border border-border-muted/80 bg-background-secondary/40 px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium text-text-secondary">
          {catalogSelected ? 'Edit tool name manually' : 'Enter tool name manually'}
        </summary>
        <label className="mt-2 block space-y-1">
          <span className="text-[10px] font-medium text-text-muted">Tool identifier</span>
          <input
            value={toolName}
            disabled={busy}
            placeholder="e.g. mcp__Hub__list_employees"
            onChange={(e) => onManualNameChange(e.target.value)}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs text-text-primary focus:border-accent/40 focus:outline-none focus:ring-2 focus:ring-accent/15 disabled:opacity-60"
          />
        </label>
        <p className="mt-1.5 text-[11px] leading-4 text-text-muted">
          Must match the MCP catalog name. Workflow runs call this tool directly.
        </p>
      </details>
    </fieldset>
  );
}

function NodeInspector({
  node,
  graph,
  busy,
  layout = 'card',
  registerStepFlush,
  onSaveFields,
  onAddAfter,
  onRemove,
  onSplit,
}: {
  node: WorkflowNode | null;
  graph: WorkflowGraph;
  busy?: boolean;
  layout?: 'card' | 'drawer';
  registerStepFlush?: (flush: (() => Promise<boolean>) | null) => void;
  onSaveFields: (
    nodeId: string,
    fields: {
      label?: string;
      prompt?: string;
      model?: string | null;
      provider?: string | null;
      message?: string;
      toolName?: string;
      args?: Record<string, unknown> | null;
      inputFields?: WorkflowInputField[];
    }
  ) => Promise<void>;
  onAddAfter: (afterId: string) => Promise<void>;
  onRemove: (nodeId: string) => Promise<void>;
  onSplit: (nodeId: string) => Promise<void>;
}) {
  const [label, setLabel] = useState('');
  const [prompt, setPrompt] = useState('');
  const [message, setMessage] = useState('');
  const [toolName, setToolName] = useState('');
  const [toolFilter, setToolFilter] = useState('');
  const [argsText, setArgsText] = useState('');
  const [argsError, setArgsError] = useState<string | null>(null);
  const [inputFields, setInputFields] = useState<WorkflowInputField[]>([]);
  const [inputError, setInputError] = useState<string | null>(null);
  const [modelKey, setModelKey] = useState('');
  const [models, setModels] = useState<BackendModelInfo[]>([]);
  const [mcpTools, setMcpTools] = useState<McpToolOption[]>([]);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!node) return;
    setLabel(node.label || '');
    setPrompt(node.type === 'agent' || node.type === 'input' ? node.prompt || '' : '');
    setMessage(node.type === 'approval' || node.type === 'notify' ? node.message || '' : '');
    if (node.type === 'tool') {
      setToolName(node.toolName || '');
      setToolFilter('');
      setArgsText(formatToolArgs(node.args));
    } else {
      setToolName('');
      setToolFilter('');
      setArgsText('');
    }
    if (node.type === 'input') {
      setInputFields(
        node.fields?.length ? node.fields.map((f) => ({ ...f })) : defaultWorkflowInputFields()
      );
    } else {
      setInputFields([]);
    }
    setArgsError(null);
    setInputError(null);
    if (node.type === 'agent' && node.model) {
      setModelKey(`${node.provider || ''}::${node.model}`);
    } else {
      setModelKey('');
    }
    setDirty(false);
  }, [node]);

  const save = useCallback(async (): Promise<boolean> => {
    if (!node) return true;
    if (node.type === 'agent') {
      let model: string | null = null;
      let provider: string | null = null;
      if (modelKey) {
        const [p, ...rest] = modelKey.split('::');
        provider = p || null;
        model = rest.join('::') || null;
      }
      await onSaveFields(node.id, {
        label,
        prompt,
        model,
        provider,
      });
    } else if (node.type === 'tool') {
      const trimmedName = toolName.trim();
      if (!trimmedName) {
        setArgsError('Tool name is required.');
        return false;
      }
      const raw = argsText.trim();
      let args: Record<string, unknown> | null = null;
      if (raw) {
        try {
          const parsed: unknown = JSON.parse(raw);
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            setArgsError('Arguments must be a JSON object (e.g. {"key": "value"}).');
            return false;
          }
          args = parsed as Record<string, unknown>;
        } catch {
          setArgsError('Arguments must be valid JSON.');
          return false;
        }
      }
      setArgsError(null);
      await onSaveFields(node.id, {
        label,
        toolName: trimmedName,
        args,
      });
    } else if (node.type === 'approval' || node.type === 'notify') {
      await onSaveFields(node.id, { label, message });
    } else if (node.type === 'input') {
      if (!prompt.trim()) {
        setInputError('Prompt is required.');
        return false;
      }
      if (inputFields.length === 0) {
        setInputError('Add at least one field.');
        return false;
      }
      const keys = new Set<string>();
      for (const field of inputFields) {
        const key = field.key.trim();
        const fieldLabel = field.label.trim();
        if (!key || !fieldLabel) {
          setInputError('Each field needs a key and label.');
          return false;
        }
        if (keys.has(key)) {
          setInputError(`Duplicate field key: ${key}`);
          return false;
        }
        keys.add(key);
        if (field.kind === 'choice') {
          const options = (field.options || []).map((o) => o.trim()).filter(Boolean);
          if (options.length < 2) {
            setInputError(`Choice field "${fieldLabel}" needs at least 2 options.`);
            return false;
          }
        }
      }
      setInputError(null);
      await onSaveFields(node.id, {
        label,
        prompt,
        inputFields: inputFields.map((f) => ({
          ...f,
          key: f.key.trim(),
          label: f.label.trim(),
          options:
            f.kind === 'choice'
              ? (f.options || []).map((o) => o.trim()).filter(Boolean)
              : undefined,
          placeholder: f.kind === 'text' ? f.placeholder : undefined,
        })),
      });
    } else {
      await onSaveFields(node.id, { label });
    }
    setDirty(false);
    return true;
  }, [argsText, inputFields, label, message, modelKey, node, onSaveFields, prompt, toolName]);

  useEffect(() => {
    if (!registerStepFlush) return;
    registerStepFlush(async () => {
      if (!dirty) return true;
      return save();
    });
    return () => registerStepFlush(null);
  }, [dirty, registerStepFlush, save]);

  useEffect(() => {
    if (!window.electronAPI?.config?.listBackendModels) return;
    void window.electronAPI.config
      .listBackendModels()
      .then((items) => setModels(items || []))
      .catch(() => setModels([]));
  }, []);

  useEffect(() => {
    if (!window.electronAPI?.mcp?.getTools) return;
    void window.electronAPI.mcp
      .getTools()
      .then((items) => {
        const list = (items || [])
          .map((t) => ({
            name: String((t as McpToolOption).name || '').trim(),
            serverName: String((t as McpToolOption).serverName || '').trim() || undefined,
          }))
          .filter((t) => t.name);
        list.sort((a, b) => a.name.localeCompare(b.name));
        setMcpTools(list);
      })
      .catch(() => setMcpTools([]));
  }, []);

  const filteredMcpTools = useMemo(() => {
    const q = toolFilter.trim().toLowerCase();
    if (!q) return mcpTools;
    return mcpTools.filter(
      (t) => t.name.toLowerCase().includes(q) || (t.serverName || '').toLowerCase().includes(q)
    );
  }, [mcpTools, toolFilter]);

  if (!node) return null;
  const meta = NODE_META[node.type];
  const Icon = meta.icon;
  const agentCount = graph.nodes.filter((n) => n.type === 'agent').length;
  const canRemove = node.type !== 'trigger' && (node.type !== 'agent' || agentCount > 1);
  const canSplit = node.type === 'agent' && (prompt.includes('\n\n') || prompt.trim().length > 80);

  const shellClass =
    layout === 'drawer'
      ? 'bg-background p-4'
      : 'rounded-2xl border border-border-muted bg-background-secondary/40 p-4';

  return (
    <div className={shellClass}>
      {layout === 'card' ? (
        <div className="mb-3 flex items-center gap-2">
          <span
            className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${meta.tint}`}
          >
            <Icon className="h-3.5 w-3.5" />
          </span>
          <p className="min-w-0 flex-1 text-sm font-semibold text-text-primary">Step settings</p>
          <span className="shrink-0 rounded-md bg-surface-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-text-muted">
            {meta.label}
          </span>
        </div>
      ) : null}

      <div className="space-y-3">
        <label className="block space-y-1">
          <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-text-muted">
            Label
          </span>
          <input
            value={label}
            disabled={busy || node.type === 'trigger'}
            onChange={(e) => {
              setLabel(e.target.value);
              setDirty(true);
            }}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-text-primary focus:border-accent/40 focus:outline-none focus:ring-2 focus:ring-accent/15 disabled:opacity-60"
          />
        </label>

        {node.type === 'agent' ? (
          <>
            <label className="block space-y-1">
              <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-text-muted">
                Instructions
              </span>
              <textarea
                value={prompt}
                disabled={busy}
                rows={5}
                onChange={(e) => {
                  setPrompt(e.target.value);
                  setDirty(true);
                }}
                className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm leading-5 text-text-primary focus:border-accent/40 focus:outline-none focus:ring-2 focus:ring-accent/15 disabled:opacity-60"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-text-muted">
                Model
              </span>
              <AppSelect
                className="w-full"
                value={modelKey}
                disabled={busy}
                onValueChange={(value) => {
                  setModelKey(value);
                  setDirty(true);
                }}
                options={[
                  { value: '', label: 'Default (app model)' },
                  ...models.map((m) => ({
                    value: `${m.provider}::${m.id}`,
                    label: `${m.name || shortModelLabel(m.id)} · ${m.provider}`,
                  })),
                ]}
              />
            </label>
          </>
        ) : null}

        {node.type === 'tool' ? (
          <>
            <McpToolStepPicker
              toolName={toolName}
              toolFilter={toolFilter}
              mcpTools={mcpTools}
              filteredMcpTools={filteredMcpTools}
              busy={busy}
              onFilterChange={(value) => setToolFilter(value)}
              onSelectTool={(name) => {
                setToolName(name);
                setArgsError(null);
                setDirty(true);
              }}
              onManualNameChange={(value) => {
                setToolName(value);
                setArgsError(null);
                setDirty(true);
              }}
              onClearTool={() => {
                setToolName('');
                setArgsError(null);
                setDirty(true);
              }}
            />
            <label className="block space-y-1">
              <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-text-muted">
                Arguments (JSON)
              </span>
              <textarea
                value={argsText}
                disabled={busy}
                rows={5}
                spellCheck={false}
                placeholder='{"key": "value"}'
                onChange={(e) => {
                  setArgsText(e.target.value);
                  setArgsError(null);
                  setDirty(true);
                }}
                className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs leading-5 text-text-primary focus:border-accent/40 focus:outline-none focus:ring-2 focus:ring-accent/15 disabled:opacity-60"
              />
              {argsError ? (
                <p className="text-[11px] leading-4 text-error">{argsError}</p>
              ) : (
                <p className="text-[11px] leading-4 text-text-muted">
                  Optional JSON object passed as tool args. Leave empty for no args.
                </p>
              )}
            </label>
          </>
        ) : null}

        {node.type === 'approval' || node.type === 'notify' ? (
          <label className="block space-y-1">
            <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-text-muted">
              Message
            </span>
            <textarea
              value={message}
              disabled={busy}
              rows={3}
              onChange={(e) => {
                setMessage(e.target.value);
                setDirty(true);
              }}
              className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm leading-5 text-text-primary focus:border-accent/40 focus:outline-none focus:ring-2 focus:ring-accent/15 disabled:opacity-60"
            />
          </label>
        ) : null}

        {node.type === 'input' ? (
          <>
            <label className="block space-y-1">
              <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-text-muted">
                Prompt
              </span>
              <textarea
                value={prompt}
                disabled={busy}
                rows={3}
                onChange={(e) => {
                  setPrompt(e.target.value);
                  setInputError(null);
                  setDirty(true);
                }}
                className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm leading-5 text-text-primary focus:border-accent/40 focus:outline-none focus:ring-2 focus:ring-accent/15 disabled:opacity-60"
              />
            </label>
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-text-muted">
                  Fields
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    const nextIndex = inputFields.length + 1;
                    setInputFields((prev) => [
                      ...prev,
                      {
                        key: `field_${nextIndex}`,
                        label: `Field ${nextIndex}`,
                        kind: 'text',
                        required: true,
                      },
                    ]);
                    setDirty(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium text-text-secondary hover:bg-surface-hover disabled:opacity-50"
                >
                  <Plus className="h-3 w-3" />
                  Add field
                </button>
              </div>
              {inputFields.map((field, index) => (
                <div
                  key={`${field.key}-${index}`}
                  className="space-y-2 rounded-xl border border-border-muted bg-background px-3 py-2.5"
                >
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block space-y-1">
                      <span className="text-[10px] text-text-muted">Key</span>
                      <input
                        value={field.key}
                        disabled={busy}
                        onChange={(e) => {
                          const value = e.target.value;
                          setInputFields((prev) =>
                            prev.map((f, i) => (i === index ? { ...f, key: value } : f))
                          );
                          setInputError(null);
                          setDirty(true);
                        }}
                        className="w-full rounded-lg border border-border bg-background-secondary px-2 py-1.5 text-xs text-text-primary focus:border-accent/40 focus:outline-none disabled:opacity-60"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[10px] text-text-muted">Kind</span>
                      <AppSelect
                        className="w-full text-xs"
                        triggerClassName="h-8 min-h-8 px-2 py-1.5"
                        value={field.kind}
                        disabled={busy}
                        onValueChange={(value) => {
                          const kind = value === 'choice' ? 'choice' : 'text';
                          setInputFields((prev) =>
                            prev.map((f, i) =>
                              i === index
                                ? {
                                    ...f,
                                    kind,
                                    options:
                                      kind === 'choice'
                                        ? f.options?.length
                                          ? f.options
                                          : ['Option A', 'Option B']
                                        : undefined,
                                  }
                                : f
                            )
                          );
                          setInputError(null);
                          setDirty(true);
                        }}
                        options={[
                          { value: 'text', label: 'Text' },
                          { value: 'choice', label: 'Choice' },
                        ]}
                      />
                    </label>
                  </div>
                  <label className="block space-y-1">
                    <span className="text-[10px] text-text-muted">Label</span>
                    <input
                      value={field.label}
                      disabled={busy}
                      onChange={(e) => {
                        const value = e.target.value;
                        setInputFields((prev) =>
                          prev.map((f, i) => (i === index ? { ...f, label: value } : f))
                        );
                        setInputError(null);
                        setDirty(true);
                      }}
                      className="w-full rounded-lg border border-border bg-background-secondary px-2 py-1.5 text-xs text-text-primary focus:border-accent/40 focus:outline-none disabled:opacity-60"
                    />
                  </label>
                  {field.kind === 'text' ? (
                    <label className="block space-y-1">
                      <span className="text-[10px] text-text-muted">Placeholder</span>
                      <input
                        value={field.placeholder || ''}
                        disabled={busy}
                        onChange={(e) => {
                          const value = e.target.value;
                          setInputFields((prev) =>
                            prev.map((f, i) => (i === index ? { ...f, placeholder: value } : f))
                          );
                          setDirty(true);
                        }}
                        className="w-full rounded-lg border border-border bg-background-secondary px-2 py-1.5 text-xs text-text-primary focus:border-accent/40 focus:outline-none disabled:opacity-60"
                      />
                    </label>
                  ) : (
                    <label className="block space-y-1">
                      <span className="text-[10px] text-text-muted">Options (one per line)</span>
                      <textarea
                        value={(field.options || []).join('\n')}
                        disabled={busy}
                        rows={3}
                        onChange={(e) => {
                          const options = e.target.value.split('\n');
                          setInputFields((prev) =>
                            prev.map((f, i) => (i === index ? { ...f, options } : f))
                          );
                          setInputError(null);
                          setDirty(true);
                        }}
                        className="w-full resize-y rounded-lg border border-border bg-background-secondary px-2 py-1.5 text-xs text-text-primary focus:border-accent/40 focus:outline-none disabled:opacity-60"
                      />
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-text-secondary">
                        <input
                          type="checkbox"
                          checked={Boolean(field.multiSelect)}
                          disabled={busy}
                          onChange={(e) => {
                            const multiSelect = e.target.checked;
                            setInputFields((prev) =>
                              prev.map((f, i) => (i === index ? { ...f, multiSelect } : f))
                            );
                            setDirty(true);
                          }}
                        />
                        Allow multiple selections
                      </label>
                    </label>
                  )}
                  <div className="flex items-center justify-between">
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-text-secondary">
                      <input
                        type="checkbox"
                        checked={field.required !== false}
                        disabled={busy}
                        onChange={(e) => {
                          const required = e.target.checked;
                          setInputFields((prev) =>
                            prev.map((f, i) => (i === index ? { ...f, required } : f))
                          );
                          setDirty(true);
                        }}
                      />
                      Required
                    </label>
                    <button
                      type="button"
                      disabled={busy || inputFields.length <= 1}
                      onClick={() => {
                        setInputFields((prev) => prev.filter((_, i) => i !== index));
                        setDirty(true);
                      }}
                      className="rounded-md border border-error/25 px-2 py-0.5 text-[11px] font-medium text-error hover:bg-error/10 disabled:opacity-40"
                    >
                      Remove field
                    </button>
                  </div>
                </div>
              ))}
              {inputError ? (
                <p className="text-[11px] leading-4 text-error">{inputError}</p>
              ) : (
                <p className="text-[11px] leading-4 text-text-muted">
                  Answers are passed to later agent steps as prior context.
                </p>
              )}
            </div>
          </>
        ) : null}

        {node.type === 'trigger' ? (
          <div className="rounded-xl border border-border-muted/80 bg-background px-3 py-2.5">
            <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-text-muted">
              Detail
            </p>
            <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-text-secondary">
              {nodeSummary(node)}
            </p>
          </div>
        ) : null}

        <div
          className={
            layout === 'drawer'
              ? 'sticky bottom-0 -mx-4 mt-4 space-y-2 border-t border-border-muted bg-background px-4 py-3'
              : 'space-y-2'
          }
        >
          <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-text-muted">
            {layout === 'drawer' ? 'What do you want to do?' : 'Actions'}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {node.type !== 'trigger' ? (
              <TooltipButton
                type="button"
                disabled={busy || !dirty}
                onClick={() => void save()}
                tooltip={
                  busy
                    ? 'Busy…'
                    : !dirty
                      ? 'Edit a field to enable Save step'
                      : 'Apply step changes to the draft graph'
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                Save step
              </TooltipButton>
            ) : null}
            <button
              type="button"
              disabled={busy}
              onClick={() => void onAddAfter(node.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-text-secondary hover:bg-surface-hover disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              Add agent after
            </button>
            {canSplit ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onSplit(node.id)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-text-secondary hover:bg-surface-hover disabled:opacity-50"
              >
                Split into agents
              </button>
            ) : null}
            {canRemove ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onRemove(node.id)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-transparent px-2.5 py-1.5 text-xs font-medium text-error hover:bg-error/10 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Remove step
              </button>
            ) : null}
          </div>
        </div>
      </div>

      {node.type === 'approval' ? (
        <p className="mt-2 text-[11px] leading-4 text-accent">
          When this step runs, York pauses and asks you to allow or deny before any later stages.
        </p>
      ) : null}
      {node.type === 'input' ? (
        <p className="mt-2 text-[11px] leading-4 text-accent">
          When this step runs, York pauses for your answers in the run inspector before continuing.
        </p>
      ) : null}
    </div>
  );
}
