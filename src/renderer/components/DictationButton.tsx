import { AudioLines, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DictationErrorKind, DictationStatus } from '../hooks/useDictation';
import { IconTooltipButton } from './ui/Tooltip';

interface DictationButtonProps {
  status: DictationStatus;
  errorKind: DictationErrorKind;
  disabled?: boolean;
  onToggle: () => void;
}

function titleForState(
  t: (key: string) => string,
  status: DictationStatus,
  errorKind: DictationErrorKind
): string {
  if (status === 'recording') {
    return t('chat.dictationStop');
  }
  if (status === 'connecting') {
    return t('chat.dictationConnecting');
  }
  if (status === 'error') {
    if (errorKind === 'mic_denied') {
      return t('chat.dictationMicDenied');
    }
    if (errorKind === 'sign_in') {
      return t('chat.dictationSignInRequired');
    }
    if (errorKind === 'client_outdated') {
      return t('chat.dictationClientOutdated');
    }
    return t('chat.dictationFailed');
  }
  return t('chat.dictationStart');
}

export function DictationButton({
  status,
  errorKind,
  disabled = false,
  onToggle,
}: DictationButtonProps) {
  const { t } = useTranslation();
  const isRecording = status === 'recording';
  const isConnecting = status === 'connecting';
  const label = titleForState(t, status, errorKind);

  return (
    <IconTooltipButton
      type="button"
      onClick={onToggle}
      disabled={disabled || isConnecting}
      aria-pressed={isRecording}
      tooltip={label}
      className={`h-8 w-8 rounded-xl flex items-center justify-center transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
        isRecording
          ? 'text-accent bg-accent/10 hover:bg-accent/15'
          : status === 'error'
            ? 'text-error bg-error/10 hover:bg-error/15'
            : 'text-text-muted hover:text-text-primary hover:bg-surface-hover'
      }`}
    >
      {isConnecting ? (
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
      ) : (
        <AudioLines className={`w-3.5 h-3.5 ${isRecording ? 'animate-pulse' : ''}`} />
      )}
    </IconTooltipButton>
  );
}
