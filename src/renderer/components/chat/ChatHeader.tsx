import type { RefObject } from 'react';
import { FileUp, Plug, RefreshCw, Search, Share2, Users, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { parseChatPopoutSessionIdFromHash } from '../../../shared/chat-popout';
import { IconTooltipButton, Tooltip } from '../ui/Tooltip';

const isMac = typeof window !== 'undefined' && window.electronAPI?.platform === 'darwin';

function isChatPopoutWindow(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(parseChatPopoutSessionIdFromHash(window.location.hash));
}

interface ChatHeaderProps {
  title: string;
  workspaceLabel: string;
  shared?: { peerCount: number } | null;
  canShare: boolean;
  onShare: () => void;
  onExport: () => void;
  onFind: () => void;
  findShortcut: string;
  loopLabel?: string | null;
  onStopLoop: () => void;
  connectorCount: number;
  showConnectorLabel: boolean;
  headerRef: RefObject<HTMLDivElement>;
  rightActionsRef: RefObject<HTMLDivElement>;
  connectorMeasureRef: RefObject<HTMLDivElement>;
  connectorBadgeRef: RefObject<HTMLDivElement>;
}

const iconButton =
  'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary disabled:pointer-events-none disabled:opacity-40';

/** Chat header: workspace chip · title · actions. Measure refs keep the connector label from overlapping. */
export function ChatHeader({
  title,
  workspaceLabel,
  shared,
  canShare,
  onShare,
  onExport,
  onFind,
  findShortcut,
  loopLabel,
  onStopLoop,
  connectorCount,
  showConnectorLabel,
  headerRef,
  rightActionsRef,
  connectorMeasureRef,
  connectorBadgeRef,
}: ChatHeaderProps) {
  const { t } = useTranslation();
  const connectorText = t('chat.connectorCount', { count: connectorCount });
  const findHint = t('chat.find.openHint', { shortcut: findShortcut });
  const macPopoutChrome = isMac && isChatPopoutWindow();

  return (
    <div
      ref={headerRef}
      className={`relative flex shrink-0 items-center gap-2.5 border-b border-border-muted bg-background/88 backdrop-blur-md ${
        macPopoutChrome
          ? 'growthos-mac-window-header titlebar-drag pl-20 pr-4 lg:pr-6'
          : 'h-12 px-4 lg:px-6'
      }`}
    >
      <Tooltip label={workspaceLabel}>
        <span className="titlebar-no-drag max-w-[9rem] shrink-0 truncate rounded-md border border-border-subtle bg-surface px-1.5 py-0.5 text-[11px] font-medium leading-5 text-text-secondary">
          {workspaceLabel}
        </span>
      </Tooltip>
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        <Tooltip label={title}>
          <h2 className="min-w-0 flex-1 truncate text-[14px] font-semibold leading-5 tracking-[-0.005em] text-text-primary">
            {title}
          </h2>
        </Tooltip>
        {shared ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-surface-hover px-1.5 py-0.5 text-[10.5px] font-medium leading-5 text-text-muted">
            <Users className="h-3 w-3 shrink-0" />
            {t('chat.collabSharedBadge')}
            {shared.peerCount > 0 ? ` · ${shared.peerCount}` : null}
          </span>
        ) : null}
      </div>
      <div
        ref={rightActionsRef}
        className="titlebar-no-drag relative flex shrink-0 items-center gap-1"
      >
        {loopLabel ? (
          <Tooltip label={t('loop.stopButton')} side="bottom">
            <button
              type="button"
              onClick={onStopLoop}
              className="group mr-1 flex max-w-[10rem] shrink-0 items-center gap-1.5 rounded-full border border-accent/25 bg-accent/10 px-2.5 py-1 text-xs font-medium text-accent-text transition-colors hover:bg-accent/15"
              aria-label={t('loop.stopButton')}
            >
              <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin [animation-duration:3s]" />
              <span className="truncate">{loopLabel}</span>
              <X className="h-3 w-3 shrink-0 opacity-60 group-hover:opacity-100" />
            </button>
          </Tooltip>
        ) : null}
        {connectorCount > 0 ? (
          <>
            <div
              ref={connectorMeasureRef}
              aria-hidden="true"
              className="pointer-events-none fixed -left-[9999px] top-0 opacity-0"
            >
              <div className="flex items-center gap-1.5 px-2.5 py-1">
                <Plug className="h-3.5 w-3.5" />
                <span className="whitespace-nowrap text-xs font-medium">{connectorText}</span>
              </div>
            </div>
            <div
              ref={connectorBadgeRef}
              className="mr-1 flex shrink-0 items-center gap-1.5 rounded-full border border-mcp/15 bg-mcp/8 px-2.5 py-1"
              title={connectorText}
            >
              <Plug className="h-3.5 w-3.5 shrink-0 text-mcp" />
              <span className="whitespace-nowrap text-xs font-medium text-mcp">
                {showConnectorLabel ? connectorText : connectorCount}
              </span>
            </div>
          </>
        ) : null}
        <IconTooltipButton
          type="button"
          onClick={onFind}
          className={iconButton}
          tooltip={findHint}
          tooltipSide="bottom"
          aria-label={t('chat.find.label')}
        >
          <Search className="h-4 w-4" />
        </IconTooltipButton>
        <IconTooltipButton
          type="button"
          onClick={onShare}
          disabled={!canShare}
          className={iconButton}
          tooltip={t('chat.shareChat')}
          tooltipSide="bottom"
        >
          <Share2 className="h-4 w-4" />
        </IconTooltipButton>
        <IconTooltipButton
          type="button"
          onClick={onExport}
          disabled={!canShare}
          className={iconButton}
          tooltip={t('sidebar.exportSession')}
          tooltipSide="bottom"
        >
          <FileUp className="h-4 w-4" />
        </IconTooltipButton>
      </div>
    </div>
  );
}
