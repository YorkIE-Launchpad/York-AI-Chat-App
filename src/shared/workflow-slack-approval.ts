/**
 * Signed deep links for workflow HITL actions from Slack (desktop app only).
 */
import { createHmac, timingSafeEqual as cryptoTimingSafeEqual } from 'node:crypto';
import { VOICE_DEEP_LINK_SCHEME } from './voice-control';

export const WORKFLOW_HITL_DEEPLINK_HOST = 'workflow-hitl';

export type WorkflowHitlLinkDecision = 'allow' | 'deny' | 'snooze' | 'open';

export interface WorkflowHitlTokenPayload {
  runId: string;
  nodeId: string;
  decision: WorkflowHitlLinkDecision;
  exp: number;
}

const TOKEN_VERSION = 'v1';

function base64UrlEncode(data: string): string {
  const b64 = Buffer.from(data, 'utf8').toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(data: string): string {
  const padded = data.replace(/-/g, '+').replace(/_/g, '/');
  const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4));
  return Buffer.from(padded + pad, 'base64').toString('utf8');
}

export function workflowHitlToolUseId(runId: string, nodeId: string): string {
  return `${runId}:${nodeId}`;
}

export function parseWorkflowHitlToolUseId(
  toolUseId: string
): { runId: string; nodeId: string } | null {
  const colon = toolUseId.indexOf(':');
  if (colon <= 0) return null;
  const runId = toolUseId.slice(0, colon);
  const nodeId = toolUseId.slice(colon + 1);
  if (!runId || !nodeId) return null;
  return { runId, nodeId };
}

export function signWorkflowHitlToken(payload: WorkflowHitlTokenPayload, secret: string): string {
  const body = JSON.stringify({
    r: payload.runId,
    n: payload.nodeId,
    d: payload.decision,
    e: payload.exp,
  });
  const encoded = base64UrlEncode(body);
  const sig = hmacSha256Hex(secret, `${TOKEN_VERSION}.${encoded}`);
  return `${TOKEN_VERSION}.${encoded}.${sig}`;
}

export function verifyWorkflowHitlToken(
  token: string,
  secret: string,
  nowMs: number = Date.now()
): WorkflowHitlTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) return null;
  const encoded = parts[1]!;
  const sig = parts[2]!;
  const expected = hmacSha256Hex(secret, `${TOKEN_VERSION}.${encoded}`);
  if (!timingSafeEqual(sig, expected)) return null;
  let parsed: { r?: string; n?: string; d?: string; e?: number };
  try {
    parsed = JSON.parse(base64UrlDecode(encoded)) as typeof parsed;
  } catch {
    return null;
  }
  if (
    typeof parsed.r !== 'string' ||
    typeof parsed.n !== 'string' ||
    typeof parsed.d !== 'string' ||
    typeof parsed.e !== 'number'
  ) {
    return null;
  }
  if (parsed.e < nowMs) return null;
  const decision = parsed.d as WorkflowHitlLinkDecision;
  if (decision !== 'allow' && decision !== 'deny' && decision !== 'snooze' && decision !== 'open') {
    return null;
  }
  return {
    runId: parsed.r,
    nodeId: parsed.n,
    decision,
    exp: parsed.e,
  };
}

export function buildWorkflowHitlDeepLink(
  token: string,
  scheme: string = VOICE_DEEP_LINK_SCHEME
): string {
  return `${scheme}://${WORKFLOW_HITL_DEEPLINK_HOST}?t=${encodeURIComponent(token)}`;
}

export function parseWorkflowHitlDeepLink(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== `${VOICE_DEEP_LINK_SCHEME}:`) return null;
  if (url.hostname !== WORKFLOW_HITL_DEEPLINK_HOST) return null;
  const t = url.searchParams.get('t')?.trim();
  return t || null;
}

/** Default link lifetime (align with permission ask window). */
export const WORKFLOW_HITL_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

function hmacSha256Hex(secret: string, message: string): string {
  return createHmac('sha256', secret).update(message).digest('hex');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return cryptoTimingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}
