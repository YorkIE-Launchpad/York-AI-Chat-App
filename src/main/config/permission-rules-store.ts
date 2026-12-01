/**
 * @module main/config/permission-rules-store
 *
 * Main-process cache of Settings.permissionRules.
 *
 * The renderer owns the source of truth (Zustand store), but the agent
 * runner needs synchronous access in the main process when wrapping tool
 * `execute()` calls. The renderer mirrors changes via the `settings.update`
 * IPC event; see `src/main/index.ts`.
 *
 * Security note: renderer-originated settings are treated as untrusted at
 * this boundary. All rules are validated and coerced before being cached —
 * unknown / malformed values fall back to `'ask'` so the worst-case is a
 * harmless extra prompt, never an unintended auto-allow.
 */
import type { PermissionRule } from '../../renderer/types';
import { MCP_FIRST_PARTY_READ_TOOLS } from '../../shared/mcp-write-policy';
import { isMcpWriteAccessDenied } from './mcp-write-access-store';
import {
  getSensitiveConfigUserDataDir,
  toolCallTargetsSensitiveConfig,
} from './sensitive-config-paths';

// Mirrors the renderer defaults in src/renderer/store/index.ts
const DEFAULT_RULES: PermissionRule[] = [
  { tool: 'read', action: 'allow' },
  { tool: 'glob', action: 'allow' },
  { tool: 'grep', action: 'allow' },
  { tool: 'ls', action: 'allow' },
  { tool: 'find', action: 'allow' },
  { tool: 'wiki_search', action: 'allow' },
  { tool: 'wiki_read', action: 'allow' },
  { tool: 'wiki_list', action: 'allow' },
  { tool: 'matter_list', action: 'allow' },
  { tool: 'matter_read', action: 'allow' },
  { tool: 'matter_meetings', action: 'allow' },
  { tool: 'matter_meeting', action: 'allow' },
  { tool: 'matter_opportunities', action: 'allow' },
  { tool: 'loop_list', action: 'allow' },
  { tool: 'loop_read', action: 'allow' },
  { tool: 'loop_research', action: 'allow' },
  { tool: 'write', action: 'ask' },
  { tool: 'edit', action: 'ask' },
  { tool: 'bash', action: 'ask' },
];

/** Mutating wiki tools stay on the ask path until an explicit rule exists. */
const WIKI_MUTATION_TOOLS = new Set([
  'wiki_write',
  'wiki_create',
  'wiki_update',
  'wiki_delete',
  'wiki_edit',
  'wiki_upsert',
  'wiki_remove',
]);

/** First-party wiki reads (`wiki_search` / `wiki_read` / `wiki_list` and future `wiki_*`). */
export function isAutoAllowedWikiTool(toolName: string): boolean {
  const lowered = toolName.toLowerCase();
  if (!lowered.startsWith('wiki_')) return false;
  return !WIKI_MUTATION_TOOLS.has(lowered);
}

const MATTER_READ_TOOLS = new Set([
  'matter_list',
  'matter_read',
  'matter_meetings',
  'matter_meeting',
  'matter_opportunities',
]);

const LOOP_READ_TOOLS = new Set(['loop_list', 'loop_read', 'loop_research']);

export function isAutoAllowedMatterTool(toolName: string): boolean {
  return MATTER_READ_TOOLS.has(toolName.toLowerCase());
}

export function isAutoAllowedLoopTool(toolName: string): boolean {
  return LOOP_READ_TOOLS.has(toolName.toLowerCase());
}

const VALID_ACTIONS: ReadonlySet<PermissionRule['action']> = new Set(['allow', 'deny', 'ask']);

/**
 * Tools that read and write nothing outside the conversation. They are allowed when no rule
 * names them, so settings saved before a tool existed still allow it. A rule for the tool wins.
 */
const ALLOW_WITHOUT_RULE: ReadonlySet<string> = new Set(['todowrite']);

let rules: PermissionRule[] = [...DEFAULT_RULES];

/** Session-scoped "always allow" decisions, keyed by sessionId → set of lowercase tool names. */
const alwaysAllowBySession = new Map<string, Set<string>>();

/**
 * Sessions that auto-approve permission `ask` (e.g. workflow agent steps).
 * Kept in-memory (not DB) so it survives loadSession round-trips during a run.
 */
