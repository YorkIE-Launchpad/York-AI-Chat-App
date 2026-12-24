import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import {
  budgetMeterFillPercent,
  budgetMeterTone,
  formatCompactTokens,
  type ActiveBudgetSource,
  type BudgetMeterTone,
} from '../../shared/fe-budget-gate';
import { useAppStore } from '../store';
import { relativeAgo } from './today/today-format';
import { TooltipButton } from './ui/Tooltip';

function toneFillClass(tone: BudgetMeterTone): string {
  if (tone === 'over') return 'bg-error';
  if (tone === 'warning') return 'bg-warning';
  return 'bg-accent';
}

function toneBorderClass(tone: BudgetMeterTone): string {
  if (tone === 'over') return 'border-error/40';
  if (tone === 'warning') return 'border-warning/40';
  return 'border-border';
}

export function toneStatusKey(tone: BudgetMeterTone): string {
  if (tone === 'over') return 'workspace.budget.over';
  if (tone === 'warning') return 'workspace.budget.high';
  return 'workspace.budget.onTrack';
}

export function toneDetailKey(tone: BudgetMeterTone): string {
  if (tone === 'over') return 'workspace.budget.overDetail';
  if (tone === 'warning') return 'workspace.budget.highDetail';
  return 'workspace.budget.onTrackDetail';
}

export function BudgetUsageTrack({
  percent,
  className = 'w-12',
  barClassName = 'h-1.5',
}: {
  percent: number;
  className?: string;
  barClassName?: string;
}) {
  const tone = budgetMeterTone(percent) ?? 'ok';
  const fill = budgetMeterFillPercent(percent);
  return (
    <div className={`relative ${className}`}>
      <div
        className={`w-full overflow-hidden rounded-full border bg-surface-muted ${toneBorderClass(tone)} ${barClassName}`}
      >
        <div
          className={`h-full rounded-full transition-all duration-500 ease-out ${toneFillClass(tone)}`}
          style={{ width: `${fill}%` }}
        />
      </div>
      {tone === 'over' && (
        <span
          className="absolute -right-px top-1/2 h-2.5 w-0.5 -translate-y-1/2 rounded-full bg-error"
          aria-hidden
        />
      )}
    </div>
  );
}

