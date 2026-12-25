/**
 * Light LLM polish for session capture (name + agent prompt copy only).
 */
import type {
  SessionCaptureBuildResult,
  SessionCaptureLlmPolish,
} from '../../shared/workflow-session-capture';
import type { WorkflowTitleResolver } from './workflow-service';

function timelineSummaryForTitle(built: SessionCaptureBuildResult): string {
  const parts = built.provenance.slice(0, 8).map((p) => p.label);
  return [built.defaultName, ...parts].join(' · ');
}

/**
 * Produces optional patches; never changes graph topology.
 */
export async function polishSessionCaptureWithLlm(
  built: SessionCaptureBuildResult,
  options: {
    titleResolver?: WorkflowTitleResolver | null;
  }
): Promise<SessionCaptureLlmPolish> {
  const warnings: string[] = [];
  let name: string | undefined;
  const summary = timelineSummaryForTitle(built);

  if (options.titleResolver) {
    try {
      const generated = await options.titleResolver(summary);
      if (generated?.trim()) {
        name = generated.trim();
      }
    } catch {
      warnings.push('Could not generate a workflow title; using the default from your chat.');
    }
  }

  const agentPromptPatches: Record<string, string> = {};
  for (const node of built.graph.nodes) {
    if (node.type !== 'agent') continue;
    if (node.prompt.includes('Execute this step consistently')) continue;
    agentPromptPatches[node.id] =
      `${node.prompt}\n\nExecute this step consistently on each workflow run.`;
  }

  return {
    name,
    description: built.defaultDescription,
    agentPromptPatches: Object.keys(agentPromptPatches).length ? agentPromptPatches : undefined,
    warnings: warnings.length ? warnings : undefined,
  };
}
