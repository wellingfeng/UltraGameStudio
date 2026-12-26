import { useEffect } from 'react';
import { Mic, MicOff, RotateCcw } from 'lucide-react';
import { cn } from '@/lib/cn';
import { t, type Locale } from '@/lib/i18n';
import type { LivePhase } from '@/lib/voice/liveTypes';
import {
  stopLive,
  toggleLiveMute,
  useVoiceUiStore,
} from '@/lib/voice/voiceSessionController';

export function VoiceLiveToggleButton({
  locale,
  show,
  disabled,
  active,
  onClick,
}: {
  locale: Locale;
  show: boolean;
  disabled?: boolean;
  active?: boolean;
  onClick: () => void;
}) {
  const liveActive = useVoiceUiStore((s) => s.live.active);
  if (!show) return null;

  const isOn = active ?? liveActive;
  const label = isOn ? t(locale, 'dock.voiceChatActive') : t(locale, 'dock.voiceChat');

  return (
    <button
      type="button"
      data-testid="voice-live-button"
      data-active={isOn ? 'true' : 'false'}
      onClick={onClick}
      disabled={disabled && !isOn}
      title={label}
      aria-label={label}
      className={cn(
        'flex h-8 w-8 shrink-0 items-center justify-center rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40',
        isOn
          ? 'border-accent/50 bg-accent/15 text-accent hover:bg-accent/25'
          : 'border-transparent text-fg-dim hover:bg-border-soft hover:text-fg',
      )}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3" y="9" width="2.6" height="6" rx="1.3" fill="currentColor" className={isOn ? 'animate-pulse' : ''} />
        <rect x="7.6" y="5" width="2.6" height="14" rx="1.3" fill="currentColor" />
        <rect x="12.2" y="2.5" width="2.6" height="19" rx="1.3" fill="currentColor" className={isOn ? 'animate-pulse' : ''} />
        <rect x="16.8" y="6" width="2.6" height="12" rx="1.3" fill="currentColor" />
      </svg>
    </button>
  );
}

function phaseLabel(locale: Locale, phase: LivePhase): string {
  switch (phase) {
    case 'connecting':
      return t(locale, 'dock.voiceChatConnecting');
    case 'listening':
      return t(locale, 'dock.voiceChatListening');
    case 'thinking':
      return t(locale, 'dock.voiceChatThinking');
    case 'speaking':
      return t(locale, 'dock.voiceChatSpeaking');
    case 'closing':
      return t(locale, 'dock.voiceChatClosing');
    case 'error':
      return t(locale, 'dock.voiceChatError');
  }
}

function orbClass(phase: LivePhase): string {
  switch (phase) {
    case 'connecting':
      return 'bg-accent/30 border border-accent animate-pulse';
    case 'listening':
      return 'bg-emerald-500/85 shadow-[0_0_14px_rgba(16,185,129,0.45)]';
    case 'speaking':
      return 'bg-accent animate-pulse scale-110';
    case 'thinking':
      return 'bg-amber-400/80 animate-pulse';
    case 'closing':
      return 'bg-fg-faint/40';
    case 'error':
      return 'bg-red-500/85';
  }
}

export function VoiceChatBar({
  locale,
  onInsertText,
  onRetry,
}: {
  locale: Locale;
  onInsertText: (text: string) => void;
  onRetry: () => void;
}) {
  const live = useVoiceUiStore((s) => s.live);

  useEffect(() => {
    if (!live.active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      stopLive({ force: true });
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [live.active]);

  if (!live.active) return null;

  const conclusion = (live.lastAssistantText || live.assistantCaption).trim();
  const isError = live.phase === 'error';
  const isClosing = live.phase === 'closing';
  const btnGhost =
    'inline-flex items-center gap-1 rounded-md border border-border bg-panel px-2 py-1 text-xs text-fg-dim transition-colors hover:border-accent hover:text-fg disabled:cursor-not-allowed disabled:opacity-40';

  return (
    <div
      data-testid="voice-chat-bar"
      data-phase={live.phase}
      className="mb-2 rounded-lg border border-border-soft bg-bg-alt px-3 py-2.5 text-xs shadow-sm"
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <span className={cn('inline-block h-6 w-6 shrink-0 rounded-full transition-transform', orbClass(live.phase))} />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className={cn('font-medium', isError ? 'text-status-error' : 'text-fg')}>
              {phaseLabel(locale, live.phase)}
            </span>
            {live.model && (
              <span className="max-w-[16rem] truncate font-mono text-[10px] text-fg-faint" title={live.model}>
                {live.model}
              </span>
            )}
          </div>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {!isError && (
            <button
              type="button"
              data-testid="voice-chat-mute"
              onClick={() => toggleLiveMute()}
              disabled={isClosing}
              title={live.muted ? t(locale, 'dock.voiceChatUnmute') : t(locale, 'dock.voiceChatMute')}
              className={cn(btnGhost, live.muted && 'border-amber-500/40 text-amber-300')}
            >
              {live.muted ? <MicOff size={12} /> : <Mic size={12} />}
              {live.muted ? t(locale, 'dock.voiceChatUnmute') : t(locale, 'dock.voiceChatMute')}
            </button>
          )}
          <button
            type="button"
            data-testid="voice-chat-insert-conclusion"
            onClick={() => conclusion && onInsertText(conclusion)}
            disabled={!conclusion}
            className={btnGhost}
          >
            {t(locale, 'dock.voiceChatInsertConclusion')}
          </button>
          {isError && (
            <button
              type="button"
              data-testid="voice-chat-retry"
              onClick={onRetry}
              className={btnGhost}
            >
              <RotateCcw size={12} />
              {t(locale, 'dock.voiceChatRetry')}
            </button>
          )}
          <button
            type="button"
            data-testid="voice-chat-end"
            onClick={() => stopLive({ force: isClosing })}
            className={cn(btnGhost, 'border-red-500/30 text-red-300 hover:border-red-500/60 hover:text-red-200')}
          >
            {t(locale, 'dock.voiceChatEnd')}
          </button>
        </div>
      </div>

      <div className="mt-2 space-y-1 leading-relaxed">
        {!live.userCaption && !live.assistantCaption ? (
          <p className="text-fg-faint">{t(locale, 'dock.voiceChatPromptPlaceholder')}</p>
        ) : (
          <>
            {live.userCaption && (
              <p className="break-words text-fg-dim">
                <span className="font-medium text-fg">{t(locale, 'dock.voiceChatYou')}：</span>
                {live.userCaption}
              </p>
            )}
            {live.assistantCaption && (
              <p className="break-words text-fg">
                <span className="font-medium text-accent">{t(locale, 'dock.voiceChatAssistant')}：</span>
                {live.assistantCaption}
              </p>
            )}
          </>
        )}
        {isError && live.errorMessage && (
          <p className="line-clamp-3 break-all text-[11px] text-status-error">{live.errorMessage}</p>
        )}
      </div>

      <p className="mt-1.5 text-[10px] text-fg-faint">
        {live.muted ? t(locale, 'dock.voiceChatMutedBadge') : t(locale, 'dock.voiceChatHint')}
      </p>
    </div>
  );
}
