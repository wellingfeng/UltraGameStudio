/**
 * Official provider usage / quota store backing the title-bar usage panel.
 *
 * Only official query surfaces are surfaced — third-party relays (kuro
 * gateway, PackyCode, …) never appear in the panel. The Rust backend
 * re-validates this filter; the frontend filter merely avoids sending relay
 * channels over IPC.
 *
 * Supported official sources (see `provider_usage.rs`):
 * - Claude Code subscription (local OAuth in ~/.claude/.credentials.json)
 * - Codex ChatGPT account (local OAuth in ~/.codex/auth.json)
 * - Gemini Google account (`agy usage --json`, official Antigravity CLI)
 * - Grok xAI account (GET https://cli-chat-proxy.grok.com/v1/billing?format=credits
 *   with the OAuth token in ~/.grok/auth.json)
 * - DeepSeek official balance (GET https://api.deepseek.com/user/balance)
 * - Kimi Code official usages (GET {base}/v1/usages for api.kimi.com / api.kimi.ai)
 * - z.ai GLM Coding Plan quota (GET https://api.z.ai/api/monitor/usage/quota/limit)
 */

import { listProviders, usesGeminiGoogleAccount, type Provider } from '@/lib/apiConfig';
import { fetchProviderUsage, type ProviderUsageChannelInput, type ProviderUsageEntry } from '@/lib/tauri';

export type { ProviderUsageEntry, ProviderUsageBucket, ProviderUsageGroup, ProviderUsageBalance } from '@/lib/tauri';

const STORAGE_KEY = 'ugs_provider_usage_v1';
const MIN_REFRESH_INTERVAL_MS = 30_000;

export interface ProviderUsageState {
  entries: ProviderUsageEntry[];
  loading: boolean;
  fetchedAt: number | null;
}

let state: ProviderUsageState = { entries: [], loading: false, fetchedAt: null };
const listeners = new Set<() => void>();
let refreshPromise: Promise<void> | null = null;

function emit(): void {
  listeners.forEach((listener) => listener());
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function parseEntries(value: unknown): ProviderUsageEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is ProviderUsageEntry => {
    if (typeof entry !== 'object' || entry === null) return false;
    const raw = entry as Partial<ProviderUsageEntry>;
    return typeof raw.id === 'string' && typeof raw.title === 'string'
      && (raw.status === 'ok' || raw.status === 'error');
  });
}

function hydrate(): void {
  const raw = storage()?.getItem(STORAGE_KEY);
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return;
    const snapshot = parsed as Partial<Pick<ProviderUsageState, 'entries' | 'fetchedAt'>>;
    state = {
      entries: parseEntries(snapshot.entries),
      loading: false,
      fetchedAt: typeof snapshot.fetchedAt === 'number' ? snapshot.fetchedAt : null,
    };
  } catch {
    /* corrupt cache — start empty */
  }
}

function persist(): void {
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify({ entries: state.entries, fetchedAt: state.fetchedAt }));
  } catch {
    /* quota/private mode — ignore */
  }
}

hydrate();

function officialHost(baseUrl: string): string {
  try {
    return new URL(baseUrl.trim()).host.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Only channels whose endpoint is an official provider surface are eligible:
 * DeepSeek direct API, Kimi Code (api.kimi.com / api.kimi.ai, any kind), and
 * z.ai GLM (api.z.ai / open.bigmodel.cn, zcode kind). Relays (kuro, PackyCode,
 * SSSAiCode, …) are excluded.
 */
export function officialUsageChannels(providers: readonly Provider[]): ProviderUsageChannelInput[] {
  return providers
    .filter((provider) => {
      const base = provider.baseUrl.trim().replace(/\/+$/, '');
      const host = officialHost(base);
      if (provider.kind === 'deepseek-harness') {
        return base === '' || host === 'api.deepseek.com';
      }
      if (provider.kind === 'kimi' || provider.kind === 'anthropic') {
        if (!['api.kimi.com', 'api.kimi.ai'].includes(host)) return false;
        try {
          return new URL(base).pathname.startsWith('/coding');
        } catch {
          return false;
        }
      }
      if (provider.kind === 'zcode') {
        return ['api.z.ai', 'open.bigmodel.cn'].includes(host);
      }
      return false;
    })
    .map((provider) => ({
      id: provider.id,
      kind: provider.kind,
      name: provider.name,
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
    }));
}

export const providerUsage = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getState(): ProviderUsageState {
    return state;
  },
  /**
   * Refresh every official quota probe. Concurrent calls collapse onto one
   * in-flight request; a refresh newer than 30s is reused unless `force`.
   */
  async refresh(force = false): Promise<void> {
    if (!force && state.fetchedAt !== null && Date.now() - state.fetchedAt < MIN_REFRESH_INTERVAL_MS) return;
    if (refreshPromise) return refreshPromise;
    state = { ...state, loading: true };
    emit();
    refreshPromise = (async () => {
      try {
        const providers = listProviders();
        const entries = await fetchProviderUsage(
          officialUsageChannels(providers),
          providers.some((provider) => usesGeminiGoogleAccount(provider)),
        );
        state = { entries: parseEntries(entries), loading: false, fetchedAt: Date.now() };
        persist();
      } catch (error) {
        console.error('[providerUsage] refresh failed', error);
        state = { ...state, loading: false };
      }
      emit();
    })().finally(() => { refreshPromise = null; });
    return refreshPromise;
  },
  /** Test-only: reset to the empty state. */
  resetForTests(): void {
    state = { entries: [], loading: false, fetchedAt: null };
    refreshPromise = null;
  },
};
