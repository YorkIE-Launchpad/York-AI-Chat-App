/**
 * Natural-language skill injection: when the user asks for LaunchPad, company OS,
 * HTML artifacts, or goal loops without a `/skill:…` slash, inject the skill body
 * (plus one matching reference file for york-os) so weaker models cannot skip loading it.
 *
 * In Project workspace division, LaunchPad injection can be forced on every turn.
 */
import * as fs from 'fs';
import * as path from 'path';
import { stripFrontmatter } from '@mariozechner/pi-coding-agent';
import { withNotifyUserSkillNote } from './notify-user-skill-note';
import type { ExpandableSkillRef } from './slash-skill-expand';

export const LAUNCHPAD_SKILL_NAME = 'rnd-launchpad-mcp-sdlc';
export const YORK_OS_SKILL_NAME = 'york-os';
export const HTML_ARTIFACT_SKILL_NAME = 'html-artifact';
export const GOAL_RUNNER_SKILL_NAME = 'goal-runner';
export const ORBIT_SKILL_NAME = 'orbit';

const LAUNCHPAD_SKILL_BLOCK_RE = new RegExp(`<skill\\s+name=["']${LAUNCHPAD_SKILL_NAME}["']`, 'i');
const YORK_OS_SKILL_BLOCK_RE = new RegExp(`<skill\\s+name=["']${YORK_OS_SKILL_NAME}["']`, 'i');
const HTML_ARTIFACT_SKILL_BLOCK_RE = new RegExp(
  `<skill\\s+name=["']${HTML_ARTIFACT_SKILL_NAME}["']`,
  'i'
);
const GOAL_RUNNER_SKILL_BLOCK_RE = new RegExp(
  `<skill\\s+name=["']${GOAL_RUNNER_SKILL_NAME}["']`,
  'i'
);
const ORBIT_SKILL_BLOCK_RE = new RegExp(`<skill\\s+name=["']${ORBIT_SKILL_NAME}["']`, 'i');

const SKILL_BLOCK_RE = /<skill\s+name=["'][^"']+["'][\s\S]*?<\/skill>/gi;
const REFERENCE_CHAR_CAP = 12_000;

export type LaunchPadSkillExpandOptions = {
  /**
   * When true (Project workspace), always inject the skill body if available,
   * regardless of natural-language delivery intent.
   */
  force?: boolean;
};

export type SkillIntentExpandResult = {
  expanded: boolean;
  text: string;
  /** Skill XML block only (no user prompt). */
  block?: string;
  skillName?: string;
  reason?: 'force' | 'intent';
  reference?: YorkOsReferenceKind | null;
  /** Goal-runner only: this turn is a goal turn and must end with a GOAL_STATUS line. */
  goalTurn?: boolean;
};

export type YorkOsReferenceKind =
  | 'meeting-prep'
  | 'work-brief'
  | 'client-status'
  | 'project-status'
  | 'confluence'
  | 'core';

const YORK_OS_REFERENCE_FILE: Record<
  Exclude<YorkOsReferenceKind, 'confluence' | 'core'>,
  string
> = {
  'meeting-prep': 'references/meeting-prep.md',
  'work-brief': 'references/work-brief.md',
  'client-status': 'references/client-status.md',
  'project-status': 'references/project-status.md',
};

function stripSkillBlocks(prompt: string): string {
  return (prompt || '').replace(SKILL_BLOCK_RE, '').trim();
}

/**
 * LaunchPad implement / preview / release delivery intent.
 * Tuned for asks like "Implement NFL games with FC4 format on preview".
 * Ignores leading skill blocks when the prompt was already expanded.
 */
export function isLaunchPadDeliveryIntent(prompt: string): boolean {
  const text = stripSkillBlocks(prompt);
  if (!text) return false;

  if (/\blaunch\s*pad\b|\blaunchpad\b/i.test(text)) return true;

  if (
    /\b(start_preview|start_scope_implement|seed_release|lock_release|set_release_scope)\b/i.test(
      text
    )
  ) {
    return true;
  }

  // FC format cards (e.g. FC4) often appear in FanCrypto-style preview asks.
  if (/\bfc\d+\b/i.test(text) && /\b(implement|preview|format|games?|logos?)\b/i.test(text)) {
    return true;
  }

  if (/\b(implement|build)\b/i.test(text) && /\bpreview\b/i.test(text)) return true;

  if (
    /\b(implement|ship|seed|lock|scope)\b/i.test(text) &&
    /\b(release|revision|version|feature|bug|qa)\b/i.test(text)
  ) {
    return true;
  }

  if (/\bon\s+preview\b/i.test(text) && /\b(implement|add|show|build|fix|games?)\b/i.test(text)) {
    return true;
  }

  return false;
}

