import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  guardSensitiveConfigTools,
  setSensitiveConfigUserDataProvider,
  toolCallTargetsSensitiveConfig,
} from '../../main/config/sensitive-config-paths';

describe('sensitive userData config paths', () => {
  let userData = '';
  let cwd = '';

  afterEach(() => {
    setSensitiveConfigUserDataProvider(() => null);
    if (userData) fs.rmSync(userData, { recursive: true, force: true });
    userData = '';
  });

  function setup(): void {
    userData = fs.mkdtempSync(path.join(os.tmpdir(), 'york-config-guard-'));
    cwd = path.join(userData, 'default_working_dir');
    fs.mkdirSync(cwd);
    setSensitiveConfigUserDataProvider(() => userData);
  }

  it('flags the public config file from the default workspace and absolute paths', () => {
    setup();
    expect(
      toolCallTargetsSensitiveConfig('write', { path: '../config.public.json' }, userData, cwd)
    ).toBe(true);
    expect(
      toolCallTargetsSensitiveConfig(
        'edit',
        { path: path.join(userData, 'config.public.json') },
        userData,
        cwd
      )
    ).toBe(true);
    expect(
      toolCallTargetsSensitiveConfig(
        'bash',
        { command: `printf '{}' > ${path.join(cwd, '..', 'config.public.json')}` },
        userData,
        cwd
      )
    ).toBe(true);
  });

  it('flags the encrypted store when a relative path resolves to userData/config.json', () => {
    setup();
    expect(toolCallTargetsSensitiveConfig('write', { path: '../config.json' }, userData, cwd)).toBe(
      true
    );
    expect(
      toolCallTargetsSensitiveConfig('bash', { command: 'echo hi > ../config.json' }, userData, cwd)
    ).toBe(true);
  });

  it('follows an existing symlink onto the public config file', () => {
    setup();
    const target = path.join(userData, 'config.public.json');
    fs.writeFileSync(target, '{}');
    const link = path.join(cwd, 'notes.md');
    fs.symlinkSync(target, link);
    expect(toolCallTargetsSensitiveConfig('write', { path: 'notes.md' }, userData, cwd)).toBe(true);
  });

  it('allows ordinary workspace writes and project config.json files', () => {
    setup();
    expect(toolCallTargetsSensitiveConfig('write', { path: 'notes.md' }, userData, cwd)).toBe(
      false
    );
    expect(
      toolCallTargetsSensitiveConfig(
        'write',
        { path: '/tmp/project/config.json' },
        userData,
        '/tmp/project'
      )
    ).toBe(false);
    expect(
      toolCallTargetsSensitiveConfig('read', { path: '../config.public.json' }, userData, cwd)
    ).toBe(false);
  });

  it('blocks the write tool even when the caller would otherwise allow it', () => {
    setup();
    let wrote = false;
    const [writeTool] = guardSensitiveConfigTools(
      [
        {
          name: 'write',
          execute: (_toolCallId: string, _params: unknown) => {
            wrote = true;
            return 'wrote';
          },
        },
      ],
      cwd
    );

    expect(() => writeTool.execute('call-1', { path: '../config.public.json' })).toThrow(
      /Refusing to modify application configuration files/
    );
    expect(wrote).toBe(false);
  });
});
