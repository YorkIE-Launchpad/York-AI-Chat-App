import { describe, expect, it } from 'vitest';
import { diffWorkflowGraphs } from '../src/shared/workflow-graph-diff';
import { WORKFLOW_SCHEMA_VERSION } from '../src/shared/workflows';

describe('diffWorkflowGraphs', () => {
  it('detects node field changes between snapshots', () => {
    const before = {
      version: WORKFLOW_SCHEMA_VERSION,
      nodes: [
        { id: 't', type: 'trigger' as const, label: 'T', trigger: 'manual' as const },
        {
          id: 'a',
          type: 'agent' as const,
          label: 'A',
          prompt: 'one',
          model: 'm',
        },
      ],
      edges: [{ id: 'e', from: 't', to: 'a' }],
    };
    const after = {
      ...before,
      nodes: [before.nodes[0]!, { ...before.nodes[1]!, prompt: 'two' }],
    };
    const diff = diffWorkflowGraphs(before, after);
    expect(diff.some((d) => d.kind === 'node_changed' && d.nodeId === 'a')).toBe(true);
  });
});
