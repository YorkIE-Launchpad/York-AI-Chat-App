/**
 * `york://workflow-hitl` deep links from Slack approval buttons.
 */
import { app } from 'electron';
import {
  parseWorkflowHitlDeepLink,
  parseWorkflowHitlToolUseId,
  verifyWorkflowHitlToken,
  workflowHitlToolUseId,
} from '../../shared/workflow-slack-approval';
import { VOICE_DEEP_LINK_SCHEME } from '../../shared/voice-control';
import { log, logWarn } from '../utils/logger';
import { getWorkflowApprovalLinkSecret } from './workflow-approval-link-secret';

export type WorkflowHitlDeepLinkPayload = {
  runId: string;
  nodeId: string;
  decision: 'allow' | 'deny' | 'snooze' | 'open';
};

let pending: WorkflowHitlDeepLinkPayload | null = null;
let handler: ((payload: WorkflowHitlDeepLinkPayload) => void) | null = null;

export function handleWorkflowHitlDeepLinkUrl(raw: string): boolean {
  const token = parseWorkflowHitlDeepLink(raw);
  if (!token) return false;
  const verified = verifyWorkflowHitlToken(token, getWorkflowApprovalLinkSecret());
  if (!verified) {
    logWarn('[WorkflowHITL] Invalid or expired approval link');
    return true;
  }
  const payload: WorkflowHitlDeepLinkPayload = {
    runId: verified.runId,
    nodeId: verified.nodeId,
    decision: verified.decision,
  };
  log(
    '[WorkflowHITL] Deep link:',
    payload.decision,
    workflowHitlToolUseId(payload.runId, payload.nodeId)
  );
  if (handler) handler(payload);
  else pending = payload;
  return true;
}

export function setWorkflowHitlDeepLinkHandler(
  next: (payload: WorkflowHitlDeepLinkPayload) => void
): void {
  handler = next;
  if (pending) {
    const payload = pending;
    pending = null;
    next(payload);
  }
}

export function installWorkflowHitlDeepLinkListeners(): void {
  if (process.platform === 'darwin') {
    app.on('open-url', (event, url) => {
      if (handleWorkflowHitlDeepLinkUrl(url)) event.preventDefault();
    });
  }
  app.on('second-instance', (_event, argv) => {
    const urlArg = argv.find(
      (arg) => arg.startsWith(`${VOICE_DEEP_LINK_SCHEME}://`) && arg.includes('workflow-hitl')
    );
    if (urlArg) handleWorkflowHitlDeepLinkUrl(urlArg);
  });
}

export function consumeLaunchWorkflowHitlDeepLinkArgv(argv: string[]): boolean {
  const urlArg = argv.find(
    (arg) => arg.startsWith(`${VOICE_DEEP_LINK_SCHEME}://`) && arg.includes('workflow-hitl')
  );
  return urlArg ? handleWorkflowHitlDeepLinkUrl(urlArg) : false;
}

export { parseWorkflowHitlToolUseId, workflowHitlToolUseId };
