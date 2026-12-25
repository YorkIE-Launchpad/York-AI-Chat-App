import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { BackendCloudProvider, BackendModelInfo } from '../../../shared/backend-config';
import { isAutoModelId } from '../../../shared/auto-model';
import {
  isYorkLlmSelection,
  useYorkLlmModels,
  yorkLlmDisplayName,
} from '../../hooks/useYorkLlmModels';
import {
  LEGACY_PROVIDER_IDS,
  YORK_LLM_DISPLAY_NAME,
  YORK_LLM_PROVIDER,
} from '../../../shared/york-llm-config';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../ui/dropdown-menu';
import { TooltipButton } from '../ui/Tooltip';

const isElectron = typeof window !== 'undefined' && window.electronAPI !== undefined;

export const DEFAULT_SCHEDULE_PROVIDER = YORK_LLM_PROVIDER;
export const DEFAULT_SCHEDULE_MODEL = '';

const PROVIDER_LABELS: Record<BackendCloudProvider, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  gemini: 'Gemini',
};

const PROVIDER_ORDER: BackendCloudProvider[] = ['anthropic', 'openai', 'gemini'];

function shortModelName(name: string, id: string): string {
  if (name && name !== id) return name;
  const parts = id.split('/');
  return parts[parts.length - 1] || id;
}

export interface ScheduleModelSelection {
  model: string;
  provider: string;
}

interface ScheduleModelSelectorProps {
  value: ScheduleModelSelection;
  onChange: (next: ScheduleModelSelection) => void;
  disabled?: boolean;
}

