import { useMemo, useState } from 'react';
import { Plus, RefreshCw, Search } from 'lucide-react';
import type { TFunction } from 'i18next';
import type { ScheduleTask } from '../../types';
import { cn } from '../../lib/cn';
import { TooltipButton } from '../ui/Tooltip';
import {
  workflowMetaTextClass,
  workflowPanelClass,
  workflowSectionLabelClass,
} from '../workflows/workflowUi';

export interface ScheduleTasksLibraryProps {
  tasks: ScheduleTask[];
  selectedId: string | null;
  isLoading: boolean;
  onSelect: (task: ScheduleTask) => void;
  onNew: () => void;
  onRefresh: () => void;
  taskMetaLine: (task: ScheduleTask) => string;
  nextRunLine: (task: ScheduleTask) => string;
  t: TFunction;
}

export function ScheduleTasksLibrary({
  tasks,
  selectedId,
  isLoading,
  onSelect,
  onNew,
  onRefresh,
  taskMetaLine,
  nextRunLine,
  t,
}: ScheduleTasksLibraryProps) {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tasks;
    return tasks.filter((task) => {
      const haystack = [task.title, task.prompt, taskMetaLine(task), nextRunLine(task)]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [tasks, query, taskMetaLine, nextRunLine]);

  return (
    <aside
      className={cn(
        workflowPanelClass,
        'flex max-h-[32rem] flex-col lg:max-h-none lg:min-h-[28rem]'
      )}
    >
      <div className="shrink-0 space-y-2 border-b border-border-muted px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <p className={workflowSectionLabelClass}>{t('automations.tabSchedules')}</p>
          <div className="flex items-center gap-1">
            <span className={workflowMetaTextClass}>{tasks.length}</span>
            <TooltipButton
              type="button"
              onClick={onNew}
              className="rounded-lg p-1 text-text-muted transition hover:bg-surface-hover hover:text-text-primary"
              tooltip={t('schedule.createTitle')}
              aria-label={t('schedule.createTitle')}
            >
              <Plus className="h-3.5 w-3.5" />
            </TooltipButton>
            <TooltipButton
              type="button"
              onClick={onRefresh}
              disabled={isLoading}
              className="rounded-lg p-1 text-text-muted transition hover:bg-surface-hover hover:text-text-primary disabled:opacity-50"
              tooltip={t('common.refresh', { defaultValue: 'Refresh' })}
              aria-label={t('common.refresh', { defaultValue: 'Refresh' })}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', isLoading && 'animate-spin')} />
            </TooltipButton>
          </div>
        </div>
        <label className="relative block">
          <span className="sr-only">{t('common.search', { defaultValue: 'Search' })}</span>
          <Search
            className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-muted"
            aria-hidden
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('common.search', { defaultValue: 'Search' })}
            className="h-8 w-full rounded-lg border border-border-muted bg-background-secondary/30 pl-8 pr-2 text-xs text-text-primary placeholder:text-text-muted focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/15"
          />
        </label>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {tasks.length === 0 ? (
          <p className={cn(workflowMetaTextClass, 'px-1 py-8 text-center leading-5')}>
            {t('schedule.empty')}
          </p>
        ) : filtered.length === 0 ? (
          <p className={cn(workflowMetaTextClass, 'px-1 py-8 text-center')}>
            {t('common.noResults', { defaultValue: 'No matches.' })}
          </p>
        ) : (
          <ul className="space-y-0.5" role="listbox" aria-label={t('automations.tabSchedules')}>
            {filtered.map((task) => {
              const isSelected = selectedId === task.id;
              return (
                <li key={task.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => onSelect(task)}
                    className={cn(
                      'w-full rounded-lg px-2.5 py-2 text-left transition',
                      isSelected ? 'bg-background-secondary/50' : 'hover:bg-surface-hover/80'
                    )}
                  >
                    <p
                      className={cn(
                        'truncate text-sm font-medium',
                        isSelected ? 'text-text-primary' : 'text-text-secondary'
                      )}
                    >
                      {task.title}
                    </p>
                    <p className={cn('mt-0.5 truncate', workflowMetaTextClass)}>
                      {task.enabled ? t('schedule.taskEnabled') : t('schedule.taskDisabled')} ·{' '}
                      {taskMetaLine(task)}
                    </p>
                    <p className={cn('mt-0.5 truncate', workflowMetaTextClass)}>
                      {nextRunLine(task)}
                    </p>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
