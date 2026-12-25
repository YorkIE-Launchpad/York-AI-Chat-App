/**
 * Safe read-only diff between two workflow graphs (run snapshot vs current definition).
 */
import type { WorkflowGraph, WorkflowNode } from './workflows';

export type WorkflowGraphDiffKind =
  | 'node_added'
  | 'node_removed'
  | 'node_changed'
  | 'edge_added'
  | 'edge_removed';

export interface WorkflowGraphDiffEntry {
  kind: WorkflowGraphDiffKind;
  summary: string;
  nodeId?: string;
  edgeId?: string;
}

function nodeFingerprint(node: WorkflowNode): string {
  return JSON.stringify(node);
}

function nodeLabel(node: WorkflowNode | undefined, id: string): string {
  if (!node) return id;
  if (node.label?.trim()) return node.label.trim();
  if (node.type === 'tool' && node.toolName) return node.toolName;
  if (node.type === 'agent' && node.prompt) {
    const p = node.prompt.trim();
    return p.length > 48 ? `${p.slice(0, 45)}…` : p;
  }
  return `${node.type} · ${id.slice(0, 8)}`;
}

/** Non-destructive diff for revision preview (no graph mutation). */
export function diffWorkflowGraphs(
  before: WorkflowGraph | null | undefined,
  after: WorkflowGraph | null | undefined
): WorkflowGraphDiffEntry[] {
  const entries: WorkflowGraphDiffEntry[] = [];
  if (!before || !after) {
    if (before && !after) {
      entries.push({ kind: 'node_removed', summary: 'Current graph is empty.' });
    } else if (!before && after) {
      entries.push({ kind: 'node_added', summary: 'No snapshot to compare.' });
    }
    return entries;
  }

  const beforeNodes = new Map(before.nodes.map((n) => [n.id, n]));
  const afterNodes = new Map(after.nodes.map((n) => [n.id, n]));

  for (const [id, node] of beforeNodes) {
    if (!afterNodes.has(id)) {
      entries.push({
        kind: 'node_removed',
        nodeId: id,
        summary: `Removed step: ${nodeLabel(node, id)}`,
      });
    }
  }
  for (const [id, node] of afterNodes) {
    if (!beforeNodes.has(id)) {
      entries.push({
        kind: 'node_added',
        nodeId: id,
        summary: `Added step: ${nodeLabel(node, id)}`,
      });
    }
  }
  for (const [id, beforeNode] of beforeNodes) {
    const afterNode = afterNodes.get(id);
    if (!afterNode) continue;
    if (nodeFingerprint(beforeNode) !== nodeFingerprint(afterNode)) {
      entries.push({
        kind: 'node_changed',
        nodeId: id,
        summary: `Changed: ${nodeLabel(afterNode, id)}`,
      });
    }
  }

  const edgeKey = (from: string, to: string) => `${from}→${to}`;
  const beforeEdges = new Map(before.edges.map((e) => [e.id || edgeKey(e.from, e.to), e]));
  const afterEdges = new Map(after.edges.map((e) => [e.id || edgeKey(e.from, e.to), e]));

  for (const [id, edge] of beforeEdges) {
    if (!afterEdges.has(id)) {
      entries.push({
        kind: 'edge_removed',
        edgeId: id,
        summary: `Disconnected ${edge.from.slice(0, 8)} → ${edge.to.slice(0, 8)}`,
      });
    }
  }
  for (const [id, edge] of afterEdges) {
    if (!beforeEdges.has(id)) {
      entries.push({
        kind: 'edge_added',
        edgeId: id,
        summary: `Connected ${edge.from.slice(0, 8)} → ${edge.to.slice(0, 8)}`,
      });
    }
  }

  return entries;
}

export function workflowGraphDiffHasChanges(entries: WorkflowGraphDiffEntry[]): boolean {
  return entries.length > 0;
}