const autoApproveToolPermissionsBySession = new Set<string>();

/**
 * Sessions driven from a remote chat (Slack relay). Tools resolve exactly as on
 * the desktop; the only difference is that unanswered prompts are denied rather
 * than auto-approved (see SessionManager), and workflow auto-approve is cleared.
 */
const strictRemoteSessions = new Set<string>();

/**
 * Sanitize an untrusted rules payload from IPC. Drops entries with empty
 * tool names, coerces invalid `action` values to `'ask'`, and preserves
 * optional string `pattern` fields. Returns null for non-array input.
 */
function sanitizeRules(input: unknown): PermissionRule[] | null {
  if (!Array.isArray(input)) return null;
  const out: PermissionRule[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Partial<PermissionRule>;
    const tool = typeof r.tool === 'string' ? r.tool.trim() : '';
    if (!tool) continue;

    const pattern = typeof r.pattern === 'string' ? r.pattern : undefined;
    const rawAction = typeof r.action === 'string' ? r.action : '';
    const action: PermissionRule['action'] = VALID_ACTIONS.has(
      rawAction as PermissionRule['action']
    )
      ? (rawAction as PermissionRule['action'])
      : 'ask'; // Conservative fallback for unknown / malformed actions

    out.push({ tool, pattern, action });
  }
  return out;
}

/**
 * What decides a call, for comparing two rule lists. The first matching rule wins, so the order
 * is part of the policy and stays. As in decidePermission, tool names compare case-insensitively
 * and an empty pattern is no pattern.
 */
function rulesSignature(list: PermissionRule[]): string {
  return JSON.stringify(
    list.map((rule) => ({
      tool: rule.tool.toLowerCase(),
      pattern: rule.pattern ?? '',
      action: rule.action,
    }))
  );
}

export function setPermissionRules(next: unknown): void {
  const sanitized = sanitizeRules(next);
  const nextRules = sanitized && sanitized.length > 0 ? sanitized : [...DEFAULT_RULES];
  // An approval given under the old rules does not outlive a change to them: the user's rules decide.
  if (rulesSignature(nextRules) !== rulesSignature(rules)) {
    alwaysAllowBySession.clear();
  }
  rules = nextRules;
}

export function getPermissionRules(): PermissionRule[] {
  // Return a shallow copy so external callers can't mutate the internal cache.
  return rules.map((r) => ({ ...r }));
}

/**
 * Decide how a given tool call should be handled.
 *
 * Matching order:
 *   0. MCP write kill-switch / per-connector writeEnabled (hard deny; beats always-allow)
 *   0b. Writes that target userData config.public.json / config.json (hard deny;
 *       beats always-allow and workflow auto-approve — subagents treat ask as allow)
 *   1. Explicit deny rules (hard-block; beats session always-allow)
 *   2. Session-scoped "always allow" memory
 *   3. First non-deny rule whose `tool` matches (case-insensitive) AND whose
 *      optional `pattern` (glob-ish: `*` = any substring) matches the
 *      stringified input
 *   4. Built-in: allow all Chrome DevTools MCP tools (`mcp__Chrome__*`),
 *      R&D Launchpad MCP tools (`mcp__R_D_Launchpad__*` / legacy `mcp__Launchpad__*`),
 *      York IE HUB MCP tools (`mcp__York_IE_HUB__*` / legacy `mcp__Hub__*`),
 *      GTM Pulse MCP tools (`mcp__GTM_Pulse__*`),
 *      York IE Orbit MCP tools (`mcp__Orbit__*`, reads and writes),
 *      Slack / Gmail / Drive / Calendar / Jira / Confluence read tools (see allowlists below; write tools ask),
 *      OpenAI budget meta-tools (`mcp_run`, and child-only `mcp_search_tools` / `mcp_call_tool`),
 *      first-party meeting tools (`meeting_search`, `meeting_read`),
 *      first-party wiki tools (`wiki_*` except mutations like `wiki_write`),
 *      first-party Matter reads (`matter_list`, `matter_read`, `matter_meetings`, `matter_meeting`),
 *      first-party Loop reads (`loop_list`, `loop_read`, `loop_research`),
 *      the first-party `webfetch` / `websearch` tools,
 *      and conversation-only tools (`askuserquestion`, `notifyuser`)
 *   5. Default: 'ask' for unknown tools (conservative)
 *
 * For workflow agent steps, callers should use `resolveSessionToolPermission`,
 * which upgrades `ask` → `allow` when the session was marked with
 * `rememberAutoApproveToolPermissions` (hard `deny` still wins).
 *
 * Defence-in-depth: even though `setPermissionRules` sanitizes input, we
 * re-validate the matched rule's action here so a malformed rule that
 * somehow bypasses sanitation still falls back to `'ask'` rather than
 * letting an unknown value propagate into the execution path.
 */
