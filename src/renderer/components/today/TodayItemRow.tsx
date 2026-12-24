import { forwardRef, memo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BellOff,
  Check,
  CircleDashed,
  ExternalLink,
  MoreHorizontal,
  PanelRightOpen,
  Pin,
  X,
} from 'lucide-react';
import type { MatterItem } from '../../../shared/matter';
import { Menu, type MenuEntry } from '../ui/Menu';
import { IntegrationAppIcon } from '../integrations/IntegrationAppIcon';
import { integrationAppIconSourceForMatter } from '../../../shared/integration-app-icon';
import { dueLabel, primaryActionLabel, severityTagClass, sourceName } from './today-format';

interface TodayItemRowProps {
  item: MatterItem;
  /** Detail drawer is open for this row. */
  selected?: boolean;
  /** Brief jump-to-item flash (radar / deep link). */
  flashing?: boolean;
  tracked: boolean;
  onOpenDetail: () => void;
  onHandleChat: () => void;
  onSnooze: () => void;
  onDone: () => void;
  onDismiss: (mute: boolean) => void;
  onPin: () => void;
  onOpenSource: () => void;
  onAddToFollowUps?: () => void;
}

export const TodayItemRow = memo(
  forwardRef<HTMLDivElement, TodayItemRowProps>(function TodayItemRow(
    {
      item,
      selected = false,
      flashing = false,
      tracked,
      onOpenDetail,
      onHandleChat,
      onSnooze,
      onDone,
      onDismiss,
      onPin,
      onOpenSource,
      onAddToFollowUps,
    },
    ref
  ) {
    const { t } = useTranslation();
    const due = dueLabel(t, item.dueAt);
    const tag =
      due ??
      (item.severity === 'critical'
        ? t('today.tag.urgent')
        : item.severity === 'warning'
          ? t('today.tag.attention')
          : null);
    const sourceLine = [sourceName(t, item.source), item.sourceRef.label]
      .filter(Boolean)
      .join(' · ');
    const isWatching = item.orbit === 'watching';
    const hasSource = Boolean(item.sourceRef.url || item.rawDetails?.match(/https?:\/\//));

    const menu: MenuEntry[] = [
      {
        id: 'details',
        label: t('today.action.details'),
        icon: <PanelRightOpen className="h-3.5 w-3.5" />,
        onSelect: onOpenDetail,
      },
      {
        id: 'done',
        label: t('today.action.done'),
        icon: <Check className="h-3.5 w-3.5" />,
        onSelect: onDone,
      },
      ...(onAddToFollowUps
        ? [
            {
              id: 'followup',
              label: tracked ? t('today.action.inFollowUps') : t('today.action.addToFollowUps'),
              icon: <CircleDashed className="h-3.5 w-3.5" />,
              disabled: tracked,
              onSelect: onAddToFollowUps,
            },
          ]
        : []),
      {
        id: 'pin',
        label: item.pinned ? t('today.action.unpin') : t('today.action.pin'),
        icon: <Pin className="h-3.5 w-3.5" />,
        onSelect: onPin,
      },
      ...(hasSource
        ? [
            {
              id: 'open',
              label: t('today.action.openIn', { source: sourceName(t, item.source) }),
              icon: <ExternalLink className="h-3.5 w-3.5" />,
              onSelect: onOpenSource,
            },
          ]
        : []),
      'separator',
      {
        id: 'dismiss',
        label: t('today.action.dismiss'),
        icon: <X className="h-3.5 w-3.5" />,
        onSelect: () => onDismiss(false),
      },
      {
        id: 'mute',
        label: t('today.action.dismissMute'),
        icon: <BellOff className="h-3.5 w-3.5" />,
        onSelect: () => onDismiss(true),
      },
    ];

    return (
      <div
        ref={ref}
        data-item-id={item.id}
        onClick={onOpenDetail}
        tabIndex={-1}
        data-selected={selected ? 'true' : undefined}
        className={`today-list-row group ${flashing ? 'today-row-flash' : ''}`}
      >
        <IntegrationAppIcon
          source={integrationAppIconSourceForMatter(item.source)}
          size={28}
          className="rounded-[7px] bg-surface-raised"
        />
        <div className="min-w-0">
          <h4 className="mb-[3px] mt-px flex items-center gap-1.5 text-[14px] font-semibold text-text-primary">
            {item.pinned ? (
              <Pin className="h-3 w-3 shrink-0 fill-current text-accent-text" />
            ) : null}
            <span className="truncate">{item.title}</span>
          </h4>
          <p className="line-clamp-2 text-[13px] leading-[1.5] text-text-secondary">
            {item.whyItMatters || item.summary}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-2.5 text-[12px] text-text-muted">
            {tag ? (
              <span
                className={`rounded-[5px] px-[7px] py-0.5 text-[11px] font-semibold ${severityTagClass(item.severity)}`}
              >
                {tag}
              </span>
            ) : null}
            {item.projectName ? (
              <span className="truncate font-medium text-text-secondary">{item.projectName}</span>
            ) : null}
            <span className="truncate">{sourceLine}</span>
            {tracked ? (
              <span className="inline-flex items-center gap-1 text-accent-text">
                <CircleDashed className="h-3 w-3" />
                {t('today.inFollowUps')}
              </span>
            ) : null}
          </div>
        </div>
        <div className="today-list-row-actions" onClick={(e) => e.stopPropagation()}>
          {isWatching ? (
            <button type="button" onClick={() => onDismiss(false)} className="btn btn-sm btn-ghost">
              {t('today.action.dismiss')}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onHandleChat}
                className={`btn btn-sm ${item.orbit === 'now' ? 'btn-primary' : 'btn-secondary'}`}
              >
                {primaryActionLabel(t, item)}
              </button>
              <button type="button" onClick={onSnooze} className="btn btn-sm btn-ghost">
                {t('today.action.later')}
              </button>
            </>
          )}
          <Menu
            items={menu}
            trigger={({ open }) => (
              <button
                type="button"
                aria-label={t('today.action.more')}
                aria-expanded={open}
                className="flex h-7 w-7 items-center justify-center rounded-md text-text-muted hover:bg-surface-hover hover:text-text-primary"
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
            )}
          />
        </div>
      </div>
    );
  })
);
