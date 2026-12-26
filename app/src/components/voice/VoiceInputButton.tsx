import { useEffect } from 'react';
import { Loader2, Mic, RotateCcw, Square, X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { t, type Locale } from '@/lib/i18n';
import {
  cancelDictation,
  finishDictation,
  resetDictationUi,
  retryDictation,
  useVoiceUiStore,
} from '@/lib/voice/voiceSessionController';
import { voiceDictationErrorText, voiceDictationShowDetail } from './voiceErrorText';

export function VoiceInputButton({
  locale,
  show,
  disabled,
  onClick,
}: {
  locale: Locale;
  show: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const status = useVoiceUiStore((s) => s.dictation.status);
  if (!show) return null;

  const recording = status === 'recording';
  const transcribing = status === 'transcribing';
  const label = recording
    ? t(locale, 'dock.voiceInputStop')
    : transcribing
      ? t(locale, 'dock.voiceInputTranscribing')
      : t(locale, 'dock.voiceInput');

  return (
    <button
      type="button"
      data-testid="voice-input-button"
      onClick={onClick}
      disabled={disabled && !recording && !transcribing}
      title={label}
      aria-label={label}
      className={cn(
        'flex h-8 w-8 shrink-0 items-center justify-center rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40',
        recording
          ? 'border-red-500/40 bg-red-500/15 text-red-400 hover:bg-red-500/25'
          : transcribing
            ? 'border-accent/30 bg-accent/10 text-accent'
            : 'border-transparent text-fg-dim hover:bg-border-soft hover:text-fg',
      )}
    >
      {recording ? (
        <span className="flex items-center gap-0.5">
          <Square size={11} fill="currentColor" className="animate-pulse" />
        </span>
      ) : transcribing ? (
        <Loader2 size={15} className="animate-spin" />
      ) : (
        <Mic size={15} strokeWidth={2} />
      )}
    </button>
  );
}

function formatClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const ss = String(totalSeconds % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function VoiceDictationBar({ locale }: { locale: Locale }) {
  const dictation = useVoiceUiStore((s) => s.dictation);

  useEffect(() => {
    if (dictation.status === 'idle') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancelDictation();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [dictation.status]);

  if (dictation.status === 'idle') return null;

  const btnGhost =
    'inline-flex items-center gap-1 rounded-md border border-border bg-panel px-2 py-1 text-xs text-fg-dim transition-colors hover:border-accent hover:text-fg';

  return (
    <div
      data-testid="voice-dictation-bar"
      data-status={dictation.status}
      className="mb-2 rounded-lg border border-border-soft bg-bg-alt px-3 py-2 text-xs shadow-sm"
    >
      {dictation.status === 'recording' && (
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="relative flex h-2.5 w-2.5 shrink-0">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-red-500" />
          </span>
          <span className="font-mono text-fg">
            {formatClock(dictation.elapsedMs)} / {formatClock(dictation.maxSeconds * 1000)}
          </span>
          <div className="h-1.5 min-w-[60px] flex-1 overflow-hidden rounded-full bg-panel-2">
            <div
              className="h-full rounded-full bg-red-400 transition-[width] duration-100"
              style={{ width: `${Math.max(4, Math.round(dictation.level * 100))}%` }}
            />
          </div>
          <button
            type="button"
            data-testid="voice-dictation-finish"
            onClick={() => void finishDictation()}
            className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-[var(--ugs-accent-contrast)] transition-opacity hover:opacity-90"
          >
            <Square size={10} fill="currentColor" />
            {t(locale, 'common.done')}
          </button>
          <button type="button" onClick={() => cancelDictation()} className={btnGhost}>
            <X size={12} />
            {t(locale, 'dock.voiceInputCancel')}
          </button>
        </div>
      )}

      {dictation.status === 'transcribing' && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Loader2 size={14} className="animate-spin text-accent" />
            <span className="text-fg">
              {t(locale, 'dock.voiceInputTranscribing')}（{Math.round(dictation.transcribeElapsedMs / 1000)}s）
            </span>
            <button
              type="button"
              onClick={() => cancelDictation()}
              className={cn(btnGhost, 'ml-auto')}
            >
              {t(locale, 'dock.voiceInputCancel')}
            </button>
          </div>
          {dictation.slowNotice && (
            <p className="text-[11px] text-fg-faint">{t(locale, 'dock.voiceInputSlow')}</p>
          )}
        </div>
      )}

      {dictation.status === 'error' && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-status-error">
              {voiceDictationErrorText(locale, dictation.errorCode)}
            </span>
            <div className="ml-auto flex items-center gap-1.5">
              <button
                type="button"
                data-testid="voice-dictation-retry"
                onClick={() => void retryDictation()}
                className={btnGhost}
              >
                <RotateCcw size={12} />
                {t(locale, 'dock.voiceInputRetry')}
              </button>
              <button type="button" onClick={() => resetDictationUi()} className={btnGhost}>
                {t(locale, 'dock.voiceInputDismiss')}
              </button>
            </div>
          </div>
          {dictation.errorDetail && voiceDictationShowDetail(dictation.errorCode) && (
            <p className="line-clamp-2 break-all text-[11px] leading-relaxed text-fg-faint">
              {dictation.errorDetail}
            </p>
          )}
        </div>
      )}

      {dictation.status === 'empty' && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-fg-dim">{t(locale, 'dock.voiceInputEmpty')}</span>
          <button type="button" onClick={() => resetDictationUi()} className={btnGhost}>
            {t(locale, 'dock.voiceInputDismiss')}
          </button>
        </div>
      )}
    </div>
  );
}