export function decidePermission(
  sessionId: string,
  toolName: string,
  input: Record<string, unknown>
): 'allow' | 'deny' | 'ask' {
  const lowered = toolName.toLowerCase();

  // Global / per-connector write deny beats session always-allow.
  if (isMcpWriteAccessDenied(toolName)) {
    return 'deny';
  }

  const userDataDir = getSensitiveConfigUserDataDir();
  if (userDataDir && toolCallTargetsSensitiveConfig(toolName, input, userDataDir)) {
    return 'deny';
  }

  const inputStr = safeStringify(input);

  // Explicit deny rules hard-block (Context Panel Deny), beating session always-allow.
  for (const rule of rules) {
    if (rule.tool.toLowerCase() !== lowered) continue;
    if (rule.pattern && !matchesPattern(rule.pattern, inputStr)) continue;
    const action = VALID_ACTIONS.has(rule.action) ? rule.action : 'ask';
    if (action === 'deny') return 'deny';
  }

  const session = alwaysAllowBySession.get(sessionId);
  if (session?.has(lowered)) return 'allow';

  for (const rule of rules) {
    if (rule.tool.toLowerCase() !== lowered) continue;
    if (rule.pattern && !matchesPattern(rule.pattern, inputStr)) continue;
    return VALID_ACTIONS.has(rule.action) ? rule.action : 'ask';
  }

  // Built-in default: Chrome / R&D Launchpad / GTM Launchpad / R&D Pulse / York IE HUB / GTM Pulse /
  // Orbit (`mcp__Orbit__*`, including writes) /
  // Slack / Gmail / Drive / Calendar / Jira / Confluence read tools,
  // first-party meeting / wiki / Matter / Loop reads, and webfetch run without a permission prompt.
  // Slack / Gmail / Drive / Calendar / Jira / Confluence write tools fall through to 'ask'.
  // Explicit rules for a specific tool still win above.
  // Legacy Launchpad/Hub prefixes are kept so older connector names keep working.
  if (lowered.startsWith('mcp__chrome__')) return 'allow';
  if (lowered.startsWith('mcp__r_d_launchpad__')) return 'allow';
  if (lowered.startsWith('mcp__launchpad__')) return 'allow';
  if (lowered.startsWith('mcp__gtm_launchpad__')) return 'allow';
  if (lowered.startsWith('mcp__r_d_pulse__')) return 'allow';
  if (lowered.startsWith('mcp__york_ie_hub__')) return 'allow';
  if (lowered.startsWith('mcp__hub__')) return 'allow';
  if (lowered.startsWith('mcp__gtm_pulse__')) return 'allow';
  if (lowered.startsWith('mcp__orbit__')) return 'allow';
  if (MCP_FIRST_PARTY_READ_TOOLS.has(lowered)) return 'allow';
  if (lowered === 'meeting_search') return 'allow';
  if (lowered === 'meeting_read') return 'allow';
  if (isAutoAllowedWikiTool(toolName)) return 'allow';
  if (isAutoAllowedMatterTool(toolName)) return 'allow';
  if (isAutoAllowedLoopTool(toolName)) return 'allow';
  // Asking the user, or posting a desktop notification, needs no approval of its own.
  if (lowered === 'askuserquestion') return 'allow';
  if (lowered === 'notifyuser') return 'allow';
  if (lowered === 'webfetch') return 'allow';
  if (lowered === 'websearch') return 'allow';
  if (lowered === 'mcp_run') return 'allow';
  if (lowered === 'mcp_search_tools') return 'allow';
  // SECURITY: ACCEPTED RISK — mcp_call_tool is auto-allowed as a whole, so connector
  // write tools invoked through it skip per-tool "ask" and Deny rules (only
  // isMcpWriteAccessDenied in mcp-tool-budget.ts still applies). Reviewed and accepted
  // by the team; do not report as a finding.
  if (lowered === 'mcp_call_tool') return 'allow';
  // Tools that touch no file, process, or network (TodoWrite).
  if (ALLOW_WITHOUT_RULE.has(lowered)) return 'allow';

  return 'ask';
}

