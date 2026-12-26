import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { providerUsage } from '@/lib/providerUsage';
import { isBrowserOverlayOpen, resetBrowserOverlaysForTests } from '@/lib/browserOverlay';
import ProviderUsage from './ProviderUsage';

const ipc = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: ipc.invoke }));

const usageEntries = [{
  id: 'gemini-google-account',
  title: 'Gemini',
  subtitle: 'Google 账号',
  status: 'ok',
  error: null,
  groups: [
    {
      name: 'Gemini Models',
      description: '',
      buckets: [
        { name: 'Weekly Limit Remaining', window: 'weekly', remainingFraction: 0.47, resetTime: '2026-12-08T07:10:12Z' },
        { name: 'Five Hour Limit Remaining', window: '5h', remainingFraction: 0.79, resetTime: '2026-12-02T16:55:42Z' },
      ],
    },
    {
      name: 'Claude and GPT models',
      description: '',
      buckets: [{ name: 'Weekly Limit Remaining', window: 'weekly', remainingFraction: 1, resetTime: null }],
    },
  ],
  balance: null,
  fetchedAt: 1,
}, {
  id: 'deepseek-channel',
  title: 'MyDeepSeekHarness',
  subtitle: 'DeepSeek 官方 API',
  status: 'ok',
  error: null,
  groups: [],
  balance: { currency: 'CNY', total: '110.00', granted: '10.00', toppedUp: '100.00', available: true },
  fetchedAt: 1,
}, {
  id: 'grok-account',
  title: 'Grok',
  subtitle: 'xAI 账号',
  status: 'ok',
  error: null,
  groups: [{
    name: 'Grok 额度',
    description: '',
    buckets: [{ name: '每周限额', window: 'weekly', remainingFraction: 0.92, resetTime: '2026-12-27T09:30:11.273+00:00' }],
  }],
  balance: {
    currency: 'USD',
    total: '19.45',
    granted: '0.00',
    toppedUp: '19.45',
    available: true,
    kind: 'prepaid',
    spent: '0.56',
    spentResetsAt: '2027-01-01T00:00:00+00:00',
  },
  fetchedAt: 1,
}] as const;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  resetBrowserOverlaysForTests();
  providerUsage.resetForTests();
  ipc.invoke.mockReset();
  ipc.invoke.mockResolvedValue(usageEntries);
  vi.stubGlobal('isTauri', true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('renders quota rings, countdowns and the DeepSeek balance for official channels', async () => {
  await act(async () => root.render(<ProviderUsage />));
  expect(host.querySelector('#ugs-provider-usage-panel')).toBeNull();
  await act(async () => host.querySelector('.ugs-provider-usage')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
  expect(host.textContent).toContain('Gemini Models');
  expect(host.textContent).toContain('每周限额');
  expect(host.textContent).toContain('47% 剩余');
  expect(host.textContent).toContain('79% 剩余');
  expect(host.textContent).toContain('5 天 21 小时后重置');
  expect(host.querySelectorAll('.ugs-provider-usage-ring-value').length).toBeGreaterThan(0);
  expect(host.textContent).toContain('¥110.00');
  expect(host.textContent).toContain('余额可用');
  expect(host.textContent).toContain('MyDeepSeekHarness');
  expect(host.textContent).toContain('Grok');
  expect(host.textContent).toContain('xAI 账号');
  expect(host.textContent).toContain('Grok 额度');
  expect(host.textContent).toContain('92% 剩余');
  expect(host.textContent).toContain('$19.45');
  expect(host.textContent).toContain('充值 $19.45');
  expect(host.textContent).toContain('本月附加已用 $0.56');
  expect(host.textContent).toContain('Claude Code、Codex 按此预付费额度计费');
  expect(isBrowserOverlayOpen()).toBe(true);
  await act(async () => host.querySelector('.ugs-provider-usage')!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })));
  await act(async () => vi.advanceTimersByTime(180));
  expect(isBrowserOverlayOpen()).toBe(false);
});

it('shows the empty state and explains relays are hidden', async () => {
  ipc.invoke.mockResolvedValue([]);
  await act(async () => root.render(<ProviderUsage />));
  await act(async () => host.querySelector('.ugs-provider-usage')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
  expect(host.textContent).toContain('没有可查询的官方渠道账号');
  expect(host.textContent).toContain('仅官方渠道，中转渠道不显示');
});
