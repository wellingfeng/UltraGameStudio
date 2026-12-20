import { useEffect, useMemo, useState } from 'react';
import Select from '@/components/Select';
import { normalizeComposerSettings, saveComposerSoon, useStore } from '@/store/useStore';
import { workflowSessionKeyId } from '@/store/sessionKey';
import type { SessionComposerSettings, SelectOption } from '@/store/types';
import type { WorkflowSessionKey } from '@/store/storeState';
import type { GatewaySelection } from '@/core/ir';
import { normalizeGatewaySelection, systemDefaultGatewaySelection } from '@/lib/modelGateway/resolver';
import { getExplicitActiveGatewaySelection } from '@/lib/gatewayConfig';
import { RUNTIME_ADAPTERS, type RuntimeAdapterId } from '@/lib/adapters';
import { getProviderRuntimeInfo, listProviders, providerDisplayModel, usesGeminiGoogleAccount, usesGrokAccount, type Provider } from '@/lib/apiConfig';
import { getCliRuntimeSnapshot, isCliAdapterAvailable } from '@/lib/cliConfig';
import { tauriAvailable } from '@/lib/tauri';
import { isRemoteRunnerProvider, remoteRunnerProviderMatchesWorkspace } from '@/lib/remoteWorkspace';
import {
  FREE_CHANNELS,
  FREE_CHANNEL_AUTO_ID,
  FREE_CHANNEL_AUTO_MODEL,
  ensureFreeProxy,
  freeChannelById,
  freeChannelReady,
  freeChannelSelection,
  getFreeChannelKey,
  getFreeChannelModel,
  getFreeChannelModelOverride,
  isFreeChannelSelection,
} from '@/lib/freeChannels';
import {
  canRefreshFreeChannelModels,
  cachedModelLabels,
  freeChannelModelOptions,
  providerModelCacheKey,
  providerModelOptions,
  refreshFreeChannelModels,
  refreshProviderModels,
} from '@/lib/modelLists';
import { agyFamilyLabel, agyGroupLabel, collapseAgyModelGroups, splitAgyModelId } from '@/lib/agyModelCatalog';
import { sortByModelUsage, subscribeAgentUsageHistory } from '@/lib/agentUsageHistory';
import {
  DEFAULT_PROVIDER_OPTION_PREFIX,
  dedupeDefaultChannelProviders,
  defaultChannelRuntimeGroup,
  defaultChannelRuntimeLabel,
  defaultProviderOptionId,
  providerKindToAdapter,
} from '@/lib/channelCatalog';
import { t, type Locale } from '@/lib/i18n';

// 与 AIDock 底部「渠道 / 模型」选择器同一套选项与取值约定，但写入的是指定
// 定时任务会话自己的 composerBySession 快照——定时触发时 sendPrompt 正是从
// 这个快照取 gatewaySelection，所以这里改完下次运行就生效，不影响当前聊天。
const SYSTEM_DEFAULT_OPTION_PREFIX = 'system-default:';
const FREE_CHANNEL_OPTION_PREFIX = 'free:';

function systemDefaultOptionId(adapter: RuntimeAdapterId): string {
  return `${SYSTEM_DEFAULT_OPTION_PREFIX}${adapter}`;
}

function freeChannelOptionId(channelId: string): string {
  return `${FREE_CHANNEL_OPTION_PREFIX}${channelId}`;
}

function providerIdFromDefaultOption(optionId: string): string | null {
  if (!optionId.startsWith(DEFAULT_PROVIDER_OPTION_PREFIX)) return null;
  return optionId.slice(DEFAULT_PROVIDER_OPTION_PREFIX.length) || null;
}

function adapterFromSystemDefaultOption(optionId: string): RuntimeAdapterId | null {
  if (!optionId.startsWith(SYSTEM_DEFAULT_OPTION_PREFIX)) return null;
  const adapterId = optionId.slice(SYSTEM_DEFAULT_OPTION_PREFIX.length);
  return RUNTIME_ADAPTERS.find((item) => item.id === adapterId)?.id ?? null;
}

function freeChannelFromOption(optionId: string): string | null {
  if (!optionId.startsWith(FREE_CHANNEL_OPTION_PREFIX)) return null;
  const channelId = optionId.slice(FREE_CHANNEL_OPTION_PREFIX.length);
  return freeChannelById(channelId) ? channelId : null;
}

function providerSelection(provider: Provider, modelOverride?: string) {
  const adapter = providerKindToAdapter(provider.kind);
  const model = (modelOverride ?? provider.model ?? '').trim();
  return {
    adapter,
    modelClass: model || 'default',
    ...(modelOverride?.trim() ? { modelOverride: modelOverride.trim() } : {}),
    providerId: provider.id,
    channelId: 'default',
  };
}

