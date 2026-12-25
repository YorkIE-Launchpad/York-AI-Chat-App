/**
 * Resolve which original app icon an integration should show.
 * Known products map to brand marks; unknown HTTP MCP servers use the origin favicon.
 */

import type { MatterSource } from './matter';
import {
  DEFAULT_ATLASSIAN_MCP_DISPLAY_NAME,
  DEFAULT_CHROME_MCP_SERVER_ID,
  DEFAULT_CONFLUENCE_MCP_SERVER_ID,
  DEFAULT_GMAIL_MCP_SERVER_ID,
  DEFAULT_GITHUB_MCP_SERVER_ID,
  DEFAULT_GOOGLE_CALENDAR_MCP_SERVER_ID,
  DEFAULT_GOOGLE_DRIVE_MCP_SERVER_ID,
  DEFAULT_GTM_LAUNCHPAD_MCP_SERVER_ID,
  DEFAULT_GTM_PULSE_MCP_SERVER_ID,
  DEFAULT_HUB_MCP_SERVER_ID,
  DEFAULT_JIRA_MCP_SERVER_ID,
  DEFAULT_LAUNCHPAD_MCP_SERVER_ID,
  DEFAULT_RND_PULSE_MCP_SERVER_ID,
  DEFAULT_SLACK_MCP_SERVER_ID,
  isGithubRemoteMcpUrl,
} from './mcp-defaults';

export type IntegrationBrandId =
  | 'slack'
  | 'google'
  | 'gmail'
  | 'googledrive'
  | 'googlecalendar'
  | 'jira'
  | 'confluence'
  | 'github'
  | 'chrome'
  | 'zoom'
  | 'york'
  | 'launchpad'
  | 'pulse';

export type IntegrationAppIconSource = {
  id?: string;
  name?: string;
  url?: string;
  args?: string[];
  connectorId?: string;
};

export type ResolvedIntegrationAppIcon =
  | { type: 'brand'; brand: IntegrationBrandId }
  | { type: 'favicon'; url: string; urls: string[]; fallbackLabel: string }
  | { type: 'initials'; label: string };

const BRAND_BY_SERVER_ID: Record<string, IntegrationBrandId> = {
  [DEFAULT_SLACK_MCP_SERVER_ID]: 'slack',
  [DEFAULT_GMAIL_MCP_SERVER_ID]: 'gmail',
  [DEFAULT_GOOGLE_DRIVE_MCP_SERVER_ID]: 'googledrive',
  [DEFAULT_GOOGLE_CALENDAR_MCP_SERVER_ID]: 'googlecalendar',
  [DEFAULT_JIRA_MCP_SERVER_ID]: 'jira',
  [DEFAULT_CONFLUENCE_MCP_SERVER_ID]: 'confluence',
  [DEFAULT_GITHUB_MCP_SERVER_ID]: 'github',
  [DEFAULT_CHROME_MCP_SERVER_ID]: 'chrome',
  [DEFAULT_HUB_MCP_SERVER_ID]: 'york',
  [DEFAULT_LAUNCHPAD_MCP_SERVER_ID]: 'launchpad',
  [DEFAULT_GTM_LAUNCHPAD_MCP_SERVER_ID]: 'launchpad',
  [DEFAULT_RND_PULSE_MCP_SERVER_ID]: 'pulse',
  [DEFAULT_GTM_PULSE_MCP_SERVER_ID]: 'pulse',
};

const BRAND_BY_CONNECTOR_ID: Record<string, IntegrationBrandId> = {
  slack: 'slack',
  google: 'google',
  zoom: 'zoom',
};

const BRAND_BY_MATTER_SOURCE: Record<MatterSource, IntegrationBrandId> = {
  gmail: 'gmail',
  slack: 'slack',
  jira: 'jira',
  calendar: 'googlecalendar',
  meeting: 'zoom',
  drive: 'googledrive',
  hub: 'york',
  launchpad: 'launchpad',
  fused: 'york',
};

export function integrationBrandForMatterSource(source: MatterSource): IntegrationBrandId {
  return BRAND_BY_MATTER_SOURCE[source] ?? 'york';
}

export function integrationAppIconSourceForMatter(source: MatterSource): IntegrationAppIconSource {
  return { name: integrationBrandForMatterSource(source) };
}

function normalizeKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function brandFromName(name: string | undefined): IntegrationBrandId | null {
  if (!name) return null;
  const key = normalizeKey(name);
  if (!key) return null;
  if (key === 'slack') return 'slack';
  if (key === 'google') return 'google';
  if (key === 'gmail') return 'gmail';
  if (key === 'googledrive' || key === 'drive') return 'googledrive';
  if (key === 'googlecalendar' || key === 'calendar') return 'googlecalendar';
  if (key === 'jira' || key === 'jiraandconfluence' || key === 'jiraconfluence') return 'jira';
  if (key === 'confluence') return 'confluence';
  if (key === 'github') return 'github';
  if (key === 'chrome') return 'chrome';
  if (key === 'zoom') return 'zoom';
  if (key === 'yorkiehub' || key === 'hub' || key === 'yorkie' || key === 'york') return 'york';
  if (key === 'rdlaunchpad' || key === 'launchpad' || key === 'gtmlaunchpad') return 'launchpad';
  if (key === 'rdpulse' || key === 'rndpulse' || key === 'pulse' || key === 'gtmpulse') {
    return 'pulse';
  }
  if (name === DEFAULT_ATLASSIAN_MCP_DISPLAY_NAME) return 'jira';
  return null;
}

function firstHttpUrl(source: IntegrationAppIconSource): string | undefined {
  if (source.url && /^https?:\/\//i.test(source.url.trim())) {
    return source.url.trim();
  }
  for (const arg of source.args ?? []) {
    const match = String(arg).match(/https?:\/\/[^\s"'<>]+/i);
    if (match) return match[0];
  }
  return undefined;
}

function brandFromUrl(url: string | undefined): IntegrationBrandId | null {
  if (!url) return null;
  if (isGithubRemoteMcpUrl(url)) return 'github';
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === 'mcp.atlassian.com' || host.endsWith('.atlassian.com')) return 'jira';
    if (host.includes('slack.com')) return 'slack';
    if (host === 'mcp.yorkdevs.link' || host.endsWith('.yorkdevs.link')) {
      if (host.startsWith('hub.') || host.includes('hub')) return 'york';
      if (host.includes('launchpad')) return 'launchpad';
      if (host.includes('pulse')) return 'pulse';
    }
  } catch {
    return null;
  }
  return null;
}

export function faviconUrlFromServerUrl(url: string): string | null {
  const urls = faviconCandidatesFromServerUrl(url);
  return urls[0] ?? null;
}

/** Highest-quality original site icons first, then the classic favicon, then a 128px resolver. */
export function faviconCandidatesFromServerUrl(url: string): string[] {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return [];
    const origin = parsed.origin;
    const encoded = encodeURIComponent(origin);
    return [
      `${origin}/apple-touch-icon.png`,
      `${origin}/apple-touch-icon-precomposed.png`,
      `${origin}/favicon.png`,
      `${origin}/favicon.ico`,
      `https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=${encoded}&size=128`,
    ];
  } catch {
    return [];
  }
}

export function resolveIntegrationAppIcon(
  source: IntegrationAppIconSource
): ResolvedIntegrationAppIcon {
  const connectorBrand = source.connectorId ? BRAND_BY_CONNECTOR_ID[source.connectorId] : undefined;
  if (connectorBrand) return { type: 'brand', brand: connectorBrand };

  if (source.id && BRAND_BY_SERVER_ID[source.id]) {
    return { type: 'brand', brand: BRAND_BY_SERVER_ID[source.id] };
  }

  const named = brandFromName(source.name);
  if (named) return { type: 'brand', brand: named };

  const remoteUrl = firstHttpUrl(source);
  const urlBrand = brandFromUrl(remoteUrl);
  if (urlBrand) return { type: 'brand', brand: urlBrand };

  const urls = remoteUrl ? faviconCandidatesFromServerUrl(remoteUrl) : [];
  const label = (source.name || source.id || 'App').trim() || 'App';
  if (urls.length > 0) {
    return { type: 'favicon', url: urls[0], urls, fallbackLabel: label };
  }

  return { type: 'initials', label };
}

export function integrationAppInitials(label: string): string {
  const parts = label.replace(/[_-]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
}
