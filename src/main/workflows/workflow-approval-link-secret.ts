/**
 * Local secret for signing workflow HITL deep links (per userData install).
 */
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';

const SECRET_FILE = 'workflow-approval-link.key';

function secretPath(): string {
  return join(app.getPath('userData'), SECRET_FILE);
}

let cached: string | null = null;

export function getWorkflowApprovalLinkSecret(): string {
  if (cached) return cached;
  const path = secretPath();
  try {
    if (fs.existsSync(path)) {
      const raw = fs.readFileSync(path, 'utf8').trim();
      if (raw.length >= 16) {
        cached = raw;
        return raw;
      }
    }
  } catch {
    // generate below
  }
  const next = randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(path, next, { mode: 0o600 });
  } catch {
    // fall back to ephemeral (links invalid after restart — still fail closed)
  }
  cached = next;
  return next;
}

export function resetWorkflowApprovalLinkSecretForTests(): void {
  cached = null;
}

export function deriveWorkflowApprovalLinkSecretForTests(secret: string): void {
  cached = secret;
}
