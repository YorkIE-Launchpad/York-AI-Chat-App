import { existsSync, unlinkSync } from 'fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeDatabase, initDatabase } from '../src/main/db/database';
import { CheckpointService } from '../src/main/orchestration/checkpoint-service';

const TEST_DB = '/tmp/york-ie-test/data/york-ie.db';

describe('checkpoint startRunExclusive', () => {
  beforeEach(() => {
    closeDatabase();
    if (existsSync(TEST_DB)) unlinkSync(TEST_DB);
  });

  afterEach(() => {
    closeDatabase();
  });

  it('allows only one active workflow run per sourceId', () => {
    const db = initDatabase();
    const checkpoints = new CheckpointService(db);

    const first = checkpoints.startRunExclusive({
      kind: 'workflow',
      sourceId: 'wf_a',
      stepId: 'trigger',
      title: 'A',
      payload: { workflowId: 'wf_a' },
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const second = checkpoints.startRunExclusive({
      kind: 'workflow',
      sourceId: 'wf_a',
      stepId: 'trigger',
      title: 'A',
      payload: { workflowId: 'wf_a' },
    });
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.active.id).toBe(first.run.id);
  });

  it('permits a new run after the prior run completes', () => {
    const db = initDatabase();
    const checkpoints = new CheckpointService(db);

    const first = checkpoints.startRunExclusive({
      kind: 'workflow',
      sourceId: 'wf_b',
      stepId: 'trigger',
      title: 'B',
      payload: {},
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    checkpoints.checkpoint(first.run.id, 'done', {}, 'completed');

    const second = checkpoints.startRunExclusive({
      kind: 'workflow',
      sourceId: 'wf_b',
      stepId: 'trigger',
      title: 'B',
      payload: {},
    });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.run.id).not.toBe(first.run.id);
    }
  });
});
