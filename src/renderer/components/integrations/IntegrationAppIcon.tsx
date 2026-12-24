/**
 * Original app icon for an integration / MCP connector.
 * Known products use bundled official full-color marks; unknown HTTP servers
 * load the site's own apple-touch / favicon assets.
 */

import { useEffect, useState } from 'react';
import {
  integrationAppInitials,
  resolveIntegrationAppIcon,
  type IntegrationAppIconSource,
  type IntegrationBrandId,
} from '../../../shared/integration-app-icon';
import chromeIcon from '../../assets/integration-icons/chrome.svg';
import confluenceIcon from '../../assets/integration-icons/confluence.png';
import githubIcon from '../../assets/integration-icons/github.svg';
import gmailIcon from '../../assets/integration-icons/gmail.png';
import googleIcon from '../../assets/integration-icons/google.png';
import googleCalendarIcon from '../../assets/integration-icons/googlecalendar.png';
import googleDriveIcon from '../../assets/integration-icons/googledrive.png';
import jiraIcon from '../../assets/integration-icons/jira.png';
import launchpadIcon from '../../assets/integration-icons/launchpad.png';
import pulseIcon from '../../assets/integration-icons/pulse.png';
import slackIcon from '../../assets/integration-icons/slack.png';
import yorkIcon from '../../assets/integration-icons/york.png';
import zoomIcon from '../../assets/integration-icons/zoom.png';
import { cn } from '../../lib/cn';

const BRAND_ICON: Record<IntegrationBrandId, string> = {
  slack: slackIcon,
  google: googleIcon,
  gmail: gmailIcon,
  googledrive: googleDriveIcon,
  googlecalendar: googleCalendarIcon,
  jira: jiraIcon,
  confluence: confluenceIcon,
  github: githubIcon,
  chrome: chromeIcon,
  zoom: zoomIcon,
  york: yorkIcon,
  launchpad: launchpadIcon,
  pulse: pulseIcon,
};

export function integrationBrandIconSrc(brand: IntegrationBrandId): string {
  return BRAND_ICON[brand];
}

export function IntegrationAppIcon({
  source,
  size = 32,
  className,
}: {
  source: IntegrationAppIconSource;
  size?: number;
  className?: string;
}) {
  const resolved = resolveIntegrationAppIcon(source);
  const faviconUrls = resolved.type === 'favicon' ? resolved.urls : [];
  const faviconKey = faviconUrls.join('|');
  const [faviconIndex, setFaviconIndex] = useState(0);

  useEffect(() => {
    setFaviconIndex(0);
  }, [faviconKey]);

  const label =
    resolved.type === 'favicon'
      ? resolved.fallbackLabel
      : resolved.type === 'initials'
        ? resolved.label
        : source.name || source.connectorId || 'App';

  const brandSrc = resolved.type === 'brand' ? BRAND_ICON[resolved.brand] : null;
  const faviconSrc =
    resolved.type === 'favicon' && faviconIndex < faviconUrls.length
      ? faviconUrls[faviconIndex]
      : null;
  const showInitials = resolved.type === 'initials' || (resolved.type === 'favicon' && !faviconSrc);

  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-md bg-transparent text-[10px] font-semibold uppercase tracking-wide text-text-secondary',
        className
      )}
      style={{ width: size, height: size }}
      aria-hidden
      title={label}
    >
      {brandSrc ? (
        <img src={brandSrc} alt="" className="h-full w-full object-contain" draggable={false} />
      ) : null}
      {faviconSrc ? (
        <img
          src={faviconSrc}
          alt=""
          className="h-full w-full object-contain"
          draggable={false}
          onError={() => setFaviconIndex((index) => index + 1)}
        />
      ) : null}
      {showInitials ? integrationAppInitials(label) : null}
    </span>
  );
}
