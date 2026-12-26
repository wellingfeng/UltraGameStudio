import { useEffect, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import { t, type Locale } from '@/lib/i18n';
import {
  loadTemporaryChatModels,
  temporaryChatModelIndex,
  temporaryChatThinking,
  temporaryChatThinkingOptions,
  temporaryChatThinkingSource,
  type ChatModel,
} from '@/lib/temporaryChatSettings';
import { getActiveGatewaySelection } from '@/lib/gatewayConfig';
import type { ProjectCodingChannelSettings } from '@/lib/projectSettings';
import { THINKING_LEVEL_DEFAULT_ID, thinkingLevelLabelKey } from '@/lib/thinkingLevels';
import { SelectControl } from './controls';

/**
 * Project-scoped default coding channel card. Reuses the executable-model
 * catalog behind the global Quick Chat picker so the channel/model/thinking
 * dropdowns offer exactly what a chat session can run. `null` means the
 * project follows the global coding-channel default.
 */
export default function ProjectCodingChannelSettings({
  locale,
  value,
  onChange,
}: {
  locale: Locale;
  value: ProjectCodingChannelSettings | null;
  onChange: (next: ProjectCodingChannelSettings | null) => void;
}) {
  const [models, setModels] = useState<ChatModel[]>();
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    let disposed = false;
    const reload = () => {
      void loadTemporaryChatModels().then(
        (items) => { if (!disposed) { setModels(items); setLoadError(''); } },
        (error: unknown) => {
          if (!disposed) setLoadError(typeof error === 'string' ? error : t(locale, 'settings.projectCoding.loadError'));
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
  const globalSelection = getActiveGatewaySelection();
  const globalModel = globalSelection.modelOverride ?? globalSelection.modelClass;
  const automatic =
    (globalSelection.providerId && globalModel
      ? available[
          temporaryChatModelIndex(available, {
            providerId: globalSelection.providerId,
            model: globalModel,
          })
        ]
      : undefined) ?? available[temporaryChatModelIndex(available, null)];
  const selected = value ? available[temporaryChatModelIndex(available, value)] : undefined;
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
  if (value && !channels.has(value.providerId)) {
    channels.set(value.providerId, { label: value.providerId });
  }
  const channelValue = value?.providerId ?? '';
  const channelModels = available.filter(
    (model) => model.providerId === (value?.providerId ?? automatic?.providerId),
  );
  const modelOptions = channelModels.map(({ model }) => ({ id: model, label: model }));
  if (value && !selected) modelOptions.unshift({ id: value.model, label: value.model });
  const levels = selected ? temporaryChatThinkingOptions(selected) : [];
  const thinkingValue =
    levels.find(({ id }) => id === value?.thinkingLevel)?.id ?? THINKING_LEVEL_DEFAULT_ID;

  function changeModel(selection: { providerId: string; model: string } | null) {
    if (!selection) {
      onChange(null);
      return;
    }
    const nextModel = available[temporaryChatModelIndex(available, selection)];
    const keepsThinking =
      nextModel &&
      value?.thinkingLevel &&
      temporaryChatThinking(temporaryChatThinkingSource(nextModel), value.thinkingLevel);
    onChange({
      providerId: selection.providerId,
      model: selection.model,
      ...(keepsThinking ? { thinkingLevel: value!.thinkingLevel } : {}),
    });
  }

  return (
    <div className="space-y-4">
      <div className="grid min-w-0 gap-3 md:grid-cols-3">
        <div className="min-w-0 space-y-1.5">
          <span className="text-[11px] font-semibold text-fg-dim">{t(locale, 'dock.channelTitle')}</span>
          <SelectControl
            ariaLabel={t(locale, 'dock.channelTitle')}
            value={channelValue}
            options={[
              { id: '', label: t(locale, 'settings.projectCoding.automatic') },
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
              value={value?.model ?? automatic?.model ?? ''}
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
          {value && levels.length ? (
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
              onChange={(id) =>
                onChange(
                  id === THINKING_LEVEL_DEFAULT_ID
                    ? { providerId: value.providerId, model: value.model }
                    : { ...value, thinkingLevel: id },
                )
              }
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
          <p role="status" className="text-xs text-fg-faint">{t(locale, 'settings.projectCoding.loading')}</p>
        ) : value && !selected ? (
          <p role="alert" className="text-xs text-status-warning">{t(locale, 'settings.projectCoding.unavailable')}</p>
        ) : !available.length ? (
          <p className="text-xs text-fg-faint">{t(locale, 'settings.projectCoding.noModels')}</p>
        ) : !value && automatic ? (
          <p className="text-xs text-fg-faint">{automatic.label}</p>
        ) : null}
      </div>
    </div>
  );
}
