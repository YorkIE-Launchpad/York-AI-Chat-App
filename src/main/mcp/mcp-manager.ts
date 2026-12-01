/**
 * @module main/mcp/mcp-manager
 *
 * Model Context Protocol (MCP) server manager (1321 lines).
 *
 * Responsibilities:
 * - MCP server config CRUD (add, update, delete, list)
 * - Server lifecycle: start, stop, restart with health checks
 * - Transport handling: stdio (child process), SSE (HTTP stream), and Streamable HTTP
 * - Tool/resource/prompt discovery from connected servers
 *
 * Dependencies: config-store (via mcp-config-store)
 */
import type { McpServerStatus } from '../../shared/ipc-types';
import { isOrbitMcpServerConfig } from '../../shared/orbit-mcp';
import {
  Client,
  SSEClientTransport,
  StreamableHTTPClientTransport,
  type Tool,
} from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createHash } from 'crypto';
import { app, BrowserWindow, shell } from 'electron';

import path from 'path';
import { killPidTree } from '../utils/kill-pid-tree';
import {
  connectWithOAuthRetry,
  isMcpOAuthNonRetryableError,
  McpOAuthInteractionRequiredError,
  McpOAuthSetupError,
  OpenCoworkMcpOAuthProvider,
} from './mcp-oauth';
import {
  createGithubBackendTokenFetch,
  githubMcpSignInHelp,
  githubOAuthStaticClient,
  resolveGithubMcpAccessToken,
} from './github-mcp-auth';
import { mcpOAuthStore } from './mcp-oauth-store';
import { mcpServerCatalogFingerprint, mcpToolCatalogCache } from './mcp-tool-cache';
import {
  filterAtlassianToolsByProduct,
  isShareableAtlassianRemoteMcpServer,
  normalizeAtlassianMcpShareUrl,
  shouldSkipAtlassianOAuthIssuerValidation,
} from './atlassian-mcp-tools';
import { resolveGoogleCalendarConnectorId } from './google-calendar-connector';
import {
  getCognitoBearerAuthHeader,
  getPulseCognitoBearerAuthHeader,
} from '../config/backend-auth';
import { clearHubMcpAuthCache, getHubMcpAuthHeaders } from './hub-mcp-auth';
import { connectorManager } from '../connectors/connector-manager';
import { maybeIngestConnectorToolResult } from '../connectors/connector-memory';
import { log, logError, logWarn, logCtx, logCtxError, logTiming } from '../utils/logger';
import { getDefaultShell } from '../utils/shell-resolver';
import {
  DEFAULT_CONFLUENCE_MCP_NAME,
  DEFAULT_GOOGLE_CALENDAR_MCP_NAME,
  DEFAULT_JIRA_MCP_NAME,
  isGithubRemoteMcpUrl,
} from '../../shared/mcp-defaults';

const MCP_LIST_TOOLS_TIMEOUT_MS = 5 * 60 * 1000;
const MCP_TOOL_CALL_TIMEOUT_MS = 5 * 60 * 1000;
const CONNECT_RETRY_INTERVAL_MS = 5000;
const CONNECT_RETRY_MAX_MS = 5 * 60 * 1000;
const CONNECT_RETRY_SLOW_INTERVAL_MS = 30 * 1000;

type RefreshToolsResult =
  | { kind: 'success'; serverId: string; tools: MCPTool[] }
  | { kind: 'error'; serverId: string; error: unknown };

type MCPTransport = StdioClientTransport | SSEClientTransport | StreamableHTTPClientTransport;

/**
 * MCP Server Configuration
 */
export interface MCPServerConfig {
  id: string;
  name: string;
  type: 'stdio' | 'sse' | 'streamable-http';
  command?: string; // For stdio: command to run
  args?: string[]; // For stdio: command arguments
  env?: Record<string, string>; // Environment variables
  cwd?: string; // Working directory for stdio command
  url?: string; // For SSE / Streamable HTTP: server URL
  headers?: Record<string, string>; // For SSE / Streamable HTTP: HTTP headers
  enabled: boolean;
  /**
   * When false, mutating MCP tools from this server are hard-denied.
   * Omitted / true = writes allowed (subject to the global kill-switch).
   */
  writeEnabled?: boolean;
  /** Turned off only because its connector was disconnected; reconnecting turns it back on. */
  pausedByConnectorDisconnect?: boolean;
}

/**
 * MCP Tool Definition
 */
export interface MCPTool {
  name: string;
  originalName?: string;
  description: string;
  inputSchema: Tool['inputSchema'];
  outputSchema?: Tool['outputSchema'];
  toolDefinition: Tool;
  serverId: string;
  serverName: string;
}

const MAX_MODEL_TOOL_NAME_LENGTH = 64;
const MCP_TOOL_NAME_HASH_LENGTH = 8;

function normalizeWindowsPathForComparison(candidate: string): string {
  return path.win32.normalize(candidate).replace(/\//g, '\\').toLowerCase();
}

function normalizeWindowsDirectoryForComparison(candidate: string): string {
  return normalizeWindowsPathForComparison(candidate).replace(/[\\/]+$/, '');
}

function isChromeMcpServerConfig(server: Pick<MCPServerConfig, 'name' | 'args'>): boolean {
  if (server.name.toLowerCase() === 'chrome') {
    return true;
  }
  return Boolean(server.args?.some((arg) => arg.includes('chrome-devtools-mcp')));
}

function isLaunchpadMcpServerConfig(
  server: Pick<MCPServerConfig, 'name' | 'args' | 'url' | 'type'>
): boolean {
  const nameKey = server.name.toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (nameKey === 'launchpad' || nameKey === 'rdlaunchpad') {
    return true;
  }
  // Match only launchpad.yorkdevs.link — not gtm-launchpad.yorkdevs.link.
  if (server.url && /(?:^|\/\/)launchpad\.yorkdevs\.link/i.test(server.url)) {
    return true;
  }
  const args = server.args ?? [];
  const hasMcpRemote = args.some((arg) => arg.includes('mcp-remote'));
  const hasLaunchpadUrl = args.some((arg) => /(?:^|\/\/)launchpad\.yorkdevs\.link/i.test(arg));
  return hasMcpRemote && hasLaunchpadUrl;
}

/** Match only pulse.yorkdevs.link — not gtm-pulse.yorkdevs.link. */
function isRndPulseMcpServerConfig(
  server: Pick<MCPServerConfig, 'name' | 'args' | 'url' | 'type'>
): boolean {
  const nameKey = server.name.toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (nameKey === 'rdpulse' || nameKey === 'rndpulse') {
    return true;
  }
  if (server.url && /(?:^|\/\/)pulse\.yorkdevs\.link/i.test(server.url)) {
    return true;
  }
  const args = server.args ?? [];
  const hasMcpRemote = args.some((arg) => arg.includes('mcp-remote'));
  const hasRndPulseUrl = args.some((arg) => /(?:^|\/\/)pulse\.yorkdevs\.link/i.test(arg));
  return hasMcpRemote && hasRndPulseUrl;
}

function isHubMcpServerConfig(
  server: Pick<MCPServerConfig, 'name' | 'args' | 'url' | 'type'>
): boolean {
  const nameKey = server.name.toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (nameKey === 'hub' || nameKey === 'yorkiehub') {
    return true;
  }
  if (server.url && /hub\.yorkdevs\.link|hub\.york\.ie/i.test(server.url)) {
    return true;
  }
  const args = server.args ?? [];
  const hasMcpRemote = args.some((arg) => arg.includes('mcp-remote'));
  const hasHubUrl = args.some((arg) => /hub\.yorkdevs\.link|hub\.york\.ie/i.test(arg));
  return hasMcpRemote && hasHubUrl;
}

function getConnectorIdForServer(server: Pick<MCPServerConfig, 'name'>): 'slack' | 'google' | null {
  const lowered = server.name.trim().toLowerCase();
  if (lowered === 'slack') return 'slack';
  if (lowered === 'gmail' || lowered === 'google drive') return 'google';
  if (lowered === DEFAULT_GOOGLE_CALENDAR_MCP_NAME.toLowerCase()) {
    return resolveGoogleCalendarConnectorId((id) => connectorManager.isConnected(id));
  }
  return null;
}

function isSlackUserToken(token: string): boolean {
  const trimmed = token.trim();
  return trimmed.startsWith('xoxp-') || trimmed.startsWith('xoxe.xoxp-');
}

function extractBearerTokenFromAuthHeader(authHeader: string): string {
  const match = /^authorization\s*:\s*bearer\s+(.+)$/i.exec(authHeader.trim());
  return match?.[1]?.trim() || '';
}

/**
 * Inject or replace mcp-remote `--header Authorization: Bearer …` with a fresh Cognito JWT.
 * Never persists the token into stored MCP config.
 * LaunchPad uses Cognito id JWT; R&D Pulse uses Hub Cognito access JWT.
 */
async function injectCognitoAuthHeader(
  args: string[],
  options: { kind: 'launchpad' | 'pulse' } = { kind: 'launchpad' }
): Promise<{ args: string[]; bearerToken: string }> {
  const authHeader =
    options.kind === 'pulse'
      ? await getPulseCognitoBearerAuthHeader()
      : await getCognitoBearerAuthHeader();
  const bearerToken = extractBearerTokenFromAuthHeader(authHeader);
  const nextArgs = [...args];

  for (let i = 0; i < nextArgs.length - 1; i++) {
    if (nextArgs[i] !== '--header') continue;
    const value = nextArgs[i + 1] ?? '';
    if (/^authorization\s*:/i.test(value)) {
      nextArgs.splice(i, 2);
      i -= 1;
    }
  }

  nextArgs.push('--header', authHeader);
  return { args: nextArgs, bearerToken };
}

/** Redact Authorization header values so Cognito JWTs are not written to logs. */
function redactArgsForLogging(args: string[]): string[] {
  const redacted = [...args];
  for (let i = 0; i < redacted.length - 1; i++) {
    if (redacted[i] !== '--header') continue;
    const value = redacted[i + 1] ?? '';
    if (/^authorization\s*:/i.test(value)) {
      redacted[i + 1] = 'Authorization: Bearer [REDACTED]';
    }
  }
  return redacted;
}

function sanitizeMcpToolSegment(segment: string, fallback: string): string {
  const sanitized = segment
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return sanitized || fallback;
}

function truncateMcpToolName(baseName: string, maxLength: number): string {
  if (baseName.length <= maxLength) {
    return baseName;
  }

  if (maxLength <= 0) {
    return '';
  }

  if (maxLength <= MCP_TOOL_NAME_HASH_LENGTH) {
    return createHash('sha256').update(baseName).digest('hex').slice(0, maxLength);
  }

  const hashLength = Math.min(MCP_TOOL_NAME_HASH_LENGTH, maxLength - 2);
  const hash = createHash('sha256').update(baseName).digest('hex').slice(0, hashLength);
  const prefixLength = Math.max(1, maxLength - hash.length - 1);

  return `${baseName.slice(0, prefixLength)}_${hash}`;
}

export function formatMcpToolName(baseName: string, suffix: string | null): string {
  const suffixPart = suffix === null ? '' : `_${suffix}`;
  const availableBaseLength = MAX_MODEL_TOOL_NAME_LENGTH - suffixPart.length;

  if (availableBaseLength <= 0) {
    return truncateMcpToolName(
      `tool_${createHash('sha256').update(`${baseName}${suffixPart}`).digest('hex')}`,
      MAX_MODEL_TOOL_NAME_LENGTH
    );
  }

  const truncatedBase = truncateMcpToolName(baseName, availableBaseLength);

  return `${truncatedBase}${suffixPart}`;
}

function createUniqueMcpToolName(baseName: string, usedNames: Set<string>): string {
  const firstCandidate = formatMcpToolName(baseName, null);
  if (!usedNames.has(firstCandidate)) {
    usedNames.add(firstCandidate);
    return firstCandidate;
  }

  let suffix = 2;
  let candidate = formatMcpToolName(baseName, String(suffix));
  while (usedNames.has(candidate)) {
    suffix += 1;
    candidate = formatMcpToolName(baseName, String(suffix));
  }

  usedNames.add(candidate);
  return candidate;
}

async function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout>;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timeoutId!);
  }
}

function getTrustedWindowsNpxDirectories(
  env: Record<string, string | undefined> = process.env
): string[] {
  const candidates = [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)']].filter(
    (value): value is string => typeof value === 'string' && value.trim().length > 0
  );

  return Array.from(
    new Set(
      candidates.map((directory) =>
        normalizeWindowsDirectoryForComparison(path.win32.join(directory, 'nodejs'))
      )
    )
  );
}

export function findPreferredWindowsNpxPath(
  pathEnv: string | undefined,
  bundledNpxPath: string | null,
  pathExists: (candidate: string) => boolean = (candidate) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    return fs.existsSync(candidate);
  },
  trustedDirectories?: string[]
): string | null {
  const bundledNormalized = bundledNpxPath
    ? normalizeWindowsPathForComparison(bundledNpxPath)
    : null;
  const normalizedTrustedDirectories = trustedDirectories?.map(
    normalizeWindowsDirectoryForComparison
  );

  for (const rawEntry of (pathEnv || '').split(';')) {
    const entry = rawEntry.trim().replace(/^"(.*)"$/, '$1');
    if (!entry) {
      continue;
    }

    const candidate = path.win32.join(entry, 'npx.cmd');
    if (!pathExists(candidate)) {
      continue;
    }

    if (bundledNormalized && normalizeWindowsPathForComparison(candidate) === bundledNormalized) {
      continue;
    }

    if (
      normalizedTrustedDirectories &&
      !normalizedTrustedDirectories.includes(normalizeWindowsDirectoryForComparison(entry))
    ) {
      continue;
    }

    return candidate;
  }

  return bundledNpxPath;
}

/**
 * MCP Manager - Manages connections to MCP servers and exposes their tools
 */
type TrackedConnectionStatus = 'connecting' | 'connected' | 'failed';

/** Connection status map that also records when each server's status last changed. */
class TimedStatusMap extends Map<string, TrackedConnectionStatus> {
  readonly changedAt = new Map<string, number>();

  override set(key: string, value: TrackedConnectionStatus): this {
    this.changedAt?.set(key, Date.now());
    return super.set(key, value);
  }

  override delete(key: string): boolean {
    this.changedAt?.delete(key);
    return super.delete(key);
  }
}

