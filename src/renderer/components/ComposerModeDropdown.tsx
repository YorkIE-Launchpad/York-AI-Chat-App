import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ImageIcon, MessageSquare } from 'lucide-react';
import { useAppStore } from '../store';
import { hasGptImage25Access } from '../../shared/image-generation';
import { useIPC } from '../hooks/useIPC';
import {
  BACKEND_MODELS_CATALOG_REFRESH_EVENT,
  refreshBackendModelsCatalog,
} from '../utils/backend-models-catalog';
import { Tooltip } from './ui/Tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { cn } from '@renderer/lib/utils';

export function ComposerModeDropdown({ disabled }: { disabled?: boolean }) {
  const { t } = useTranslation();
  const { isElectron } = useIPC();
  const composerMode = useAppStore((state) => state.composerMode);
  const setComposerMode = useAppStore((state) => state.setComposerMode);
  const models = useAppStore((state) => state.backendModelsCatalog);
  const imageAccess = hasGptImage25Access(models);

  useEffect(() => {
    if (!isElectron) return;
    void refreshBackendModelsCatalog({ usable: true, forceRefresh: true });
  }, [isElectron]);

  useEffect(() => {
    if (!isElectron) return;
    const handleRefresh = () => {
      void refreshBackendModelsCatalog({ usable: true, forceRefresh: true });
    };
    window.addEventListener(BACKEND_MODELS_CATALOG_REFRESH_EVENT, handleRefresh);
    return () => window.removeEventListener(BACKEND_MODELS_CATALOG_REFRESH_EVENT, handleRefresh);
  }, [isElectron]);

  useEffect(() => {
    if (!imageAccess && composerMode === 'image') {
      setComposerMode('chat');
    }
  }, [composerMode, imageAccess, setComposerMode]);

  if (!imageAccess) {
    return null;
  }

  const label = composerMode === 'image' ? t('composer.modeImage') : t('composer.modeChat');

  return (
    <DropdownMenu>
      <Tooltip label={t('composer.modeMenu')} side="top">
        <DropdownMenuTrigger
          disabled={disabled}
          render={
            <button
              type="button"
              className="flex h-8 max-w-[7.5rem] shrink-0 items-center gap-1 rounded-xl px-2 text-[12px] font-medium text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary disabled:opacity-50"
              aria-label={label}
            >
              {composerMode === 'image' ? (
                <ImageIcon className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <MessageSquare className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="composer-mode-label truncate">{label}</span>
              <ChevronDown className="composer-compact-chevron h-3.5 w-3.5 shrink-0 opacity-70" />
            </button>
          }
        />
      </Tooltip>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={8}
        className="min-w-[9rem] rounded-[1.25rem] border-border-subtle bg-surface p-1.5 shadow-elevated"
      >
        <DropdownMenuGroup>
          <DropdownMenuItem
            className={cn(
              'gap-2 rounded-xl px-2.5 py-2 text-[13px]',
              composerMode === 'chat' && 'font-medium text-text-primary'
            )}
            onClick={() => setComposerMode('chat')}
          >
            <MessageSquare className="h-4 w-4" />
            {t('composer.modeChat')}
          </DropdownMenuItem>
          <DropdownMenuItem
            className={cn(
              'gap-2 rounded-xl px-2.5 py-2 text-[13px]',
              composerMode === 'image' && 'font-medium text-text-primary'
            )}
            onClick={() => setComposerMode('image')}
          >
            <ImageIcon className="h-4 w-4" />
            {t('composer.modeImage')}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
