import { useEffect, useMemo, useState } from 'react';
import { t, type Locale } from '@/lib/i18n';
import { listProviders, type Provider } from '@/lib/apiConfig';
import { providerModelOptions } from '@/lib/modelLists';
import {
  DEFAULT_VOICE_SETTINGS,
  GEMINI_VOICE_OPTIONS,
  MAX_RECORDING_SECONDS,
  MIN_RECORDING_SECONDS,
  OPENAI_VOICE_OPTIONS,
  loadVoiceSettings,
  saveVoiceSettings,
  setVoiceModelOverride,
  voiceOverrideKey,
  type VoiceChatModelPolicy,
  type VoiceSettings,
} from '@/lib/voice/voiceSettings';
import {
  SelectControl,
  SettingRow,
  StepperControl,
  SwitchControl,
  TextField,
} from '@/panels/settings/controls';

type TriState = 'default' | 'show' | 'hide';

function boolToTri(value: boolean | undefined): TriState {
  if (value === true) return 'show';
  if (value === false) return 'hide';
  return 'default';
}

function triToBool(value: TriState): boolean | undefined {
  if (value === 'show') return true;
  if (value === 'hide') return false;
  return undefined;
}

export default function VoiceSettingsPanel({ locale }: { locale: Locale }) {
  const [settings, setSettings] = useState<VoiceSettings>(loadVoiceSettings);
  const [providers, setProviders] = useState<Provider[]>(() => listProviders());

  const [overrideProviderId, setOverrideProviderId] = useState('');
  const [overrideModel, setOverrideModel] = useState('');
  const [draftInput, setDraftInput] = useState<TriState>('default');
  const [draftLive, setDraftLive] = useState<TriState>('default');

  useEffect(() => {
    const reloadProviders = () => setProviders(listProviders());
    window.addEventListener('ugs:gateway-config-changed', reloadProviders);
    window.addEventListener('ugs:model-list-changed', reloadProviders);
    return () => {
      window.removeEventListener('ugs:gateway-config-changed', reloadProviders);
      window.removeEventListener('ugs:model-list-changed', reloadProviders);
    };
  }, []);

  const effectiveOverrideProviderId =
    overrideProviderId || providers[0]?.id || '';
  const selectedOverrideProvider = useMemo(
    () => providers.find((p) => p.id === effectiveOverrideProviderId),
    [providers, effectiveOverrideProviderId],
  );
  const knownModels = useMemo(
    () => (selectedOverrideProvider ? providerModelOptions(selectedOverrideProvider) : []),
    [selectedOverrideProvider],
  );

  useEffect(() => {
    if (!overrideModel.trim()) {
      setDraftInput('default');
      setDraftLive('default');
      return;
    }
    const entry = settings.overrides[voiceOverrideKey(effectiveOverrideProviderId, overrideModel)];
    setDraftInput(boolToTri(entry?.input));
    setDraftLive(boolToTri(entry?.live));
  }, [settings.overrides, effectiveOverrideProviderId, overrideModel]);

  const save = (next: VoiceSettings) => {
    setSettings(saveVoiceSettings(next));
  };

  const triOptions: { id: TriState; label: string }[] = [
    { id: 'default', label: t(locale, 'settings.voiceOverrideDefault') },
    { id: 'show', label: t(locale, 'settings.voiceOverrideForceShow') },
    { id: 'hide', label: t(locale, 'settings.voiceOverrideForceHide') },
  ];

  const overrideEntries = Object.entries(settings.overrides);

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h3 className="text-base font-semibold text-fg">{t(locale, 'settings.voiceTitle')}</h3>
        <p className="text-xs leading-relaxed text-fg-faint">{t(locale, 'settings.voiceDesc')}</p>
      </div>

      <SettingRow
        title={t(locale, 'settings.voicePolicyLabel')}
        description={t(locale, 'settings.voicePolicyHint')}
      >
        <SelectControl<VoiceChatModelPolicy>
          ariaLabel={t(locale, 'settings.voicePolicyLabel')}
          value={settings.voiceChatModelPolicy}
          options={[
            { id: 'family-native', label: t(locale, 'settings.voicePolicyFamily') },
            { id: 'strict-current', label: t(locale, 'settings.voicePolicyStrict') },
          ]}
          onChange={(policy) => save({ ...settings, voiceChatModelPolicy: policy })}
        />
      </SettingRow>

      <SettingRow
        title={t(locale, 'settings.voiceAllowGateway')}
        description={t(locale, 'settings.voiceAllowGatewayHint')}
      >
        <SwitchControl
          checked={settings.allowCustomGateway}
          onChange={(value) => save({ ...settings, allowCustomGateway: value })}
        />
      </SettingRow>

      <div className="grid gap-4 rounded-lg border border-border bg-bg-alt p-4 md:grid-cols-3">
        <div className="min-w-0 space-y-1.5">
          <span className="text-[11px] font-medium text-fg-dim">{t(locale, 'settings.voiceOpenaiVoice')}</span>
          <SelectControl
            ariaLabel={t(locale, 'settings.voiceOpenaiVoice')}
            value={settings.openaiVoice}
            options={OPENAI_VOICE_OPTIONS.map((v) => ({ id: v, label: v }))}
            onChange={(openaiVoice) => save({ ...settings, openaiVoice })}
          />
        </div>
        <div className="min-w-0 space-y-1.5">
          <span className="text-[11px] font-medium text-fg-dim">{t(locale, 'settings.voiceGeminiVoice')}</span>
          <SelectControl
            ariaLabel={t(locale, 'settings.voiceGeminiVoice')}
            value={settings.geminiVoice}
            options={GEMINI_VOICE_OPTIONS.map((v) => ({
              id: v,
              label: v || t(locale, 'settings.voiceGeminiVoiceDefault'),
            }))}
            onChange={(geminiVoice) => save({ ...settings, geminiVoice })}
          />
        </div>
        <div className="min-w-0 space-y-1.5">
          <span className="text-[11px] font-medium text-fg-dim">{t(locale, 'settings.voiceMaxSeconds')}</span>
          <StepperControl
            value={settings.maxRecordingSeconds}
            min={MIN_RECORDING_SECONDS}
            max={MAX_RECORDING_SECONDS}
            onChange={(maxRecordingSeconds) => save({ ...settings, maxRecordingSeconds })}
          />
          <p className="text-[11px] text-fg-faint">{t(locale, 'settings.voiceMaxSecondsHint')}</p>
        </div>
      </div>

      <div className="space-y-4 rounded-lg border border-border-soft bg-bg-alt p-4">
        <div className="space-y-1">
          <h4 className="text-sm font-semibold text-fg">{t(locale, 'settings.voiceOverrideTitle')}</h4>
          <p className="text-xs leading-relaxed text-fg-faint">{t(locale, 'settings.voiceOverrideDesc')}</p>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <div className="min-w-0 space-y-1.5">
            <span className="text-[11px] font-medium text-fg-dim">{t(locale, 'settings.voiceOverrideChannel')}</span>
            <SelectControl
              ariaLabel={t(locale, 'settings.voiceOverrideChannel')}
              value={effectiveOverrideProviderId}
              options={providers.map((p) => ({
                id: p.id,
                label: `${p.name || p.id}（${p.kind}${p.transport === 'cli' ? ' · CLI' : ''}）`,
              }))}
              onChange={(id) => setOverrideProviderId(id)}
            />
          </div>
          <TextField
            label={t(locale, 'settings.voiceOverrideModel')}
            value={overrideModel}
            onChange={setOverrideModel}
            placeholder={t(locale, 'settings.voiceOverrideModelPlaceholder')}
            mono
          />
        </div>

        {knownModels.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {knownModels.slice(0, 16).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setOverrideModel(m)}
                className="rounded border border-border bg-bg px-2 py-0.5 font-mono text-[11px] text-fg-dim transition-colors hover:border-accent hover:text-fg"
              >
                {m}
              </button>
            ))}
          </div>
        )}

        <div className="grid items-end gap-3 md:grid-cols-3">
          <div className="min-w-0 space-y-1.5">
            <span className="text-[11px] font-medium text-fg-dim">{t(locale, 'settings.voiceOverrideInput')}</span>
            <SelectControl<TriState>
              value={draftInput}
              options={triOptions}
              onChange={setDraftInput}
            />
          </div>
          <div className="min-w-0 space-y-1.5">
            <span className="text-[11px] font-medium text-fg-dim">{t(locale, 'settings.voiceOverrideLive')}</span>
            <SelectControl<TriState>
              value={draftLive}
              options={triOptions}
              onChange={setDraftLive}
            />
          </div>
          <button
            type="button"
            disabled={!effectiveOverrideProviderId || !overrideModel.trim()}
            onClick={() => {
              if (!effectiveOverrideProviderId || !overrideModel.trim()) return;
              setSettings(
                setVoiceModelOverride(effectiveOverrideProviderId, overrideModel.trim(), {
                  input: triToBool(draftInput),
                  live: triToBool(draftLive),
                }),
              );
            }}
            className="rounded-md bg-accent px-3 py-2 text-xs font-medium text-[var(--ugs-accent-contrast)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t(locale, 'settings.voiceOverrideSave')}
          </button>
        </div>

        {overrideEntries.length === 0 ? (
          <p className="text-xs text-fg-faint">{t(locale, 'settings.voiceOverrideEmpty')}</p>
        ) : (
          <div className="space-y-1.5">
            {overrideEntries.map(([key, value]) => {
              const [pid, model] = key.split('\n');
              const providerLabel = providers.find((p) => p.id === pid)?.name ?? pid;
              const flags = [
                value.input === true ? `${t(locale, 'settings.voiceOverrideInput')}: ${t(locale, 'settings.voiceOverrideForceShow')}` : value.input === false ? `${t(locale, 'settings.voiceOverrideInput')}: ${t(locale, 'settings.voiceOverrideForceHide')}` : '',
                value.live === true ? `${t(locale, 'settings.voiceOverrideLive')}: ${t(locale, 'settings.voiceOverrideForceShow')}` : value.live === false ? `${t(locale, 'settings.voiceOverrideLive')}: ${t(locale, 'settings.voiceOverrideForceHide')}` : '',
              ].filter(Boolean);
              return (
                <div
                  key={key}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-bg px-2.5 py-1.5 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="truncate font-mono text-fg">
                      {providerLabel} · {model}
                    </div>
                    <div className="text-[11px] text-fg-faint">{flags.join('；')}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setSettings(
                        setVoiceModelOverride(pid, model, { input: undefined, live: undefined }),
                      )
                    }
                    className="rounded border border-border px-2 py-0.5 text-[11px] text-fg-dim hover:border-red-500/40 hover:text-red-300"
                  >
                    {t(locale, 'settings.voiceOverrideRemove')}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => {
            save({ ...DEFAULT_VOICE_SETTINGS });
            setDraftInput('default');
            setDraftLive('default');
          }}
          className="text-xs text-fg-faint hover:text-fg"
        >
          {t(locale, 'prompt.resetDefaults')}
        </button>
      </div>
    </div>
  );
}