function summarizeConnectError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const firstLine = raw.split('\n')[0]?.trim() || 'Connection failed';
  return firstLine.length > 160 ? `${firstLine.slice(0, 157)}…` : firstLine;
}

export class MCPManager {
  private clients: Map<string, Client> = new Map();
  private transports: Map<string, MCPTransport> = new Map();
  private tools: Map<string, MCPTool> = new Map(); // toolName -> MCPTool
  private serverConfigs: Map<string, MCPServerConfig> = new Map();
  private oauthProviders: Map<string, { provider: OpenCoworkMcpOAuthProvider; serverUrl: string }> =
    new Map();
  /** shareKey (normalized URL) -> server ids that alias the same Atlassian client/transport */
  private sharedAtlassianOwners: Map<string, Set<string>> = new Map();
  /** Serializes connect for a shared Atlassian URL so Jira/Confluence don't double-open. */
  private atlassianConnectChains: Map<string, Promise<unknown>> = new Map();
  private npxPath: string | null = null; // Cached npx path
  // Fingerprint of last initialized config to skip redundant re-init
  private lastConfigFingerprint: string | null = null;
  // Cached base environment (shell env + PATH). Resolved once, reused for all MCP server spawns.
  private cachedBaseEnv: Record<string, string> | null = null;
  private initializingServers = false;
  // Pending config queued while initialization is in progress
  private pendingInitConfigs: MCPServerConfig[] | null = null;
  // Guards against concurrent reconnect/update operations on the same server
  private reconnectingServers: Set<string> = new Set();
  // Access token last injected into each connector MCP child process env
  private connectorAccessTokensByServerId = new Map<string, string>();
  // Cognito JWT last injected into mcp-remote --header for LaunchPad / R&D Pulse
  private cognitoBearerTokensByServerId = new Map<string, string>();
  // Background connect retry loops (5s for 5min, then 30s until success/disable)
  private connectRetryControllers = new Map<string, AbortController>();
  /** STDIO MCP child processes (tracked so quit can SIGKILL orphans we unref'd). */
  private stdioChildProcesses = new Map<string, import('child_process').ChildProcess>();
  private shuttingDown = false;
  // Server IDs allowed to open a browser for OAuth during the current connect
  private pendingInteractiveOAuth = new Set<string>();
  // Tracks per-server connection status for UI display
  private connectionStatus = new TimedStatusMap();
  /** Last connect error per server, cleared once the server connects. */
  private lastConnectError = new Map<string, string>();
  /**
   * Servers whose tool list was restored from disk (or saved after a live listTools).
   * These stay "connected" for the UI while the real transport connects in the background.
   */
  private serversReadyFromCache = new Set<string>();
  /** In-flight connect promises so tool calls can wait instead of failing immediately. */
  private connectInFlight = new Map<string, Promise<void>>();
  // False until the first initializeServers pass finishes (and any queued replay)
  private bootstrapComplete = false;
  // Chrome debug browser is started lazily on first Chrome tool call (not on MCP connect)
  private chromeReadyServerIds = new Set<string>();
  private chromeReadyInFlight = new Map<string, Promise<void>>();

  /**
   * Get bundled Node.js path
   * Returns the path to the bundled node/npx binaries
   *
   * Packaged builds use extraResources (`Contents/Resources/node`). Branded Electron
   * in local dev also reports `app.isPackaged === true`, so we fall back to
   * `resources/node/{platform}-{arch}` (same pattern as getMcpServerPath).
   */
  private getBundledNodePath(): { node: string; npx: string } | null {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const os = require('os');

    const platform = os.platform();
    const arch = os.arch();
    const projectRoot = path.join(__dirname, '..', '..');
    const candidates: string[] = [];

    if (app.isPackaged) {
      candidates.push(path.join(process.resourcesPath, 'node'));
    }
    candidates.push(path.join(projectRoot, 'resources', 'node', `${platform}-${arch}`));

    const nodeExe = platform === 'win32' ? 'node.exe' : 'node';
    const npxExe = platform === 'win32' ? 'npx.cmd' : 'npx';

    for (const resourcesPath of candidates) {
      log(`[MCPManager] Looking for bundled Node.js at: ${resourcesPath}`);
      if (!fs.existsSync(resourcesPath)) {
        logWarn(`[MCPManager] Bundled Node.js not found at: ${resourcesPath}`);
        continue;
      }

      const binDir = platform === 'win32' ? resourcesPath : path.join(resourcesPath, 'bin');
      const nodePath = path.join(binDir, nodeExe);
      const npxPath = path.join(binDir, npxExe);

      if (fs.existsSync(nodePath) && fs.existsSync(npxPath)) {
        log(`[MCPManager] Found bundled Node.js: ${nodePath}`);
        log(`[MCPManager] Found bundled npx: ${npxPath}`);
        return { node: nodePath, npx: npxPath };
      }

      logWarn(
        `[MCPManager] Bundled binaries incomplete - node: ${fs.existsSync(nodePath)}, npx: ${fs.existsSync(npxPath)}`
      );
    }

    return null;
  }

  /**
   * Get npx path from bundled Node.js
   * Throws an error if bundled Node.js is not found
   */
  private async checkNpxInPath(): Promise<void> {
    const bundledNode = this.getBundledNodePath();
    if (!bundledNode) {
      const errorMessage =
        'Bundled Node.js not found. Please reinstall the application.\n\n' +
        'The application requires bundled Node.js to run MCP servers.';

      logError('[MCPManager] Bundled Node.js not found');
      throw new Error(errorMessage);
    }

    this.npxPath = bundledNode.npx;
    log(`[MCPManager] Using bundled npx: ${this.npxPath}`);
  }

  private async resolvePreferredNpxPath(pathEnv: string | undefined): Promise<string> {
    const bundledNpxPath = this.getBundledNodePath()?.npx ?? null;

    if (process.platform === 'win32') {
      const preferredNpxPath = findPreferredWindowsNpxPath(
        pathEnv,
        bundledNpxPath,
        undefined,
        getTrustedWindowsNpxDirectories(process.env)
      );
      if (!preferredNpxPath) {
        throw new Error(
          'npx is not available. Install Node.js so York IE VECOS can use your system npx.cmd, or reinstall the app to restore the bundled runtime.'
        );
      }

      this.npxPath = preferredNpxPath;
      if (
        bundledNpxPath &&
        normalizeWindowsPathForComparison(preferredNpxPath) !==
          normalizeWindowsPathForComparison(bundledNpxPath)
      ) {
        log(`[MCPManager] Using system npx on Windows: ${this.npxPath}`);
      } else {
        log(`[MCPManager] Using bundled npx: ${this.npxPath}`);
      }

      return preferredNpxPath;
    }

    await this.checkNpxInPath();
    if (!this.npxPath) {
      throw new Error('Bundled npx is unavailable.');
    }
    return this.npxPath;
  }

  /**
   * Get enhanced environment with proper PATH for packaged app
   * This is critical for packaged apps where process.env is very limited
   */
  private async getEnhancedEnv(configEnv: Record<string, string>): Promise<Record<string, string>> {
    if (!this.cachedBaseEnv) {
      this.cachedBaseEnv = await this.resolveBaseEnv();
    }
    return { ...this.cachedBaseEnv, ...configEnv };
  }

