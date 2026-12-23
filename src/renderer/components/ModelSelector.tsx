import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { useAppStore } from '../store';
import type { AppConfig, ProviderProfileKey } from '../types';
import type { BackendCloudProvider, BackendModelInfo } from '../../shared/backend-config';
import {
  applyBackendManagedCredentials,
  BACKEND_PROXY_PLACEHOLDER_KEY,
  isBackendManagedProvider,
} from '../../shared/backend-config';
import {
  AUTO_MODEL_ID,
  AUTO_PREFERENCE_SHORT_LABELS,
  hasAutoRoutableCatalogModels,
  isAutoModelId,
  isAutoModelPreference,
  isFrontierCatalogModel,
  type AutoModelPreference,
} from '../../shared/auto-model';
import {
  filterModelsForDivision,
  sessionFieldsFromActiveDivision,
} from '../../shared/workspace-division';
import { applyActiveProjectBudgetToModels } from '../../shared/fe-budget-gate';
import { useTranslation } from 'react-i18next';
import { Tooltip, TooltipButton } from './ui/Tooltip';
import {
  isYorkLlmSelection,
  useYorkLlmModels,
  yorkLlmDisplayName,
} from '../hooks/useYorkLlmModels';
import { needsConcreteYorkLlmModel, yorkLlmSelectionPayload } from '../../shared/york-llm-config';
// Apple Local LLM is commented out.
// import {
//   appleLlmDisplayName,
//   appleLlmSelectionPayload,
//   isAppleLlmSelection,
//   useAppleLlmModels,
// } from '../hooks/useAppleLlmModels';
import { isGptImage25ModelId } from '../../shared/image-generation';
import { useMenuPlacement } from '../hooks/useMenuPlacement';
import { useIPC } from '../hooks/useIPC';
import { persistModelPick } from './model-selection-target';

const isElectron = typeof window !== 'undefined' && window.electronAPI !== undefined;

const PROVIDER_LABELS: Record<BackendCloudProvider, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  gemini: 'Gemini',
};

const PROVIDER_ORDER: BackendCloudProvider[] = ['anthropic', 'openai', 'gemini'];

const AUTO_PREFERENCE_ORDER: AutoModelPreference[] = ['eco', 'balanced', 'max'];

function profileKeyForProvider(provider: BackendCloudProvider): ProviderProfileKey {
  return provider;
}

function shortModelName(name: string, id: string): string {
  // Prefer curated display names; fall back to last segment of id
  if (name && name !== id) return name;
  const parts = id.split('/');
  return parts[parts.length - 1] || id;
}

interface ModelSelectorProps {
  className?: string;
  /** Hug the model name instead of stretching across the row. */
  fitContent?: boolean;
  /** When set with brainstormId, a pick locks that brainstorm instead of the global config. */
  sessionId?: string;
  brainstormId?: string;
}

