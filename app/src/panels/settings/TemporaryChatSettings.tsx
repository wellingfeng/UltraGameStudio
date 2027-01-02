import { useEffect, useId, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import { t, type Locale } from '@/lib/i18n';
import {
  isTemporaryChatVisualsEnabled,
  loadTemporaryChatModels,
  loadTemporaryChatSettings,
  saveTemporaryChatSettings,
  temporaryChatModelIndex,
  temporaryChatThinking,
  temporaryChatThinkingOptions,
  temporaryChatThinkingSource,
  temporaryChatVisualTheme,
  type ChatModel,
  type TemporaryChatModelSelection,
  type TemporaryChatSettings as ChatSettings,
  type TemporaryChatVisualTheme,
} from '@/lib/temporaryChatSettings';
import { THINKING_LEVEL_DEFAULT_ID, thinkingLevelLabelKey } from '@/lib/thinkingLevels';
import { SelectControl } from './controls';

export default function TemporaryChatSettings({ locale }: { locale: Locale }) {
  const [settings, setSettings] = useState(loadTemporaryChatSettings);
  const [models, setModels] = useState<ChatModel[]>();
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState(false);
  const [replyPreferencesDraft, setReplyPreferencesDraft] = useState(settings.replyPreferences);
  const [replyPreferencesSave, setReplyPreferencesSave] = useState<'saved' | 'error'>();
  const replyPreferencesId = useId();

  useEffect(() => {
    let disposed = false;
    const reload = () => {
      void loadTemporaryChatModels().then(
        (items) => { if (!disposed) { setModels(items); setLoadError(''); } },
        (error: unknown) => {
          if (!disposed) setLoadError(typeof error === 'string' ? error : t(locale, 'settings.temporaryChat.loadError'));
        },
      );
    };
    reload();
    window.addEventListener('ugs:gateway-config-changed', reload);
    window.addEventListener('ugs:model-list-changed', reload);
    return () => {
      disposed = true;
      window.removeEventListener('ugs:gateway-config-changed', reload);
      window.removeEventListener('ugs:model-list-changed', reload);
    };
  }, [locale]);

  const available = models ?? [];
  const preference = settings.defaultModel;
  const automatic = available[temporaryChatModelIndex(available, null)];
  const selected = available[temporaryChatModelIndex(available, preference)];
  const channels = new Map<string, { label: string; group?: string; hint?: string }>();
  for (const model of available) {
    if (!channels.has(model.providerId)) {
      channels.set(model.providerId, {
        label: model.providerName ?? model.label.split(' · ')[0],
        group: model.group,
        hint: model.hint,
      });
    }
  }
  if (preference && !channels.has(preference.providerId)) {
    channels.set(preference.providerId, { label: preference.providerId });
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
    save({ ...settings, defaultModel: selection, thinkingLevel: keepsThinking ? settings.thinkingLevel : undefined });
  }

  function saveReplyPreferences() {
    const next = { ...settings, replyPreferences: replyPreferencesDraft.trim() };
    if (!saveTemporaryChatSettings(next)) {
      setReplyPreferencesSave('error');
      return;
    }
    setSettings(next);
    setReplyPreferencesDraft(next.replyPreferences);
    setReplyPreferencesSave('saved');
  }

  const modelSettings = (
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
              ...Array.from(channels, ([id, item]) => ({ id, ...item })),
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

  const visualsEnabled = isTemporaryChatVisualsEnabled(settings);
  const visualTheme = temporaryChatVisualTheme(settings);

  const visualSettings = (
    <div className="space-y-4 rounded-lg border border-border-soft bg-bg-alt p-4">
      <div className="space-y-1">
        <h4 className="text-sm font-semibold text-fg">
          {t(locale, 'settings.temporaryChat.visualsTitle')}
        </h4>
        <p className="text-xs leading-relaxed text-fg-faint">
          {t(locale, 'settings.temporaryChat.visualsDescription')}
        </p>
      </div>
      <div className="grid min-w-0 gap-3 md:grid-cols-2">
        <div className="min-w-0 space-y-1.5">
          <span className="text-[11px] font-semibold text-fg-dim">{t(locale, 'settings.temporaryChat.visualsMode')}</span>
          <SelectControl
            ariaLabel={t(locale, 'settings.temporaryChat.visualsMode')}
            value={visualsEnabled ? 'on' : 'off'}
            options={[
              { id: 'on', label: t(locale, 'settings.temporaryChat.visualsOn') },
              { id: 'off', label: t(locale, 'settings.temporaryChat.visualsOff') },
            ]}
            onChange={(value) => save({ ...settings, interactiveVisuals: value !== 'off' })}
          />
        </div>
        <div className="min-w-0 space-y-1.5">
          <span className="text-[11px] font-semibold text-fg-dim">{t(locale, 'settings.temporaryChat.visualTheme')}</span>
          <SelectControl
            ariaLabel={t(locale, 'settings.temporaryChat.visualTheme')}
            value={visualTheme}
            options={[
              { id: 'paper', label: t(locale, 'settings.temporaryChat.visualThemePaper') },
              { id: 'dark', label: t(locale, 'settings.temporaryChat.visualThemeDark') },
            ]}
            onChange={(value) => save({ ...settings, visualTheme: (value === 'dark' ? 'dark' : 'paper') as TemporaryChatVisualTheme })}
          />
        </div>
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      {modelSettings}
      {visualSettings}
      <div className="space-y-3 rounded-lg border border-border-soft bg-bg-alt p-4">
        <div className="space-y-1">
          <label htmlFor={replyPreferencesId} className="block text-sm font-semibold text-fg">
            {t(locale, 'settings.temporaryChat.replyPreferences')}
          </label>
          <p id={`${replyPreferencesId}-description`} className="text-xs leading-relaxed text-fg-faint">
            {t(locale, 'settings.temporaryChat.replyPreferencesDescription')}
          </p>
        </div>
        <textarea
          id={replyPreferencesId}
          aria-describedby={`${replyPreferencesId}-description`}
          value={replyPreferencesDraft}
          onChange={(event) => {
            setReplyPreferencesDraft(event.target.value);
            setReplyPreferencesSave(undefined);
          }}
          rows={5}
          maxLength={20000}
          className="block w-full resize-y rounded-md border border-border bg-bg px-3 py-2 text-sm leading-relaxed text-fg outline-none transition-colors focus:border-accent"
        />
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={saveReplyPreferences}
            disabled={replyPreferencesDraft.trim() === settings.replyPreferences}
            className="rounded-md border border-border bg-panel px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:border-accent disabled:cursor-default disabled:opacity-50 disabled:hover:border-border"
          >
            {t(locale, 'common.save')}
          </button>
          {replyPreferencesSave === 'saved' && (
            <span role="status" className="text-xs text-fg-dim">{t(locale, 'settings.temporaryChat.replyPreferencesSaved')}</span>
          )}
          {replyPreferencesSave === 'error' && (
            <span role="alert" className="text-xs text-status-error">{t(locale, 'settings.temporaryChat.saveError')}</span>
          )}
        </div>
      </div>
    </div>
  );
}