  /**
   * Resolve the base environment (shell env + PATH).
   * Heavy operation — called once, then cached by getEnhancedEnv.
   */
  private async resolveBaseEnv(): Promise<Record<string, string>> {
    const { execFile } = await import('child_process');
    const { promisify } = await import('util');
    const execFileAsync = promisify(execFile);
    const os = await import('os');
    const path = await import('path');

    const platform = os.platform();
    const homeDir = os.homedir();

    // Start with current process env
    let env = { ...process.env } as Record<string, string>;

    // For macOS/Linux, try to get full environment from user's shell
    // This is essential for packaged apps where process.env is minimal
    if (platform === 'darwin' || platform === 'linux') {
      try {
        const shell = getDefaultShell();
        const shellName = path.basename(shell);

        log(`[MCPManager] Getting full environment from ${shellName}...`);

        // Use login shell to get full environment including PATH
        // execFile avoids shell injection — args passed as array, not interpolated string
        const { stdout } = await execFileAsync(shell, ['-l', '-c', 'env'], {
          timeout: 5000,
          env: { HOME: homeDir },
        });

        // Parse environment variables
        const lines = stdout.split(/\r?\n/);
        const shellEnv: Record<string, string> = {};

        for (const line of lines) {
          const equalIndex = line.indexOf('=');
          if (equalIndex > 0) {
            const key = line.substring(0, equalIndex);
            const value = line.substring(equalIndex + 1);
            shellEnv[key] = value;
          }
        }

        // Merge shell environment safely: enrich missing runtime vars but never override
        // config-sensitive keys that were already set by app runtime.
        env = mergeShellEnvForMcp(env, shellEnv);

        // Special handling for PATH: merge both shell PATH and process PATH
        // This ensures we have both user tools (from shell) and system paths (from process)
        if (shellEnv.PATH && process.env.PATH) {
          // For Unix systems (darwin/linux), path delimiter is ':'
          const pathDelimiter = ':';

          const shellPaths = shellEnv.PATH.split(pathDelimiter).filter((p) => p.trim());
          const processPaths = process.env.PATH.split(pathDelimiter).filter((p) => p.trim());

          // Combine and deduplicate paths (shell paths first for priority)
          const allPaths = [...shellPaths];
          for (const p of processPaths) {
            if (!allPaths.includes(p)) {
              allPaths.push(p);
            }
          }

          env.PATH = allPaths.join(pathDelimiter);
          log(
            `[MCPManager] Merged PATH: ${shellPaths.length} paths from shell + ${processPaths.length - (allPaths.length - shellPaths.length)} unique paths from process = ${allPaths.length} total`
          );
        } else if (shellEnv.PATH) {
          env.PATH = shellEnv.PATH;
          log(`[MCPManager] Using shell PATH only`);
        }

        log(
          `[MCPManager] Enhanced environment with ${Object.keys(shellEnv).length} variables from shell`
        );
      } catch (error: unknown) {
        logWarn(
          `[MCPManager] Could not get environment from shell: ${error instanceof Error ? error.message : String(error)}`
        );
        logWarn(`[MCPManager] Using limited process.env, MCP servers may fail`);
      }
    } else if (platform === 'win32') {
      // Windows: try PowerShell to get user PATH
      // Use full path to avoid relying on PATH in Electron packaged environment
      const psExe = path.join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe'
      );
      try {
        const { stdout } = await execFileAsync(
          psExe,
          [
            '-NoProfile',
            '-Command',
            "[Environment]::GetEnvironmentVariable('Path', 'User') + ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine')",
          ],
          { timeout: 5000 }
        );
        if (stdout.trim()) {
          const pathDelimiter = ';';
          const winPaths = stdout
            .trim()
            .split(pathDelimiter)
            .filter((p) => p.trim());
          const currentPaths = (env.PATH || '').split(pathDelimiter).filter((p) => p.trim());
          const allPaths = [...winPaths];
          for (const p of currentPaths) {
            if (!allPaths.some((ep) => ep.toLowerCase() === p.toLowerCase())) {
              allPaths.push(p);
            }
          }
          env.PATH = allPaths.join(pathDelimiter);
          log(
            `[MCPManager] Enhanced Windows PATH: ${winPaths.length} user/machine paths + ${allPaths.length - winPaths.length} unique process paths = ${allPaths.length} total`
          );
        }
      } catch (error: unknown) {
        logWarn(
          `[MCPManager] Could not get Windows PATH from PowerShell: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }

    // Add bundled Node.js bin directory to PATH (highest priority)
    // This ensures npx can find the bundled node executable
    const bundledNode = this.getBundledNodePath();
    if (bundledNode && env.PATH) {
      const nodeBinDir = path.dirname(bundledNode.node);
      const pathDelimiter = platform === 'win32' ? ';' : ':';

      // Prepend bundled node bin directory to PATH
      const pathParts = env.PATH.split(pathDelimiter).filter((p) => p.trim());

      // Remove bundled path if it already exists (to avoid duplicates)
      const filteredPaths = pathParts.filter((p) => p !== nodeBinDir);

      // Add bundled path at the beginning
      env.PATH = [nodeBinDir, ...filteredPaths].join(pathDelimiter);
      log(`[MCPManager] Prepended bundled Node.js bin to PATH: ${nodeBinDir}`);
    }

    log(`[MCPManager] Final PATH: ${env.PATH?.substring(0, 150)}...`);

    return env;
  }

  /**
   * Initialize MCP servers from configuration
   */
  async initializeServers(configs: MCPServerConfig[]): Promise<void> {
    if (this.initializingServers) {
      // Store the latest config so we can replay it once the current init finishes
      this.pendingInitConfigs = configs;
      return;
    }
    this.initializingServers = true;
    this.bootstrapComplete = false;
    try {
      const fingerprint = JSON.stringify(
        configs.map((c) => ({
          id: c.id,
          enabled: c.enabled,
          command: c.command,
          args: c.args,
          url: c.url,
          env: c.env,
          headers: c.headers,
        }))
      );
      if (fingerprint === this.lastConfigFingerprint) {
        log('[MCPManager] Config unchanged, skipping re-initialization');
        return;
      }
      this.lastConfigFingerprint = fingerprint;

      log('[MCPManager] Initializing', configs.length, 'MCP servers');

      // Close existing connections
      await this.disconnectAll();
      this.tools.clear();
      this.serversReadyFromCache.clear();
      this.connectionStatus.clear();

      // Store configurations
      this.serverConfigs.clear();
      for (const config of configs) {
        this.serverConfigs.set(config.id, config);
      }

      // Connect to enabled servers in parallel.
      // A warm tool-catalog cache marks those servers ready before the handshake,
      // so the UI does not sit on "connecting" for remote MCP startup.
      const enabledConfigs = configs.filter((c) => c.enabled);
      const cachedIds = this.restoreCachedCatalog(enabledConfigs);
      if (enabledConfigs.every((config) => cachedIds.has(config.id))) {
        this.bootstrapComplete = true;
      }
      await Promise.allSettled(
        enabledConfigs.map(async (config) => {
          try {
            await this.trackConnect(config, {
              interactiveOAuth: false,
              quietStatus: cachedIds.has(config.id),
            });
          } catch (error) {
            logMcpConnectFailure(`Failed to connect to server ${config.name}`, error);
            // Do not spam OAuth browser / retries when the user has not signed in yet
            if (!isMcpOAuthNonRetryableError(error)) {
              this.startConnectRetryLoop(config);
            }
          }
        })
      );

      // Refresh tools from all connected servers
      await this.refreshTools();
    } finally {
      this.initializingServers = false;
      // Replay any config that arrived while we were initializing
      if (this.pendingInitConfigs !== null) {
        const pending = this.pendingInitConfigs;
        this.pendingInitConfigs = null;
        await this.initializeServers(pending);
      } else {
        this.bootstrapComplete = true;
      }
    }
  }

  /**
   * Update a single server configuration and reconnect if needed
   * This is more efficient than reinitializing all servers
   */
  async updateServer(config: MCPServerConfig): Promise<void> {
    // Defer if initialization is in progress to avoid races
    if (this.initializingServers) {
      log('[MCPManager] Deferring update during initialization');
      return;
    }
    // Prevent concurrent update while a reconnect is already in progress for this server
    if (this.reconnectingServers.has(config.id)) {
      logWarn(
        `[MCPManager] Skipping updateServer for ${config.name}: reconnect already in progress`
      );
      return;
    }
    log(`[MCPManager] Updating server: ${config.name} (enabled: ${config.enabled})`);
    this.lastConfigFingerprint = null;

    // Store the updated config
    this.serverConfigs.set(config.id, config);

    // Check if server is currently connected
    const isConnected = this.clients.has(config.id);

    if (config.enabled && !isConnected) {
      // Need to connect (user enabled in UI — allow OAuth browser if required)
      try {
        await this.connectServer(config, { interactiveOAuth: true });
        await this.refreshTools();
      } catch (error) {
        logMcpConnectFailure(`Failed to connect to server ${config.name}`, error);
        if (!isMcpOAuthNonRetryableError(error)) {
          this.startConnectRetryLoop(config);
        }
        throw error;
      }
    } else if (!config.enabled && isConnected) {
      // Need to disconnect
      this.cancelConnectRetry(config.id);
      await this.disconnectServer(config.id);
      await this.refreshTools();
    } else if (config.enabled && isConnected) {
      // Config changed, reconnect — allow OAuth when user toggles/updates settings
      await this.disconnectServer(config.id);
      try {
        await this.connectServer(config, { interactiveOAuth: true });
        await this.refreshTools();
      } catch (error) {
        logMcpConnectFailure(`Failed to reconnect server ${config.name}`, error);
        if (!isMcpOAuthNonRetryableError(error)) {
          this.startConnectRetryLoop(config);
        }
        throw error;
      }
    } else if (!config.enabled) {
      this.cancelConnectRetry(config.id);
    }
  }

  /**
   * Remove a server from tracking (call after deleting from config store)
   */
  async removeServer(serverId: string): Promise<void> {
    log(`[MCPManager] Removing server: ${serverId}`);
    this.lastConfigFingerprint = null;
    this.discardCachedCatalog(serverId);
    await this.disconnectServer(serverId);
    this.serverConfigs.delete(serverId);
    this.oauthProviders.delete(serverId);
    mcpOAuthStore.clear(serverId);
    await this.refreshTools();
  }

  /**
   * Get the path to a MCP server file in the mcp directory
   */
  private getMcpServerPath(filename: string): string {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');

    // In development: __dirname points to dist-electron/main
    // In production: appPath points to the app.asar or unpacked app
    if (app.isPackaged) {
      // Production: use compiled JavaScript files from extraResources/mcp
      // Convert .ts extension to .js
      const jsFilename = filename.replace(/\.ts$/, '.js');
      const mcpPath = path.join(process.resourcesPath || '', 'mcp', jsFilename);

      // Check if compiled JS file exists in resources
      try {
        if (fs.existsSync(mcpPath)) {
          log(`[MCPManager] Found MCP server at: ${mcpPath}`);
          return mcpPath;
        } else {
          logError(`[MCPManager] File not found at: ${mcpPath}`);
        }
      } catch (error) {
        logError(`[MCPManager] Error checking MCP server path: ${error}`);
      }
    }

    // Development: __dirname is dist-electron/main
    // Need to go up 2 levels to get to project root (dist-electron/main -> dist-electron -> project root)
    const projectRoot = path.join(__dirname, '..', '..');

    // Prefer bundled JS from dist-mcp in development.
    // This avoids running TypeScript directly with `node` (which will fail without a TS loader).
    const jsFilename = filename.replace(/\.ts$/, '.js');
    const devBundledPath = path.join(projectRoot, 'dist-mcp', jsFilename);
    try {
      if (fs.existsSync(devBundledPath)) {
        log(`[MCPManager] Found bundled MCP server (dev) at: ${devBundledPath}`);
        return devBundledPath;
      }
    } catch (error) {
      logWarn(`[MCPManager] Error checking dev bundled MCP server path: ${error}`);
    }

    // Fallback to source TypeScript (requires running via tsx/ts-node if using command 'node')
    const sourcePath = path.join(projectRoot, 'src', 'main', 'mcp', filename);

    // Verify file exists and log for debugging
    try {
      if (fs.existsSync(sourcePath)) {
        log(`[MCPManager] MCP Server path resolved (${filename}):`, sourcePath);
        return sourcePath;
      } else {
        logError(`[MCPManager] File not found at:`, sourcePath);
        logError('[MCPManager] __dirname:', __dirname);
        logError('[MCPManager] projectRoot:', projectRoot);
      }
    } catch (error) {
      logError('[MCPManager] Error checking file:', error);
    }

    return sourcePath;
  }

  /**
   * Get the path to the Software Development MCP server file
   */
  private getSoftwareDevServerPath(): string {
    return this.getMcpServerPath('software-dev-server-example.ts');
  }

  /**
   * Get the path to the GUI Operate MCP server file
   */
  private getGuiOperateServerPath(): string {
    return this.getMcpServerPath('gui-operate-server.ts');
  }

  /**
   * Cancel the background connect retry loop for a server.
   */
  private cancelConnectRetry(serverId: string): void {
    const controller = this.connectRetryControllers.get(serverId);
    if (controller) {
      controller.abort();
      this.connectRetryControllers.delete(serverId);
    }
  }

  /**
   * Cancel all background connect retry loops.
   */
  private cancelAllConnectRetries(): void {
    for (const serverId of Array.from(this.connectRetryControllers.keys())) {
      this.cancelConnectRetry(serverId);
    }
  }

  /** Stop background reconnect loops and kill MCP child processes immediately on app quit. */
  prepareForAppQuit(): void {
    this.shuttingDown = true;
    this.cancelAllConnectRetries();
    this.forceKillStdioChildren();
  }

  private forceKillStdioChildren(): void {
    for (const [serverId, proc] of this.stdioChildProcesses) {
      const pid = proc.pid;
      if (!pid || proc.exitCode != null || proc.signalCode != null) {
        this.stdioChildProcesses.delete(serverId);
        continue;
      }
      try {
        // npx/npm exec leaves mcp-remote grandchildren; SIGKILL on the wrapper is not enough.
        killPidTree(pid, process.pid);
      } catch (error) {
        logWarn(`[MCPManager] Failed to kill MCP child tree ${serverId}:`, error);
      }
    }
    this.stdioChildProcesses.clear();
    try {
      killPidTree(process.pid, process.pid);
    } catch {
      /* ignore */
    }
  }

  /**
   * Start a background loop that retries connecting every 5s for 5 minutes,
   * then every 30s until the server connects or is disabled.
   */
  private startConnectRetryLoop(config: MCPServerConfig): void {
    const serverId = config.id;
    if (!config.enabled) {
      return;
    }
    if (this.connectRetryControllers.has(serverId)) {
      return;
    }

    const controller = new AbortController();
    this.connectRetryControllers.set(serverId, controller);
    if (!this.serversReadyFromCache.has(serverId)) {
      this.connectionStatus.set(serverId, 'connecting');
    }

    log(
      `[MCPManager] Starting connect retry loop for ${config.name} (every ${CONNECT_RETRY_INTERVAL_MS}ms for ${CONNECT_RETRY_MAX_MS}ms, then every ${CONNECT_RETRY_SLOW_INTERVAL_MS}ms)`
    );

    void this.runConnectRetryLoop(serverId, controller);
  }

  private async runConnectRetryLoop(serverId: string, controller: AbortController): Promise<void> {
    const aggressiveDeadline = Date.now() + CONNECT_RETRY_MAX_MS;
    let loggedSlowRetry = false;

    try {
      while (!controller.signal.aborted) {
        const inAggressiveWindow = Date.now() < aggressiveDeadline;
        if (!inAggressiveWindow && !this.clients.has(serverId)) {
          if (this.serversReadyFromCache.has(serverId)) {
            this.discardCachedCatalog(serverId);
          }
          this.connectionStatus.set(serverId, 'failed');
          if (!loggedSlowRetry) {
            loggedSlowRetry = true;
            const config = this.serverConfigs.get(serverId);
            logWarn(
              `[MCPManager] Connect retry for ${config?.name ?? serverId} still failing after ${CONNECT_RETRY_MAX_MS}ms; continuing every ${CONNECT_RETRY_SLOW_INTERVAL_MS}ms`
            );
          }
        }

        try {
          await abortableDelay(
            inAggressiveWindow ? CONNECT_RETRY_INTERVAL_MS : CONNECT_RETRY_SLOW_INTERVAL_MS,
            controller.signal
          );
        } catch {
          return;
        }

        if (controller.signal.aborted) {
          return;
        }

        const currentConfig = this.serverConfigs.get(serverId);
        if (!currentConfig?.enabled) {
          log(
            `[MCPManager] Stopping connect retry for ${currentConfig?.name ?? serverId}: server disabled or removed`
          );
          return;
        }

        if (this.clients.has(serverId)) {
          await this.refreshTools();
          return;
        }

        const quietStatus = Date.now() >= aggressiveDeadline;
        if (!quietStatus && !this.serversReadyFromCache.has(serverId)) {
          this.connectionStatus.set(serverId, 'connecting');
        }
        const reconnected = await this.reconnectServer(serverId, {
          skipRefresh: true,
          preserveConnectRetry: true,
          quietStatus,
        });
        if (reconnected) {
          await this.refreshTools();
          log(`[MCPManager] Connect retry succeeded for ${currentConfig.name}`);
          return;
        }

        if (this.serversReadyFromCache.has(serverId)) {
          if (quietStatus) {
            this.connectionStatus.set(serverId, 'failed');
            this.discardCachedCatalog(serverId);
          }
        } else {
          this.connectionStatus.set(serverId, quietStatus ? 'failed' : 'connecting');
        }
      }
    } finally {
      const ownsController = this.connectRetryControllers.get(serverId) === controller;
      if (ownsController) {
        this.connectRetryControllers.delete(serverId);
      }

      // If this loop still owns the retry slot and exited without a client while enabled,
      // settle to failed instead of leaving an indefinite connecting state.
      const currentConfig = this.serverConfigs.get(serverId);
      if (
        ownsController &&
        currentConfig?.enabled &&
        !this.clients.has(serverId) &&
        !this.serversReadyFromCache.has(serverId) &&
        this.connectionStatus.get(serverId) !== 'failed'
      ) {
        this.connectionStatus.set(serverId, 'failed');
      }
    }
  }

  /**
   * Put the last saved tool list back in memory so enabled servers look ready
   * before their transport finishes connecting.
   */
  private restoreCachedCatalog(configs: MCPServerConfig[]): Set<string> {
    const restored = new Set<string>();
    for (const config of configs) {
      if (!config.enabled) continue;
      const fingerprint = mcpServerCatalogFingerprint(config);
      const cached = mcpToolCatalogCache.load(config.id);
      if (!cached || cached.fingerprint !== fingerprint || cached.tools.length === 0) {
        if (cached && cached.fingerprint !== fingerprint) {
          mcpToolCatalogCache.clear(config.id);
        }
        continue;
      }

      for (const tool of cached.tools) {
        this.tools.set(tool.name, {
          ...tool,
          serverId: config.id,
          serverName: config.name,
        });
      }
      this.connectionStatus.set(config.id, 'connected');
      this.lastConnectError.delete(config.id);
      this.serversReadyFromCache.add(config.id);
      restored.add(config.id);
      log(`[MCPManager] Restored ${cached.tools.length} cached tools for ${config.name}`);
    }
    return restored;
  }

  /** Drop a server's cached catalog from memory and disk. */
  private discardCachedCatalog(serverId: string): void {
    this.serversReadyFromCache.delete(serverId);
    mcpToolCatalogCache.clear(serverId);
    for (const [toolName, tool] of this.tools.entries()) {
      if (tool.serverId === serverId) {
        this.tools.delete(toolName);
      }
    }
  }

  /** Connect while recording the promise so tool calls can await the handshake. */
  private trackConnect(
    config: MCPServerConfig,
    options?: { interactiveOAuth?: boolean; quietStatus?: boolean }
  ): Promise<void> {
    const task = this.connectServer(config, options).finally(() => {
      if (this.connectInFlight.get(config.id) === task) {
        this.connectInFlight.delete(config.id);
      }
    });
    this.connectInFlight.set(config.id, task);
    return task;
  }

  /**
   * Connect to a single MCP server.
   * Leaves status as 'connecting' until refreshTools confirms tools were discovered.
   * @param options.interactiveOAuth — open browser for OAuth only when the user initiated connect/reconnect
   * @param options.quietStatus — do not flip UI status (slow background retries after the 5min window)
   */
  private async connectServer(
    config: MCPServerConfig,
    options?: { interactiveOAuth?: boolean; quietStatus?: boolean }
  ): Promise<void> {
    if (this.shuttingDown) {
      return;
    }
    log(`[MCPManager] Connecting to MCP server: ${config.name} (${config.type})`);

    // Mark status as connecting at the very start, before any transport creation
    if (!options?.quietStatus) {
      this.connectionStatus.set(config.id, 'connecting');
    }
    const interactive = options?.interactiveOAuth === true;
    if (interactive) {
      this.pendingInteractiveOAuth.add(config.id);
    }

    try {
      if (isShareableAtlassianRemoteMcpServer(config) && config.url) {
        await this.connectShareableAtlassianServer(config);
      } else {
        await this.connectServerInternal(config);
      }
      // Do not mark 'connected' here — that requires a non-empty tool list via refreshTools
      this.cancelConnectRetry(config.id);
    } catch (error) {
      this.lastConnectError.set(config.id, summarizeConnectError(error));
      if (isMcpOAuthNonRetryableError(error)) {
        this.discardCachedCatalog(config.id);
        this.connectionStatus.set(config.id, 'failed');
      } else if (!this.connectRetryControllers.has(config.id)) {
        this.startConnectRetryLoop(config);
      } else if (!options?.quietStatus) {
        this.connectionStatus.set(config.id, 'connecting');
      }
      throw error;
    } finally {
      this.pendingInteractiveOAuth.delete(config.id);
    }
  }

  private enqueueAtlassianConnect(shareKey: string, task: () => Promise<void>): Promise<void> {
    const prev = this.atlassianConnectChains.get(shareKey) ?? Promise.resolve();
    const next = prev.then(task, task);
    this.atlassianConnectChains.set(
      shareKey,
      next.then(
        () => undefined,
        () => undefined
      )
    );
    return next;
  }

  private registerSharedAtlassianOwner(serverId: string, shareKey: string): void {
    let owners = this.sharedAtlassianOwners.get(shareKey);
    if (!owners) {
      owners = new Set();
      this.sharedAtlassianOwners.set(shareKey, owners);
    }
    owners.add(serverId);
  }

  private tryAliasSharedAtlassianClient(config: MCPServerConfig, shareKey: string): boolean {
    const owners = this.sharedAtlassianOwners.get(shareKey);
    if (!owners || owners.size === 0) {
      return false;
    }
    for (const ownerId of owners) {
      if (ownerId === config.id) continue;
      const client = this.clients.get(ownerId);
      const transport = this.transports.get(ownerId);
      if (!client || !transport) continue;

      this.clients.set(config.id, client);
      this.transports.set(config.id, transport);
      owners.add(config.id);

      const oauth = this.oauthProviders.get(ownerId);
      if (oauth) {
        this.oauthProviders.set(config.id, oauth);
      }

      log(`[MCPManager] Reusing shared Atlassian MCP client for ${config.name} (via ${ownerId})`);
      return true;
    }
    return false;
  }

  private async connectShareableAtlassianServer(config: MCPServerConfig): Promise<void> {
    const shareKey = normalizeAtlassianMcpShareUrl(config.url!);
    await this.enqueueAtlassianConnect(shareKey, async () => {
      if (this.tryAliasSharedAtlassianClient(config, shareKey)) {
        return;
      }
      await this.connectServerInternal(config);
      this.registerSharedAtlassianOwner(config.id, shareKey);
    });
  }

  /**
   * Internal connect logic — separated so connectServer can guarantee
   * connectionStatus is always set (connecting until tools load, or failed on error).
   */
  private async connectServerInternal(config: MCPServerConfig): Promise<void> {
    let transport: MCPTransport;
    let commandForLogging = '';
    let argsForLogging: string[] = [];
    const connectTimeoutMs = 30000;

    // Create MCP client before transport connect so streamable HTTP OAuth retries
    // can reuse the same client instance across the initial unauthorized response
    // and the authenticated reconnect.
    const client = new Client(
      {
        name: 'york-ie',
        version: '0.1.0',
      },
      {
        capabilities: {},
        versionNegotiation: {
          mode: 'auto',
        },
      }
    );

    if (config.type === 'stdio') {
      if (!config.command) {
        throw new Error(`STDIO server ${config.name} requires a command`);
      }

      let command = config.command;
      // Resolve path placeholders for presets
      let args = config.args || [];

      // Auto-migrate old configs: if using 'npx -y tsx' with built-in MCP servers, switch to 'node'
      const isBuiltinServer =
        config.name === 'GUI_Operate' ||
        config.name === 'GUI Operate' ||
        config.name === 'Software_Development' ||
        config.name === 'Software Development' ||
        config.name === 'Slack' ||
        config.name === 'Gmail' ||
        config.name === 'Google Drive' ||
        config.name === DEFAULT_GOOGLE_CALENDAR_MCP_NAME;
      const isOldConfig =
        (command === 'npx' || command.endsWith('/npx')) &&
        args.includes('-y') &&
        args.includes('tsx');

      if (isBuiltinServer && isOldConfig && app.isPackaged) {
        log(`[MCPManager] Auto-migrating ${config.name} from npx/tsx to node (production mode)`);

        // Get bundled node path
        const bundledNode = this.getBundledNodePath();
        if (bundledNode) {
          command = bundledNode.node;
          // Remove '-y', 'tsx' from args, keep only the script path
          args = args.filter((arg) => arg !== '-y' && arg !== 'tsx');
          log(`[MCPManager] Updated command: ${command} ${args.join(' ')}`);
        }
      }

      args = args.map((arg) => {
        // Software Development server path
        if (arg === '{SOFTWARE_DEV_SERVER_PATH}') {
          return this.getSoftwareDevServerPath();
        }
        // GUI Operate server path
        if (arg === '{GUI_OPERATE_SERVER_PATH}') {
          return this.getGuiOperateServerPath();
        }
        if (arg === '{SLACK_CONNECTOR_SERVER_PATH}') {
          return this.getMcpServerPath('slack-connector-server.ts');
        }
        if (arg === '{GMAIL_CONNECTOR_SERVER_PATH}') {
          return this.getMcpServerPath('gmail-connector-server.ts');
        }
        if (arg === '{GOOGLE_DRIVE_CONNECTOR_SERVER_PATH}') {
          return this.getMcpServerPath('google-drive-connector-server.ts');
        }
        if (arg === '{GOOGLE_CALENDAR_CONNECTOR_SERVER_PATH}') {
          return this.getMcpServerPath('google-calendar-connector-server.ts');
        }
        return arg;
      });

      // Launchpad: Cognito id JWT (email in payload). Pulse: Hub Cognito access JWT.
      // mcp-remote freezes the Authorization header at spawn; track it so tool
      // calls can reconnect when the session JWT rotates/expires.
      if (isRndPulseMcpServerConfig(config)) {
        const injected = await injectCognitoAuthHeader(args, { kind: 'pulse' });
        args = injected.args;
        if (injected.bearerToken) {
          this.cognitoBearerTokensByServerId.set(config.id, injected.bearerToken);
        }
        log('[MCPManager] Injected Cognito access-token Authorization header for R&D Pulse MCP');
      } else if (isLaunchpadMcpServerConfig(config)) {
        const injected = await injectCognitoAuthHeader(args, { kind: 'launchpad' });
        args = injected.args;
        if (injected.bearerToken) {
          this.cognitoBearerTokensByServerId.set(config.id, injected.bearerToken);
        }
        log('[MCPManager] Injected Cognito id-token Authorization header for Launchpad MCP');
      }

      // Dev guard: running TypeScript directly with `node` will fail (no TS loader).
      // We expect built-in servers to be bundled into dist-mcp/*.js in development.
      if (!app.isPackaged && isBuiltinServer) {
        const cmdBase = path.basename(command).toLowerCase();
        const isNodeCmd = cmdBase === 'node' || cmdBase === 'node.exe';
        const tsScript = args.find((a) => typeof a === 'string' && a.endsWith('.ts'));
        if (isNodeCmd && tsScript) {
          throw new Error(
            `[MCPManager] Development config is trying to run a TypeScript MCP server with node:\n` +
              `  ${command} ${args.join(' ')}\n\n` +
              `Fix:\n` +
              `- Run: npm run build:mcp (or restart npm run dev, which should run it)\n` +
              `- Or change this server command to: npx -y tsx <server.ts>\n`
          );
        }
      }

      // Get environment variables before resolving npx so Windows can prefer a
      // real system npx.cmd later in PATH over the prepended bundled runtime.
      const extraConnectorEnv: Record<string, string> = {};
      const connectorId = getConnectorIdForServer(config);
      if (connectorId) {
        const tokenRecord = await connectorManager.ensureFreshAccessToken(connectorId);
        if (connectorId === 'slack') {
          if (!isSlackUserToken(tokenRecord.accessToken)) {
            throw new Error(
              'Slack connector requires a Slack user token. Disconnect and reconnect Slack.'
            );
          }
          extraConnectorEnv.SLACK_USER_TOKEN = tokenRecord.accessToken;
          if (tokenRecord.accountEmail) {
            extraConnectorEnv.SLACK_ACCOUNT_EMAIL = tokenRecord.accountEmail;
          }
        } else {
          extraConnectorEnv.GOOGLE_ACCESS_TOKEN = tokenRecord.accessToken;
          if (tokenRecord.accountEmail) {
            extraConnectorEnv.GOOGLE_ACCOUNT_EMAIL = tokenRecord.accountEmail;
          }
        }
        this.connectorAccessTokensByServerId.set(config.id, tokenRecord.accessToken);
      }

      // Hub usage ingest for GUI Operate vision LLM calls (MCP subprocess has no Electron session).
      const isGuiOperateServer =
        config.name === 'GUI_Operate' ||
        config.name === 'GUI Operate' ||
        config.id === 'gui-operate';
      if (isGuiOperateServer) {
        try {
          const authHeader = await getPulseCognitoBearerAuthHeader();
          const bearer = extractBearerTokenFromAuthHeader(authHeader);
          if (bearer) {
            extraConnectorEnv.YORK_HUB_ACCESS_TOKEN = bearer;
          }
          const { authConfig } = await import('../../shared/auth-config');
          if (authConfig.hubApiUrl) {
            extraConnectorEnv.YORK_HUB_API_URL = authConfig.hubApiUrl;
          }
        } catch (hubEnvErr) {
          logWarn(
            '[MCPManager] Could not inject Hub usage auth for GUI Operate:',
            hubEnvErr instanceof Error ? hubEnvErr.message : hubEnvErr
          );
        }
      }

      const env = await this.getEnhancedEnv({ ...(config.env || {}), ...extraConnectorEnv });

      // If command is 'npx', resolve the concrete executable path now.
      if (command === 'npx' || command.endsWith('/npx')) {
        command = await this.resolvePreferredNpxPath(env.PATH);
      }

      // Windows: resolve bare commands (e.g. 'npx', 'node') to their .cmd/.exe equivalents.
      // Without this, spawn with shell:false fails with ENOENT because Windows cannot
      // execute .cmd batch wrappers without the explicit extension.
      if (process.platform === 'win32') {
        const cmdBase = path.basename(command).toLowerCase();
        const winSuffixMap: Record<string, string> = {
          npx: '.cmd',
          npm: '.cmd',
          yarn: '.cmd',
          pnpm: '.cmd',
          tsx: '.cmd',
          'ts-node': '.cmd',
          node: '.exe',
        };
        // Only touch bare commands (no directory separator, no existing extension)
        if (winSuffixMap[cmdBase] && command === cmdBase) {
          command = command + winSuffixMap[cmdBase];
          log(`[MCPManager] Windows: resolved bare command '${cmdBase}' to '${command}'`);
        }
      }

      // Store for error logging
      commandForLogging = command;
      argsForLogging = redactArgsForLogging(args);

      log('[MCPManager] Server auth env summary', {
        server: config.name,
        OPENAI_API_KEY: env.OPENAI_API_KEY?.trim() ? 'set' : 'unset',
        OPENAI_BASE_URL: env.OPENAI_BASE_URL || '(unset)',
        OPENAI_MODEL: env.OPENAI_MODEL || '(unset)',
        OPENAI_ACCOUNT_ID: env.OPENAI_ACCOUNT_ID?.trim() ? 'set' : 'unset',
        ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY?.trim() ? 'set' : 'unset',
        ANTHROPIC_AUTH_TOKEN: env.ANTHROPIC_AUTH_TOKEN?.trim() ? 'set' : 'unset',
      });

      // In production, set NODE_PATH to include unpacked node_modules
      if (app.isPackaged && isBuiltinServer) {
        const unpackedNodeModules = path.join(
          process.resourcesPath || '',
          'app.asar.unpacked',
          'node_modules'
        );
        const asarNodeModules = path.join(process.resourcesPath || '', 'app.asar', 'node_modules');

        // Add both paths to NODE_PATH (unpacked takes priority)
        const nodePaths = [unpackedNodeModules, asarNodeModules];

        env.NODE_PATH = nodePaths.join(path.delimiter);
        log(`[MCPManager] Set NODE_PATH for MCP server: ${env.NODE_PATH}`);

        // Pass resourcesPath to MCP servers so they can reliably locate bundled tools/resources
        // (Node processes spawned from bundled Node.js do not have process.resourcesPath)
        env.YORK_IE_RESOURCES_PATH = process.resourcesPath || '';
      }

      log(`[MCPManager] Creating STDIO transport: ${command} ${argsForLogging.join(' ')}`);
      log(`[MCPManager] Environment variables: ${Object.keys(env).length} vars`);
      log(`[MCPManager] PATH: ${env.PATH?.substring(0, 200)}...`);
      log(`[MCPManager] HOME: ${env.HOME}`);
      log(`[MCPManager] NODE_PATH: ${env.NODE_PATH || '(not set)'}`);

      // Test if npx can be executed with the current environment (only when command is npx)
      const isNpxCommand =
        path.basename(command).toLowerCase() === 'npx' ||
        path.basename(command).toLowerCase() === 'npx.cmd';
      if (isNpxCommand) {
        try {
          // On Windows, .cmd files (like npx.cmd) cannot be launched with execFile().
          // Use exec() via shell to handle both .cmd and direct executables.
          const { exec } = await import('child_process');
          const { promisify } = await import('util');
          const execAsync = promisify(exec);

          const quotedCmd = command.includes(' ') ? `"${command}"` : command;
          log(`[MCPManager] Testing npx execution: ${quotedCmd} --version`);
          const testResult = await execAsync(`${quotedCmd} --version`, {
            timeout: 5000,
            env: env,
          });
          log(`[MCPManager] npx test successful: ${testResult.stdout.trim()}`);
        } catch (testError: unknown) {
          const errorMsg = testError instanceof Error ? testError.message : String(testError);
          logError(`[MCPManager] npx test failed: ${errorMsg}`);
          if (
            testError instanceof Error &&
            (testError as NodeJS.ErrnoException & { stderr?: string }).stderr
          ) {
            logError(
              `[MCPManager] npx test stderr: ${(testError as NodeJS.ErrnoException & { stderr?: string }).stderr}`
            );
          }
          // Log warning but do not throw — the real transport spawn may still succeed,
          // and on Windows .cmd resolution can behave differently between exec and spawn.
          logError(
            `[MCPManager] npx pre-check failed. The connection attempt will proceed but may fail.`
          );
        }
      }

      // Create STDIO transport - it will spawn the process internally.
      // Pipe stderr so mcp-remote SSE idle disconnects don't inherit into the app console.
      const stdioTransport = new StdioClientTransport({
        command,
        args,
        env,
        cwd: config.cwd || undefined,
        stderr: 'pipe',
      });
      transport = stdioTransport;

      // Attach before connect(): SDK exposes a PassThrough immediately when stderr is piped.
      const stderrStream = stdioTransport.stderr;
      if (stderrStream) {
        stderrStream.on('data', (data: Buffer) => {
          try {
            const message = data.toString().trim();
            if (message) {
              logMcpServerStderr(message);
            }
          } catch (error) {
            logError('[MCPManager] Error processing MCP server stderr:', error);
          }
        });
      }

      log(`[MCPManager] STDIO transport created successfully`);
    } else if (config.type === 'sse') {
      if (!config.url) {
        throw new Error(`SSE server ${config.name} requires a URL`);
      }

      let sseUrl: URL;
      try {
        sseUrl = new URL(config.url);
      } catch {
        throw new Error(`SSE server ${config.name} has a malformed URL: "${config.url}"`);
      }

      // Create SSE transport — headers must be passed via requestInit, not as a raw dict
      transport = new SSEClientTransport(sseUrl, { requestInit: { headers: config.headers } });
    } else if (config.type === 'streamable-http') {
      if (!config.url) {
        throw new Error(`Streamable HTTP server ${config.name} requires a URL`);
      }

      log(`[MCPManager] Creating Streamable HTTP transport: ${config.url}`);

      let httpUrl: URL;
      try {
        httpUrl = new URL(config.url);
      } catch {
        throw new Error(
          `Streamable HTTP server ${config.name} has a malformed URL: "${config.url}"`
        );
      }

      // Create Streamable HTTP transport
      const requestInit: RequestInit = {};
      const headers: Record<string, string> = { ...(config.headers ?? {}) };

      // Hub: silent hub-consent with Cognito session → Hub MCP bearer (not Cognito JWT directly)
      if (isHubMcpServerConfig(config)) {
        try {
          const hubHeaders = await getHubMcpAuthHeaders();
          Object.assign(headers, hubHeaders);
          log('[MCPManager] Injected Hub MCP session Authorization header (silent hub-consent)');
        } catch (error) {
          clearHubMcpAuthCache();
          throw error;
        }
      }

      if (Object.keys(headers).length > 0) {
        requestInit.headers = headers;
      }

      const githubRemote = isGithubRemoteMcpUrl(config.url);
      if (githubRemote && !headers.Authorization) {
        const githubToken = await resolveGithubMcpAccessToken();
        if (githubToken) {
          headers.Authorization = `Bearer ${githubToken}`;
          requestInit.headers = headers;
          log('[MCPManager] Using a GitHub access token for the GitHub MCP connector');
        }
      }

      if (isHubMcpServerConfig(config)) {
        const connectHub = async (authHeaders: Record<string, string>) => {
          const hubRequestInit: RequestInit = {
            ...requestInit,
            headers: { ...headers, ...authHeaders },
          };
          const hubTransport = new StreamableHTTPClientTransport(httpUrl, {
            requestInit: hubRequestInit,
          });
          await this.connectClientWithTimeout(client, hubTransport, connectTimeoutMs);
          return hubTransport;
        };

        try {
          transport = await connectHub(headers);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (/invalid_token|unauthorized|401/i.test(message)) {
            logWarn(
              '[MCPManager] Hub MCP token rejected; clearing cache and retrying silent consent'
            );
            clearHubMcpAuthCache();
            const retryHeaders = await getHubMcpAuthHeaders();
            Object.assign(headers, retryHeaders);
            transport = await connectHub(headers);
          } else {
            throw error;
          }
        }
      } else if (githubRemote && headers.Authorization) {
        const githubTransport = new StreamableHTTPClientTransport(httpUrl, { requestInit });
        await this.connectClientWithTimeout(client, githubTransport, connectTimeoutMs);
        transport = githubTransport;
      } else if (githubRemote && !githubOAuthStaticClient()) {
        throw new McpOAuthSetupError(githubMcpSignInHelp());
      } else {
        const authProvider = this.getOrCreateStreamableHttpOAuthProvider(config);
        const skipIssuerMetadataValidation = shouldSkipAtlassianOAuthIssuerValidation(config.url);
        if (skipIssuerMetadataValidation) {
          logWarn(
            `[MCPManager] Skipping OAuth issuer metadata validation for ${config.name} ` +
              '(Atlassian authv2 RFC 8414 §3.3 mismatch workaround)'
          );
        }
        transport = await connectWithOAuthRetry<StreamableHTTPClientTransport>({
          connect: async (streamableTransport: StreamableHTTPClientTransport) => {
            await this.connectClientWithTimeout(client, streamableTransport, connectTimeoutMs);
          },
          createTransport: (provider) =>
            new StreamableHTTPClientTransport(httpUrl, {
              authProvider: provider,
              requestInit,
              ...(githubRemote ? { fetch: createGithubBackendTokenFetch() } : {}),
              ...(skipIssuerMetadataValidation ? { skipIssuerMetadataValidation: true } : {}),
            }),
          interactiveOAuth: this.pendingInteractiveOAuth.has(config.id),
          provider: authProvider,
        });
      }
    } else {
      throw new Error(`Unsupported transport type: ${config.type}`);
    }

    log(`[MCPManager] MCP client created, attempting to connect...`);

    try {
      if (config.type !== 'streamable-http') {
        await this.connectClientWithTimeout(client, transport, connectTimeoutMs);
      }
      log(`[MCPManager] Client.connect() completed successfully`);

      // After connect(), the STDIO transport has spawned the child process.
      // Register process listeners now so _process is guaranteed to exist.
      if (config.type === 'stdio') {
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const transportAny = transport as any;
          if (transportAny._process) {
            const childProcess = transportAny._process;
            log(`[MCPManager] MCP server process spawned with PID: ${childProcess.pid}`);

            this.stdioChildProcesses.set(config.id, childProcess);

            // Unref so a graceful disconnect is not blocked; prepareForAppQuit SIGKILLs these.
            childProcess.unref();

            // NOTE: Do NOT attach a 'data' listener to process.stdout here.
            // The StdioClientTransport owns stdout as its JSON-RPC channel; a competing
            // listener would consume bytes and corrupt the protocol framing.
            // stderr is already attached on the transport PassThrough before connect().

            // Listen to process exit
            childProcess.on('exit', (code: number, signal: string) => {
              this.stdioChildProcesses.delete(config.id);
              if (code !== null && code !== 0) {
                logError(`[MCPManager] MCP server process exited with code ${code}`);
              } else if (signal) {
                logError(`[MCPManager] MCP server process killed with signal ${signal}`);
              } else {
                log(`[MCPManager] MCP server process exited normally`);
              }
            });

            childProcess.on('error', (error: Error) => {
              logError(`[MCPManager] MCP server process error: ${error.message}`);
              logError(`[MCPManager] Error stack: ${error.stack}`);
            });
          } else {
            logWarn(`[MCPManager] transport._process is not set after connect`);
          }
        } catch (e: unknown) {
          logWarn(
            `[MCPManager] Could not attach to MCP server process for logging: ${e instanceof Error ? e.message : String(e)}`
          );
        }
      }
    } catch (error: unknown) {
      logError(`[MCPManager] Client.connect() failed:`, error);
      const connErr = error as { code?: unknown; name?: unknown; message?: unknown };
      logError(
        `[MCPManager] Error details - code: ${connErr.code}, name: ${connErr.name}, message: ${connErr.message}`
      );

      // Try to get more details from the transport
      if (config.type === 'stdio' && commandForLogging) {
        logError(`[MCPManager] STDIO transport may have failed to spawn process or communicate`);
        logError(`[MCPManager] Command was: ${commandForLogging} ${argsForLogging.join(' ')}`);
      }

      try {
        await transport.close();
      } catch {
        /* ignore close error */
      }
      throw error;
    }

    // Store client and transport
    this.clients.set(config.id, client);
    this.transports.set(config.id, transport);

    log(`[MCPManager] Connected to ${config.name}`);

    // Chrome DevTools MCP: do not launch Chrome here. Start it lazily on the
    // first Chrome tool call so app/session load does not open a blank window.
  }

  private async connectClientWithTimeout(
    client: Client,
    transport: MCPTransport,
    timeoutMs: number
  ): Promise<void> {
    const connectPromise = client.connect(transport);
    let connectTimeoutId: ReturnType<typeof setTimeout>;
    const connectTimeoutPromise = new Promise<never>((_, reject) => {
      connectTimeoutId = setTimeout(
        () => reject(new Error(`MCP server connection timed out after ${timeoutMs / 1000}s`)),
        timeoutMs
      );
    });

    try {
      await Promise.race([connectPromise, connectTimeoutPromise]);
      clearTimeout(connectTimeoutId!);
    } catch (error) {
      clearTimeout(connectTimeoutId!);
      // Prevent UnhandledPromiseRejection from the orphaned connectPromise
      // when timeout wins the race and transport is closed beneath it.
      connectPromise.catch(() => {});
      throw error;
    }
  }

  private getOrCreateStreamableHttpOAuthProvider(
    config: MCPServerConfig
  ): OpenCoworkMcpOAuthProvider {
    if (!config.url) {
      throw new Error(`Streamable HTTP server ${config.name} requires a URL`);
    }

    const existing = this.oauthProviders.get(config.id);
    if (existing && existing.serverUrl === config.url) {
      return existing.provider;
    }

    const shareKey = isShareableAtlassianRemoteMcpServer(config)
      ? normalizeAtlassianMcpShareUrl(config.url)
      : null;

    if (shareKey) {
      for (const [id, entry] of this.oauthProviders) {
        if (id === config.id) continue;
        const sibling = this.serverConfigs.get(id);
        if (
          !sibling?.url ||
          !isShareableAtlassianRemoteMcpServer(sibling) ||
          normalizeAtlassianMcpShareUrl(sibling.url) !== shareKey
        ) {
          continue;
        }
        this.oauthProviders.set(config.id, entry);
        return entry.provider;
      }
    }

    let persisted = mcpOAuthStore.load(config.id, config.url);
    if (!persisted && shareKey) {
      for (const [id, sibling] of this.serverConfigs) {
        if (id === config.id || !sibling.url || !isShareableAtlassianRemoteMcpServer(sibling)) {
          continue;
        }
        if (normalizeAtlassianMcpShareUrl(sibling.url) !== shareKey) continue;
        persisted = mcpOAuthStore.load(id, config.url);
        if (persisted) break;
      }
    }

    const provider = new OpenCoworkMcpOAuthProvider({
      openExternal: async (url) => {
        // Defense in depth: only open the browser for user-initiated connects.
        // Shared Atlassian providers may be keyed under a sibling id.
        // `provider` is closed over and only read after construction finishes.
        const interactiveAllowed =
          this.pendingInteractiveOAuth.has(config.id) ||
          [...this.oauthProviders.entries()].some(
            ([id, entry]) => entry.provider === provider && this.pendingInteractiveOAuth.has(id)
          );
        if (!interactiveAllowed) {
          throw new McpOAuthInteractionRequiredError(
            `MCP OAuth authorization for ${config.name} requires user action. Connect this server from Settings.`
          );
        }
        await this.openMcpAuthorizationUrl(config.name, url);
      },
      onPersist: (record) => {
        mcpOAuthStore.save(config.id, record);
        if (!shareKey) return;
        for (const [id, sibling] of this.serverConfigs) {
          if (id === config.id || !sibling.url || !isShareableAtlassianRemoteMcpServer(sibling)) {
            continue;
          }
          if (normalizeAtlassianMcpShareUrl(sibling.url) !== shareKey) continue;
          mcpOAuthStore.save(id, record);
        }
      },
      persisted: persisted ?? undefined,
      serverUrl: config.url,
      staticClient: isGithubRemoteMcpUrl(config.url) ? githubOAuthStaticClient() : undefined,
    });

    this.oauthProviders.set(config.id, {
      provider,
      serverUrl: config.url,
    });

    return provider;
  }

  private async openMcpAuthorizationUrl(serverName: string, url: string): Promise<void> {
    const parsedUrl = new URL(url);
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      throw new Error(
        `MCP OAuth authorization URL for ${serverName} uses unsupported protocol: ${parsedUrl.protocol}`
      );
    }

    log(`[MCPManager] Opening MCP OAuth authorization for ${serverName}: ${parsedUrl.origin}`);
    await shell.openExternal(parsedUrl.toString());
  }

  /**
   * Check if Chrome debugging port is accessible
   */
  private async isChromeDebugPortReady(): Promise<boolean> {
    try {
      log(`[MCPManager] Checking Chrome debug port: http://localhost:9222/json/version`);
      const response = await fetch('http://localhost:9222/json/version', {
        signal: AbortSignal.timeout(2000),
      });

      if (response.ok) {
        const data = await response.json();
        log(`[MCPManager] Chrome debug port response: ${JSON.stringify(data)}`);
        return true;
      } else {
        log(`[MCPManager] Chrome debug port returned status: ${response.status}`);
        return false;
      }
    } catch (error: unknown) {
      log(
        `[MCPManager] Chrome debug port check failed: ${error instanceof Error ? error.message : String(error)}`
      );
      return false;
    }
  }

  /**
   * Wait for Chrome debugging port to become ready with retries
   */
  private async waitForChromeDebugPort(
    maxRetries: number = 15,
    delayMs: number = 1000
  ): Promise<boolean> {
    log(`[MCPManager] Waiting for Chrome debug port (max ${maxRetries} retries)...`);

    for (let i = 0; i < maxRetries; i++) {
      const isReady = await this.isChromeDebugPortReady();
      if (isReady) {
        log(`[MCPManager] Chrome debug port ready ✓ (attempt ${i + 1})`);
        return true;
      }

      if (i < maxRetries - 1) {
        log(`[MCPManager] Port not ready, retrying in ${delayMs}ms... (${i + 1}/${maxRetries})`);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    logWarn(`[MCPManager] Chrome debug port not ready after ${maxRetries} attempts`);
    return false;
  }

  /**
   * Ensure Chrome debug browser is ready, once per connected Chrome MCP server.
   * Called from callTool (lazy), not from MCP connect, so a blank Chrome window
   * only appears when the agent actually uses a Chrome tool.
   */
  private async ensureChromeReadyOnce(
    serverId: string,
    serverName: string,
    client: Client
  ): Promise<void> {
    if (this.chromeReadyServerIds.has(serverId)) {
      return;
    }

    const inFlight = this.chromeReadyInFlight.get(serverId);
    if (inFlight) {
      await inFlight;
      return;
    }

    const readyPromise = this.ensureChromeReady(serverId, serverName, client)
      .then(() => {
        this.chromeReadyServerIds.add(serverId);
      })
      .finally(() => {
        this.chromeReadyInFlight.delete(serverId);
      });

    this.chromeReadyInFlight.set(serverId, readyPromise);
    await readyPromise;
  }

  /**
   * Ensure Chrome is ready by checking connection and auto-starting if needed
   * This prevents the first tool call from failing with connection errors
   *
   * Logic:
   * 1. Check if port 9222 is accessible
   * 2. If yes, use existing Chrome instance
   * 3. If no, start a new Chrome instance with debugging enabled
   */
  private async ensureChromeReady(
    _serverId: string,
    serverName: string,
    client: Client
  ): Promise<void> {
    log(`[MCPManager] Ensuring Chrome is ready for ${serverName}...`);

    // Step 1: Check if debugging port is accessible
    log(`[MCPManager] Step 1: Checking if Chrome debug port 9222 is accessible...`);
    const portReady = await this.isChromeDebugPortReady();

    if (portReady) {
      log(`[MCPManager] ✓ Chrome debug port (9222) is accessible`);

      // Verify tool connection works
      log(`[MCPManager] Verifying MCP tool connection with list_pages...`);
      try {
        const result = await client.callTool({
          name: 'list_pages',
          arguments: {},
        });
        log(`[MCPManager] ✓ Chrome connected successfully, using existing instance`);
        log(`[MCPManager] list_pages result:`, result);
        return;
      } catch (error: unknown) {
        logWarn(`[MCPManager] ⚠️ Port accessible but tool call failed`);
        const chromeErr = error as { code?: unknown; message?: unknown };
        logWarn(`[MCPManager] Error code: ${chromeErr.code}, message: ${chromeErr.message}`);
        log(`[MCPManager] Will try to start new Chrome instance...`);
      }
    } else {
      log(`[MCPManager] ✗ Chrome debug port (9222) not accessible`);
      log(`[MCPManager] Will start new Chrome instance with debugging enabled...`);
    }

    // Step 2: Start Chrome with remote debugging
    log(`[MCPManager] Step 2: Starting Chrome with remote debugging...`);
    try {
      await this.startChromeWithDebugging();
      log(`[MCPManager] Chrome start command executed`);

      // Wait for Chrome debugging port to become ready
      log(`[MCPManager] Step 3: Waiting for Chrome debug port to become ready...`);
      const portBecameReady = await this.waitForChromeDebugPort(15, 1000);

      if (!portBecameReady) {
        logError(`[MCPManager] ❌ Chrome debug port did not become ready after 15 seconds`);
        logError(`[MCPManager] Possible reasons:`);
        logError(`[MCPManager]   1. Chrome failed to start`);
        logError(`[MCPManager]   2. Another process is using port 9222`);
        logError(`[MCPManager]   3. Firewall blocking the port`);
        throw new Error(
          'Chrome browser is not ready, cannot perform this operation: debug port did not become ready'
        );
      }

      log(`[MCPManager] ✓ Chrome debug port is now ready`);

      // Verify tool connection
      log(`[MCPManager] Step 4: Verifying MCP tool connection...`);
      for (let i = 0; i < 5; i++) {
        try {
          const result = await client.callTool({
            name: 'list_pages',
            arguments: {},
          });
          log(`[MCPManager] ✓ Chrome MCP connection verified successfully!`);
          log(`[MCPManager] list_pages result:`, result);
          return;
        } catch (verifyError: unknown) {
          const ve = verifyError as { code?: unknown; message?: unknown };
          if (i < 4) {
            log(`[MCPManager] Connection verification attempt ${i + 1}/5 failed, retrying...`);
            log(`[MCPManager] Error: ${ve.message}`);
            await new Promise((resolve) => setTimeout(resolve, 1000));
          } else {
            logError(
              `[MCPManager] ❌ Chrome started but MCP connection verification failed after 5 attempts`
            );
            logError(`[MCPManager] Last error code: ${ve.code}, message: ${ve.message}`);
            logError(`[MCPManager] The chrome-devtools-mcp server may not be working correctly`);
            throw new Error(
              'Chrome browser is not ready, cannot perform this operation: MCP connection verification failed after 5 attempts'
            );
          }
        }
      }
    } catch (startError: unknown) {
      logError(`[MCPManager] ❌ Failed to start Chrome with debugging`);
      const startErrMsg = startError instanceof Error ? startError.message : String(startError);
      logError(`[MCPManager] Error: ${startErrMsg}`);
      throw new Error(`Chrome browser is not ready, cannot perform this operation: ${startErrMsg}`);
    }
  }

  /**
   * Get Chrome user data directory for remote debugging
   * Chrome 136+ requires --user-data-dir for remote debugging to work properly
   */
  private getChromeUserDataDir(): string {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');
    // Use userData so the debug profile survives reboots and isn't wiped by OS temp-dir cleanup
    return path.join(app.getPath('userData'), 'chrome-mcp-debug');
  }

  /**
   * Start Chrome with remote debugging enabled on port 9222
   * Following official guide: https://github.com/ChromeDevTools/chrome-devtools-mcp
   *
   * Key requirements:
   * 1. Must use --user-data-dir (Chrome 136+ requirement)
   * 2. Must use --remote-debugging-port=9222
   */
  private async startChromeWithDebugging(): Promise<void> {
    const { spawn } = await import('child_process');
    const os = await import('os');

    const platform = os.platform();
    const userDataDir = this.getChromeUserDataDir();

    log(`[MCPManager] Platform: ${platform}`);
    log(`[MCPManager] User data dir: ${userDataDir}`);

    // Chrome 136+ requires --user-data-dir for remote debugging
    // Without it, --remote-debugging-port may be ignored

    const chromeArgs = [
      '--remote-debugging-port=9222',
      '--user-data-dir=' + userDataDir,
      '--no-first-run',
      '--no-default-browser-check',
      '--new-window',
      'about:blank',
    ];

    let chromePath: string;
    if (platform === 'darwin') {
      chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    } else if (platform === 'win32') {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const fs = require('fs');
      // Chrome can be installed in per-user (%LOCALAPPDATA%) or system-wide locations
      const candidates = [
        path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(
          process.env['PROGRAMFILES'] || 'C:\\Program Files',
          'Google',
          'Chrome',
          'Application',
          'chrome.exe'
        ),
        path.join(
          process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)',
          'Google',
          'Chrome',
          'Application',
          'chrome.exe'
        ),
      ];
      chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'; // fallback
      for (const candidate of candidates) {
        if (candidate && fs.existsSync(candidate)) {
          chromePath = candidate;
          break;
        }
      }
    } else {
      chromePath = 'google-chrome';
    }

    log(`[MCPManager] Chrome path: ${chromePath}`);
    log(`[MCPManager] Chrome args: ${JSON.stringify(chromeArgs)}`);

    try {
      const chromeProcess = spawn(chromePath, chromeArgs, {
        detached: true,
        stdio: 'ignore',
      });
      chromeProcess.unref();

      log(`[MCPManager] Chrome spawned successfully`);
    } catch (error: unknown) {
      // ENOENT means the Chrome executable was not found — re-throw so the caller knows
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(
          `Chrome executable not found at: ${chromePath}. Please install Google Chrome.`
        );
      }
      logWarn(`[MCPManager] Chrome startup command completed with warning`);
      logWarn(
        `[MCPManager] Error message: ${error instanceof Error ? error.message : String(error)}`
      );
      const spawnErr = error as { stdout?: string; stderr?: string };
      if (spawnErr.stdout) {
        log(`[MCPManager] stdout: ${spawnErr.stdout}`);
      }
      if (spawnErr.stderr) {
        log(`[MCPManager] stderr: ${spawnErr.stderr}`);
      }
    }
  }

  /**
   * Disconnect from a specific server
   */
  async disconnectServer(
    serverId: string,
    options?: { cancelRetry?: boolean; preserveStatus?: boolean; forceCloseShared?: boolean }
  ): Promise<void> {
    if (options?.cancelRetry !== false) {
      this.cancelConnectRetry(serverId);
    }

    const config = this.serverConfigs.get(serverId);
    const shareKey =
      config && isShareableAtlassianRemoteMcpServer(config) && config.url
        ? normalizeAtlassianMcpShareUrl(config.url)
        : null;
    const owners = shareKey ? this.sharedAtlassianOwners.get(shareKey) : undefined;
    const forceCloseShared = options?.forceCloseShared === true;

    let skipClientClose = false;
    if (shareKey && owners?.has(serverId) && !forceCloseShared) {
      owners.delete(serverId);
      if (owners.size > 0) {
        // Sibling still using the shared client — drop this alias only.
        skipClientClose = true;
        this.clients.delete(serverId);
        this.transports.delete(serverId);
        this.oauthProviders.delete(serverId);
        log(
          `[MCPManager] Detached ${serverId} from shared Atlassian client (${owners.size} owner(s) remain)`
        );
      } else {
        this.sharedAtlassianOwners.delete(shareKey);
      }
    } else if (shareKey && owners && forceCloseShared) {
      // Tear down the shared transport for all catalog rows on this URL.
      for (const ownerId of [...owners]) {
        if (ownerId === serverId) continue;
        this.clients.delete(ownerId);
        this.transports.delete(ownerId);
        this.oauthProviders.delete(ownerId);
        for (const [toolName, tool] of this.tools.entries()) {
          if (tool.serverId === ownerId) {
            this.tools.delete(toolName);
          }
        }
        if (!options?.preserveStatus) {
          this.connectionStatus.delete(ownerId);
        }
      }
      this.sharedAtlassianOwners.delete(shareKey);
    }

    if (!skipClientClose) {
      const client = this.clients.get(serverId);
      const transport = this.transports.get(serverId);

      if (client) {
        try {
          await client.close();
        } catch (error) {
          logError(`[MCPManager] Error closing client for ${serverId}:`, error);
        }
        this.clients.delete(serverId);
      }

      if (transport) {
        try {
          await transport.close();
        } catch (error) {
          logError(`[MCPManager] Error closing transport for ${serverId}:`, error);
        }
        this.transports.delete(serverId);
      }
    }

    // Remove tools from this server
    const toolsToRemove: string[] = [];
    for (const [toolName, tool] of this.tools.entries()) {
      if (tool.serverId === serverId) {
        toolsToRemove.push(toolName);
      }
    }
    for (const toolName of toolsToRemove) {
      this.tools.delete(toolName);
    }

    const preserveStatus =
      options?.preserveStatus === true || this.reconnectingServers.has(serverId);
    if (!preserveStatus) {
      this.connectionStatus.delete(serverId);
    }
    this.chromeReadyServerIds.delete(serverId);
    this.chromeReadyInFlight.delete(serverId);
    this.connectorAccessTokensByServerId.delete(serverId);
    this.cognitoBearerTokensByServerId.delete(serverId);
    this.stdioChildProcesses.delete(serverId);

    log(`[MCPManager] Disconnected from server ${serverId}`);
  }

  /**
   * Disconnect from all servers
   */
  async disconnectAll(): Promise<void> {
    this.cancelAllConnectRetries();

    const serverIds = Array.from(this.clients.keys());
    for (const serverId of serverIds) {
      await this.disconnectServer(serverId);
    }
  }

  /**
   * Map a raw MCP listTools response into model-facing MCPTool entries.
   */
  private mapListToolsResponseToMcpTools(
    serverId: string,
    config: MCPServerConfig,
    listToolsResult: {
      tools: Tool[];
    }
  ): MCPTool[] {
    let rawTools = listToolsResult.tools;
    const serverNameLower = config.name.trim().toLowerCase();
    if (serverNameLower === DEFAULT_JIRA_MCP_NAME.toLowerCase()) {
      rawTools = filterAtlassianToolsByProduct(rawTools, 'jira');
    } else if (serverNameLower === DEFAULT_CONFLUENCE_MCP_NAME.toLowerCase()) {
      rawTools = filterAtlassianToolsByProduct(rawTools, 'confluence');
    }

    // Sort alphabetically so dedup suffix assignment is deterministic
    // across reconnects (otherwise session history can reference a name
    // that later changes if the server returns tools in a new order).
    const sortedTools = [...rawTools].sort((left, right) => {
      const leftName = left.name || '';
      const rightName = right.name || '';
      if (leftName < rightName) return -1;
      if (leftName > rightName) return 1;
      return 0;
    });

    // OpenAI-compatible providers reject tool names that contain
    // punctuation like dots or colons, so we expose a sanitized
    // model-facing name while preserving the original MCP tool name
    // for the actual call.
    const serverKey = sanitizeMcpToolSegment(config.name, 'server');
    const usedToolNames = new Set<string>();
    return sortedTools.map((tool) => {
      const originalToolName =
        typeof tool.name === 'string' && tool.name.trim().length > 0 ? tool.name : 'tool';
      const sanitizedToolName = sanitizeMcpToolSegment(originalToolName, 'tool');
      const prefixedName = createUniqueMcpToolName(
        `mcp__${serverKey}__${sanitizedToolName}`,
        usedToolNames
      );
      return {
        name: prefixedName,
        originalName: originalToolName,
        description: tool.description || '',
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        toolDefinition: tool,
        serverId,
        serverName: config.name,
      } satisfies MCPTool;
    });
  }

  /**
   * Fetch tools from a single connected server (single listTools attempt).
   */
  private async fetchToolsFromServer(
    serverId: string,
    client: Client
  ): Promise<RefreshToolsResult> {
    const config = this.serverConfigs.get(serverId);
    if (!config) {
      return { kind: 'success', serverId, tools: [] };
    }

    const timeoutMs = MCP_LIST_TOOLS_TIMEOUT_MS;
    log(`[MCPManager] Fetching tools from ${config.name} (timeout: ${timeoutMs}ms)...`);

    try {
      const listToolsResult = await raceWithTimeout(
        client.listTools(),
        timeoutMs,
        `listTools timeout after ${timeoutMs}ms`
      );

      log(`[MCPManager] Raw tools from ${config.name}:`, listToolsResult);
      const tools = this.mapListToolsResponseToMcpTools(serverId, config, listToolsResult);
      if (tools.length === 0) {
        return {
          kind: 'error',
          serverId,
          error: new Error(
            `listTools succeeded but returned an empty tools array for ${config.name}`
          ),
        };
      }
      log(`[MCPManager] ✓ Loaded ${tools.length} tools from ${config.name}`);
      return { kind: 'success', serverId, tools };
    } catch (error) {
      return { kind: 'error', serverId, error };
    }
  }

  /**
   * Fetch tools from a server, reconnecting and retrying on reconnectable errors.
   */
  private async fetchToolsFromServerWithReconnectRetry(
    serverId: string,
    initialClient: Client
  ): Promise<RefreshToolsResult> {
    const maxRetries = 2;
    let lastResult: RefreshToolsResult | undefined;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const client = attempt === 0 ? initialClient : this.clients.get(serverId);
      if (!client) {
        return {
          kind: 'error',
          serverId,
          error: new Error(`MCP server not connected: ${serverId}`),
        };
      }

      const result = await this.fetchToolsFromServer(serverId, client);
      if (result.kind === 'success') {
        return result;
      }

      lastResult = result;
      const errMsg = result.error instanceof Error ? result.error.message : String(result.error);

      if (attempt >= maxRetries || !isReconnectableErrorText(errMsg)) {
        return result;
      }

      const config = this.serverConfigs.get(serverId);
      log(
        `[MCPManager] Reconnectable listTools error for ${config?.name ?? serverId}; attempting reconnect (attempt ${attempt + 1}/${maxRetries + 1})...`
      );

      const reconnected = await this.reconnectServer(serverId, { skipRefresh: true });
      if (reconnected) {
        continue;
      }

      logWarn(
        `[MCPManager] Reconnect attempt failed for ${config?.name ?? serverId}, will retry after backoff`
      );
      const delay = Math.min(2000 * Math.pow(1.5, attempt), 10000);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }

    return (
      lastResult ?? {
        kind: 'error',
        serverId,
        error: new Error('Unknown listTools failure'),
      }
    );
  }

