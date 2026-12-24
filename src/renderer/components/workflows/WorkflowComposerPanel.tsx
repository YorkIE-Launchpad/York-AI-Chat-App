import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import type { WorkflowDefinition } from '../../../shared/workflows';
import { cn } from '../../lib/cn';
import {
  workflowInsetClass,
  workflowMetaTextClass,
  workflowPanelClass,
  workflowSectionLabelClass,
} from './workflowUi';

type ComposerIntent = 'refine' | 'create';

interface WorkflowComposerPanelProps {
  selected: WorkflowDefinition | null;
  value: string;
  busy: boolean;
  onChange: (value: string) => void;
  onRevise: () => void;
  onPropose: () => void;
}

export function WorkflowComposerPanel({
  selected,
  value,
  busy,
  onChange,
  onRevise,
  onPropose,
}: WorkflowComposerPanelProps) {
  const [intent, setIntent] = useState<ComposerIntent>('refine');

  useEffect(() => {
    if (selected) setIntent('refine');
    else setIntent('create');
  }, [selected?.id, selected]);

  const trimmed = value.trim();
  const canSubmit = !busy && trimmed.length > 0;

  const copy = useMemo(() => {
    if (!selected) {
      return {
        label: 'Propose',
        hint: 'Draft in your current workspace',
        placeholder: 'Describe what to automate…',
      };
    }
    if (intent === 'refine') {
      return {
        label: 'Refine',
        hint: `Updates “${selected.name}” in place`,
        placeholder: 'Describe what should change…',
      };
    }
    return {
      label: 'New draft',
      hint: 'Separate workflow; open one stays unchanged',
      placeholder: 'Describe the new automation…',
    };
  }, [selected, intent]);

  const submitPrimary = () => {
    if (!canSubmit) return;
    if (selected && intent === 'refine') onRevise();
    else onPropose();
  };

  const primaryLabel = selected && intent === 'refine' ? 'Update' : 'Propose';

  return (
    <section className={workflowPanelClass} aria-labelledby="workflow-composer-title">
      <div className="flex flex-col gap-2 border-b border-border-muted px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
        <div className="min-w-0">
          <p id="workflow-composer-title" className={workflowSectionLabelClass}>
            {copy.label}
          </p>
          <p className={cn('mt-0.5', workflowMetaTextClass)}>{copy.hint}</p>
        </div>
        {selected ? (
          <div
            className="flex gap-4 border-border-muted sm:border-b-0"
            role="tablist"
            aria-label="Composer mode"
          >
            <IntentTab active={intent === 'refine'} onClick={() => setIntent('refine')}>
              Refine open
            </IntentTab>
            <IntentTab active={intent === 'create'} onClick={() => setIntent('create')}>
              New draft
            </IntentTab>
          </div>
        ) : null}
      </div>

      <div className="space-y-2 p-4 sm:p-5">
        <div className={cn(workflowInsetClass, 'composer-focus-inset')}>
          <label htmlFor="workflow-composer-input" className="sr-only">
            {copy.label}
          </label>
          <textarea
            id="workflow-composer-input"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            rows={2}
            placeholder={copy.placeholder}
            className="block w-full resize-y bg-transparent px-3 py-2.5 text-sm leading-6 text-text-primary placeholder:text-text-muted focus:outline-none"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                submitPrimary();
              }
            }}
          />
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className={workflowMetaTextClass}>⌘/Ctrl + Enter</p>
          <div className="flex items-center gap-2 sm:justify-end">
            {selected && intent === 'refine' ? (
              <button
                type="button"
                disabled={!canSubmit}
                onClick={() => canSubmit && onPropose()}
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-text-muted transition hover:bg-surface-hover hover:text-text-secondary disabled:opacity-40"
              >
                New draft instead
              </button>
            ) : null}
            <button
              type="button"
              disabled={!canSubmit}
              onClick={submitPrimary}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-medium text-white transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
              {busy ? 'Working…' : primaryLabel}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

function IntentTab({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        'border-b-2 pb-1 text-xs font-medium transition',
        active
          ? 'border-accent text-text-primary'
          : 'border-transparent text-text-muted hover:text-text-secondary'
      )}
    >
      {children}
    </button>
  );
}
