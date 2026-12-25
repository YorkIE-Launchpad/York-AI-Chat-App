import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHROME_MCP_SERVER_ID,
  DEFAULT_GMAIL_MCP_SERVER_ID,
  DEFAULT_GITHUB_MCP_SERVER_ID,
  DEFAULT_GOOGLE_CALENDAR_MCP_SERVER_ID,
  DEFAULT_GOOGLE_DRIVE_MCP_SERVER_ID,
  DEFAULT_HUB_MCP_SERVER_ID,
  DEFAULT_JIRA_MCP_SERVER_ID,
  DEFAULT_LAUNCHPAD_MCP_SERVER_ID,
  DEFAULT_SLACK_MCP_SERVER_ID,
} from '../src/shared/mcp-defaults';
import {
  faviconCandidatesFromServerUrl,
  faviconUrlFromServerUrl,
  integrationAppIconSourceForMatter,
  integrationBrandForMatterSource,
  resolveIntegrationAppIcon,
} from '../src/shared/integration-app-icon';

describe('resolveIntegrationAppIcon', () => {
  it('maps OAuth connector ids to original brand marks', () => {
    expect(resolveIntegrationAppIcon({ connectorId: 'slack' })).toEqual({
      type: 'brand',
      brand: 'slack',
    });
    expect(resolveIntegrationAppIcon({ connectorId: 'google' })).toEqual({
      type: 'brand',
      brand: 'google',
    });
    expect(resolveIntegrationAppIcon({ connectorId: 'zoom' })).toEqual({
      type: 'brand',
      brand: 'zoom',
    });
  });

  it('maps built-in MCP server ids to original app icons', () => {
    expect(resolveIntegrationAppIcon({ id: DEFAULT_SLACK_MCP_SERVER_ID, name: 'Slack' })).toEqual({
      type: 'brand',
      brand: 'slack',
    });
    expect(resolveIntegrationAppIcon({ id: DEFAULT_GMAIL_MCP_SERVER_ID })).toEqual({
      type: 'brand',
      brand: 'gmail',
    });
    expect(resolveIntegrationAppIcon({ id: DEFAULT_GOOGLE_DRIVE_MCP_SERVER_ID })).toEqual({
      type: 'brand',
      brand: 'googledrive',
    });
    expect(resolveIntegrationAppIcon({ id: DEFAULT_GOOGLE_CALENDAR_MCP_SERVER_ID })).toEqual({
      type: 'brand',
      brand: 'googlecalendar',
    });
    expect(resolveIntegrationAppIcon({ id: DEFAULT_JIRA_MCP_SERVER_ID })).toEqual({
      type: 'brand',
      brand: 'jira',
    });
    expect(resolveIntegrationAppIcon({ id: DEFAULT_GITHUB_MCP_SERVER_ID })).toEqual({
      type: 'brand',
      brand: 'github',
    });
    expect(resolveIntegrationAppIcon({ id: DEFAULT_CHROME_MCP_SERVER_ID })).toEqual({
      type: 'brand',
      brand: 'chrome',
    });
    expect(resolveIntegrationAppIcon({ id: DEFAULT_HUB_MCP_SERVER_ID })).toEqual({
      type: 'brand',
      brand: 'york',
    });
    expect(resolveIntegrationAppIcon({ id: DEFAULT_LAUNCHPAD_MCP_SERVER_ID })).toEqual({
      type: 'brand',
      brand: 'launchpad',
    });
  });

  it('maps combined Atlassian display name and MCP tool server labels', () => {
    expect(resolveIntegrationAppIcon({ name: 'Jira & Confluence' })).toEqual({
      type: 'brand',
      brand: 'jira',
    });
    expect(resolveIntegrationAppIcon({ name: 'York_IE_HUB' })).toEqual({
      type: 'brand',
      brand: 'york',
    });
    expect(resolveIntegrationAppIcon({ name: 'R&D Launchpad' })).toEqual({
      type: 'brand',
      brand: 'launchpad',
    });
  });

  it('uses a remote server favicon when the app is not a known brand', () => {
    expect(
      resolveIntegrationAppIcon({
        name: 'Acme Docs',
        url: 'https://mcp.acme.example/mcp',
      })
    ).toEqual({
      type: 'favicon',
      url: 'https://mcp.acme.example/apple-touch-icon.png',
      urls: faviconCandidatesFromServerUrl('https://mcp.acme.example/mcp'),
      fallbackLabel: 'Acme Docs',
    });
  });

  it('reads mcp-remote URLs from stdio args for favicon lookup', () => {
    expect(
      resolveIntegrationAppIcon({
        name: 'Custom Remote',
        args: ['-y', 'mcp-remote', 'https://tools.example.org/mcp'],
      })
    ).toEqual({
      type: 'favicon',
      url: 'https://tools.example.org/apple-touch-icon.png',
      urls: faviconCandidatesFromServerUrl('https://tools.example.org/mcp'),
      fallbackLabel: 'Custom Remote',
    });
  });

  it('maps Matter sources to the original app marks used on the radar', () => {
    expect(integrationBrandForMatterSource('gmail')).toBe('gmail');
    expect(integrationBrandForMatterSource('slack')).toBe('slack');
    expect(integrationBrandForMatterSource('jira')).toBe('jira');
    expect(integrationBrandForMatterSource('calendar')).toBe('googlecalendar');
    expect(integrationBrandForMatterSource('meeting')).toBe('zoom');
    expect(integrationBrandForMatterSource('drive')).toBe('googledrive');
    expect(integrationBrandForMatterSource('hub')).toBe('york');
    expect(integrationBrandForMatterSource('launchpad')).toBe('launchpad');
    expect(integrationBrandForMatterSource('fused')).toBe('york');
    expect(resolveIntegrationAppIcon(integrationAppIconSourceForMatter('hub'))).toEqual({
      type: 'brand',
      brand: 'york',
    });
    expect(resolveIntegrationAppIcon(integrationAppIconSourceForMatter('calendar'))).toEqual({
      type: 'brand',
      brand: 'googlecalendar',
    });
  });

  it('falls back to initials for local stdio servers without a brand or URL', () => {
    expect(resolveIntegrationAppIcon({ name: 'Filesystem' })).toEqual({
      type: 'initials',
      label: 'Filesystem',
    });
  });
});

describe('faviconUrlFromServerUrl', () => {
  it('prefers the original apple-touch icon, then favicon files', () => {
    expect(faviconUrlFromServerUrl('https://api.githubcopilot.com/mcp/')).toBe(
      'https://api.githubcopilot.com/apple-touch-icon.png'
    );
    expect(faviconCandidatesFromServerUrl('https://api.githubcopilot.com/mcp/')).toEqual([
      'https://api.githubcopilot.com/apple-touch-icon.png',
      'https://api.githubcopilot.com/apple-touch-icon-precomposed.png',
      'https://api.githubcopilot.com/favicon.png',
      'https://api.githubcopilot.com/favicon.ico',
      'https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https%3A%2F%2Fapi.githubcopilot.com&size=128',
    ]);
  });

  it('rejects non-http URLs', () => {
    expect(faviconUrlFromServerUrl('file:///tmp/server')).toBeNull();
    expect(faviconUrlFromServerUrl('not a url')).toBeNull();
  });
});
