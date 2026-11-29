import { useEffect, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import { t, type Locale } from '@/lib/i18n';
import {
  loadTemporaryChatModels,
  loadTemporaryChatSettings,
  saveTemporaryChatSettings,
  temporaryChatModelIndex,
  temporaryChatThinking,
  temporaryChatThinkingOptions,
  temporaryChatThinkingSource,
  type ChatModel,
  type TemporaryChatModelSelection,
  type TemporaryChatSettings as ChatSettings,
} from '@/lib/temporaryChatSettings';
import { THINKING_LEVEL_DEFAULT_ID, thinkingLevelLabelKey } from '@/lib/thinkingLevels';
import { SelectControl } from './controls';

export default function TemporaryChatSettings({ locale }: { locale: Locale }) {
  const [settings, setSettings] = useState(loadTemporaryChatSettings);
  const [models, setModels] = useState<ChatModel[]>();
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState(false);

  useEffect(() => {
    let disposed = false;
    void loadTemporaryChatModels().then(
      (items) => { if (!disposed) setModels(items); },
      (error: unknown) => {
        if (!disposed) setLoadError(typeof error === 'string' ? error : t(locale, 'settings.temporaryChat.loadError'));
      },
    );
    return () => { disposed = true; };
  }, [locale]);

  const available = models ?? [];
  const preference = settings.defaultModel;
  const automatic = available[temporaryChatModelIndex(available, null)];
  const selected = available[temporaryChatModelIndex(available, preference)];
  const channels = new Map<string, string>();
  for (const model of available) {
    channels.set(model.providerId, model.providerName ?? model.label.split(' · ')[0]);
  }
  if (preference && !channels.has(preference.providerId)) {
    channels.set(preference.providerId, preference.providerId);
  }
  const channelValue = preference?.providerId ?? '';
  const channelModels = available.filter((model) => model.providerId === (preference?.providerId ?? automatic?.providerId));
  const modelOptions = channelModels.map(({ model }) => ({ id: model, label: model }));
  if (preference && !selected) modelOptions.unshift({ id: preference.model, label: preference.model });
  const levels = selected ? temporaryChatThinkingOptions(selected) : [];
  const thinkingValue = levels.find(({ id }) => id === settings.thinkingLevel)?.id ?? THINKING_LEVEL_DEFAULT_ID;

  function save(next: ChatSettings) {
    const saved = saveTemporaryChatSettings(next);
    setSaveError(!saved);
    if (saved) setSettings(next);
  }

  function changeModel(selection: TemporaryChatModelSelection | null) {
    const nextModel = available[temporaryChatModelIndex(available, selection)];
    const keepsThinking = nextModel && temporaryChatThinking(temporaryChatThinkingSource(nextModel), settings.thinkingLevel);
    save({ defaultModel: selection, thinkingLevel: keepsThinking ? settings.thinkingLevel : undefined });
  }

  return (
    <div className="space-y-4 rounded-lg border border-border-soft bg-bg-alt p-4">
      <div className="space-y-1">
        <h4 className="text-sm font-semibold text-fg">
          {t(locale, 'settings.temporaryChat.defaultModel')}
        </h4>
        <p className="text-xs leading-relaxed text-fg-faint">
          {t(locale, 'settings.temporaryChat.description')}
        </p>
      </div>
      <div className="grid min-w-0 gap-3 md:grid-cols-3">
        <div className="min-w-0 space-y-1.5">
          <span className="text-[11px] font-semibold text-fg-dim">{t(locale, 'dock.channelTitle')}</span>
          <SelectControl
            ariaLabel={t(locale, 'dock.channelTitle')}
            value={channelValue}
            options={[
              { id: '', label: t(locale, 'settings.temporaryChat.automatic') },
              ...Array.from(channels, ([id, label]) => ({ id, label })),
            ]}
            onChange={(providerId) => {
              if (providerId === channelValue) return;
              if (!providerId) { changeModel(null); return; }
              const first = available.find((model) => model.providerId === providerId);
              if (first) changeModel({ providerId, model: first.model });
            }}
            icon={<Sparkles size={15} strokeWidth={2.1} />}
          />
        </div>
        <div className="min-w-0 space-y-1.5">
          <span className="text-[11px] font-semibold text-fg-dim">{t(locale, 'dock.modelVersionTitle')}</span>
          {modelOptions.length ? (
            <SelectControl
              ariaLabel={t(locale, 'dock.modelVersionTitle')}
              value={preference?.model ?? automatic?.model ?? ''}
              options={modelOptions}
              onChange={(model) => {
                const candidate = channelModels.find((item) => item.model === model);
                if (candidate) changeModel({ providerId: candidate.providerId, model });
              }}
              icon={<RefreshCw size={15} strokeWidth={2.1} />}
            />
          ) : <div className="rounded-md border border-border bg-bg px-3 py-2 text-sm text-fg-faint">—</div>}
        </div>
        <div className="min-w-0 space-y-1.5">
          <span className="text-[11px] font-semibold text-fg-dim">{t(locale, 'dock.thinkingTitle')}</span>
          {levels.length ? (
            <SelectControl
              ariaLabel={t(locale, 'dock.thinkingTitle')}
              value={thinkingValue}
              options={[
                { id: THINKING_LEVEL_DEFAULT_ID, label: t(locale, 'dock.thinkingDefault') },
                ...levels.map(({ id }) => {
                  const key = thinkingLevelLabelKey(id);
                  return { id, label: key ? t(locale, key) : id };
                }),
              ]}
              onChange={(id) => save({ ...settings, thinkingLevel: id === THINKING_LEVEL_DEFAULT_ID ? undefined : id })}
            />
          ) : (
            <div className="rounded-md border border-border bg-bg px-3 py-2 text-sm text-fg-faint">
              {t(locale, 'dock.thinkingDefault')}
            </div>
          )}
        </div>
      </div>
      <div aria-live="polite">
        {loadError ? (
          <p role="alert" className="text-xs text-status-error">{loadError}</p>
        ) : !models ? (
          <p role="status" className="text-xs text-fg-faint">{t(locale, 'settings.temporaryChat.loading')}</p>
        ) : preference && !selected ? (
          <p role="alert" className="text-xs text-status-warning">{t(locale, 'settings.temporaryChat.unavailable')}</p>
        ) : !available.length ? (
          <p className="text-xs text-fg-faint">{t(locale, 'settings.temporaryChat.noModels')}</p>
        ) : !preference && automatic ? (
          <p className="text-xs text-fg-faint">{automatic.label}</p>
        ) : null}
        {saveError && <p role="alert" className="text-xs text-status-error">{t(locale, 'settings.temporaryChat.saveError')}</p>}
      </div>
    </div>
  );
}