export function ScheduleModelSelector({
  value,
  onChange,
  disabled = false,
}: ScheduleModelSelectorProps) {
  const { t } = useTranslation();
  const [models, setModels] = useState<BackendModelInfo[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const { models: yorkLlmModels, isLoading: isYorkLlmLoading } = useYorkLlmModels();

  const loadModels = useCallback((opts?: { silent?: boolean }) => {
    if (!isElectron) return;
    if (!opts?.silent) setIsLoading(true);
    void window.electronAPI.config
      .listBackendModels()
      .then((items) => {
        setModels(items);
      })
      .catch(() => {
        setModels([]);
      })
      .finally(() => {
        if (!opts?.silent) setIsLoading(false);
      });
  }, []);

  useEffect(() => {
    loadModels();
  }, [loadModels]);

  useEffect(() => {
    const handleCatalogRefresh = () => loadModels({ silent: true });
    window.addEventListener('york:models-catalog-refreshed', handleCatalogRefresh);
    return () => window.removeEventListener('york:models-catalog-refreshed', handleCatalogRefresh);
  }, [loadModels]);

  const groupedModels = useMemo(() => {
    const groups: Record<BackendCloudProvider, BackendModelInfo[]> = {
      anthropic: [],
      openai: [],
      gemini: [],
    };
    for (const model of models) {
      if (groups[model.provider]) {
        groups[model.provider].push(model);
      }
    }
    return groups;
  }, [models]);

  const selectedYorkLlmModel = useMemo(() => {
    if (isAutoModelId(value.model)) return null;
    if (!isYorkLlmSelection(value.provider, undefined, value.model)) return null;
    return (
      yorkLlmModels.find((model) => model.id === value.model) ?? {
        id: value.model,
        name: yorkLlmDisplayName(value.model),
      }
    );
  }, [value.model, value.provider, yorkLlmModels]);

  const selectedModel = useMemo(
    () =>
      models.find((model) => model.provider === value.provider && model.id === value.model) ?? null,
    [models, value.model, value.provider]
  );

  // Reconcile Auto (or a retired provider) → York LLM when available.
  useEffect(() => {
    if (isAutoModelId(value.model)) {
      if (yorkLlmModels[0]) {
        onChange({ model: yorkLlmModels[0].id, provider: YORK_LLM_PROVIDER });
      } else {
        onChange({ model: DEFAULT_SCHEDULE_MODEL, provider: DEFAULT_SCHEDULE_PROVIDER });
      }
      return;
    }
    if (!LEGACY_PROVIDER_IDS.has(value.provider)) return;
    if (yorkLlmModels[0]) {
      onChange({ model: yorkLlmModels[0].id, provider: YORK_LLM_PROVIDER });
    } else {
      onChange({ model: DEFAULT_SCHEDULE_MODEL, provider: DEFAULT_SCHEDULE_PROVIDER });
    }
  }, [onChange, value.model, value.provider, yorkLlmModels]);

  const displayName = selectedYorkLlmModel
    ? yorkLlmDisplayName(selectedYorkLlmModel.id, selectedYorkLlmModel.name)
    : selectedModel
      ? shortModelName(selectedModel.name, selectedModel.id)
      : value.provider === YORK_LLM_PROVIDER
        ? YORK_LLM_DISPLAY_NAME
        : isAutoModelId(value.model)
          ? 'Select model'
          : value.model
            ? shortModelName(value.model, value.model)
            : 'Select model';

  return (
    <div className="space-y-1.5">
      <div className="text-xs text-text-muted">{t('schedule.model')}</div>
      <div ref={rootRef} className="relative">
        <DropdownMenu
          open={isOpen}
          onOpenChange={(open) => {
            if (disabled || isLoading) return;
            setIsOpen(open);
          }}
        >
          <DropdownMenuTrigger
            disabled={disabled || isLoading}
            render={
              <TooltipButton
                type="button"
                aria-haspopup="listbox"
                aria-expanded={isOpen}
                className={`inline-flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2 text-left text-sm transition-colors ${
                  isOpen
                    ? 'border-accent text-text-primary'
                    : 'text-text-secondary hover:text-text-primary'
                } disabled:cursor-not-allowed disabled:opacity-50`}
                tooltip={t('schedule.modelHint')}
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-medium tracking-[-0.01em]">{displayName}</span>
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 text-text-muted transition-transform ${
                    isOpen ? 'rotate-180' : ''
                  }`}
                />
              </TooltipButton>
            }
          />
          <DropdownMenuContent
            align="start"
            sideOffset={6}
            className="max-h-[min(28rem,50vh)] w-(--anchor-width) overflow-y-auto rounded-xl border-border-subtle bg-background py-1.5 shadow-elevated"
          >
            {yorkLlmModels.length > 0 && (
              <div className="px-1.5 py-1">
                <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium tracking-[0.04em] text-text-muted">
                  {t('workspace.models.yorkLocalLlmTitle', 'York LLM')}
                </div>
                <div className="space-y-0.5">
                  {yorkLlmModels.map((model) => {
                    const isSelected = value.provider === 'ollama' && value.model === model.id;
                    return (
                      <button
                        key={model.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => {
                          onChange({ model: model.id, provider: 'ollama' });
                          setIsOpen(false);
                        }}
                        className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left transition-colors ${
                          isSelected
                            ? 'bg-accent-muted text-accent'
                            : 'text-text-primary hover:bg-surface-hover'
                        }`}
                      >
                        <span className="whitespace-nowrap text-[13px] font-medium">
                          {yorkLlmDisplayName(model.id, model.name)}
                        </span>
                        {isSelected && <Check className="h-3.5 w-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {PROVIDER_ORDER.map((provider) => {
              const items = groupedModels[provider];
              if (items.length === 0) return null;
              return (
                <div key={provider} className="px-1.5 py-1">
                  <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium tracking-[0.04em] text-text-muted">
                    {PROVIDER_LABELS[provider]}
                  </div>
                  <div className="space-y-0.5">
                    {items.map((model) => {
                      const isSelected =
                        value.provider === model.provider && value.model === model.id;
                      return (
                        <button
                          key={`${model.provider}::${model.id}`}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => {
                            onChange({
                              model: model.id,
                              provider: model.provider,
                            });
                            setIsOpen(false);
                          }}
                          className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left transition-colors ${
                            isSelected
                              ? 'bg-accent-muted text-accent'
                              : 'text-text-primary hover:bg-surface-hover'
                          }`}
                        >
                          <span className="whitespace-nowrap text-[13px] font-medium">
                            {shortModelName(model.name, model.id)}
                          </span>
                          {isSelected && <Check className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {!isLoading &&
              !isYorkLlmLoading &&
              models.length === 0 &&
              yorkLlmModels.length === 0 && (
                <div className="px-4 py-2 text-[11px] leading-snug text-text-muted">
                  {t('schedule.modelEmpty')}
                </div>
              )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="text-xs text-text-muted">{t('schedule.modelHint')}</div>
    </div>
  );
}
