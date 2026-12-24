import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatCompactTokens, type BudgetMeterTone } from '../../shared/fe-budget-gate';
import { refreshWorkspaceBudgets } from '../hooks/useWorkspaceBudgetCheck';
import { useAppStore } from '../store';
import {
  BudgetUsageTrack,
  HubBudgetSummaryPanel,
  toneStatusKey,
  useHubBudgetDisplay,
} from './HubBudgetSummary';
import { Tooltip } from './ui/Tooltip';

function toneBorderClass(tone: BudgetMeterTone): string {
  if (tone === 'over') return 'border-error/40';
  if (tone === 'warning') return 'border-warning/40';
  return 'border-border';
}

/** Compact Hub AI budget chip next to the model picker. Click opens usage summary. */
export function HubBudgetMeter() {
  const { t } = useTranslation();
  const { meterPercent, userTone, userPercent, projectPercent, activeSource } =
    useHubBudgetDisplay();
  const setShowSettings = useAppStore((s) => s.setShowSettings);
  const setSettingsTab = useAppStore((s) => s.setSettingsTab);
  const hubUsage = useAppStore((s) => s.hubUsage);
  const [open, setOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    void refreshWorkspaceBudgets({ forceRefresh: false });
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (userTone == null || meterPercent == null) return null;

  const showProjectTrack =
    projectPercent != null && userPercent != null && activeSource === 'project';

  const status = t(toneStatusKey(userTone));
  const tokens = hubUsage?.lastTurnTokens;
  const tooltipParts = [t('workspace.budget.title'), status];
  if (tokens != null && tokens > 0) {
    tooltipParts.push(t('workspace.budget.lastReply', { tokens: formatCompactTokens(tokens) }));
  }
  tooltipParts.push(t('workspace.budget.meterHint'));
  const tooltip = tooltipParts.join(' · ');

  const openSettings = () => {
    setOpen(false);
    setSettingsTab('general');
    setShowSettings(true);
  };

  const onRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await refreshWorkspaceBudgets({ forceRefresh: true });
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div ref={rootRef} className="relative shrink-0">
      <Tooltip label={tooltip} side="top" disabled={open}>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-haspopup="dialog"
          className={`composer-budget-meter flex h-8 w-[3.25rem] cursor-pointer flex-col justify-center gap-0.5 rounded-xl border px-1.5 transition-colors hover:bg-surface-hover ${toneBorderClass(userTone)} ${open ? 'bg-surface-hover' : ''}`}
          aria-label={tooltip}
        >
          <BudgetUsageTrack percent={meterPercent} className="w-full" barClassName="h-1.5" />
          {showProjectTrack && userPercent != null && (
            <BudgetUsageTrack percent={userPercent} className="w-full" barClassName="h-1" />
          )}
        </button>
      </Tooltip>

      {open ? (
        <div
          role="dialog"
          aria-label={t('workspace.budget.title')}
          className="absolute bottom-[calc(100%+8px)] right-0 z-[80] w-[min(320px,calc(100vw-2rem))] rounded-[14px] border border-border-subtle bg-surface-raised p-3 shadow-elevated animate-fade-in"
        >
          <HubBudgetSummaryPanel
            compact
            refreshing={refreshing}
            onRefresh={() => void onRefresh()}
            onViewSettings={openSettings}
          />
        </div>
      ) : null}
    </div>
  );
}

// Re-export for any callers that imported UI helpers from this module.
export {
  BudgetUsageTrack,
  formatNextMonthRenewal,
  toneDetailKey,
  toneStatusKey,
} from './HubBudgetSummary';
