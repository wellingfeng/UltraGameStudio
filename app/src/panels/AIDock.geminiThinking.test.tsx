import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { simpleBlueprint } from '@/core/defaultBlueprint';
import { defaultComposer, samplePromptGroups } from '@/store/sampleSessions';
import { useStore } from '@/store/useStore';
import {
  PROVIDERS_STORAGE,
  syncGatewayFromProviders,
  type Provider,
} from '@/lib/apiConfig';
import {
  addCachedModels,
  GEMINI_GOOGLE_ACCOUNT_MODEL_CACHE_KEY,
} from '@/lib/modelLists';
import { workflowDefaultGatewaySelection } from '@/lib/modelGateway/resolver';
import AIDock from './AIDock';

vi.mock('@/lib/modelLists', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/modelLists')>();
  return {
    ...original,
    refreshProviderModels: vi.fn(async (provider: { model?: string; models?: string[] }) => ({
      models: provider.models ?? (provider.model ? [provider.model] : []),
      source: 'catalog',
    })),
  };
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  localStorage.clear();
  useStore.setState({ messages: [], queuedChatMessageIds: [] });
});

function mountWithProvider(
  provider: Provider,
  defaults: Record<string, unknown>,
) {
  localStorage.setItem(PROVIDERS_STORAGE, JSON.stringify([provider]));
  syncGatewayFromProviders();
  const workflow = simpleBlueprint('Simple chat');
  workflow.meta.gateway = { defaults: defaults as never };
  useStore.setState({
    mode: 'design',
    workflow,
    selectedNodeId: null,
    composer: defaultComposer,
    composerDraft: '',
    composerDrafts: {},
    locale: 'zh-CN',
    promptGroups: samplePromptGroups,
    messages: [],
    queuedChatMessageIds: [],
    activeWorkspaceId: null,
    activeSessionId: null,
    workspaceHistory: [],
    aiStreaming: false,
    aiEditingSessions: [],
    chattingSessions: [],
    blockedSendTip: null,
    thinkingLevelsEnabled: true,
    thinkingLevelOverrides: '',
  });
  window.dispatchEvent(new Event('ugs:gateway-config-changed'));
}

async function openModelDropdown(labelPart: string) {
  const trigger = [...container.querySelectorAll('button')].find(
    (btn) => btn.textContent?.includes('▾') && btn.textContent?.includes(labelPart),
  );
  expect(trigger, `model trigger containing ${labelPart}`).toBeTruthy();
  await act(async () => { trigger!.click(); });
}

function optionRow(labelPart: string): HTMLElement {
  const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (el) => el.textContent?.toLowerCase().includes(labelPart.toLowerCase()),
  );
  expect(row, `option row containing ${labelPart}`).toBeTruthy();
  return row!;
}

async function openThinkingSubmenu(labelPart: string): Promise<HTMLElement> {
  const row = optionRow(labelPart).closest('li') ?? optionRow(labelPart).parentElement!;
  const subTrigger = row.querySelector<HTMLButtonElement>('button[data-submenu-trigger="sub"]');
  expect(subTrigger, `thinking submenu trigger for ${labelPart}`).not.toBeNull();
  await act(async () => { subTrigger!.click(); });
  const menu = document.querySelector<HTMLElement>('[data-inline-submenu="sub"]');
  expect(menu).not.toBeNull();
  return menu!;
}

function submenuLabels(menu: HTMLElement): string[] {
  return [...menu.querySelectorAll('[role="menuitemradio"]')].map(
    (el) => el.querySelector('span.block')?.textContent ?? el.textContent ?? '',
  );
}

describe('AIDock Gemini 思考深度下拉（agy 通道）', () => {
  it('KuroGemini（非 Google 账号，cli + baseUrl）Neon 显示低/中/高/极高并写入 xhigh', async () => {
    const provider: Provider = {
      id: 'kuro-gemini-test',
      kind: 'gemini',
      name: 'KuroGemini',
      apiKey: 'kuro-test-key',
      baseUrl: 'https://ai-gateway.kurogames.com',
      transport: 'cli',
      model: 'gemini-4-neon',
      models: ['gemini-4-neon', 'gemini-3.8-flash'],
    };
    mountWithProvider(provider, {
      adapter: 'gemini',
      modelClass: 'gemini-4-neon',
      modelOverride: 'gemini-4-neon',
      providerId: provider.id,
      channelId: 'default',
    });

    await act(async () => { root.render(<AIDock layout="chat" />); });
    await openModelDropdown('gemini-4-neon');

    const neonMenu = await openThinkingSubmenu('gemini-4-neon');
    const neonLabels = submenuLabels(neonMenu);
    expect(neonLabels).toHaveLength(5);
    expect(neonLabels[0]).toBe('默认（不指定）');
    expect(neonLabels.join('|')).toContain('极高');

    const xhighItem = [...neonMenu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
      .find((el) => el.textContent?.includes('极高'))!;
    await act(async () => { xhighItem.click(); });

    const selection = workflowDefaultGatewaySelection(useStore.getState().workflow);
    expect(selection.thinkingLevel).toBe('xhigh');
    expect(selection.modelOverride).toBe('gemini-4-neon');
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(0);

    await openModelDropdown('gemini-4-neon');
    const flashMenu = await openThinkingSubmenu('gemini-3.8-flash');
    const flashLabels = submenuLabels(flashMenu);
    expect(flashLabels).toHaveLength(4);
    expect(flashLabels.join('|')).not.toContain('极高');
  });

  it('Google 账号渠道（transport: direct）同样显示思考深度并按 agy 目录给档', async () => {
    addCachedModels(GEMINI_GOOGLE_ACCOUNT_MODEL_CACHE_KEY, [
      'gemini-4-neon-low',
      'gemini-4-neon-medium',
      'gemini-4-neon-high',
      'gemini-4-neon-xhigh',
    ]);
    const provider: Provider = {
      id: 'google-gemini-test',
      kind: 'gemini',
      name: 'MyGemini',
      apiKey: '',
      baseUrl: '',
      transport: 'direct',
      model: 'gemini-4-neon-medium',
      models: ['gemini-4-neon-low', 'gemini-4-neon-medium', 'gemini-4-neon-high', 'gemini-4-neon-xhigh'],
    };
    mountWithProvider(provider, {
      adapter: 'gemini',
      modelClass: 'gemini-4-neon-medium',
      modelOverride: 'gemini-4-neon-medium',
      providerId: provider.id,
      channelId: 'default',
    });

    await act(async () => { root.render(<AIDock layout="chat" />); });
    await openModelDropdown('Neon');

    const neonMenu = await openThinkingSubmenu('neon');
    const labels = submenuLabels(neonMenu);
    expect(labels).toHaveLength(5);
    expect(labels.join('|')).toContain('极高');

    const highItem = [...neonMenu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
      .find((el) => el.querySelector('span.block')?.textContent === '高')!;
    await act(async () => { highItem.click(); });

    const selection = workflowDefaultGatewaySelection(useStore.getState().workflow);
    expect(selection.thinkingLevel).toBe('high');
  });
});