  /**
   * Refresh tools from all connected servers with timeout protection
   */
  async refreshTools(): Promise<void> {
    log('[MCPManager] Refreshing tools from all servers');

    const toolResults: RefreshToolsResult[] = await Promise.all(
      Array.from(this.clients.entries()).map(([serverId, client]) =>
        this.fetchToolsFromServerWithReconnectRetry(serverId, client)
      )
    );

    const newTools = new Map<string, MCPTool>();
    const failedServerIds: string[] = [];
    const refreshedServerIds = new Set<string>();

    for (const result of toolResults) {
      if (result.kind === 'success') {
        for (const tool of result.tools) {
          newTools.set(tool.name, tool);
        }
        refreshedServerIds.add(result.serverId);
        const config = this.serverConfigs.get(result.serverId);
        if (config) {
          mcpToolCatalogCache.save(
            result.serverId,
            mcpServerCatalogFingerprint(config),
            result.tools
          );
          this.serversReadyFromCache.add(result.serverId);
        }
        this.connectionStatus.set(result.serverId, 'connected');
        continue;
      }

      const error = result.error;
      const errMsg = error instanceof Error ? error.message : String(error);
      const config = this.serverConfigs.get(result.serverId);
      const serverName = config?.name ?? result.serverId;
      const isEmptyTools =
        errMsg.includes('empty tools array') || /returned an empty tools array/i.test(errMsg);

      if (isEmptyTools) {
        logError(
          `[MCPManager] Server ${serverName} listed 0 tools after connect — treating as failure (${errMsg})`
        );
      } else {
        logError(`[MCPManager] ❌ Error listing tools from ${serverName}:`, errMsg);
      }

      try {
        const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
        if (win) {
          win.webContents.send('server-event', {
            type: 'mcp:tools-refresh-error',
            payload: { serverId: result.serverId, error: errMsg },
          });
        }
      } catch (_notifyErr) {
        // Best-effort notification; logging already happened above
      }

      if (config && config.name.toLowerCase().includes('chrome')) {
        log(`[MCPManager] Chrome server may need reconnection. Trying to refresh...`);
      }

      failedServerIds.push(result.serverId);
    }

    // Keep catalogs for servers that are still connecting, or whose live listTools failed,
    // so a warm cache is not wiped by a partial refresh.
    for (const [toolName, tool] of this.tools.entries()) {
      if (this.serversReadyFromCache.has(tool.serverId) && !refreshedServerIds.has(tool.serverId)) {
        newTools.set(toolName, tool);
      }
    }

    this.tools = newTools; // atomic swap

    for (const serverId of failedServerIds) {
      const config = this.serverConfigs.get(serverId);
      if (config?.enabled && this.serversReadyFromCache.has(serverId)) {
        const kept = [...this.tools.values()].filter((tool) => tool.serverId === serverId);
        await this.disconnectServer(serverId, { preserveStatus: true });
        for (const tool of kept) {
          this.tools.set(tool.name, tool);
        }
        this.connectionStatus.set(serverId, 'connected');
        this.lastConnectError.delete(serverId);
        this.startConnectRetryLoop(config);
        continue;
      }

      await this.disconnectServer(serverId);
      if (config?.enabled) {
        this.startConnectRetryLoop(config);
      } else {
        this.connectionStatus.set(serverId, 'failed');
      }
    }

    log(`[MCPManager] Total tools available: ${this.tools.size}`);
  }

