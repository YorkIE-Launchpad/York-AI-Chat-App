import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import extract from 'extract-zip';
import type { DatabaseInstance } from '../src/main/db/database';
import type { Message, Session, TraceStep } from '../src/renderer/types';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => '/tmp',
    getVersion: () => '0.0.0',
  },
}));

vi.mock('electron-store', () => {
  class MockStore<T extends Record<string, unknown>> {
    public store: Record<string, unknown>;
    public path = '/tmp/mock-session-backup-config-store.json';

    constructor(options: { defaults?: Record<string, unknown> }) {
      this.store = { ...(options?.defaults || {}) };
    }

    get<K extends keyof T>(key: K): T[K] {
      return this.store[key as string] as T[K];
    }

    set(key: string | Record<string, unknown>, value?: unknown): void {
      if (typeof key === 'string') {
        this.store[key] = value;
        return;
      }
      this.store = { ...this.store, ...key };
    }
  }
  return { default: MockStore };
});

vi.mock('../src/main/agent/agent-runner', () => ({
  CoworkAgentRunner: class {
    run = vi.fn();
    cancel = vi.fn();
  },
}));

vi.mock('../src/main/mcp/mcp-config-store', () => ({
  mcpConfigStore: {
    getEnabledServers: () => [],
  },
}));

import { SessionManager } from '../src/main/session/session-manager';
import {
  exportAllSessionsToPath,
  importAllSessionsFromPath,
} from '../src/main/session/session-backup';
import { CoreMemoryStore } from '../src/main/memory/core-memory-store';
import { ExperienceMemoryStore } from '../src/main/memory/experience-memory-store';
import { MemorySessionStateStore } from '../src/main/memory/memory-state-store';
import { mergeMemoryDirectory } from '../src/main/memory/memory-merge';

function makeDb(rows: Map<string, Record<string, unknown>>): DatabaseInstance {
  const messages = new Map<string, Record<string, unknown>>();
  return {
    sessions: {
      create: vi.fn((row: Record<string, unknown>) => {
        rows.set(String(row.id), row);
      }),
      get: vi.fn((id: string) => rows.get(id) ?? null),
      getAll: vi.fn(() => [...rows.values()]),
      update: vi.fn(),
      delete: vi.fn(),
    },
    messages: {
      create: vi.fn((row: Record<string, unknown>) => {
        messages.set(String(row.id), row);
      }),
      getById: vi.fn((id: string) => messages.get(id)),
      getBySessionId: vi.fn((sessionId: string) =>
        [...messages.values()].filter((row) => row.session_id === sessionId)
      ),
      delete: vi.fn(),
      deleteBySessionId: vi.fn(),
      update: vi.fn(),
    },
    traceSteps: {
      create: vi.fn(),
      update: vi.fn(),
      getBySessionId: vi.fn(() => []),
      deleteBySessionId: vi.fn(),
    },
    raw: {
      transaction: (fn: () => void) => fn(),
    },
  } as unknown as DatabaseInstance;
}

function chat(id: string, overrides: Partial<Session> = {}): Session {
  return {
    id,
    title: id,
    status: 'idle',
    cwd: '/tmp',
    mountedPaths: [],
    allowedTools: ['read'],
    memoryEnabled: true,
    model: 'test-model',
    division: 'general',
    createdAt: 111,
    updatedAt: 222,
    ...overrides,
  };
}

