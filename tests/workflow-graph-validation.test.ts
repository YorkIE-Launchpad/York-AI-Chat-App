import { describe, expect, it } from 'vitest';
import { WORKFLOW_SCHEMA_VERSION } from '../src/shared/workflows';
import {
  collectWorkflowGraphValidationIssues,
  workflowGraphHasBlockingIssues,
} from '../src/shared/workflow-graph-validation';

function minimalGraph(overrides?: { extraNode?: boolean; noEdgeToExtra?: boolean }) {
  const nodes = [
    {
      id: 'trigger',
      type: 'trigger' as const,
      label: 'Start',
      trigger: 'manual' as const,
    },
    {
      id: 'agent1',
      type: 'agent' as const,
      label: 'Do',
      prompt: 'Hello',
      model: 'test/model',
    },
  ];
  const edges = [{ id: 'e1', from: 'trigger', to: 'agent1' }];
  if (overrides?.extraNode) {
    nodes.push({
      id: 'orphan',
      type: 'agent' as const,
      label: 'Lonely',
      prompt: 'orphan',
      model: 'test/model',
    });
    if (!overrides.noEdgeToExtra) {
      edges.push({ id: 'e2', from: 'agent1', to: 'orphan' });
    }
  }
  return { version: WORKFLOW_SCHEMA_VERSION, nodes, edges };
}

describe('collectWorkflowGraphValidationIssues', () => {
  it('returns no errors for a minimal valid graph', () => {
    const issues = collectWorkflowGraphValidationIssues(minimalGraph());
    expect(issues.filter((i) => i.severity === 'error')).toHaveLength(0);
    expect(workflowGraphHasBlockingIssues(minimalGraph())).toBe(false);
  });

  it('warns when a step is unreachable from trigger', () => {
    const issues = collectWorkflowGraphValidationIssues(
      minimalGraph({ extraNode: true, noEdgeToExtra: true })
    );
    expect(issues.some((i) => i.severity === 'warning' && i.nodeId === 'orphan')).toBe(true);
  });

  it('errors when agent prompt missing', () => {
    const g = minimalGraph();
    g.nodes[1] = { ...g.nodes[1]!, prompt: '  ' };
    const issues = collectWorkflowGraphValidationIssues(g);
    expect(issues.some((i) => i.severity === 'error' && i.nodeId === 'agent1')).toBe(true);
  });
});