  /**
   * Get all available MCP tools
   */
  getTools(): MCPTool[] {
    return Array.from(this.tools.values());
  }

  /**
   * Get tool by name
   */
  getTool(toolName: string): MCPTool | undefined {
    return this.tools.get(toolName);
  }

  /**
   * Call an MCP tool with timeout and retry
   */
  async callTool(toolName: string, args: Record<string, unknown>): Promise<unknown> {
    const tool = this.tools.get(toolName);
    if (!tool) {
      throw new Error(`MCP tool not found: ${toolName}`);
    }

    const inflightConnect = this.connectInFlight.get(tool.serverId);
    if (inflightConnect && !this.clients.has(tool.serverId)) {
      log(`[MCPManager] Waiting for in-flight connect before calling ${toolName}`);
      try {
        await inflightConnect;
      } catch {
        // Connect already logged the failure; the retry loop below reconnects.
      }
    }

    // Prefer the original MCP tool name when present so sanitized model-facing
    // names can still map back to the true server tool.
    let actualToolName = tool.originalName || toolName;
    if (!tool.originalName && toolName.startsWith('mcp__')) {
      const remainder = toolName.slice('mcp__'.length);
      const separatorIndex = remainder.indexOf('__');
      if (separatorIndex !== -1) {
        actualToolName = remainder.slice(separatorIndex + 2);
      }
    }

    logCtx(`[MCPManager] Calling tool ${actualToolName} on server ${tool.serverName}`);

    const callStartTime = Date.now();
    const maxRetries = 2;
    let lastError: unknown;
    let compatHotReloadTried = false;
    const deadline = Date.now() + MCP_TOOL_CALL_TIMEOUT_MS;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      // Re-lookup tool on every iteration: after reconnect the registry is refreshed
      const currentTool = this.tools.get(toolName) ?? tool;
      try {
        const client = this.clients.get(currentTool.serverId);
        if (!client) {
          throw new Error(`MCP server not connected: ${currentTool.serverId}`);
        }

        const serverConfig = this.serverConfigs.get(currentTool.serverId);
        if (serverConfig && isChromeMcpServerConfig(serverConfig)) {
          await this.ensureChromeReadyOnce(currentTool.serverId, currentTool.serverName, client);
        }

        // Google/Slack MCP children freeze the access token in env at spawn time.
        // LaunchPad/Pulse freeze Cognito JWT in mcp-remote --header at spawn time.
        // Refresh and reconnect when the token rotated so tool calls stay long-lived.
        if (serverConfig) {
          const reconnectedForToken =
            (await this.reconnectConnectorServerIfTokenRotated(
              currentTool.serverId,
              serverConfig
            )) ||
            (await this.reconnectCognitoMcpServerIfTokenRotated(
              currentTool.serverId,
              serverConfig
            ));
          if (reconnectedForToken) {
            continue;
          }
        }

        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) {
          throw new Error(`Tool call timeout after ${MCP_TOOL_CALL_TIMEOUT_MS}ms`);
        }

        const callPromise = client.callTool(
          {
            name: actualToolName,
            arguments: args,
          },
          {
            toolDefinition: currentTool.toolDefinition,
          }
        );
        const result = await raceWithTimeout(
          callPromise,
          remainingMs,
          `Tool call timeout after ${MCP_TOOL_CALL_TIMEOUT_MS}ms`
        );

        const toolErrorMessage = extractStructuredToolErrorMessage(result);
        if (shouldReconnectOnStructuredToolError(toolErrorMessage)) {
          // Some MCP services wrap connection errors in structured results instead of throwing; convert to an exception so the shared reconnect logic can handle them.
          throw new Error(toolErrorMessage);
        }
        if (
          !compatHotReloadTried &&
          shouldHotReloadGuiVisionServer(currentTool.serverName, actualToolName, toolErrorMessage)
        ) {
          compatHotReloadTried = true;
          logWarn(
            `[MCPManager] Detected GUI vision compatibility error (${toolErrorMessage}). Reconnecting server ${currentTool.serverName} and retrying once.`
          );
          const reconnected = await this.reconnectServer(currentTool.serverId);
          if (reconnected) {
            continue;
          }
        }

        logTiming(`MCP tool ${actualToolName}`, callStartTime);
        await maybeIngestConnectorToolResult({
          serverId: currentTool.serverId,
          serverName: currentTool.serverName,
          toolName: actualToolName,
          args,
          result,
        });
        return result;
      } catch (error: unknown) {
        lastError = error;
        const errorMsg = error instanceof Error ? error.message : String(error);
        logCtxError(
          `[MCPManager] Error calling tool ${toolName} (attempt ${attempt + 1}/${maxRetries + 1}):`,
          errorMsg
        );

        if (attempt >= maxRetries) {
          break;
        }

        const lowerErrorMsg = errorMsg.toLowerCase();
        const authFailure = isAuthFailureErrorText(errorMsg);
        const shouldReconnect =
          lowerErrorMsg.includes('mcp server not connected') ||
          lowerErrorMsg.includes('not connected') ||
          lowerErrorMsg.includes('connection closed') ||
          authFailure;

        if (shouldReconnect) {
          log(
            `[MCPManager] Reconnectable MCP error detected for ${currentTool.serverName}; attempting reconnect...`
          );
          const serverConfig = this.serverConfigs.get(currentTool.serverId);
          const connectorId = serverConfig ? getConnectorIdForServer(serverConfig) : null;
          if (connectorId && authFailure) {
            try {
              await connectorManager.ensureFreshAccessToken(connectorId, { forceRefresh: true });
            } catch (refreshError) {
              logWarn(
                `[MCPManager] Forced connector token refresh failed for ${connectorId}:`,
                refreshError
              );
            }
          }
          const reconnected = await this.reconnectServer(currentTool.serverId);
          if (reconnected) {
            continue;
          }
          logWarn(
            `[MCPManager] Reconnect attempt failed for ${currentTool.serverName}, will retry after backoff`
          );
          const delay = Math.min(2000 * Math.pow(1.5, attempt), 10000);
          await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }

        if (errorMsg.includes('timeout')) {
          if (attempt >= maxRetries || deadline - Date.now() <= 0) {
            break;
          }
          log(`[MCPManager] Tool call timeout detected, retrying within shared deadline...`);
          const delay = Math.min(2000 * Math.pow(1.5, attempt), 10000);
          const remainingAfterDelay = deadline - Date.now();
          if (remainingAfterDelay <= 0) {
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, Math.min(delay, remainingAfterDelay)));
          continue;
        }

