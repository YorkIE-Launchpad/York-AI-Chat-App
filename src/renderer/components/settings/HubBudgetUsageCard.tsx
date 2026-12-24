import { useState } from 'react';
import { HubBudgetSummaryPanel } from '../HubBudgetSummary';
import { refreshWorkspaceBudgets } from '../../hooks/useWorkspaceBudgetCheck';

/** Settings → General: personal bar always when present; project bar in a project workspace. */
export function HubBudgetUsageCard() {
  const [refreshing, setRefreshing] = useState(false);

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
    <div className="space-y-3 rounded-lg border border-border bg-surface p-4">
      <HubBudgetSummaryPanel onRefresh={() => void onRefresh()} refreshing={refreshing} />
    </div>
  );
}
