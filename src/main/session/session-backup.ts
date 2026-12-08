/**
 * Full-library chat backup (.yorkbackup ZIP).
 *
 * Format:
 *   manifest.json
 *   chats/<sessionId>/manifest.json   york-chat v1
 *   chats/<sessionId>/chat.json
 *   chats/<sessionId>/attachments/*
 *   memory/core_memory.json           optional
 *   memory/experience_memory.json
 *   memory/session_state.json
 */
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import extract from 'extract-zip';
import type { Message, Session, TraceStep } from '../../renderer/types';
import type { MemoryMergeStats } from '../memory/memory-merge';
import { log, logError, logWarn } from '../utils/logger';
import type { ChatExportPayload, SessionImportOptions } from './session-transfer';
import {
  YORK_CHAT_FORMAT,
  YORK_CHAT_VERSION,
  loadExtractedYorkChat,
  prepareChatExport,
} from './session-transfer';

export const YORK_BACKUP_FORMAT = 'york-backup' as const;
export const YORK_BACKUP_VERSION = 1 as const;

const MEMORY_FILES = ['core_memory.json', 'experience_memory.json', 'session_state.json'] as const;

export interface SessionBackupMemoryFiles {
  coreFilePath?: string;
  experienceFilePath?: string;
  stateFilePath?: string;
}

export interface SessionBackupExportDeps {
  listSessions: () => Session[];
  getMessages: (sessionId: string) => Message[];
  getTraceSteps: (sessionId: string) => TraceStep[];
  appVersion?: string;
  readMemoryFiles?: () => SessionBackupMemoryFiles | null;
}

export interface SessionBackupImportDeps {
  restoreSession: (
    payload: ChatExportPayload,
    attachmentFiles: Map<string, Buffer>,
    options: SessionImportOptions
  ) => { session: Session; skipped: boolean };
  mergeMemory?: (importedDir: string) => MemoryMergeStats;
}

export interface SessionBackupImportResult {
  success: boolean;
  recognized: boolean;
  sessions: Session[];
  importedCount: number;
  skippedCount: number;
  memoryPresent: boolean;
  memoryMerged: boolean;
  memoryChanged: boolean;
  error?: string;
}

function sessionDirName(sessionId: string, used: Set<string>): string {
  const cleaned = sessionId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'session';
  if (!used.has(cleaned)) {
    used.add(cleaned);
    return cleaned;
  }
  let index = 2;
  while (used.has(`${cleaned}-${index}`)) {
    index += 1;
  }
  const next = `${cleaned}-${index}`;
  used.add(next);
  return next;
}

function isRegularFile(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.lstatSync(filePath);
  return stat.isFile() && !stat.isSymbolicLink();
}

function stampBackupIdentity(payload: ChatExportPayload, session: Session): void {
  payload.session.id = session.id;
  payload.session.createdAt = session.createdAt;
  payload.session.updatedAt = session.updatedAt;
  payload.session.kind = session.kind === 'brainstorm' ? 'brainstorm' : 'chat';
  payload.session.pinned = session.pinned === true;
}

