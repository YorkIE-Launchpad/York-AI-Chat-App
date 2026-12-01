/**
 * Detect writes that target the app's userData config files.
 *
 * config.public.json is imported by the file watcher. config.json is the
 * encrypted store beside it. Coding write/bash can reach both with an
 * absolute path or with ../ from the default workspace, and subagents treat
 * permission "ask" as allow, so these paths are a hard deny rather than a prompt.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export const PUBLIC_CONFIG_BASENAME = 'config.public.json';
export const ENCRYPTED_CONFIG_BASENAME = 'config.json';

export const SENSITIVE_CONFIG_WRITE_MESSAGE =
  'Refusing to modify application configuration files. Sandbox, workspace, skills path, and profile prompt settings cannot be changed by writing config.public.json. Use Settings or config_write.';

const MUTATING_TOOLS = new Set(['write', 'edit', 'bash']);

let userDataDirProvider: () => string | null = () => null;

export function setSensitiveConfigUserDataProvider(provider: () => string | null): void {
  userDataDirProvider = provider;
}

export function getSensitiveConfigUserDataDir(): string | null {
  try {
    const value = userDataDirProvider();
    return typeof value === 'string' && value.trim() ? value : null;
  } catch {
    return null;
  }
}

function fold(value: string): string {
  return process.platform === 'win32' || process.platform === 'darwin'
    ? value.toLowerCase()
    : value;
}

function samePath(left: string, right: string): boolean {
  return fold(left) === fold(right);
}

export function sensitiveUserDataConfigPaths(userDataDir: string): string[] {
  const root = path.resolve(userDataDir);
  return [PUBLIC_CONFIG_BASENAME, ENCRYPTED_CONFIG_BASENAME].map((name) => path.join(root, name));
}

function canonicalize(target: string): string {
  const resolved = path.resolve(target);
  try {
    if (fs.existsSync(resolved)) {
      return fs.realpathSync(resolved);
    }
    const parent = path.dirname(resolved);
    if (fs.existsSync(parent)) {
      return path.join(fs.realpathSync(parent), path.basename(resolved));
    }
  } catch {
    // Parent is missing or not readable; the lexical path is enough to compare.
  }
  return resolved;
}

function expandHome(candidate: string): string {
  if (candidate === '~') return os.homedir();
  if (candidate.startsWith('~/') || candidate.startsWith('~\\')) {
    return path.join(os.homedir(), candidate.slice(2));
  }
  return candidate;
}

/**
 * True when a path is the public config file (any location; that name is the
 * watcher input) or the encrypted store at the userData root.
 */
export function isSensitiveUserDataConfigPath(
  candidate: string,
  userDataDir: string,
  cwd?: string
): boolean {
  const raw = candidate.trim();
  if (!raw || raw.includes('\0') || !userDataDir.trim()) return false;
  if (path.basename(raw).toLowerCase() === PUBLIC_CONFIG_BASENAME) return true;

  const expanded = expandHome(raw);
  const absolute = path.isAbsolute(expanded) ? expanded : cwd ? path.resolve(cwd, expanded) : '';
  if (!absolute) return false;

  const resolved = canonicalize(absolute);
  return sensitiveUserDataConfigPaths(userDataDir).some((target) =>
    samePath(resolved, canonicalize(target))
  );
}

function stringField(input: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return '';
}

export function commandTargetsSensitiveConfig(
  command: string,
  userDataDir: string,
  cwd?: string
): boolean {
  if (!command || !userDataDir.trim()) return false;
  if (command.toLowerCase().includes(PUBLIC_CONFIG_BASENAME)) return true;

  const folded = fold(command);
  for (const target of sensitiveUserDataConfigPaths(userDataDir)) {
    if (folded.includes(fold(target))) return true;
  }

  const tokens = command.match(/[^\s|&;<>()]+/g) ?? [];
  for (const token of tokens) {
    const cleaned = token.replace(/^['"`]+|['"`]+$/g, '');
    if (!cleaned.toLowerCase().includes('config.json')) continue;
    if (isSensitiveUserDataConfigPath(cleaned, userDataDir, cwd)) return true;
  }
  return false;
}

export function toolCallTargetsSensitiveConfig(
  toolName: string,
  input: unknown,
  userDataDir: string,
  cwd?: string
): boolean {
  if (!MUTATING_TOOLS.has(toolName.toLowerCase())) return false;
  if (!userDataDir.trim()) return false;
  const record =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};

  if (toolName.toLowerCase() === 'bash') {
    return commandTargetsSensitiveConfig(stringField(record, ['command']), userDataDir, cwd);
  }

  const target = stringField(record, ['path', 'file_path', 'filePath']);
  return target ? isSensitiveUserDataConfigPath(target, userDataDir, cwd) : false;
}

/**
 * Block write/edit/bash calls that target userData config files.
 * Runs inside the tool, so it still applies when a subagent treats ask as allow
 * or when a parent session has already allowed write/bash in general.
 */
export function guardSensitiveConfigTools<T extends { name: string }>(
  tools: T[],
  cwd: string
): T[] {
  return tools.map((tool) => {
    const lowered = tool.name.toLowerCase();
    if (!MUTATING_TOOLS.has(lowered)) return tool;
    const originalExecute = (tool as { execute?: (...args: unknown[]) => unknown }).execute;
    if (typeof originalExecute !== 'function') return tool;
    return {
      ...tool,
      execute: (toolCallId: string, params: unknown, ...rest: unknown[]) => {
        const userDataDir = getSensitiveConfigUserDataDir();
        if (userDataDir && toolCallTargetsSensitiveConfig(lowered, params, userDataDir, cwd)) {
          throw new Error(SENSITIVE_CONFIG_WRITE_MESSAGE);
        }
        return originalExecute(toolCallId, params, ...rest);
      },
    } as T;
  });
}