        // For non-retryable errors, exit retry loop immediately
        break;
      }
    }

    throw lastError;
  }

  /**
   * Connector MCP servers bake access tokens into process env at spawn.
   * When the stored token has been refreshed, restart the child so tool calls
   * keep working past the ~1h Google access-token lifetime.
   */
  private async reconnectConnectorServerIfTokenRotated(
    serverId: string,
    serverConfig: MCPServerConfig
  ): Promise<boolean> {
    const connectorId = getConnectorIdForServer(serverConfig);
    if (!connectorId) {
      return false;
    }

    let freshToken: string;
    try {
      const tokenRecord = await connectorManager.ensureFreshAccessToken(connectorId);
      freshToken = tokenRecord.accessToken;
    } catch (error) {
      logWarn(`[MCPManager] Could not ensure fresh ${connectorId} token before tool call:`, error);
      return false;
    }

    const injected = this.connectorAccessTokensByServerId.get(serverId);
    if (!injected || injected === freshToken) {
      this.connectorAccessTokensByServerId.set(serverId, freshToken);
      return false;
    }

    log(
      `[MCPManager] ${connectorId} access token rotated; reconnecting MCP server ${serverConfig.name}`
    );
    return this.reconnectServer(serverId);
  }

  /**
   * LaunchPad / R&D Pulse use mcp-remote with a Cognito JWT in --header at spawn.
   * App session tokens refresh on their own (~1h Cognito lifetime), but the
   * child keeps the old header until reconnect. Restart when the JWT rotated.
   */
  private async reconnectCognitoMcpServerIfTokenRotated(
    serverId: string,
    serverConfig: MCPServerConfig
  ): Promise<boolean> {
    const kind = isRndPulseMcpServerConfig(serverConfig)
      ? 'pulse'
      : isLaunchpadMcpServerConfig(serverConfig)
        ? 'launchpad'
        : null;
    if (!kind) {
      return false;
    }

    let freshToken: string;
    try {
      const authHeader =
        kind === 'pulse'
          ? await getPulseCognitoBearerAuthHeader()
          : await getCognitoBearerAuthHeader();
      freshToken = extractBearerTokenFromAuthHeader(authHeader);
    } catch (error) {
      logWarn(
        `[MCPManager] Could not ensure fresh Cognito token for ${serverConfig.name} before tool call:`,
        error
      );
      return false;
    }

    if (!freshToken) {
      return false;
    }

    const injected = this.cognitoBearerTokensByServerId.get(serverId);
    if (!injected || injected === freshToken) {
      this.cognitoBearerTokensByServerId.set(serverId, freshToken);
      return false;
    }

    log(
      `[MCPManager] Cognito JWT rotated for ${serverConfig.name}; reconnecting MCP server to inject fresh Authorization header`
    );
    return this.reconnectServer(serverId);
  }

  async reconnectServer(
    serverId: string,
    options?: {
      skipRefresh?: boolean;
      preserveConnectRetry?: boolean;
      /** Open browser OAuth when tokens are missing/invalid (Settings reconnect). Default false. */
      interactiveOAuth?: boolean;
      /**
       * Drop persisted OAuth tokens/providers before reconnect so the browser
       * authorization flow runs again (user Re-authorize / Reconnect).
       */
      forceOAuth?: boolean;
      /** Do not flip UI status (slow background retries after the 5min window). */
      quietStatus?: boolean;
    }
  ): Promise<boolean> {
    // Prevent concurrent reconnect operations for the same server
    if (this.reconnectingServers.has(serverId)) {
      logWarn(
        `[MCPManager] Skipping reconnectServer for ${serverId}: reconnect already in progress`
      );
      return false;
    }
    const config = this.serverConfigs.get(serverId);
    if (!config || !config.enabled) {
      logWarn(`[MCPManager] Cannot reconnect server ${serverId}: config missing or disabled`);
      return false;
    }

    this.reconnectingServers.add(serverId);
    // Pre-set 'connecting' before disconnect to avoid status flickering to 'disabled'
    if (!options?.quietStatus) {
      this.connectionStatus.set(serverId, 'connecting');
    }
    try {
      const shareKey =
        isShareableAtlassianRemoteMcpServer(config) && config.url
          ? normalizeAtlassianMcpShareUrl(config.url)
          : null;
      const siblingIds = shareKey
        ? [...(this.sharedAtlassianOwners.get(shareKey) ?? [])].filter((id) => id !== serverId)
        : [];

      await this.disconnectServer(serverId, {
        cancelRetry: options?.preserveConnectRetry !== true,
        preserveStatus: true,
        forceCloseShared: Boolean(shareKey),
      });

      if (options?.forceOAuth === true) {
        this.clearOAuthStateForServer(config);
      }

      const interactiveOAuth = options?.interactiveOAuth === true;
      await this.connectServer(config, {
        interactiveOAuth,
        quietStatus: options?.quietStatus,
      });

      for (const siblingId of siblingIds) {
        const sibling = this.serverConfigs.get(siblingId);
        if (!sibling?.enabled || this.clients.has(siblingId)) continue;
        if (!options?.quietStatus) {
          this.connectionStatus.set(siblingId, 'connecting');
        }
        try {
          // Sibling re-alias: share tokens already obtained; no new browser OAuth
          await this.connectServer(sibling, {
            interactiveOAuth: false,
            quietStatus: options?.quietStatus,
          });
        } catch (siblingError) {
          logMcpConnectFailure(
            `Failed to re-alias Atlassian sibling ${siblingId} after reconnect`,
            siblingError
          );
          this.connectionStatus.set(siblingId, 'failed');
        }
      }

      if (!options?.skipRefresh) {
        await this.refreshTools();
      }
      log(`[MCPManager] Reconnected server ${config.name} (${serverId})`);
      return true;
    } catch (error) {
      logMcpConnectFailure(`Failed to reconnect server ${serverId}`, error);
      if (!isMcpOAuthNonRetryableError(error) && !options?.preserveConnectRetry) {
        this.startConnectRetryLoop(config);
      }
      return false;
    } finally {
      this.reconnectingServers.delete(serverId);
    }
  }

  /** Clear persisted MCP OAuth tokens/providers for a server (and Atlassian siblings). */
  private clearOAuthStateForServer(config: MCPServerConfig): void {
    const clearOne = (id: string) => {
      mcpOAuthStore.clear(id);
      this.oauthProviders.delete(id);
    };

    clearOne(config.id);

    if (!isShareableAtlassianRemoteMcpServer(config) || !config.url) {
      log(`[MCPManager] Cleared OAuth state for ${config.name} (force reauth)`);
      return;
    }

    const shareKey = normalizeAtlassianMcpShareUrl(config.url);
    for (const [id, sibling] of this.serverConfigs) {
      if (id === config.id || !sibling.url || !isShareableAtlassianRemoteMcpServer(sibling)) {
        continue;
      }
      if (normalizeAtlassianMcpShareUrl(sibling.url) !== shareKey) continue;
      clearOne(id);
    }
    log(`[MCPManager] Cleared shared Atlassian OAuth state for force reauth (${config.name})`);
  }

  /**
   * Get server status
   */
  getServerStatus(): McpServerStatus[] {
    const status: McpServerStatus[] = [];

    for (const [serverId, config] of this.serverConfigs.entries()) {
      const liveConnected = this.clients.has(serverId);
      let connected = liveConnected;
      const toolCount = Array.from(this.tools.values()).filter(
        (tool) => tool.serverId === serverId
      ).length;
      const catalogReady = this.serversReadyFromCache.has(serverId) && toolCount > 0;

      // Derive status: use connectionStatus map if available, otherwise infer from enabled/connected
      let serverStatus: 'connecting' | 'connected' | 'failed' | 'disabled';
      const trackedStatus = this.connectionStatus.get(serverId);
      if (!config.enabled) {
        serverStatus = 'disabled';
      } else if (trackedStatus) {
        serverStatus = trackedStatus;
      } else if (connected) {
        serverStatus = 'connected';
      } else {
        // Enabled server with no tracked status and no client — likely transient
        // (e.g. during reconnect after disconnectServer deleted the entry).
        serverStatus = 'connecting';
      }

      // A live client with 0 tools is not healthy. A disk catalog with tools is.
      if (config.enabled && liveConnected && toolCount === 0 && serverStatus === 'connected') {
        logError(
          `[MCPManager] Server ${config.name} reports connected with 0 tools — treating as failure`
        );
        serverStatus = 'failed';
        connected = false;
      }

      let lastError: string | undefined;
      if (serverStatus === 'failed') {
        lastError =
          this.lastConnectError.get(serverId) ??
          (liveConnected && toolCount === 0 ? 'Connected but returned no tools' : undefined);
      }

      status.push({
        id: serverId,
        name: config.name,
        connected: serverStatus === 'connected' && toolCount > 0 && (connected || catalogReady),
        status: serverStatus,
        toolCount,
        ...(lastError ? { lastError } : {}),
        ...(this.connectionStatus.changedAt.has(serverId)
          ? { lastCheckedAt: this.connectionStatus.changedAt.get(serverId) }
          : {}),
      });
    }

    return status;
  }

  /** True when the York IE Orbit / throughline MCP server is connected and has tools. */
  isOrbitConnectorConnected(): boolean {
    for (const status of this.getServerStatus()) {
      if (!status.connected) continue;
      const config = this.serverConfigs.get(status.id);
      if (config && isOrbitMcpServerConfig(config)) return true;
    }
    return false;
  }

  /**
   * Aggregate readiness for the renderer "tools not ready" banner.
   * Ready once bootstrap has finished and no enabled server is still connecting.
   */
  getToolsReadyState(): {
    ready: boolean;
    connectingCount: number;
    bootstrapComplete: boolean;
  } {
    const connectingCount = this.getServerStatus().filter((s) => s.status === 'connecting').length;
    const bootstrapComplete = this.bootstrapComplete;
    return {
      ready: bootstrapComplete && connectingCount === 0,
      connectingCount,
      bootstrapComplete,
    };
  }

  /**
   * Cleanup on shutdown
   */
  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.cancelAllConnectRetries();
    await Promise.race([
      this.disconnectAll(),
      new Promise<void>((resolve) => {
        setTimeout(resolve, 2500);
      }),
    ]);
    this.forceKillStdioChildren();
  }
}

