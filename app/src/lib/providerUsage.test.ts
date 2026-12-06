import { beforeEach, expect, it, vi } from 'vitest';
import type { Provider } from '@/lib/apiConfig';
import { providerUsage, officialUsageChannels } from '@/lib/providerUsage';
import type { ProviderUsageEntry } from '@/lib/tauri';

const ipc = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: ipc.invoke }));

function provider(patch: Partial<Provider>): Provider {
  return {
    id: 'p1',
    kind: 'deepseek-harness',
    name: 'DeepSeek',
    apiKey: 'sk-test',
    baseUrl: 'https://api.deepseek.com',
    ...patch,
  };
}

beforeEach(() => {
  localStorage.clear();
  providerUsage.resetForTests();
  ipc.invoke.mockReset();
  vi.stubGlobal('isTauri', true);
});

it('only official DeepSeek channels are eligible for quota display', () => {
  const providers = [
    provider({ id: 'official', baseUrl: 'https://api.deepseek.com' }),
    provider({ id: 'official-no-base', baseUrl: '' }),
    provider({ id: 'official-anthropic', baseUrl: 'https://api.deepseek.com/anthropic' }),
    provider({ id: 'kuro', baseUrl: 'https://ai-gateway.kurogames.com' }),
    provider({ id: 'relay', baseUrl: 'https://node-hk.sssaiapi.com/api' }),
    provider({ id: 'claude', kind: 'anthropic', baseUrl: '' }),
    provider({ id: 'kimi', kind: 'kimi', baseUrl: 'https://api.kimi.com/coding/' }),
  ];
  const channels = officialUsageChannels(providers);
  expect(channels.map((channel) => channel.id)).toEqual([
    'official', 'official-no-base', 'official-anthropic', 'kimi',
  ]);
  expect(channels[0]).toMatchObject({ kind: 'deepseek-harness', apiKey: 'sk-test' });
});

it('official Kimi and z.ai channels are eligible, kuro relays are not', () => {
  const providers = [
    provider({ id: 'kimi-code', kind: 'kimi', baseUrl: 'https://api.kimi.com/coding/' }),
    provider({ id: 'kimi-cc', kind: 'anthropic', baseUrl: 'https://api.kimi.ai/coding/' }),
    provider({ id: 'kuro-kimi', kind: 'kimi', baseUrl: 'https://ai-gateway.kurogames.com' }),
    provider({ id: 'moonshot', kind: 'anthropic', baseUrl: 'https://api.moonshot.cn/anthropic' }),
    provider({ id: 'zai', kind: 'zcode', baseUrl: 'https://api.z.ai' }),
    provider({ id: 'kuro-zai', kind: 'zcode', baseUrl: 'https://ai-gateway.kurogames.com' }),
    provider({ id: 'grok', kind: 'grok', baseUrl: 'https://api.x.ai' }),
  ];
  const channels = officialUsageChannels(providers);
  expect(channels.map((channel) => channel.id)).toEqual(['kimi-code', 'kimi-cc', 'zai']);
});

it('refresh stores entries and caches the snapshot', async () => {
  const entries: ProviderUsageEntry[] = [{
    id: 'gemini-google-account',
    title: 'Gemini',
    subtitle: 'Google 账号',
    status: 'ok',
    error: null,
    groups: [{
      name: 'Gemini Models',
      description: '',
      buckets: [{ name: 'Weekly Limit Remaining', window: 'weekly', remainingFraction: 0.47, resetTime: '2026-12-08T07:10:12Z' }],
    }],
    balance: null,
    fetchedAt: 1,
  }];
  ipc.invoke.mockResolvedValue(entries);
  await providerUsage.refresh(true);
  expect(providerUsage.getState().entries).toEqual(entries);
  expect(providerUsage.getState().loading).toBe(false);
  const cached = JSON.parse(localStorage.getItem('ugs_provider_usage_v1')!);
  expect(cached.entries).toEqual(entries);
});

it('skips a non-forced refresh within the minimum interval', async () => {
  ipc.invoke.mockResolvedValue([]);
  await providerUsage.refresh(true);
  ipc.invoke.mockResolvedValue([{ id: 'x', title: 'x', subtitle: '', status: 'ok', error: null, groups: [], balance: null, fetchedAt: 2 }]);
  await providerUsage.refresh();
  expect(providerUsage.getState().entries).toEqual([]);
  await providerUsage.refresh(true);
  expect(providerUsage.getState().entries).toHaveLength(1);
});

it('keeps the previous entries when a refresh fails', async () => {
  ipc.invoke.mockResolvedValue([]);
  await providerUsage.refresh(true);
  ipc.invoke.mockRejectedValue('network down');
  await providerUsage.refresh(true);
  expect(providerUsage.getState().entries).toEqual([]);
  expect(providerUsage.getState().loading).toBe(false);
});
