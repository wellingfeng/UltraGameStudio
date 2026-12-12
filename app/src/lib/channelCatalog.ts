import { RUNTIME_ADAPTERS, type RuntimeAdapterId } from './adapters';
import {
  listProviders,
  type Provider,
  type ProviderKind,
} from './apiConfig';
import {
  isRemoteRunnerProvider,
  remoteRunnerProviderMatchesWorkspace,
} from './remoteWorkspace';
import { t, type Locale } from './i18n';
import { providerModelOptions } from './modelLists';

export const PINNED_CHANNELS_STORAGE = 'ugs_pinned_channels_v1';
export const DEFAULT_PROVIDER_OPTION_PREFIX = 'default-provider:';

export function defaultProviderOptionId(providerId: string): string {
  return `${DEFAULT_PROVIDER_OPTION_PREFIX}${providerId}`;
}

export function providerKindToAdapter(kind: ProviderKind): RuntimeAdapterId {
  if (kind === 'codex') return 'codex';
  if (kind === 'gemini') return 'gemini';
  if (kind === 'kimi') return 'kimi';
  if (kind === 'deepseek-harness') return 'deepseek-harness';
  if (kind === 'zcode') return 'zcode';
  if (kind === 'grok') return 'grok';
  if (kind === 'minimax') return 'minimax';
  return 'claude-code';
}

export function defaultChannelRuntimeLabel(
  locale: Locale,
  adapter: { label: string },
): string {
  return `${adapter.label} · ${t(locale, 'dock.channelKindDefault')}`;
}

export function defaultChannelRuntimeGroup(
  locale: Locale,
  adapter: { label: string },
): string {
  return `${t(locale, 'dock.channelGroupDefault')} · ${adapter.label}`;
}

export function loadPinnedChannelIds(): string[] {
  try {
    const raw = localStorage.getItem(PINNED_CHANNELS_STORAGE);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((id): id is string => typeof id === 'string');
      }
    }
  } catch {
    /* ignore */
  }
  return [];
}

export function dedupeDefaultChannelProviders<
  T extends { provider: Provider; adapter: RuntimeAdapterId },
>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  return items.filter(({ provider, adapter }) => {
    const key = [
      adapter,
      provider.name.trim().toLowerCase(),
      provider.baseUrl.trim().replace(/\/+$/, '').toLowerCase(),
      (provider.model ?? '').trim().toLowerCase(),
    ].join('\0');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export interface DefaultChannelCatalogEntry {
  provider: Provider;
  adapter: RuntimeAdapterId;
  adapterLabel: string;
  group: string;
  hint: string;
  label: string;
  models: string[];
}

/**
 * 统一的默认渠道与模型目录：普通会话与随手聊共用同一份渠道筛选、去重、
 * 分组与组内置顶顺序，保证两处看到的渠道和模型数据一致。
 */
export function listDefaultChannelCatalog(options?: {
  activeRemoteWorkspaceId?: string;
  locale?: Locale;
  pinnedChannelIds?: readonly string[];
  providers?: readonly Provider[];
}): DefaultChannelCatalogEntry[] {
  const locale = options?.locale ?? 'zh-CN';
  const activeRemoteWorkspaceId = options?.activeRemoteWorkspaceId ?? '';
  const pinned = new Set(options?.pinnedChannelIds ?? loadPinnedChannelIds());
  const source = options?.providers ?? listProviders();

  const deduped = dedupeDefaultChannelProviders(
    source
      .filter((provider) => {
        if (!isRemoteRunnerProvider(provider)) return true;
        return remoteRunnerProviderMatchesWorkspace(
          provider,
          activeRemoteWorkspaceId,
        );
      })
      .map((provider) => ({
        provider,
        adapter: providerKindToAdapter(provider.kind),
      })),
  );

  return RUNTIME_ADAPTERS.flatMap((adapter) => {
    const group = defaultChannelRuntimeGroup(locale, adapter);
    const hint = defaultChannelRuntimeLabel(locale, adapter);
    const items = deduped
      .filter((entry) => entry.adapter === adapter.id)
      .map(({ provider }) => ({
        provider,
        adapter: adapter.id,
        adapterLabel: adapter.label,
        group,
        hint,
        label: provider.name.trim() || adapter.label,
        models: providerModelOptions(provider),
      }));
    items.sort((a, b) => {
      const pa = pinned.has(defaultProviderOptionId(a.provider.id)) ? 0 : 1;
      const pb = pinned.has(defaultProviderOptionId(b.provider.id)) ? 0 : 1;
      return pa - pb;
    });
    return items;
  });
}
