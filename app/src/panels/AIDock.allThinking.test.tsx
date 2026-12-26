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

function mountWithProvider(provider: Provider, adapter: string, selectedModel: string) {
  localStorage.setItem(PROVIDERS_STORAGE, JSON.stringify([provider]));
  syncGatewayFromProviders();
  const workflow = simpleBlueprint('Simple chat');
  workflow.meta.gateway = {
    defaults: {
      adapter,
      modelClass: selectedModel,
      modelOverride: selectedModel,
      providerId: provider.id,
      channelId: 'default',
    } as never,
  };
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

function modelRow(model: string): HTMLElement {
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
    [...el.querySelectorAll('span, div')].some((node) => node.textContent?.trim() === model),
  );
  expect(option, `model option ${model}`).toBeTruthy();
  return option!;
}

async function openThinkingSubmenuFor(model: string): Promise<HTMLElement> {
  const option = modelRow(model);
  const row = option.closest('li') ?? option.parentElement!;
  const subTrigger = row.querySelector<HTMLButtonElement>('button[data-submenu-trigger="sub"]');
  expect(subTrigger, `thinking submenu trigger for ${model}`).not.toBeNull();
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

async function clickLevel(menu: HTMLElement, label: string) {
  const item = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
    .find((el) => el.querySelector('span.block')?.textContent === label);
  expect(item, `level item ${label}`).toBeTruthy();
  await act(async () => { item!.click(); });
}

describe('AIDock 全渠道思考深度下拉', () => {
  it('Kimi CLI（MyKimiCode）：k3.1-pro 给低/高/最高，k3 额外给关闭思考，点击真实写回', async () => {
    const provider: Provider = {
      id: 'my-kimi-test',
      kind: 'kimi',
      name: 'MyKimiCode',
      apiKey: 'sk-kimi-test',
      baseUrl: 'https://api.kimi.com/coding/v1',
      transport: 'cli',
      model: 'k3.1-pro',
      models: ['k3.1-pro', 'k3'],
    };
    mountWithProvider(provider, 'kimi', 'k3.1-pro');
    await act(async () => { root.render(<AIDock layout="chat" />); });
    await openModelDropdown('k3.1-pro');

    const proMenu = await openThinkingSubmenuFor('k3.1-pro');
    expect(submenuLabels(proMenu)).toEqual(['默认（不指定）', '低', '高', '最高']);
    await clickLevel(proMenu, '最高');
    let selection = workflowDefaultGatewaySelection(useStore.getState().workflow);
    expect(selection.thinkingLevel).toBe('max');
    expect(selection.modelOverride).toBe('k3.1-pro');
    expect(container.textContent).toContain('最高');

    await openModelDropdown('k3.1-pro');
    const k3Menu = await openThinkingSubmenuFor('k3');
    expect(submenuLabels(k3Menu)).toEqual(['默认（不指定）', '关闭思考', '低', '高', '最高']);
    await clickLevel(k3Menu, '关闭思考');
    selection = workflowDefaultGatewaySelection(useStore.getState().workflow);
    expect(selection.thinkingLevel).toBe('off');
    expect(selection.modelOverride).toBe('k3');
  });

  it('ZCode / Grok / Claude CLI 网关模型按各自真实档位展示并写回', async () => {
    const zcode: Provider = {
      id: 'zcode-test',
      kind: 'zcode',
      name: 'ZCode/GLM',
      apiKey: 'z-test',
      baseUrl: 'https://api.z.ai/api/anthropic',
      transport: 'cli',
      model: 'glm-5.3-flash',
      models: ['glm-5.3-flash', 'glm-5.1'],
    };
    mountWithProvider(zcode, 'zcode', 'glm-5.3-flash');
    await act(async () => { root.render(<AIDock layout="chat" />); });
    await openModelDropdown('glm-5.3-flash');
    const zMenu = await openThinkingSubmenuFor('glm-5.3-flash');
    expect(submenuLabels(zMenu)).toEqual(['默认（不指定）', '低', '高', '最高']);
    await clickLevel(zMenu, '高');
    expect(workflowDefaultGatewaySelection(useStore.getState().workflow).thinkingLevel).toBe('high');

    localStorage.clear();
    const grok: Provider = {
      id: 'grok-test',
      kind: 'grok',
      name: 'KuroGrok',
      apiKey: 'g-test',
      baseUrl: 'https://ai-gateway.kurogames.com',
      transport: 'cli',
      model: 'grok-4.6',
      models: ['grok-4.6'],
    };
    mountWithProvider(grok, 'grok', 'grok-4.6');
    await act(async () => { root.render(<AIDock layout="chat" />); });
    await openModelDropdown('grok-4.6');
    const gMenu = await openThinkingSubmenuFor('grok-4.6');
    expect(submenuLabels(gMenu)).toEqual(['默认（不指定）', '低', '中', '高', '极高']);
    await clickLevel(gMenu, '极高');
    expect(workflowDefaultGatewaySelection(useStore.getState().workflow).thinkingLevel).toBe('xhigh');

    localStorage.clear();
    const claudeGateway: Provider = {
      id: 'claude-glm-test',
      kind: 'anthropic',
      name: 'KuroGLM',
      apiKey: 'c-test',
      baseUrl: 'https://ai-gateway.kurogames.com',
      transport: 'cli',
      model: 'glm-5.3',
      models: ['glm-5.3', 'glm-5.2'],
    };
    mountWithProvider(claudeGateway, 'claude-code', 'glm-5.3');
    await act(async () => { root.render(<AIDock layout="chat" />); });
    await openModelDropdown('glm-5.3');
    const cMenu = await openThinkingSubmenuFor('glm-5.3');
    expect(submenuLabels(cMenu)).toEqual(['默认（不指定）', '低', '高', '最高']);
    const row52 = modelRow('glm-5.2').closest('li') ?? modelRow('glm-5.2').parentElement!;
    expect(row52.querySelector('button[data-submenu-trigger="sub"]')).not.toBeNull();
  });

  it('MiniMax：M4 给五档，M3 不显示思考深度子菜单', async () => {
    const provider: Provider = {
      id: 'minimax-test',
      kind: 'minimax',
      name: 'KuroMiniMax',
      apiKey: 'mm-test',
      baseUrl: 'https://ai-gateway.kurogames.com',
      transport: 'cli',
      model: 'MiniMax-M4',
      models: ['MiniMax-M4', 'MiniMax-M3'],
    };
    mountWithProvider(provider, 'minimax', 'MiniMax-M4');
    await act(async () => { root.render(<AIDock layout="chat" />); });
    await openModelDropdown('MiniMax-M4');
    const menu = await openThinkingSubmenuFor('MiniMax-M4');
    expect(submenuLabels(menu)).toEqual(['默认（不指定）', '低', '中', '高', '极高', '最高']);
    await clickLevel(menu, '极高');
    expect(workflowDefaultGatewaySelection(useStore.getState().workflow).thinkingLevel).toBe('xhigh');

    await openModelDropdown('MiniMax-M4');
    const m3Option = modelRow('MiniMax-M3');
    const m3Row = m3Option.closest('li') ?? m3Option.parentElement!;
    expect(m3Row.querySelector('button[data-submenu-trigger="sub"]')).toBeNull();
  });
});