function hasNonEmptyEnvValue(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }

    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };

    signal.addEventListener('abort', onAbort);
  });
}

function isProtectedConfigEnvKey(key: string): boolean {
  return (
    key.startsWith('OPENAI_') ||
    key.startsWith('ANTHROPIC_') ||
    key.startsWith('CLAUDE_') ||
    key.startsWith('YORK_IE_')
  );
}

export function mergeShellEnvForMcp(
  baseEnv: Record<string, string>,
  shellEnv: Record<string, string>
): Record<string, string> {
  const merged = { ...baseEnv };
  for (const [key, value] of Object.entries(shellEnv)) {
    if (key === 'PATH') {
      continue;
    }
    if (isProtectedConfigEnvKey(key)) {
      continue;
    }
    if (hasNonEmptyEnvValue(merged[key])) {
      continue;
    }
    if (typeof value === 'string' && value.length > 0) {
      merged[key] = value;
    }
  }
  return merged;
}

function extractStructuredToolErrorMessage(result: unknown): string {
  if (!result || typeof result !== 'object') {
    return '';
  }

  const topLevelIsError = (result as { isError?: unknown }).isError === true;
  const resultObj = result as { content?: unknown };
  const content = Array.isArray(resultObj.content) ? resultObj.content : [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    if ((item as { type?: string }).type !== 'text') continue;
    const text = (item as { text?: unknown }).text;
    if (typeof text !== 'string') continue;

    const trimmed = text.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as { error?: unknown; message?: unknown };
        if (parsed.error === true && typeof parsed.message === 'string' && parsed.message.trim()) {
          return parsed.message.trim();
        }
      } catch {
        // Ignore malformed JSON payloads
      }
    }

    if (topLevelIsError && isReconnectableErrorText(trimmed)) {
      return trimmed;
    }
  }

  return '';
}