function uniqueModelSelectOptions(values: Array<string | undefined | null>): SelectOption[] {
  const out: SelectOption[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const model = raw?.trim();
    if (!model) continue;
    const key = model.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: model, label: model });
  }
  return out;
}

function sortModelOptionsByUsage(options: SelectOption[]): SelectOption[] {
  if (options.length < 2 || options.some((option) => option.group)) return options;
  const defaults = options.filter((option) => option.id === 'default');
  const rest = options.filter((option) => option.id !== 'default');
  return [...defaults, ...sortByModelUsage(rest, (option) => option.id)];
}

function agyModelSelectOptions(values: Array<string | undefined | null>, labelsCacheKey: string): SelectOption[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const raw of values) {
    const model = raw?.trim();
    if (!model) continue;
    const key = model.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    ids.push(model);
  }
  const labels = cachedModelLabels(labelsCacheKey);
  const hasDefault = ids.some((id) => id.toLowerCase() === 'default');
  const groups = collapseAgyModelGroups(ids.filter((id) => id.toLowerCase() !== 'default'));
  const options: SelectOption[] = [];
  if (hasDefault) options.push({ id: 'default', label: 'default' });
  for (const group of groups) {
    options.push({
      id: group.id,
      label: agyGroupLabel(group, labels),
      hint: group.efforts.length > 0 ? group.efforts.join(' / ') : undefined,
      group: agyFamilyLabel(group.family),
    });
  }
  return options;
}

