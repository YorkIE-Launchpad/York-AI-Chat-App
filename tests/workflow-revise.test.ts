import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import type { DatabaseInstance } from '../src/main/db/database';
import { CheckpointService } from '../src/main/orchestration/checkpoint-service';
import {
  createWorkflowTools,
  formatFocusedWorkflowPrompt,
} from '../src/main/workflows/workflow-extension';
import { WorkflowService } from '../src/main/workflows/workflow-service';
import { buildWorkflowFromDescription } from '../src/main/workflows/workflow-build';

function openService(): WorkflowService {
  const sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE workflows (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft',
      graph_json TEXT NOT NULL,
      schedule_task_id TEXT,
      division TEXT NOT NULL DEFAULT 'general',
      hub_project_id TEXT,
      hub_project_name TEXT,
      launchpad_project_id INTEGER,
      launchpad_project_name TEXT,
      folder_id TEXT,
      folder_name TEXT,
      project_canonical_key TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE checkpoint_runs (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      step_id TEXT NOT NULL DEFAULT 'start',
      status TEXT NOT NULL DEFAULT 'running',
      payload TEXT NOT NULL DEFAULT '{}',
      error TEXT,
      cost_usd REAL,
      session_id TEXT,
      source_id TEXT,
      title TEXT,
      stuck_summary TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      completed_at INTEGER
    );
  `);
  const db = { prepare: (sql: string) => sqlite.prepare(sql) } as DatabaseInstance;
  return new WorkflowService(db, new CheckpointService(db));
}

describe('workflow revise', () => {
  it('updates the focused workflow in place and keeps its id and status', async () => {
    const service = openService();
    const built = buildWorkflowFromDescription(
      'Every weekday at 9am, brief me on Hub leave and then summarize calendar'
    );
    const created = service.create({ ...built.input, status: 'enabled' });
    service.setFocusedWorkflowId(created.id);

    const revised = await service.revise({
      trigger: { times: ['10:00'], label: 'Weekdays at 10:00' },
    });

    expect(revised.workflow.id).toBe(created.id);
    expect(revised.workflow.status).toBe('enabled');
    expect(service.list()).toHaveLength(1);
    const trigger = revised.workflow.graph.nodes.find((n) => n.type === 'trigger');
    expect(trigger && trigger.type === 'trigger' && trigger.cron?.times).toEqual(['10:00']);
    expect(formatFocusedWorkflowPrompt(revised.workflow)).toContain(created.id);
    expect(formatFocusedWorkflowPrompt(revised.workflow)).toContain('workflow_update');
  });

  it('workflow_update without an id revises the current automation', async () => {
    const service = openService();
    const built = buildWorkflowFromDescription('Every weekday at 9am, brief me on Hub leave');
    const created = service.create(built.input);
    service.setFocusedWorkflowId(created.id);

    const tool = createWorkflowTools(service).find((t) => t.name === 'workflow_update');
    expect(tool).toBeTruthy();
    const result = await tool!.execute('call-1', {
      trigger: { times: ['11:30'] },
      node_patches: [{ node_id: 'agent_1', label: 'Leave brief' }],
    });
    const text = (result.content as Array<{ text?: string }>)[0]?.text || '';
    expect(text).toContain(created.id);
    expect(text).toContain('Updated existing workflow');

    const stored = service.get(created.id);
    const trigger = stored?.graph.nodes.find((n) => n.type === 'trigger');
    const agent = stored?.graph.nodes.find((n) => n.id === 'agent_1');
    expect(trigger && trigger.type === 'trigger' && trigger.cron?.times).toEqual(['11:30']);
    expect(agent && agent.type === 'agent' && agent.label).toBe('Leave brief');
    expect(service.list()).toHaveLength(1);
  });
});