export async function exportAllSessionsToPath(
  deps: SessionBackupExportDeps,
  destPath: string,
  options: { includeMemory?: boolean } = {}
): Promise<{
  success: boolean;
  path?: string;
  chatCount?: number;
  includesMemory?: boolean;
  error?: string;
}> {
  const includeMemory = options.includeMemory === true;
  const sessions = deps.listSessions().filter((session) => session.incognito !== true);
  const memoryFiles = includeMemory ? (deps.readMemoryFiles?.() ?? null) : null;

  try {
    const archiver = await import('archiver');
    const output = fs.createWriteStream(destPath);
    const archive = archiver.default('zip', { zlib: { level: 9 } });
    const usedDirs = new Set<string>();
    let wroteMemory = false;

    const finished = new Promise<{ success: boolean; path?: string; error?: string }>((resolve) => {
      let settled = false;
      const settle = (value: { success: boolean; path?: string; error?: string }) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      output.on('close', () => {
        log(
          '[SessionBackup] Exported',
          sessions.length,
          'chats to',
          destPath,
          `(${archive.pointer()} bytes)`
        );
        settle({ success: true, path: destPath });
      });
      output.on('error', (err) => {
        logError('[SessionBackup] Export write error:', err);
        settle({ success: false, error: err.message });
      });
      archive.on('error', (err) => {
        logError('[SessionBackup] Archive error:', err);
        settle({ success: false, error: err.message });
      });
      archive.pipe(output);
    });

    for (const session of sessions) {
      const messages = deps.getMessages(session.id);
      const traceSteps = deps.getTraceSteps(session.id);
      const prepared = prepareChatExport(session, messages, traceSteps);
      stampBackupIdentity(prepared.payload, session);
      const dirName = sessionDirName(session.id, usedDirs);
      const prefix = `chats/${dirName}`;
      archive.append(
        JSON.stringify(
          {
            format: YORK_CHAT_FORMAT,
            version: YORK_CHAT_VERSION,
            exportedAt: Date.now(),
            appVersion: deps.appVersion,
          },
          null,
          2
        ),
        { name: `${prefix}/manifest.json` }
      );
      archive.append(JSON.stringify(prepared.payload, null, 2), { name: `${prefix}/chat.json` });
      for (const entry of prepared.attachmentEntries) {
        archive.file(entry.diskPath, { name: `${prefix}/attachments/${entry.zipName}` });
      }
    }

    if (memoryFiles) {
      const pairs: Array<[string, string | undefined]> = [
        ['memory/core_memory.json', memoryFiles.coreFilePath],
        ['memory/experience_memory.json', memoryFiles.experienceFilePath],
        ['memory/session_state.json', memoryFiles.stateFilePath],
      ];
      for (const [name, filePath] of pairs) {
        if (!filePath || !isRegularFile(filePath)) continue;
        archive.file(filePath, { name });
        wroteMemory = true;
      }
    }

    archive.append(
      JSON.stringify(
        {
          format: YORK_BACKUP_FORMAT,
          version: YORK_BACKUP_VERSION,
          exportedAt: Date.now(),
          appVersion: deps.appVersion,
          chatCount: sessions.length,
          includesMemory: wroteMemory,
        },
        null,
        2
      ),
      { name: 'manifest.json' }
    );

    void archive.finalize();
    const result = await finished;
    if (!result.success) {
      return result;
    }
    return {
      success: true,
      path: destPath,
      chatCount: sessions.length,
      includesMemory: wroteMemory,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logError('[SessionBackup] Export failed:', error);
    return { success: false, error: message };
  }
}

function readBackupManifest(extractDir: string): { recognized: boolean; error?: string } {
  const manifestPath = path.join(extractDir, 'manifest.json');
  if (!isRegularFile(manifestPath)) {
    return { recognized: false, error: 'Not a York backup' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as unknown;
  } catch {
    return { recognized: false, error: 'Invalid backup manifest' };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { recognized: false, error: 'Invalid backup manifest' };
  }
  const format = (parsed as { format?: unknown }).format;
  if (format !== YORK_BACKUP_FORMAT) {
    return { recognized: false };
  }
  const version = (parsed as { version?: unknown }).version;
  if (version !== YORK_BACKUP_VERSION) {
    return {
      recognized: true,
      error: `Unsupported backup version: ${String(version)}`,
    };
  }
  return { recognized: true };
}

function memoryFilePresent(memoryDir: string): boolean {
  return MEMORY_FILES.some((name) => isRegularFile(path.join(memoryDir, name)));
}

export async function importAllSessionsFromPath(
  deps: SessionBackupImportDeps,
  sourcePath: string,
  options: {
    cwd?: string;
    includeMemory?: boolean;
    division?: SessionImportOptions['division'];
  } = {}
): Promise<SessionBackupImportResult> {
  const empty: SessionBackupImportResult = {
    success: false,
    recognized: false,
    sessions: [],
    importedCount: 0,
    skippedCount: 0,
    memoryPresent: false,
    memoryMerged: false,
    memoryChanged: false,
  };
  if (!fs.existsSync(sourcePath)) {
    return { ...empty, error: 'File not found' };
  }

  const tempRoot = path.join(os.tmpdir(), `york-backup-import-${randomUUID()}`);
  const extractDir = path.join(tempRoot, 'extracted');

  try {
    fs.mkdirSync(extractDir, { recursive: true });
    await extract(sourcePath, { dir: extractDir });
    const manifest = readBackupManifest(extractDir);
    if (!manifest.recognized) {
      return { ...empty, error: manifest.error };
    }
    if (manifest.error) {
      return { ...empty, recognized: true, error: manifest.error };
    }

    const sessions: Session[] = [];
    const errors: string[] = [];
    let skippedCount = 0;
    const chatsDir = path.join(extractDir, 'chats');
    if (fs.existsSync(chatsDir) && fs.statSync(chatsDir).isDirectory()) {
      for (const name of fs.readdirSync(chatsDir)) {
        if (!/^[a-zA-Z0-9._-]+$/.test(name)) continue;
        const chatDir = path.join(chatsDir, name);
        const stat = fs.lstatSync(chatDir);
        if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
        try {
          const loaded = loadExtractedYorkChat(chatDir);
          const restored = deps.restoreSession(loaded.payload, loaded.attachmentFiles, {
            cwd: options.cwd,
            division: options.division,
          });
          if (restored.skipped) {
            skippedCount += 1;
          } else {
            sessions.push(restored.session);
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          errors.push(message);
          logWarn('[SessionBackup] Skipped chat folder', name, message);
        }
      }
    }

    const memoryDir = path.join(extractDir, 'memory');
    const memoryPresent = memoryFilePresent(memoryDir);
    let memoryMerged = false;
    let memoryChanged = false;
    let memoryError: string | undefined;
    if (options.includeMemory === true && memoryPresent && deps.mergeMemory) {
      try {
        const stats = deps.mergeMemory(memoryDir);
        memoryMerged = true;
        memoryChanged = stats.coreAdded + stats.experienceAdded + stats.stateAdded > 0;
      } catch (error) {
        memoryError = error instanceof Error ? error.message : String(error);
        logError('[SessionBackup] Memory merge failed:', error);
      }
    }

    const importedCount = sessions.length;
    const failedAll = importedCount === 0 && skippedCount === 0 && errors.length > 0;
    const error = memoryError || (failedAll ? errors[0] : undefined);
    log(
      '[SessionBackup] Imported',
      importedCount,
      'chats, skipped',
      skippedCount,
      memoryMerged ? '(memory merged)' : ''
    );
    return {
      success: !failedAll,
      recognized: true,
      sessions,
      importedCount,
      skippedCount,
      memoryPresent,
      memoryMerged,
      memoryChanged,
      error,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logError('[SessionBackup] Import failed:', error);
    return { ...empty, error: message };
  } finally {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch (cleanupError) {
      logWarn('[SessionBackup] Failed to clean import temp dir:', cleanupError);
    }
  }
}
