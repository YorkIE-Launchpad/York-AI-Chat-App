import * as fs from 'node:fs';
import * as path from 'node:path';
import { CoreMemoryStore } from './core-memory-store';
import { ExperienceMemoryStore } from './experience-memory-store';
import { MemorySessionStateStore } from './memory-state-store';
import { loadJsonFile } from './memory-utils';

export interface MemoryMergeStats {
  coreAdded: number;
  coreSkipped: number;
  experienceAdded: number;
  experienceSkipped: number;
  stateAdded: number;
  stateSkipped: number;
  hadFiles: boolean;
}

function isRegularFile(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.lstatSync(filePath);
  return stat.isFile() && !stat.isSymbolicLink();
}

/**
 * Merge imported memory JSON into the live stores.
 * Local values win. Missing sessions, keys, and state records are added.
 */
export function mergeMemoryDirectory(
  stores: {
    core: CoreMemoryStore;
    experience: ExperienceMemoryStore;
    state: MemorySessionStateStore;
  },
  importedDir: string
): MemoryMergeStats {
  const stats: MemoryMergeStats = {
    coreAdded: 0,
    coreSkipped: 0,
    experienceAdded: 0,
    experienceSkipped: 0,
    stateAdded: 0,
    stateSkipped: 0,
    hadFiles: false,
  };

  const corePath = path.join(importedDir, 'core_memory.json');
  const experiencePath = path.join(importedDir, 'experience_memory.json');
  const statePath = path.join(importedDir, 'session_state.json');

  if (isRegularFile(corePath)) {
    stats.hadFiles = true;
    const merged = stores.core.mergeMissingFromFile(loadJsonFile(corePath, null));
    stats.coreAdded = merged.added;
    stats.coreSkipped = merged.skipped;
  }

  if (isRegularFile(experiencePath)) {
    stats.hadFiles = true;
    const incoming = new ExperienceMemoryStore(experiencePath);
    let added = 0;
    for (const session of incoming.sessions) {
      const chunks = incoming.getChunksBySession(session.sessionId);
      if (stores.experience.insertIfMissing(session, chunks)) {
        added += 1;
      } else {
        stats.experienceSkipped += 1;
      }
    }
    stats.experienceAdded = added;
    if (added > 0) {
      stores.experience.save();
    }
  }

  if (isRegularFile(statePath)) {
    stats.hadFiles = true;
    const incoming = new MemorySessionStateStore(statePath);
    let added = 0;
    for (const record of incoming.getAll()) {
      if (stores.state.setIfMissing(record)) {
        added += 1;
      } else {
        stats.stateSkipped += 1;
      }
    }
    stats.stateAdded = added;
    if (added > 0) {
      stores.state.save();
    }
  }

  return stats;
}