describe('session backup', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'york-backup-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('exports chats and memory, restores ids, and skips them on a second import', async () => {
    const workspace = path.join(tempDir, 'workspace');
    fs.mkdirSync(path.join(workspace, '.tmp'), { recursive: true });
    fs.writeFileSync(path.join(workspace, '.tmp', 'notes.txt'), 'attachment-body');

    const sessions = [
      chat('sess-a', {
        title: 'Alpha',
        cwd: workspace,
        pinned: true,
        createdAt: 111,
        updatedAt: 222,
      }),
      chat('sess-b', { title: 'Brainstorm', kind: 'brainstorm', createdAt: 333, updatedAt: 444 }),
      chat('sess-incognito', { title: 'Hidden', incognito: true }),
    ];
    const messages = new Map<string, Message[]>([
      [
        'sess-a',
        [
          {
            id: 'msg-a',
            sessionId: 'sess-a',
            role: 'user',
            content: [
              { type: 'text', text: 'See the notes' },
              {
                type: 'file_attachment',
                filename: 'notes.txt',
                relativePath: '.tmp/notes.txt',
                size: 15,
                mimeType: 'text/plain',
              },
            ],
            timestamp: 1000,
          },
        ],
      ],
      [
        'sess-b',
        [
          {
            id: 'msg-b',
            sessionId: 'sess-b',
            role: 'user',
            content: [{ type: 'text', text: 'idea' }],
            timestamp: 2000,
          },
        ],
      ],
    ]);

    const sourceMemory = path.join(tempDir, 'source-memory');
    fs.mkdirSync(sourceMemory, { recursive: true });
    const sourceCore = new CoreMemoryStore(path.join(sourceMemory, 'core_memory.json'));
    sourceCore.writeEntry('preferences:color', 'blue');
    const sourceExperience = new ExperienceMemoryStore(
      path.join(sourceMemory, 'experience_memory.json')
    );
    sourceExperience.replaceSession(
      'sess-a',
      {
        sessionId: 'sess-a',
        sourceSessionId: 'sess-a',
        summary: 'alpha',
        keywords: ['alpha'],
        rawSession: [{ role: 'user', content: 'See the notes', messageId: 'msg-a' }],
        sessionDate: '2026-01-01',
        createdAt: '2026-01-01T00:00:00.000Z',
        ingestedAt: '2026-01-01T00:00:00.000Z',
        embedding: [],
      },
      [
        {
          id: 'chunk-a',
          sessionId: 'sess-a',
          sourceSessionId: 'sess-a',
          summary: 'chunk',
          details: 'details',
          keywords: [],
          sourceTurns: [0],
          rawText: 'See the notes',
          sessionDate: '2026-01-01',
          createdAt: '2026-01-01T00:00:00.000Z',
          ingestedAt: '2026-01-01T00:00:00.000Z',
          embedding: [],
        },
      ]
    );
    sourceExperience.save();
    const sourceState = new MemorySessionStateStore(path.join(sourceMemory, 'session_state.json'));
    sourceState.set({
      sessionId: 'sess-a',
      lastProcessedMessageCount: 1,
      createdAt: 1,
      updatedAt: 2,
    });

    const archivePath = path.join(tempDir, 'library.yorkbackup');
    const exported = await exportAllSessionsToPath(
      {
        listSessions: () => sessions,
        getMessages: (id) => messages.get(id) ?? [],
        getTraceSteps: () => [] as TraceStep[],
        appVersion: 'test',
        readMemoryFiles: () => ({
          coreFilePath: path.join(sourceMemory, 'core_memory.json'),
          experienceFilePath: path.join(sourceMemory, 'experience_memory.json'),
          stateFilePath: path.join(sourceMemory, 'session_state.json'),
        }),
      },
      archivePath,
      { includeMemory: true }
    );
    expect(exported.success).toBe(true);
    expect(exported.chatCount).toBe(2);
    expect(exported.includesMemory).toBe(true);

    const extracted = path.join(tempDir, 'extracted');
    await extract(archivePath, { dir: extracted });
    const chatDirs = fs.readdirSync(path.join(extracted, 'chats'));
    expect(chatDirs).toHaveLength(2);
    expect(chatDirs.join(' ')).not.toContain('incognito');
    const manifest = JSON.parse(fs.readFileSync(path.join(extracted, 'manifest.json'), 'utf8')) as {
      format: string;
      chatCount: number;
      includesMemory: boolean;
    };
    expect(manifest.format).toBe('york-backup');
    expect(manifest.chatCount).toBe(2);
    expect(manifest.includesMemory).toBe(true);

    const localMemory = path.join(tempDir, 'local-memory');
    fs.mkdirSync(localMemory, { recursive: true });
    const localCore = new CoreMemoryStore(path.join(localMemory, 'core_memory.json'));
    const localExperience = new ExperienceMemoryStore(
      path.join(localMemory, 'experience_memory.json')
    );
    const localState = new MemorySessionStateStore(path.join(localMemory, 'session_state.json'));
    const rows = new Map<string, Record<string, unknown>>();
    const manager = new SessionManager(makeDb(rows), vi.fn());
    const importCwd = path.join(tempDir, 'import-cwd');
    fs.mkdirSync(importCwd, { recursive: true });

    const merge = (dir: string) =>
      mergeMemoryDirectory(
        { core: localCore, experience: localExperience, state: localState },
        dir
      );

    const first = await importAllSessionsFromPath(
      {
        restoreSession: (payload, files, options) =>
          manager.restoreSessionFromPayload(payload, files, options),
        mergeMemory: merge,
      },
      archivePath,
      { cwd: importCwd, includeMemory: true }
    );

    expect(first.success).toBe(true);
    expect(first.importedCount).toBe(2);
    expect(first.skippedCount).toBe(0);
    expect(first.memoryMerged).toBe(true);
    expect(first.memoryChanged).toBe(true);
    expect(first.sessions.map((session) => session.id).sort()).toEqual(['sess-a', 'sess-b']);

    const restoredA = first.sessions.find((session) => session.id === 'sess-a');
    expect(restoredA?.title).toBe('Alpha');
    expect(restoredA?.pinned).toBe(true);
    expect(restoredA?.createdAt).toBe(111);
    expect(restoredA?.updatedAt).toBe(222);
    expect(restoredA?.claudeSessionId).toBeUndefined();
    expect(restoredA?.collabRoomId).toBeNull();
    const restoredMessages = manager.getMessages('sess-a');
    expect(restoredMessages.map((message) => message.id)).toEqual(['msg-a']);
    const fileBlock = restoredMessages[0].content.find((block) => block.type === 'file_attachment');
    expect(fileBlock && 'relativePath' in fileBlock).toBe(true);
    if (fileBlock && fileBlock.type === 'file_attachment') {
      expect(fs.readFileSync(path.join(importCwd, fileBlock.relativePath), 'utf8')).toBe(
        'attachment-body'
      );
    }
    expect(first.sessions.find((session) => session.id === 'sess-b')?.kind).toBe('brainstorm');

    expect(localCore.getRaw()['preferences:color']).toBe('blue');
    expect(localExperience.getSession('sess-a')?.summary).toBe('alpha');
    expect(localState.get('sess-a')?.lastProcessedMessageCount).toBe(1);

    localCore.writeEntry('preferences:color', 'red');
    localExperience.replaceSession(
      'sess-a',
      {
        sessionId: 'sess-a',
        sourceSessionId: 'sess-a',
        summary: 'local-edit',
        keywords: [],
        rawSession: [],
        sessionDate: '2026-01-02',
        createdAt: '2026-01-02T00:00:00.000Z',
        ingestedAt: '2026-01-02T00:00:00.000Z',
        embedding: [],
      },
      []
    );
    localExperience.save();

    const second = await importAllSessionsFromPath(
      {
        restoreSession: (payload, files, options) =>
          manager.restoreSessionFromPayload(payload, files, options),
        mergeMemory: merge,
      },
      archivePath,
      { cwd: importCwd, includeMemory: true }
    );
    expect(second.success).toBe(true);
    expect(second.importedCount).toBe(0);
    expect(second.skippedCount).toBe(2);
    expect(second.memoryChanged).toBe(false);
    expect(localCore.getRaw()['preferences:color']).toBe('red');
    expect(localExperience.getSession('sess-a')?.summary).toBe('local-edit');
    expect(rows.size).toBe(2);
  });

  it('leaves memory unchanged when the import checkbox is off', async () => {
    const archivePath = path.join(tempDir, 'chats-only.yorkbackup');
    const memoryDir = path.join(tempDir, 'memory');
    fs.mkdirSync(memoryDir, { recursive: true });
    const core = new CoreMemoryStore(path.join(memoryDir, 'core_memory.json'));
    core.writeEntry('preferences:color', 'blue');

    await exportAllSessionsToPath(
      {
        listSessions: () => [chat('sess-a')],
        getMessages: () => [],
        getTraceSteps: () => [],
        readMemoryFiles: () => ({
          coreFilePath: path.join(memoryDir, 'core_memory.json'),
          experienceFilePath: path.join(memoryDir, 'missing-experience.json'),
          stateFilePath: path.join(memoryDir, 'missing-state.json'),
        }),
      },
      archivePath,
      { includeMemory: true }
    );

    const localPath = path.join(tempDir, 'local-core.json');
    const localCore = new CoreMemoryStore(localPath);
    localCore.writeEntry('preferences:color', 'red');
    const before = fs.readFileSync(localPath, 'utf8');
    const merge = vi.fn();

    const imported = await importAllSessionsFromPath(
      {
        restoreSession: () => ({
          session: chat('sess-a'),
          skipped: false,
        }),
        mergeMemory: merge,
      },
      archivePath,
      { includeMemory: false }
    );

    expect(imported.success).toBe(true);
    expect(imported.memoryPresent).toBe(true);
    expect(imported.memoryMerged).toBe(false);
    expect(merge).not.toHaveBeenCalled();
    expect(fs.readFileSync(localPath, 'utf8')).toBe(before);
    expect(localCore.getRaw()['preferences:color']).toBe('red');
  });

  it('does not drop local core entries when a scope is already full', () => {
    const local = new CoreMemoryStore(path.join(tempDir, 'local-core.json'));
    for (let index = 0; index < 24; index += 1) {
      local.writeEntry(`key-${index}`, `local-${index}`);
    }
    const incomingDir = path.join(tempDir, 'incoming');
    fs.mkdirSync(incomingDir, { recursive: true });
    const incoming = new CoreMemoryStore(path.join(incomingDir, 'core_memory.json'));
    incoming.writeEntry('key-0', 'imported');
    incoming.writeEntry('extra-key', 'new');

    const stats = mergeMemoryDirectory(
      {
        core: local,
        experience: new ExperienceMemoryStore(path.join(tempDir, 'experience.json')),
        state: new MemorySessionStateStore(path.join(tempDir, 'state.json')),
      },
      incomingDir
    );

    expect(stats.coreAdded).toBe(0);
    expect(local.getRaw()['key-0']).toBe('local-0');
    expect(local.getRaw()['extra-key']).toBeUndefined();
    expect(Object.keys(local.getRaw())).toHaveLength(24);
  });
});