export default function ScheduledTaskChannelSelect({ sessionKey, locale, disabled }: {
  sessionKey: WorkflowSessionKey;
  locale: Locale;
  disabled?: boolean;
}) {
  const key = workflowSessionKeyId(sessionKey);
  const snapshot = useStore((s) => s.composerBySession[key]);
  const composerModelOptions = useStore((s) => s.modelOptions);
  const runSelection = useMemo<GatewaySelection>(() => normalizeGatewaySelection(
    snapshot?.gatewaySelection ?? getExplicitActiveGatewaySelection() ?? systemDefaultGatewaySelection(RUNTIME_ADAPTERS[0].id),
  ), [snapshot]);
  const selectedAdapter = RUNTIME_ADAPTERS.find((adapter) => adapter.id === runSelection.adapter)?.id ?? RUNTIME_ADAPTERS[0].id;

  const [configRevision, setConfigRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setConfigRevision((n) => n + 1);
    window.addEventListener('ugs:gateway-config-changed', refresh);
    window.addEventListener('ugs:model-list-changed', refresh);
    return () => {
      window.removeEventListener('ugs:gateway-config-changed', refresh);
      window.removeEventListener('ugs:model-list-changed', refresh);
    };
  }, []);
  const [usageRevision, setUsageRevision] = useState(0);
  useEffect(() => subscribeAgentUsageHistory(() => setUsageRevision((n) => n + 1)), []);

  const defaultChannelProviders = useMemo(() => {
    void configRevision;
    const cliRuntime = getCliRuntimeSnapshot();
    const desktop = tauriAvailable();
    const providers = listProviders()
      .filter((provider) => !isRemoteRunnerProvider(provider) || remoteRunnerProviderMatchesWorkspace(provider, ''))
      .map((provider) => {
        const adapter = providerKindToAdapter(provider.kind);
        const runtime = getProviderRuntimeInfo(provider, {
          canUseCliFallback: desktop && isCliAdapterAvailable(adapter, cliRuntime),
        });
        return { provider, adapter, status: runtime.status };
      });
    return dedupeDefaultChannelProviders(providers);
  }, [configRevision]);

  const channelOptions = useMemo<SelectOption[]>(() => {
    void configRevision;
    const defaultOptions = RUNTIME_ADAPTERS.flatMap((adapter) => {
      const hint = defaultChannelRuntimeLabel(locale, adapter);
      const group = defaultChannelRuntimeGroup(locale, adapter);
      const providers = defaultChannelProviders.filter((item) => item.adapter === adapter.id);
      const entries = providers.map(({ provider }) => ({
        id: defaultProviderOptionId(provider.id),
        label: provider.name.trim() || adapter.label,
        hint,
        group,
      }));
      if (entries.length === 0) {
        entries.unshift({
          id: systemDefaultOptionId(adapter.id),
          label: `${adapter.label} · ${t(locale, 'dock.channelSystemDefault')}`,
          hint,
          group,
        });
      }
      return entries;
    });
    return [
      ...defaultOptions,
      ...FREE_CHANNELS.map((channel) => {
        const ready = freeChannelReady(channel.id);
        return {
          id: freeChannelOptionId(channel.id),
          label: channel.label + (ready ? '' : ' ⚠'),
          hint: t(locale, ready ? 'settings.freeChannels.ready' : 'settings.freeChannels.needsKey'),
          group: t(locale, 'dock.channelGroupFree'),
        };
      }),
    ];
  }, [locale, defaultChannelProviders, configRevision]);

  const selectedFreeChannelId = isFreeChannelSelection(runSelection);
  const pinnedDefaultProvider = runSelection.providerId
    ? defaultChannelProviders.find((item) => item.provider.id === runSelection.providerId && item.adapter === selectedAdapter)
    : undefined;
  const adapterProviderEntry = defaultChannelProviders.find((item) => item.adapter === selectedAdapter);
  const channelValue = selectedFreeChannelId
    ? freeChannelOptionId(selectedFreeChannelId)
    : pinnedDefaultProvider
      ? defaultProviderOptionId(pinnedDefaultProvider.provider.id)
      : adapterProviderEntry
        ? defaultProviderOptionId(adapterProviderEntry.provider.id)
        : systemDefaultOptionId(selectedAdapter);
  const selectedFreeChannel = selectedFreeChannelId ? freeChannelById(selectedFreeChannelId) : undefined;
  const selectedDefaultProvider = selectedFreeChannel ? undefined : pinnedDefaultProvider;

  // 选中渠道后异步补拉模型目录，与 AIDock 的行为一致。
  useEffect(() => {
    if (!selectedFreeChannel || !canRefreshFreeChannelModels(selectedFreeChannel)) return;
    let disposed = false;
    void refreshFreeChannelModels(selectedFreeChannel).catch(() => undefined).finally(() => { if (!disposed) setConfigRevision((n) => n + 1); });
    return () => { disposed = true; };
  }, [selectedFreeChannel]);
  useEffect(() => {
    if (selectedFreeChannel || !selectedDefaultProvider) return;
    let disposed = false;
    void refreshProviderModels(selectedDefaultProvider.provider).catch(() => undefined).finally(() => { if (!disposed) setConfigRevision((n) => n + 1); });
    return () => { disposed = true; };
  }, [selectedFreeChannel, selectedDefaultProvider]);

  const modelOptions = useMemo<SelectOption[]>(() => {
    void configRevision;
    void usageRevision;
    const defaultModelOption = { id: 'default', label: t(locale, 'dock.channelSystemDefault') };
    if (selectedFreeChannel) {
      const options = uniqueModelSelectOptions([runSelection.modelOverride, ...freeChannelModelOptions(selectedFreeChannel)]);
      return sortModelOptionsByUsage(options.length > 0 ? options : [defaultModelOption]);
    }
    if (selectedDefaultProvider) {
      const provider = selectedDefaultProvider.provider;
      const fallback = selectedDefaultProvider.adapter === 'claude-code'
        ? [runSelection.modelOverride, runSelection.modelClass, ...composerModelOptions.map((option) => option.id), 'sonnet', 'opus', 'haiku']
        : ['default', runSelection.modelOverride, runSelection.modelClass];
      const flat = [provider.model ?? '', ...providerModelOptions(provider), ...fallback];
      if (
        (selectedDefaultProvider.adapter === 'gemini' && usesGeminiGoogleAccount(provider)) ||
        (selectedDefaultProvider.adapter === 'grok' && usesGrokAccount(provider))
      ) {
        return agyModelSelectOptions(flat, providerModelCacheKey(provider));
      }
      return sortModelOptionsByUsage(uniqueModelSelectOptions(flat));
    }
    if (selectedAdapter === 'claude-code') {
      return sortModelOptionsByUsage(uniqueModelSelectOptions([runSelection.modelClass, ...composerModelOptions.map((option) => option.id), 'sonnet', 'opus', 'haiku']));
    }
    return sortModelOptionsByUsage(uniqueModelSelectOptions(['default', runSelection.modelClass]));
  }, [locale, selectedFreeChannel, selectedDefaultProvider, selectedAdapter, runSelection.modelOverride, runSelection.modelClass, composerModelOptions, configRevision, usageRevision]);

  const googleAccountChannel = !!selectedDefaultProvider && selectedDefaultProvider.adapter === 'gemini' && usesGeminiGoogleAccount(selectedDefaultProvider.provider);
  const agyLegacyOverride = googleAccountChannel ? splitAgyModelId(runSelection.modelOverride ?? '') : null;
  const displayModelOverride = agyLegacyOverride?.effort != null ? agyLegacyOverride.base : runSelection.modelOverride;
  const modelValue = selectedFreeChannel
    ? selectedFreeChannel.id === FREE_CHANNEL_AUTO_ID
      ? (displayModelOverride ?? getFreeChannelModelOverride(selectedFreeChannel.id)) || FREE_CHANNEL_AUTO_MODEL
      : (displayModelOverride ?? (runSelection.modelClass === 'default' ? 'default' : getFreeChannelModel(selectedFreeChannel.id) || 'default'))
    : selectedDefaultProvider
      ? (displayModelOverride ?? providerDisplayModel(runSelection.modelClass, selectedDefaultProvider.provider))
      : runSelection.modelClass || 'default';

  const setTaskRunSelection = (selection: GatewaySelection) => {
    useStore.setState((state) => {
      const previous = state.composerBySession[key]?.gatewaySelection;
      const fastModeModels = Object.prototype.hasOwnProperty.call(selection, 'fastModeModels')
        ? selection.fastModeModels
        : previous?.fastModeModels;
      const normalized = normalizeGatewaySelection({ ...selection, fastModeModels });
      const nextSnapshot: SessionComposerSettings = {
        composer: state.composerBySession[key]?.composer ?? normalizeComposerSettings(state.composer),
        gatewaySelection: normalized,
      };
      const composerBySession = { ...state.composerBySession, [key]: nextSnapshot };
      saveComposerSoon({ composer: state.composer, composerBySession, workspaceHistory: state.workspaceHistory });
      return { composerBySession };
    });
  };

  const onChannelChange = (id: string) => {
    const providerId = providerIdFromDefaultOption(id);
    if (providerId) {
      const provider = defaultChannelProviders.find((item) => item.provider.id === providerId)?.provider;
      if (provider) setTaskRunSelection(providerSelection(provider));
      return;
    }
    const defaultAdapter = adapterFromSystemDefaultOption(id);
    if (defaultAdapter) {
      setTaskRunSelection(systemDefaultGatewaySelection(defaultAdapter));
      return;
    }
    const freeChannelId = freeChannelFromOption(id);
    if (!freeChannelId) return;
    const channel = freeChannelById(freeChannelId);
    if (!channel) return;
    // 免配置之外的免费渠道需要先在 AIDock/设置里完成 key 或本地模型配置，
    // 这里不重复弹配置框，未就绪的渠道保持原选择。
    if (channel.local && !getFreeChannelModelOverride(freeChannelId).trim()) return;
    if (!channel.local && channel.needsKey && !getFreeChannelKey(freeChannelId)) return;
    void ensureFreeProxy();
    setTaskRunSelection(freeChannelSelection(channel.id, getFreeChannelModel(channel.id)));
  };

  const onModelChange = (model: string) => {
    const selectedModel = model.trim();
    if (!selectedModel) return;
    const modelOverride = selectedModel === 'default' ? undefined : selectedModel;
    if (selectedFreeChannel) {
      void ensureFreeProxy();
      if (selectedFreeChannel.id === FREE_CHANNEL_AUTO_ID) {
        const autoModel = selectedModel === 'default' ? FREE_CHANNEL_AUTO_MODEL : selectedModel;
        setTaskRunSelection({
          ...freeChannelSelection(selectedFreeChannel.id, autoModel),
          modelOverride: autoModel === FREE_CHANNEL_AUTO_MODEL ? undefined : autoModel,
        });
        return;
      }
      setTaskRunSelection({ ...freeChannelSelection(selectedFreeChannel.id, selectedModel), modelOverride });
      return;
    }
    if (selectedDefaultProvider) {
      setTaskRunSelection({ ...providerSelection(selectedDefaultProvider.provider, selectedModel), modelOverride });
      return;
    }
    setTaskRunSelection({
      ...systemDefaultGatewaySelection(selectedAdapter),
      modelClass: selectedModel === 'default' ? 'default' : selectedModel,
      modelOverride,
    });
  };

  return <div className="scheduled-task-channel-select">
    <Select
      title={t(locale, 'dock.channelTitle')}
      options={channelOptions}
      value={channelValue}
      onChange={onChannelChange}
      disabled={disabled}
      className="min-w-0 max-w-[12rem]"
      icon="✦"
      variant="ghost"
      showSelectedHint={false}
      collapsibleGroups
      collapsedGroupsKey="ugs_collapsed_channel_groups_v1"
    />
    {modelOptions.length > 0 && <Select
      title={t(locale, 'dock.modelVersionTitle')}
      options={modelOptions}
      value={modelValue}
      onChange={onModelChange}
      disabled={disabled}
      className="min-w-0 max-w-[13rem]"
      icon="◇"
      variant="ghost"
      showSelectedHint={false}
    />}
  </div>;
}