export function ModelSelector({
  className = '',
  fitContent = false,
  sessionId,
  brainstormId,
}: ModelSelectorProps) {
  const { t } = useTranslation();
  const { invoke } = useIPC();
  const storedConfig = useAppStore((state) => state.appConfig);
  const pinnedSession = useAppStore((state) =>
    sessionId ? state.sessions.find((item) => item.id === sessionId) : undefined
  );
  const appConfig =
    sessionId && pinnedSession?.model
      ? {
          ...storedConfig,
          model: pinnedSession.model,
          provider: (pinnedSession.provider as AppConfig['provider']) || storedConfig?.provider,
        }
      : storedConfig;
  const activeDivision = useAppStore((state) => state.activeDivision);
  const setAppConfig = useAppStore((state) => state.setAppConfig);
  const setIsConfigured = useAppStore((state) => state.setIsConfigured);
  // Shared across Welcome/Chat remounts — stale-while-revalidate.
  const models = useAppStore((state) => state.backendModelsCatalog);
  const setBackendModelsCatalog = useAppStore((state) => state.setBackendModelsCatalog);
  const [isLoading, setIsLoading] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  /** Store keeps the last non-empty catalog, so track whether Hub actually returned nothing. */
  const [catalogStatus, setCatalogStatus] = useState<'unknown' | 'empty' | 'loaded'>(
    models.length > 0 ? 'loaded' : 'unknown'
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const placement = useMenuPlacement(rootRef, isOpen, 448);
  const loadGenRef = useRef(0);
  const {
    models: yorkLlmModels,
    isLoading: isYorkLlmLoading,
    isUnavailable: isYorkLlmUnavailable,
    loadModels: loadYorkLlmModels,
  } = useYorkLlmModels();
  // Apple Local LLM is commented out.
  // const {
  //   models: appleLlmModels,
  //   status: appleLlmStatus,
  //   isLoading: isAppleLlmLoading,
  //   isStarting: isAppleLlmStarting,
  //   startError: appleLlmStartError,
  //   loadModels: loadAppleLlmModels,
  //   ensureServer: ensureAppleLlmServer,
  // } = useAppleLlmModels();

  const hubUsage = useAppStore((state) => state.hubUsage);
  const activeBudgetSource = hubUsage?.activeSource ?? null;
  const projectBudgetPercent = hubUsage?.projectBudgetPercent ?? null;
  const divisionSession = useMemo(
    () => sessionFieldsFromActiveDivision(activeDivision),
    [activeDivision]
  );
  /** Image-only models belong in Image composer mode, not the chat picker. */
  const chatCatalogModels = useMemo(
    () => models.filter((model) => !isGptImage25ModelId(model.id)),
    [models]
  );
  const usableModels = useMemo(
    () => filterModelsForDivision(chatCatalogModels, divisionSession),
    [chatCatalogModels, divisionSession]
  );

  const loadModels = useCallback(
    (opts?: { silent?: boolean; forceRefresh?: boolean }) => {
      if (!isElectron) return;
      const gen = ++loadGenRef.current;
      if (!opts?.silent && models.length === 0) setIsLoading(true);
      void (async () => {
        try {
          const usable = activeBudgetSource !== 'project';
          let items = await window.electronAPI.config.listBackendModels({
            usable,
            forceRefresh: opts?.forceRefresh,
          });
          if (activeBudgetSource === 'project') {
            items = applyActiveProjectBudgetToModels(items, projectBudgetPercent);
          }
          if (gen !== loadGenRef.current) return;
          if (items.length > 0) {
            setBackendModelsCatalog(items);
          }
          setCatalogStatus(items.length > 0 ? 'loaded' : 'empty');
        } catch {
          // Keep last-good catalog in the store; do not clear on transient Hub errors.
        } finally {
          if (gen === loadGenRef.current && !opts?.silent) setIsLoading(false);
        }
      })();
    },
    [activeBudgetSource, models.length, projectBudgetPercent, setBackendModelsCatalog]
  );

  useEffect(() => {
    loadModels({ silent: models.length > 0 });
  }, [loadModels, models.length]);

  useEffect(() => {
    const handleCatalogRefresh = () => loadModels({ silent: true, forceRefresh: true });
    window.addEventListener('york:models-catalog-refreshed', handleCatalogRefresh);
    return () => window.removeEventListener('york:models-catalog-refreshed', handleCatalogRefresh);
  }, [loadModels]);

  useEffect(() => {
    if (!isOpen) return;
    // Refresh catalog when opening in case backend keys changed.
    loadModels({ silent: true });
    loadYorkLlmModels(true);
    // loadAppleLlmModels(true);

    const handlePointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, loadModels, loadYorkLlmModels]);

  const groupedModels = useMemo(() => {
    return chatCatalogModels.reduce<Record<BackendCloudProvider, BackendModelInfo[]>>(
      (acc, model) => {
        (acc[model.provider] ||= []).push(model);
        return acc;
      },
      {
        anthropic: [],
        openai: [],
        gemini: [],
      }
    );
  }, [chatCatalogModels]);

  const isYorkLlmOnly =
    catalogStatus !== 'unknown' &&
    yorkLlmModels.length > 0 &&
    !hasAutoRoutableCatalogModels(catalogStatus === 'empty' ? [] : usableModels);

  const selectedAuto = isAutoModelId(appConfig?.model);
  const autoPreference: AutoModelPreference = isAutoModelPreference(appConfig?.autoModelPreference)
    ? appConfig.autoModelPreference
    : 'balanced';

  const selectedYorkLlmModel = useMemo(() => {
    if (!appConfig?.model || isAutoModelId(appConfig.model)) return null;
    if (!isYorkLlmSelection(appConfig.provider, appConfig.baseUrl, appConfig.model)) return null;
    return (
      yorkLlmModels.find((model) => model.id === appConfig.model) ?? {
        id: appConfig.model,
        name: yorkLlmDisplayName(appConfig.model),
      }
    );
  }, [appConfig?.baseUrl, appConfig?.model, appConfig?.provider, yorkLlmModels]);

  // const selectedAppleLlmModel = useMemo(() => {
  //   if (!appConfig?.model || isAutoModelId(appConfig.model)) return null;
  //   if (!isAppleLlmSelection(appConfig.provider, appConfig.baseUrl, appConfig.model)) return null;
  //   return (
  //     appleLlmModels.find((model) => model.id === appConfig.model) ?? {
  //       id: appConfig.model,
  //       name: appleLlmDisplayName(appConfig.model),
  //     }
  //   );
  // }, [appConfig?.baseUrl, appConfig?.model, appConfig?.provider, appleLlmModels]);

  const selectedModel = useMemo(() => {
    if (!appConfig?.model || isAutoModelId(appConfig.model)) return null;
    if (isBackendManagedProvider(appConfig.provider)) {
      return (
        usableModels.find(
          (model) => model.provider === appConfig.provider && model.id === appConfig.model
        ) || null
      );
    }
    return null;
  }, [appConfig?.model, appConfig?.provider, usableModels]);

  const saveConfig = useCallback(
    async (payload: Partial<AppConfig>) => {
      if (!isElectron || isSaving) return;
      const destination = persistModelPick({
        sessionId,
        brainstormId,
        model: payload.model,
        provider: payload.provider,
      });
      setIsSaving(true);
      try {
        if (destination.type === 'brainstorm.setModel') {
          await invoke({ type: 'brainstorm.setModel', payload: destination.payload });
          return;
        }
        const result = await window.electronAPI.config.save(payload);
        setAppConfig(result.config);
        setIsConfigured(true);
      } finally {
        setIsSaving(false);
      }
    },
    [brainstormId, invoke, isSaving, sessionId, setAppConfig, setIsConfigured]
  );

  const handleSelectYorkLlm = useCallback(
    async (modelId: string) => {
      await saveConfig(yorkLlmSelectionPayload(modelId));
      setIsOpen(false);
    },
    [saveConfig]
  );

  // const handleSelectAppleLlm = useCallback(
  //   async (modelId: string) => {
  //     void modelId;
  //     // First selection starts `fm serve`; later turns re-ensure in the runner.
  //     const started = await ensureAppleLlmServer();
  //     if (!started) return;
  //     await saveConfig(appleLlmSelectionPayload());
  //     setIsOpen(false);
  //   },
  //   [ensureAppleLlmServer, saveConfig]
  // );

  const handleSelectAuto = useCallback(async () => {
    await saveConfig({ model: AUTO_MODEL_ID });
    setIsOpen(false);
  }, [saveConfig]);

  const unresolvedYorkModel = useMemo(() => {
    if (!needsConcreteYorkLlmModel(appConfig ?? {})) return null;
    return yorkLlmModels[0] ?? null;
  }, [appConfig, yorkLlmModels]);

  useEffect(() => {
    if (!selectedAuto || !isYorkLlmOnly || isSaving) return;
    void saveConfig(yorkLlmSelectionPayload(yorkLlmModels[0].id));
  }, [isSaving, isYorkLlmOnly, saveConfig, selectedAuto, yorkLlmModels]);

  // The closed picker was showing the "York LLM" section title when the
  // stored model id was empty. Persist the first listed model instead.
  useEffect(() => {
    if (!unresolvedYorkModel || isSaving || isOpen) return;
    void saveConfig(yorkLlmSelectionPayload(unresolvedYorkModel.id));
  }, [isOpen, isSaving, saveConfig, unresolvedYorkModel]);

  const handleAutoPreference = useCallback(
    async (preference: AutoModelPreference) => {
      await saveConfig({ autoModelPreference: preference });
    },
    [saveConfig]
  );

  const handleSelect = useCallback(
    async (model: BackendModelInfo) => {
      if (model.hasBudget === false) return;
      let payload: Partial<AppConfig> = {
        provider: model.provider,
        activeProfileKey: profileKeyForProvider(model.provider),
        customProtocol:
          model.provider === 'gemini'
            ? 'gemini'
            : model.provider === 'openai'
              ? 'openai'
              : 'anthropic',
        model: model.id,
        apiKey: BACKEND_PROXY_PLACEHOLDER_KEY,
      };
      payload = applyBackendManagedCredentials(payload);
      await saveConfig(payload);
      setIsOpen(false);
    },
    [saveConfig]
  );

  const displayName = selectedAuto
    ? t('workspace.models.autoShort', 'Auto')
    : selectedModel
      ? shortModelName(selectedModel.name, selectedModel.id)
      : selectedYorkLlmModel
        ? yorkLlmDisplayName(selectedYorkLlmModel.id, selectedYorkLlmModel.name)
        : unresolvedYorkModel
          ? yorkLlmDisplayName(unresolvedYorkModel.id, unresolvedYorkModel.name)
          : isLoading || (needsConcreteYorkLlmModel(appConfig ?? {}) && isYorkLlmLoading)
            ? 'Loading…'
            : appConfig?.model &&
                !isBackendManagedProvider(appConfig.provider) &&
                !isAutoModelId(appConfig.model)
              ? shortModelName(appConfig.model, appConfig.model)
              : 'Select model';

  const triggerTitle = selectedAuto
    ? t('workspace.models.autoBlurb', 'Auto · York for everyday, frontier when hard')
    : displayName;

  const isDisabled = isLoading || isSaving;

  return (
    <div
      ref={rootRef}
      className={`composer-model-selector ${fitContent ? '' : 'relative'} ${className}`}
    >
      <Tooltip label={triggerTitle} side="top">
        <button
          type="button"
          onClick={() => {
            if (!isDisabled) setIsOpen((open) => !open);
          }}
          disabled={isDisabled}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          aria-label={triggerTitle}
          className={`inline-flex h-7 min-w-0 items-center gap-1 rounded-lg py-0 text-left text-[12px] transition-colors ${
            fitContent ? 'w-auto max-w-[8.5rem] px-1.5' : 'h-8 w-full max-w-[11rem] rounded-xl px-2'
          } ${
            isOpen
              ? 'bg-surface-hover text-text-primary'
              : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary'
          } disabled:cursor-not-allowed`}
        >
          <span className="inline-flex min-w-0 flex-1 items-baseline gap-1 text-[12px] font-medium tracking-[-0.01em]">
            <span className="truncate">{displayName}</span>
          </span>
          <ChevronDown
            className={`composer-compact-chevron h-3 w-3 shrink-0 text-text-muted transition-transform ${
              isOpen ? 'rotate-180' : ''
            }`}
          />
        </button>
      </Tooltip>

      {isOpen && (
        <div
          role="listbox"
          className={`absolute z-30 overflow-hidden rounded-[1.25rem] border border-border-subtle bg-background shadow-elevated ${
            fitContent
              ? 'left-0 w-[min(18rem,100%)]'
              : 'right-0 w-max min-w-[min(14rem,100cqw)] max-w-[min(24rem,calc(100cqw-0.5rem))]'
          } ${placement.direction === 'up' ? 'bottom-[calc(100%+8px)]' : 'top-[calc(100%+8px)]'}`}
        >
          <div style={{ maxHeight: placement.maxHeight }} className="overflow-y-auto py-1.5">
            {!isYorkLlmOnly && (
              <div className="px-1.5 py-1">
                <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium tracking-[0.04em] text-text-muted">
                  {t('workspace.models.autoTitle', 'Smart Auto')}
                </div>
                <button
                  type="button"
                  role="option"
                  aria-selected={selectedAuto}
                  onClick={() => {
                    void handleSelectAuto();
                  }}
                  className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left transition-colors ${
                    selectedAuto
                      ? 'bg-accent-muted text-accent'
                      : 'text-text-primary hover:bg-surface-hover'
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate whitespace-nowrap text-[13px] font-medium">
                    {t('workspace.models.autoShort', 'Auto')}
                  </span>
                  {selectedAuto && <Check className="h-3.5 w-3.5 shrink-0" />}
                </button>
                <div className="px-2.5 pt-1 text-[10px] leading-snug text-text-muted">
                  {t('workspace.models.autoBlurb', 'Auto · York for everyday, frontier when hard')}
                </div>
                {selectedAuto && (
                  <div className="mt-1.5 flex flex-wrap gap-1 px-2.5 pb-1">
                    {AUTO_PREFERENCE_ORDER.map((preference) => {
                      const isActive = autoPreference === preference;
                      return (
                        <TooltipButton
                          key={preference}
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            void handleAutoPreference(preference);
                          }}
                          className={`rounded-lg px-2 py-1 text-[11px] font-medium transition-colors ${
                            isActive
                              ? 'bg-accent-muted text-accent'
                              : 'text-text-muted hover:bg-surface-hover hover:text-text-primary'
                          }`}
                          tooltip={
                            preference === 'eco'
                              ? t('workspace.models.autoPrefEco', 'Prefer lower cost')
                              : preference === 'max'
                                ? t('workspace.models.autoPrefMax', 'Prefer smartest')
                                : t('workspace.models.autoPrefBalanced', 'Balanced')
                          }
                        >
                          {AUTO_PREFERENCE_SHORT_LABELS[preference]}
                        </TooltipButton>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {(isYorkLlmLoading || yorkLlmModels.length > 0 || isYorkLlmUnavailable) && (
              <div className="px-1.5 py-1">
                <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium tracking-[0.04em] text-text-muted">
                  {t('workspace.models.yorkLocalLlmTitle', 'York LLM')}
                </div>
                {isYorkLlmLoading && yorkLlmModels.length === 0 ? (
                  <div className="px-2.5 py-2 text-[12px] text-text-muted">
                    {t('workspace.models.yorkLocalLlmLoading', 'Loading local models…')}
                  </div>
                ) : isYorkLlmUnavailable && yorkLlmModels.length === 0 ? (
                  <div className="px-2.5 py-2 text-[11px] leading-snug text-text-muted">
                    {t(
                      'workspace.models.yorkLocalLlmUnavailable',
                      'Unavailable — check VPN/network connection to the York LLM server.'
                    )}
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    {yorkLlmModels.map((model) => {
                      const isSelected =
                        (selectedYorkLlmModel?.id === model.id &&
                          isYorkLlmSelection(
                            appConfig?.provider,
                            appConfig?.baseUrl,
                            appConfig?.model
                          )) ||
                        unresolvedYorkModel?.id === model.id;
                      return (
                        <button
                          key={model.id}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => {
                            void handleSelectYorkLlm(model.id);
                          }}
                          className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left transition-colors ${
                            isSelected
                              ? 'bg-accent-muted text-accent'
                              : 'text-text-primary hover:bg-surface-hover'
                          }`}
                        >
                          <span className="min-w-0 flex-1 truncate whitespace-nowrap text-[13px] font-medium">
                            {yorkLlmDisplayName(model.id, model.name)}
                          </span>
                          {isSelected && <Check className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )}
                <div className="px-2.5 pt-1 text-[10px] leading-snug text-text-muted">
                  {t(
                    'workspace.models.yorkLocalLlmUseCase',
                    'Best for summarize, MCP lookup, everyday chat'
                  )}
                </div>
                <div className="px-2.5 pt-0.5 text-[10px] leading-snug text-text-muted">
                  {t(
                    'workspace.models.yorkLocalLlmFooter',
                    'Free shared server — no York budget cost. Up to 4 concurrent requests; you may wait in queue during peak use.'
                  )}
                </div>
              </div>
            )}

            {/* Apple Local LLM is commented out.
            {appleLlmStatus?.reason !== 'unsupported-platform' &&
              appleLlmStatus?.reason !== 'fm-missing' && (
                <div className="px-1.5 py-1">
                  <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium tracking-[0.04em] text-text-muted">
                    {t('workspace.models.appleLocalLlmTitle', 'Apple Local LLM (offline)')}
                  </div>
                  {isAppleLlmLoading && appleLlmModels.length === 0 ? (
                    <div className="px-2.5 py-2 text-[12px] text-text-muted">
                      {t('workspace.models.appleLocalLlmLoading', 'Checking this Mac…')}
                    </div>
                  ) : appleLlmModels.length === 0 ? (
                    <div className="px-2.5 py-2 text-[11px] leading-snug text-text-muted">
                      {appleLlmStatus?.message ||
                        t(
                          'workspace.models.appleLocalLlmUnavailable',
                          'Unavailable — requires macOS 27 with Apple Intelligence enabled.'
                        )}
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      {appleLlmModels.map((model) => {
                        const isSelected = selectedAppleLlmModel?.id === model.id;
                        return (
                          <button
                            key={model.id}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            disabled={isAppleLlmStarting}
                            onClick={() => {
                              void handleSelectAppleLlm(model.id);
                            }}
                            className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left transition-colors disabled:opacity-50 ${
                              isSelected
                                ? 'bg-accent-muted text-accent'
                                : 'text-text-primary hover:bg-surface-hover'
                            }`}
                          >
                            <span className="min-w-0 flex-1 truncate whitespace-nowrap text-[13px] font-medium">
                              {appleLlmDisplayName(model.id, model.name)}
                            </span>
                            {isAppleLlmStarting && !isSelected && (
                              <span className="shrink-0 text-[10px] text-text-muted">
                                {t('workspace.models.appleLocalLlmStarting', 'Starting…')}
                              </span>
                            )}
                            {isSelected && <Check className="h-3.5 w-3.5 shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {appleLlmStartError && (
                    <div className="px-2.5 pt-1 text-[10px] leading-snug text-red-500">
                      {appleLlmStartError}
                    </div>
                  )}
                  <div className="px-2.5 pt-1 text-[10px] leading-snug text-text-muted">
                    {t(
                      'workspace.models.appleLocalLlmUseCase',
                      'Best for quick summarizing, extracting, classifying, rewriting'
                    )}
                  </div>
                  <div className="px-2.5 pt-0.5 text-[10px] leading-snug text-text-muted">
                    {t(
                      'workspace.models.appleLocalLlmFooter',
                      'Very small model (~4K context). Chat only — no tool calls, connectors, files, or web. Free, private, runs offline on this Mac; knowledge may be dated.'
                    )}
                  </div>
                </div>
              )}
            */}

            {PROVIDER_ORDER.map((provider) => {
              const items = groupedModels[provider];
              if (items.length === 0) return null;

              const renderModelButton = (model: BackendModelInfo) => {
                const isSelected =
                  selectedModel?.provider === model.provider && selectedModel?.id === model.id;
                const rowDisabled = model.hasBudget === false;
                const showFrontierCue = isFrontierCatalogModel(model.provider, model.id);
                return (
                  <button
                    key={`${model.provider}::${model.id}`}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={rowDisabled}
                    disabled={rowDisabled}
                    onClick={() => {
                      void handleSelect(model);
                    }}
                    className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left transition-colors ${
                      rowDisabled
                        ? 'cursor-not-allowed text-text-muted opacity-50'
                        : isSelected
                          ? 'bg-accent-muted text-accent'
                          : 'text-text-primary hover:bg-surface-hover'
                    }`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate whitespace-nowrap text-[13px] font-medium">
                        {shortModelName(model.name, model.id)}
                      </span>
                      {showFrontierCue && !rowDisabled && (
                        <span className="mt-0.5 block truncate text-[10px] font-normal leading-snug text-text-muted">
                          {t(
                            'workspace.models.frontierUseCase',
                            'Best for research and hard reasoning'
                          )}
                        </span>
                      )}
                    </span>
                    {rowDisabled && (
                      <span className="shrink-0 text-[10px] font-medium tracking-[0.02em] text-text-muted">
                        {t('workspace.models.overBudget', 'Over budget')}
                      </span>
                    )}
                    {isSelected && !rowDisabled && <Check className="h-3.5 w-3.5 shrink-0" />}
                  </button>
                );
              };

              return (
                <div key={provider} className="px-1.5 py-1">
                  <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium tracking-[0.04em] text-text-muted">
                    {PROVIDER_LABELS[provider]}
                  </div>
                  <div className="space-y-0.5">
                    {items.map((model) => renderModelButton(model))}
                  </div>
                </div>
              );
            })}

            {!isLoading && chatCatalogModels.length === 0 && (
              <div className="px-4 py-2 text-[11px] leading-snug text-text-muted">
                {activeDivision?.kind === 'hub' || activeDivision?.kind === 'project'
                  ? t('workspace.models.askManager')
                  : t('workspace.models.noProviderKeys')}
              </div>
            )}
            {!isLoading &&
              chatCatalogModels.length > 0 &&
              (activeDivision?.kind === 'hub' || activeDivision?.kind === 'project') &&
              chatCatalogModels.some((m) => m.hasBudget === false) && (
                <div className="border-t border-border-subtle px-4 py-2 text-[11px] leading-snug text-text-muted">
                  {t('workspace.models.askManager')}
                </div>
              )}
          </div>
        </div>
      )}
    </div>
  );
}
