/**
 * Shared workflow graph validation (renderer lint + main save).
 */
import type { WorkflowGraph, WorkflowNode } from './workflows';
import { hasGraphCycle, topologicalOrderStrict } from './workflows';

export type WorkflowGraphValidationSeverity = 'error' | 'warning';

export interface WorkflowGraphValidationIssue {
  severity: WorkflowGraphValidationSeverity;
  message: string;
  nodeId?: string;
}

function pushError(issues: WorkflowGraphValidationIssue[], message: string, nodeId?: string): void {
  issues.push({ severity: 'error', message, nodeId });
}

function pushWarning(
  issues: WorkflowGraphValidationIssue[],
  message: string,
  nodeId?: string
): void {
  issues.push({ severity: 'warning', message, nodeId });
}

function parseNodeIdFromMessage(message: string): string | undefined {
  const m = message.match(/(?:Agent|Tool|Approval|Input|Notify) node ([^\s]+) /);
  return m?.[1];
}

/** Collect all validation issues for inline canvas lint (errors block save on main). */
export function collectWorkflowGraphValidationIssues(
  graph: WorkflowGraph
): WorkflowGraphValidationIssue[] {
  const issues: WorkflowGraphValidationIssue[] = [];

  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    pushError(issues, 'Graph must include nodes[] and edges[].');
    return issues;
  }
  if (graph.nodes.length === 0) {
    pushError(issues, 'Graph has no nodes.');
    return issues;
  }

  const ids = new Set<string>();
  for (const node of graph.nodes) {
    if (!node?.id || typeof node.id !== 'string') {
      pushError(issues, 'Every node needs a string id.');
      continue;
    }
    if (ids.has(node.id)) {
      pushError(issues, `Duplicate node id: ${node.id}`, node.id);
      continue;
    }
    ids.add(node.id);

    if (node.type === 'trigger') {
      // ok
    } else if (node.type === 'agent') {
      if (!node.prompt?.trim()) {
        pushError(issues, `Agent node ${node.id} needs a prompt.`, node.id);
      }
    } else if (node.type === 'tool') {
      if (!node.toolName?.trim()) {
        pushError(issues, `Tool node ${node.id} needs toolName.`, node.id);
      }
    } else if (node.type === 'approval') {
      if (!node.message?.trim()) {
        pushError(issues, `Approval node ${node.id} needs a message.`, node.id);
      }
      if (node.requireApproval !== true) {
        pushError(issues, `Approval node ${node.id} must set requireApproval: true.`, node.id);
      }
    } else if (node.type === 'input') {
      if (!node.prompt?.trim()) {
        pushError(issues, `Input node ${node.id} needs a prompt.`, node.id);
      }
      if (!Array.isArray(node.fields) || node.fields.length === 0) {
        pushError(issues, `Input node ${node.id} needs at least one field.`, node.id);
      }
      const keys = new Set<string>();
      for (const field of node.fields || []) {
        const key = typeof field?.key === 'string' ? field.key.trim() : '';
        const label = typeof field?.label === 'string' ? field.label.trim() : '';
        if (!key) {
          pushError(issues, `Input node ${node.id} has a field without a key.`, node.id);
        } else if (!label) {
          pushError(issues, `Input node ${node.id} field "${key}" needs a label.`, node.id);
        } else if (keys.has(key)) {
          pushError(issues, `Input node ${node.id} has duplicate field key "${key}".`, node.id);
        } else {
          keys.add(key);
        }
        if (field.kind !== 'text' && field.kind !== 'choice') {
          pushError(issues, `Input node ${node.id} field "${key}" has invalid kind.`, node.id);
        }
        if (field.kind === 'choice') {
          const options = (field.options || []).map((o) => String(o || '').trim()).filter(Boolean);
          if (options.length < 2) {
            pushError(
              issues,
              `Input node ${node.id} choice field "${key}" needs at least 2 options.`,
              node.id
            );
          }
        }
      }
    } else if (node.type === 'notify') {
      if (!node.message?.trim()) {
        pushError(issues, `Notify node ${node.id} needs a message.`, node.id);
      }
    } else {
      const unknown = node as WorkflowNode;
      pushError(issues, `Unknown node type on ${unknown.id}: ${unknown.type}`, unknown.id);
    }
  }

  const triggers = graph.nodes.filter((n) => n.type === 'trigger');
  if (triggers.length !== 1) {
    pushError(
      issues,
      `Exactly one trigger node is required (found ${triggers.length}).`,
      triggers[0]?.id
    );
  }

  for (const edge of graph.edges) {
    if (!edge?.id || !edge.from || !edge.to) {
      pushError(issues, 'Edges need id, from, and to.');
      continue;
    }
    if (!ids.has(edge.from) || !ids.has(edge.to)) {
      pushError(issues, `Edge ${edge.id} references missing node (${edge.from} → ${edge.to}).`);
    } else if (edge.from === edge.to) {
      pushError(issues, `Edge ${edge.id} is a self-loop.`);
    }
  }

  const hasErrors = issues.some((i) => i.severity === 'error');
  if (!hasErrors && hasGraphCycle(graph)) {
    pushError(issues, 'Graph contains a cycle — workflows must be a directed acyclic graph (DAG).');
  }

  if (!hasErrors && triggers.length === 1) {
    const cron = triggers[0];
    if (cron.type === 'trigger' && cron.trigger === 'cron') {
      const times = cron.cron?.times || [];
      if (times.length === 0) {
        pushError(issues, 'Cron trigger needs at least one HH:MM time.', cron.id);
      }
      for (const t of times) {
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) {
          pushError(issues, `Invalid cron time: ${t}`, cron.id);
        }
      }
    }
    if (cron.type === 'trigger' && cron.trigger === 'channel' && !cron.channel?.trim()) {
      pushError(issues, 'Channel trigger needs a channel name.', cron.id);
    }

    const reachable = reachableFromTrigger(graph);
    for (const node of graph.nodes) {
      if (node.type === 'trigger') continue;
      if (!reachable.has(node.id)) {
        pushWarning(
          issues,
          `Step "${node.label || node.id}" is not connected to the trigger path.`,
          node.id
        );
      }
    }
  }

  for (const issue of issues) {
    if (!issue.nodeId && issue.severity === 'error') {
      issue.nodeId = parseNodeIdFromMessage(issue.message);
    }
  }

  return issues;
}

function reachableFromTrigger(graph: WorkflowGraph): Set<string> {
  const trigger = graph.nodes.find((n) => n.type === 'trigger');
  if (!trigger) return new Set();
  const outs = new Map<string, string[]>();
  for (const n of graph.nodes) outs.set(n.id, []);
  for (const e of graph.edges) {
    if (!outs.has(e.from) || !outs.has(e.to)) continue;
    outs.get(e.from)!.push(e.to);
  }
  const seen = new Set<string>();
  const stack = [trigger.id];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const next of outs.get(id) || []) stack.push(next);
  }
  return seen;
}

export function workflowGraphHasBlockingIssues(graph: WorkflowGraph): boolean {
  return collectWorkflowGraphValidationIssues(graph).some((i) => i.severity === 'error');
}

/** Ensures topological order is complete when no blocking errors (for tests). */
export function workflowGraphTopologicalOrder(graph: WorkflowGraph): string[] {
  return topologicalOrderStrict(graph);
}