export function formatNextMonthRenewal(now = new Date()): string {
  return new Date(now.getFullYear(), now.getMonth() + 1, 1).toLocaleDateString(undefined, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

function toneTextClass(tone: BudgetMeterTone): string {
  if (tone === 'over') return 'text-error';
  if (tone === 'warning') return 'text-warning';
  return 'text-text-secondary';
}

export function BudgetUsageCompactRow({
  label,
  percent,
  emphasized,
}: {
  label: string;
  percent: number;
  emphasized?: boolean;
}) {
  const { t } = useTranslation();
  const tone = budgetMeterTone(percent) ?? 'ok';
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-3">
        <p
          className={`min-w-0 truncate ${emphasized ? 'text-[13px] font-medium text-text-primary' : 'text-sm text-text-primary'}`}
        >
          {label}
        </p>
        <span className={`shrink-0 text-xs font-medium ${toneTextClass(tone)}`}>
          {t(toneStatusKey(tone))}
        </span>
      </div>
      <BudgetUsageTrack
        percent={percent}
        className="w-full"
        barClassName={emphasized ? 'h-2' : 'h-1.5'}
      />
    </div>
  );
}

export function useHubBudgetDisplay() {
  const hubUsage = useAppStore((s) => s.hubUsage);
  const activeDivision = useAppStore((s) => s.activeDivision);

  return useMemo(() => {
    const userPercent = hubUsage?.userBudgetPercent ?? null;
    const projectPercent =
      activeDivision?.kind === 'project' || activeDivision?.kind === 'client'
        ? (hubUsage?.projectBudgetPercent ?? null)
        : null;
    const activeSource: ActiveBudgetSource = hubUsage?.activeSource ?? 'none';
    const meterPercent =
      activeSource === 'project' && projectPercent != null ? projectPercent : userPercent;
    const userTone = budgetMeterTone(meterPercent);

    const projectLabel =
      activeDivision?.kind === 'project' && activeDivision.name
        ? activeDivision.name
        : activeDivision?.kind === 'client' && activeDivision.clientName
          ? activeDivision.clientName
          : null;

    const activeAllowanceLabel =
      activeSource === 'project'
        ? projectLabel
          ? { key: 'workspace.budget.projectNamed' as const, name: projectLabel }
          : { key: 'workspace.budget.project' as const, name: undefined }
        : activeSource === 'user'
          ? { key: 'workspace.budget.you' as const, name: undefined }
          : null;

    return {
      hubUsage,
      userPercent,
      projectPercent,
      activeSource,
      meterPercent,
      userTone,
      projectLabel,
      activeAllowanceLabel,
      lastTokens: hubUsage?.lastTurnTokens ?? null,
      updatedAt: hubUsage?.updatedAt ?? null,
      renewsOn: formatNextMonthRenewal(),
    };
  }, [hubUsage, activeDivision]);
}

type HubBudgetSummaryPanelProps = {
  onRefresh: () => void;
  refreshing: boolean;
  onViewSettings?: () => void;
  compact?: boolean;
};

export function HubBudgetSummaryPanel({
  onRefresh,
  refreshing,
  onViewSettings,
  compact = false,
}: HubBudgetSummaryPanelProps) {
  const { t } = useTranslation();
  const {
    userPercent,
    projectPercent,
    activeSource,
    userTone,
    projectLabel,
    activeAllowanceLabel,
    lastTokens,
    updatedAt,
    renewsOn,
  } = useHubBudgetDisplay();

  if (userPercent == null && projectPercent == null) {
    return (
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <h4 className={`font-semibold text-text-primary ${compact ? 'text-[13px]' : 'text-sm'}`}>
            {t('workspace.budget.title')}
          </h4>
          <TooltipButton
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            tooltip={t('workspace.budget.refresh')}
            aria-label={t('workspace.budget.refresh')}
            className="ml-auto inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-surface-hover hover:text-text-primary disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
          </TooltipButton>
        </div>
        <p className="text-sm text-text-secondary">
          {activeSource !== 'none'
            ? t('workspace.budget.dataUnavailableDetail')
            : t('workspace.budget.noYorkAllowance')}
        </p>
        <p className="text-xs text-text-secondary">{t('workspace.budget.askManager')}</p>
        {onViewSettings ? (
          <button
            type="button"
            onClick={onViewSettings}
            className="w-full rounded-lg border border-border-subtle bg-surface px-2.5 py-1.5 text-[12px] font-medium text-text-primary transition-colors hover:bg-surface-hover"
          >
            {t('workspace.budget.viewInSettings')}
          </button>
        ) : null}
      </div>
    );
  }

  const detailTone = userTone ?? 'ok';
  const detailText = t(toneDetailKey(detailTone), { renewsOn });

  const youRowLabel = t('workspace.budget.you');
  const projectRowLabel = projectLabel
    ? t('workspace.budget.projectNamed', { name: projectLabel })
    : t('workspace.budget.project');

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <h4 className={`font-semibold text-text-primary ${compact ? 'text-[13px]' : 'text-sm'}`}>
          {t('workspace.budget.title')}
        </h4>
        <span className="ml-auto text-[11px] text-text-muted">
          {updatedAt ? t('workspace.budget.checked', { when: relativeAgo(t, updatedAt) }) : null}
        </span>
        <TooltipButton
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          tooltip={t('workspace.budget.refresh')}
          aria-label={t('workspace.budget.refresh')}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-surface-hover hover:text-text-primary disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
        </TooltipButton>
      </div>

      {activeAllowanceLabel ? (
        <p className="text-[11px] leading-snug text-text-muted">
          {t('workspace.budget.gatingPaidModels')}{' '}
          <span className="font-medium text-text-secondary">
            {activeAllowanceLabel.name
              ? t(activeAllowanceLabel.key, { name: activeAllowanceLabel.name })
              : t(activeAllowanceLabel.key)}
          </span>
        </p>
      ) : null}

      <p className="text-[12px] leading-snug text-text-secondary">{detailText}</p>

      {userPercent != null && (
        <BudgetUsageCompactRow
          label={youRowLabel}
          percent={userPercent}
          emphasized={activeSource !== 'project'}
        />
      )}
      {projectPercent != null && (
        <BudgetUsageCompactRow
          label={projectRowLabel}
          percent={projectPercent}
          emphasized={activeSource === 'project'}
        />
      )}

      <p className="text-[11px] text-text-muted">
        {t('workspace.budget.renewsOn', { renewsOn })}
        {lastTokens != null && lastTokens > 0
          ? ` · ${t('workspace.budget.lastReply', { tokens: formatCompactTokens(lastTokens) })}`
          : ''}
      </p>
      <p className="text-[11px] text-text-secondary">{t('workspace.budget.askManager')}</p>

      {onViewSettings ? (
        <button
          type="button"
          onClick={onViewSettings}
          className="w-full rounded-lg border border-border-subtle bg-surface px-2.5 py-1.5 text-[12px] font-medium text-text-primary transition-colors hover:bg-surface-hover"
        >
          {t('workspace.budget.viewInSettings')}
        </button>
      ) : null}
    </div>
  );
}