function hasSkillBlock(prompt: string, blockRe: RegExp): boolean {
  return blockRe.test(prompt || '');
}

function findSkill(skills: ExpandableSkillRef[], name: string): ExpandableSkillRef | undefined {
  return skills.find((s) => s.name.toLowerCase() === name.toLowerCase());
}

function readTextIfSafe(baseDir: string, relativePath: string): string | null {
  const resolvedBase = path.resolve(baseDir);
  const resolvedFile = path.resolve(baseDir, relativePath);
  if (resolvedFile !== resolvedBase && !resolvedFile.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  try {
    if (!fs.existsSync(resolvedFile)) return null;
    const raw = fs.readFileSync(resolvedFile, 'utf-8');
    const body = stripFrontmatter(raw).trim();
    if (!body) return null;
    if (body.length <= REFERENCE_CHAR_CAP) return body;
    return `${body.slice(0, REFERENCE_CHAR_CAP).trim()}\n\n…[truncated]`;
  } catch {
    return null;
  }
}

function buildSkillBlock(skill: ExpandableSkillRef, extraMarkdown?: string | null): string | null {
  const body = readTextIfSafe(skill.baseDir, path.basename(skill.filePath));
  if (!body) {
    try {
      const content = fs.readFileSync(skill.filePath, 'utf-8');
      const fallback = stripFrontmatter(content).trim();
      if (!fallback) return null;
      const extra = extraMarkdown?.trim() ? `\n\n${extraMarkdown.trim()}` : '';
      const body = withNotifyUserSkillNote(`${fallback}${extra}`);
      return `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`;
    } catch {
      return null;
    }
  }
  const extra = extraMarkdown?.trim() ? `\n\n${extraMarkdown.trim()}` : '';
  const noted = withNotifyUserSkillNote(`${body}${extra}`);
  return `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}. Read other files under that directory only if needed.\n\n${noted}\n</skill>`;
}

function wrapExpanded(
  prompt: string,
  skill: ExpandableSkillRef,
  extraMarkdown?: string | null,
  extras?: Partial<SkillIntentExpandResult>
): SkillIntentExpandResult {
  const block = buildSkillBlock(skill, extraMarkdown);
  if (!block) {
    return { expanded: false, text: prompt };
  }
  return {
    expanded: true,
    text: `${block}\n\n${prompt}`,
    block,
    skillName: skill.name,
    reason: 'intent',
    ...extras,
  };
}

/**
 * Prepend the full LaunchPad skill block when appropriate.
 *
 * - Always (if skill available) when `options.force` is true — Project workspace.
 * - Otherwise when the prompt looks like LaunchPad delivery work.
 * No-ops when the skill block is already present or the skill is unavailable.
 */
export function expandLaunchPadSkillIntent(
  prompt: string,
  skills: ExpandableSkillRef[],
  options?: LaunchPadSkillExpandOptions
): SkillIntentExpandResult {
  if (hasSkillBlock(prompt, LAUNCHPAD_SKILL_BLOCK_RE)) {
    return { expanded: false, text: prompt };
  }

  const force = options?.force === true;
  if (!force && !isLaunchPadDeliveryIntent(prompt)) {
    return { expanded: false, text: prompt };
  }

  const skill = findSkill(skills, LAUNCHPAD_SKILL_NAME);
  if (!skill) {
    return { expanded: false, text: prompt };
  }

  const result = wrapExpanded(prompt, skill);
  if (result.expanded) {
    result.reason = force ? 'force' : 'intent';
  }
  return result;
}

/**
 * Confluence / wiki document creation intent.
 * Tuned for asks like "Create a Confluence page about resource performance issues".
 */
export function isConfluenceDocumentIntent(prompt: string): boolean {
  const text = stripSkillBlocks(prompt);
  if (!text) return false;

  if (/\bconfluence\b/i.test(text)) return true;
  if (/\bwiki\s+page\b/i.test(text)) return true;
  if (/\batlassian\s+page\b/i.test(text)) return true;
  if (/\bcreate\b[\s\S]{0,80}\bpage\b[\s\S]{0,80}\bconfluence\b/i.test(text)) return true;
  if (/\bdocument\b[\s\S]{0,80}\bconfluence\b/i.test(text)) return true;
  if (/\bconfluence\b[\s\S]{0,80}\bpage\b/i.test(text)) return true;
  if (/\bwiki\b/i.test(text) && /\b(create|write|publish|document)\b/i.test(text)) return true;

  return false;
}

const CREATE_VERB_RE = /\b(create|make|build|write|draft|design|generate|produce|prepare)\b/i;

/**
 * A written York IE report (research, review, strategy, assessment, status, analysis).
 * Code reviews and Office/Confluence asks are not this.
 */
export function isYorkReportIntent(prompt: string): boolean {
  const text = stripSkillBlocks(prompt);
  if (!text) return false;
  if (/\b(pptx|docx|xlsx|pdf|powerpoint|ms\s*word|excel)\b/i.test(text)) return false;
  if (isConfluenceDocumentIntent(text)) return false;
  if (/\b(code|pr|pull request|security)\s+review\b/i.test(text)) return false;
  if (!CREATE_VERB_RE.test(text)) return false;
  if (/\b(report|assessment|briefing)\b/i.test(text)) return true;
  if (
    /\b(strategy|operational|research|quarterly|monthly|customer|client|onboarding)\s+review\b/i.test(
      text
    )
  ) {
    return true;
  }
  return /\b(write|draft|generate|produce|prepare)\s+(an?\s+)?review\b/i.test(text);
}

function isVisualCreateAsk(text: string): boolean {
  if (!CREATE_VERB_RE.test(text)) return false;
  if (
    /\b(presentation|deck|slides?|one[-\s]?pager|landing\s+page|dashboard\s+mock|handout|report(?:\s+page)?|assessment|briefing|microsite|interactive\s+(handout|explainer))\b/i.test(
      text
    )
  ) {
    return true;
  }
  return isYorkReportIntent(text);
}

/**
 * Classify company-OS asks so we inject york-os plus at most one playbook file.
 * Returns null when the prompt is not a company/work ask.
 */
export function classifyYorkOsIntent(prompt: string): YorkOsReferenceKind | null {
  const text = stripSkillBlocks(prompt);
  if (!text) return null;

  if (isConfluenceDocumentIntent(text)) return 'confluence';

  // Visual HTML artifacts are not york-os (unless Confluence, already handled).
  if (isVisualCreateAsk(text) && !/\b(confluence|atlassian|wiki)\b/i.test(text)) {
    return null;
  }

  if (
    /\b(prep(are)?|agenda)\b/i.test(text) &&
    /\b(meeting|meetings|week|today|tomorrow|calendar)\b/i.test(text)
  ) {
    return 'meeting-prep';
  }
  if (/\bprep(are)?\s+(for|my|this)\b/i.test(text) && /\bmeeting/i.test(text)) {
    return 'meeting-prep';
  }

  if (
    /\b(client\s+status|update on (the\s+)?client|how is (the\s+)?client|status of (the\s+)?client)\b/i.test(
      text
    )
  ) {
    return 'client-status';
  }

  if (
    /\b(project\s+status|how is (the\s+)?project|update on (the\s+)?project|status of (the\s+)?project)\b/i.test(
      text
    )
  ) {
    return 'project-status';
  }

  if (
    /\b(catch me up|brief me|what'?s going on|open loops?|what did i promise|follow-?ups?|commitments?|action items?)\b/i.test(
      text
    )
  ) {
    return 'work-brief';
  }

  if (
    /\b(who('?s| is) out|on leave|wfh|work from home|timesheet|staffing|allocation|org chart|list_employees|search_organization)\b/i.test(
      text
    )
  ) {
    return 'core';
  }

  if (/\bleave policy\b/i.test(text) || /\b(hub|people|hr|employee)\b/i.test(text)) {
    return 'core';
  }

  if (
    /\b(schedule|book|set up|set a)\b/i.test(text) &&
    /\b(meeting|invite|calendar)\b/i.test(text)
  ) {
    return 'core';
  }

  if (
    /\b(slack|gmail|google calendar|calendar invite|jira|confluence|drive)\b/i.test(text) &&
    /\b(search|send|post|email|message|schedule|status|find|what)\b/i.test(text)
  ) {
    return 'core';
  }

  return null;
}

export function isYorkOsCompanyIntent(prompt: string): boolean {
  return classifyYorkOsIntent(prompt) != null;
}

function yorkOsReferenceMarkdown(
  skill: ExpandableSkillRef,
  kind: YorkOsReferenceKind
): string | null {
  if (kind === 'confluence' || kind === 'core') return null;
  const relative = YORK_OS_REFERENCE_FILE[kind];
  const body = readTextIfSafe(skill.baseDir, relative);
  if (!body) return null;
  return `## Loaded playbook: ${relative}\nFollow this for this turn. Do not load the rest of the skill tree unless needed.\n\n${body}`;
}

/**
 * Prepend york-os (and at most one matching reference playbook) for company/work asks.
 */
export function expandYorkOsSkillIntent(
  prompt: string,
  skills: ExpandableSkillRef[],
  forcedKind?: YorkOsReferenceKind | null
): SkillIntentExpandResult {
  if (hasSkillBlock(prompt, YORK_OS_SKILL_BLOCK_RE)) {
    return { expanded: false, text: prompt };
  }

  const kind = forcedKind !== undefined ? forcedKind : classifyYorkOsIntent(prompt);
  if (!kind) {
    return { expanded: false, text: prompt };
  }

  const skill = findSkill(skills, YORK_OS_SKILL_NAME);
  if (!skill) {
    return { expanded: false, text: prompt };
  }

  return wrapExpanded(prompt, skill, yorkOsReferenceMarkdown(skill, kind), { reference: kind });
}

/**
 * Prefer Jev skill/playbook Choice; fall back to regex classifiers.
 */
export async function resolveSkillIntentExpansions(
  prompt: string,
  skills: ExpandableSkillRef[],
  options?: { orbitConnected?: boolean }
): Promise<SkillIntentExpandResult[]> {
  const results: SkillIntentExpandResult[] = [];
  let jevIntent: string | null = null;
  try {
    const { jevClassifySkillIntent } = await import('../jev/auto-skill-jev');
    jevIntent = await jevClassifySkillIntent(prompt);
  } catch {
    jevIntent = null;
  }

  const forceLaunchPad = jevIntent === 'launchpad';
  const forceHtml = jevIntent === 'html_artifact';
  const forceGoal = jevIntent === 'goal_runner';
  const yorkKindFromJev: YorkOsReferenceKind | null | undefined =
    jevIntent === 'meeting_prep'
      ? 'meeting-prep'
      : jevIntent === 'work_brief'
        ? 'work-brief'
        : jevIntent === 'client_status'
          ? 'client-status'
          : jevIntent === 'project_status'
            ? 'project-status'
            : jevIntent === 'confluence'
              ? 'confluence'
              : jevIntent === 'york_os_core'
                ? 'core'
                : jevIntent === 'none'
                  ? null
                  : undefined;

  results.push(
    expandLaunchPadSkillIntent(prompt, skills, forceLaunchPad ? { force: true } : undefined)
  );
  results.push(expandYorkOsSkillIntent(prompt, skills, yorkKindFromJev));
  results.push(expandHtmlArtifactSkillIntent(prompt, skills, forceHtml));
  results.push(expandGoalRunnerSkillIntent(prompt, skills, forceGoal));
  results.push(expandOrbitSkillIntent(prompt, skills, options?.orbitConnected === true));
  return results;
}

export function isHtmlArtifactIntent(prompt: string): boolean {
  const text = stripSkillBlocks(prompt);
  if (!text) return false;
  if (/\b(pptx|docx|xlsx|pdf|powerpoint|ms\s*word|excel)\b/i.test(text)) return false;
  if (isConfluenceDocumentIntent(text)) return false;
  return isVisualCreateAsk(text);
}

export function expandHtmlArtifactSkillIntent(
  prompt: string,
  skills: ExpandableSkillRef[],
  force?: boolean
): SkillIntentExpandResult {
  if (hasSkillBlock(prompt, HTML_ARTIFACT_SKILL_BLOCK_RE)) {
    return { expanded: false, text: prompt };
  }
  if (!force && !isHtmlArtifactIntent(prompt)) {
    return { expanded: false, text: prompt };
  }
  const skill = findSkill(skills, HTML_ARTIFACT_SKILL_NAME);
  if (!skill) {
    return { expanded: false, text: prompt };
  }
  const reportNote = isYorkReportIntent(prompt)
    ? [
        '## York IE report style (required this turn)',
        `This is a report. Before writing, Read \`${path.join(skill.baseDir, 'york-report-template.html')}\`. Take its CSS, classification strip, cover, AI disclosure, and footer. Write a new file under outputs/.`,
        'The template body is a sample, not an outline. Every section is guidance. Include a section only when this report has something to say there.',
        'Do not generate document control, contents, summary, background, method, findings, options, recommendations, risks, next steps, or appendix unless they are needed. Do not leave empty sections or placeholder rows.',
        'Use only the component kit named in the template header. Update both @page footer strings with the client name and report ID.',
        'Status stays Draft and human review stays Pending unless the user said someone already reviewed it. Do not invent people, figures, or a different layout.',
      ].join('\n')
    : null;
  return wrapExpanded(prompt, skill, reportNote);
}

/** `/goal` start or an automated goal-loop tick (already carries GOAL_STATUS instructions). */
export function isGoalTickPrompt(prompt: string): boolean {
  const text = stripSkillBlocks(prompt);
  if (!text) return false;
  if (/\bGOAL_STATUS\b/.test(text)) return true;
  if (/\bcontinue working toward (this |the )?goal\b/i.test(text)) return true;
  if (/^\/goal\b/i.test(text)) return true;
  return false;
}

/**
 * Goal-shaped ask: the user explicitly wants autonomous work until an outcome is reached
 * ("keep going until tests pass", "don't stop until it's shipped"). Plain one-off asks
 * ("fix this bug", "make tests pass") are not goals.
 */
export function isGoalRunnerIntent(prompt: string): boolean {
  if (isGoalTickPrompt(prompt)) return true;
  const text = stripSkillBlocks(prompt);
  if (!text) return false;
  const persist =
    /\b(keep (going|working|at it|iterating|trying)|don'?t stop|do not stop|work (on (it|this|that) )?|continue( working)?|loop|iterate|run autonomously)\b[^.?!\n]{0,60}?\buntil\b[^.?!\n]{0,60}?\b(done|finished|complete[d]?|green|pass(es|ing)?|fixed|resolved|shipped|works?|working|succeeds?|live|deployed|met|achieved)\b/i;
  if (persist.test(text)) return true;
  if (
    /\b(until|till) (it'?s |it is |everything is |all )?(done|finished|complete)\b/i.test(text) &&
    /\b(keep|continue|don'?t stop|do not stop|autonomous(ly)?)\b/i.test(text)
  ) {
    return true;
  }
  return false;
}

/**
 * York IE Orbit (throughline) — strategic initiatives, not the Matter radar orbit.
 * Matter phrases like "now orbit" do not match unless the prompt is clearly the product.
 */
export function isOrbitSkillIntent(prompt: string): boolean {
  const text = stripSkillBlocks(prompt);
  if (!text) return false;

  if (
    /\bthroughline\b/i.test(text) ||
    /orbit\.yorkdevs\.link/i.test(text) ||
    /\byork ie orbit\b/i.test(text)
  ) {
    return true;
  }

  const matterOrbitOnly =
    /\b(now|today|this week|week|watching)\s+orbit\b/i.test(text) &&
    !/\binitiatives?\b/i.test(text);

  if (/\borbit\b/i.test(text) && !matterOrbitOnly) return true;

  if (
    /\binitiatives?\b/i.test(text) &&
    /\b(milestones?|resourcing|weekly status|portfolio|strategic pillars?|function heads?|function leads?|gap analysis|review decks?)\b/i.test(
      text
    )
  ) {
    return true;
  }

  return false;
}

/**
 * Inject the Orbit skill only when the Orbit / throughline MCP connector is connected
 * and the prompt is about that product.
 */
export function expandOrbitSkillIntent(
  prompt: string,
  skills: ExpandableSkillRef[],
  connected?: boolean
): SkillIntentExpandResult {
  if (!connected) {
    return { expanded: false, text: prompt };
  }
  if (hasSkillBlock(prompt, ORBIT_SKILL_BLOCK_RE)) {
    return { expanded: false, text: prompt };
  }
  if (!isOrbitSkillIntent(prompt)) {
    return { expanded: false, text: prompt };
  }
  const skill = findSkill(skills, ORBIT_SKILL_NAME);
  if (!skill) {
    return { expanded: false, text: prompt };
  }
  return wrapExpanded(prompt, skill);
}

export function expandGoalRunnerSkillIntent(
  prompt: string,
  skills: ExpandableSkillRef[],
  force?: boolean
): SkillIntentExpandResult {
  const goalTurn = Boolean(force) || isGoalRunnerIntent(prompt);
  if (!goalTurn) {
    return { expanded: false, text: prompt };
  }
  if (hasSkillBlock(prompt, GOAL_RUNNER_SKILL_BLOCK_RE)) {
    return { expanded: false, text: prompt, goalTurn };
  }
  const skill = findSkill(skills, GOAL_RUNNER_SKILL_NAME);
  if (!skill) {
    return { expanded: false, text: prompt, goalTurn };
  }
  return { ...wrapExpanded(prompt, skill), goalTurn };
}