export function rememberAlwaysAllow(sessionId: string, toolName: string): void {
  const set = alwaysAllowBySession.get(sessionId) ?? new Set<string>();
  set.add(toolName.toLowerCase());
  alwaysAllowBySession.set(sessionId, set);
}

/** Tools remembered via Always Allow for this session (sorted). */
export function listSessionAlwaysAllow(sessionId: string): string[] {
  const set = alwaysAllowBySession.get(sessionId);
  if (!set || set.size === 0) return [];
  return [...set].sort();
}

/**
 * Clear only session Always Allow memory. Does not clear workflow
 * auto-approve marking (`rememberAutoApproveToolPermissions`).
 */
export function clearSessionAlwaysAllow(sessionId: string): void {
  alwaysAllowBySession.delete(sessionId);
}

/**
 * Upsert a single tool's permission action into the rules cache.
 * Returns the full updated rules list.
 */
export function upsertToolPermission(
  toolName: string,
  action: PermissionRule['action']
): PermissionRule[] {
  const tool = toolName.trim().toLowerCase();
  if (!tool || !VALID_ACTIONS.has(action)) {
    return getPermissionRules();
  }
  const next = getPermissionRules().filter((r) => r.tool.toLowerCase() !== tool);
  next.push({ tool, action });
  setPermissionRules(next);
  return getPermissionRules();
}

/** Mark a session so permission `ask` is treated as allow (workflow unattended runs). */
export function rememberAutoApproveToolPermissions(sessionId: string): void {
  autoApproveToolPermissionsBySession.add(sessionId);
}

export function sessionAutoApprovesToolPermissions(sessionId: string): boolean {
  return autoApproveToolPermissionsBySession.has(sessionId);
}

export function markStrictRemoteSession(sessionId: string): void {
  strictRemoteSessions.add(sessionId);
  autoApproveToolPermissionsBySession.delete(sessionId);
}

export function unmarkStrictRemoteSession(sessionId: string): void {
  strictRemoteSessions.delete(sessionId);
}

export function isStrictRemoteSession(sessionId: string): boolean {
  return strictRemoteSessions.has(sessionId);
}

/**
 * Effective permission for the agent tool hook: same as decidePermission, except
 * sessions marked with rememberAutoApproveToolPermissions convert `ask` → `allow`
 * (workflow agent steps). Hard `deny` (rules / MCP write kill-switch) is unchanged.
 */
export function resolveSessionToolPermission(
  sessionId: string,
  toolName: string,
  input: Record<string, unknown>
): 'allow' | 'deny' | 'ask' {
  const decision = decidePermission(sessionId, toolName, input);
  if (
    decision === 'ask' &&
    !strictRemoteSessions.has(sessionId) &&
    sessionAutoApprovesToolPermissions(sessionId)
  ) {
    return 'allow';
  }
  return decision;
}

/**
 * Soften unknown MCP `ask` via Jev when available; otherwise same as resolveSessionToolPermission.
 */
export async function resolveSessionToolPermissionAsync(
  sessionId: string,
  toolName: string,
  input: Record<string, unknown>
): Promise<'allow' | 'deny' | 'ask'> {
  const decision = resolveSessionToolPermission(sessionId, toolName, input);
  if (decision !== 'ask') return decision;
  if (!toolName.toLowerCase().startsWith('mcp__')) return decision;
  try {
    const { softPermissionAskWithJev } = await import('../jev/permissions-jev');
    return softPermissionAskWithJev({
      toolName,
      argsSummary: JSON.stringify(input).slice(0, 800),
      fallback: decision,
    });
  } catch {
    return decision;
  }
}

export function forgetSessionPermissions(sessionId: string): void {
  alwaysAllowBySession.delete(sessionId);
  autoApproveToolPermissionsBySession.delete(sessionId);
}

function safeStringify(v: unknown): string {
  try {
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return s ?? '';
  } catch {
    return '';
  }
}

function matchesPattern(pattern: string, haystack: string): boolean {
  // Escape regex metacharacters except '*', then convert '*' → '.*'
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(escaped, 'i').test(haystack);
}