function mcpConnectFailureDetail(error: unknown): string {
  let text = '';
  if (error instanceof Error) {
    text = error.message;
  } else if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof (error as { message: unknown }).message === 'string'
  ) {
    text = (error as { message: string }).message;
  } else if (typeof error === 'string') {
    text = error;
  } else {
    text = String(error);
  }
  const firstLine = text.split(/\r?\n/, 1)[0]?.trim() ?? '';
  return firstLine || 'unknown error';
}

/**
 * Connect failures (OAuth pending, process exit, connection closed) are often
 * expected and retried. Keep a single line — never dump stack / error objects.
 */
function logMcpConnectFailure(context: string, error: unknown): void {
  const line = `[MCPManager] ${context}: ${mcpConnectFailureDetail(error)}`;
  if (isMcpOAuthNonRetryableError(error)) {
    logWarn(line);
    return;
  }
  logError(line);
}

/**
 * mcp-remote logs remote SSE idle timeouts to stderr. These are expected and
 * usually recoverable; demote them so they do not flood the console as errors.
 */
export function isTransientMcpRemoteStderr(message: string): boolean {
  const normalized = message.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  if (normalized.includes('sse stream disconnected')) {
    return true;
  }
  return normalized.includes('error from remote server') && normalized.includes('terminated');
}

function logMcpServerStderr(message: string): void {
  // Stack frames often arrive in the same stderr chunk (or as follow-up chunks).
  // Drop them so transient SSE disconnects stay a single line.
  const firstLine = message.split(/\r?\n/, 1)[0]?.trim() ?? '';
  if (!firstLine || /^\s*at\s+/.test(firstLine)) {
    return;
  }
  if (isTransientMcpRemoteStderr(message) || isTransientMcpRemoteStderr(firstLine)) {
    logWarn('[MCPManager] MCP SSE stream disconnected (transient)');
    return;
  }
  logError(`[MCPManager] MCP server stderr: ${firstLine}`);
}

export function isReconnectableErrorText(text: string): boolean {
  const normalized = text.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return (
    normalized === 'not connected' ||
    normalized.includes('mcp server not connected') ||
    normalized.includes('connection closed') ||
    normalized.includes('sse stream disconnected') ||
    (normalized.includes('error from remote server') &&
      (normalized.includes('terminated') || normalized.includes('disconnect'))) ||
    isStreamableHttpSessionErrorText(normalized) ||
    isAuthFailureErrorText(normalized)
  );
}

/** Streamable HTTP protocol session lost/expired — re-initialize the transport. */
function isStreamableHttpSessionErrorText(text: string): boolean {
  if (text.includes('no valid session id')) {
    return true;
  }
  if (!text.includes('session id')) {
    return false;
  }
  return text.includes('provided') || text.includes('invalid') || text.includes('expired');
}

function isAuthFailureErrorText(text: string): boolean {
  const normalized = text.trim().toLowerCase();
  // Match common expiry wording, including "token has expired" (not the same as
  // contiguous "token expired") from LaunchPad MCP / Cognito gateways.
  return (
    normalized.includes('authentication failed') ||
    normalized.includes('sign in again') ||
    normalized.includes('please login again') ||
    normalized.includes('invalid token') ||
    normalized.includes('invalid_auth') ||
    normalized.includes('invalid credentials') ||
    normalized.includes('token expired') ||
    normalized.includes('token has expired') ||
    normalized.includes('token has been expired') ||
    normalized.includes('tokens expired') ||
    normalized.includes('token_expired') ||
    normalized.includes('jwt expired') ||
    normalized.includes('jwt has expired') ||
    normalized.includes('token_revoked') ||
    normalized.includes('authorization bearer token is required') ||
    normalized.includes('needs to be reconnected') ||
    normalized.includes('mcp token has expired') ||
    normalized.includes('access is blocked') ||
    normalized.includes('unauthorized')
  );
}

function shouldReconnectOnStructuredToolError(errorMessage: string): boolean {
  if (!errorMessage) {
    return false;
  }
  return isReconnectableErrorText(errorMessage);
}

function shouldHotReloadGuiVisionServer(
  serverName: string,
  actualToolName: string,
  errorMessage: string
): boolean {
  if (!errorMessage) {
    return false;
  }
  if (actualToolName !== 'gui_verify_vision') {
    return false;
  }
  if (!serverName.toLowerCase().includes('gui')) {
    return false;
  }

  return (
    errorMessage.includes('Unsupported parameter: max_output_tokens') ||
    errorMessage.includes('Instructions are required') ||
    errorMessage.includes('Stream must be set to true')
  );
}
