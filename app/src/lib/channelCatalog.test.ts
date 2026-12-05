import { describe, expect, it, beforeEach } from 'vitest';
import type { Provider } from './apiConfig';
import {
  defaultProviderOptionId,
  listDefaultChannelCatalog,
} from './channelCatalog';
import { addCachedModels } from './modelLists';
import {
  alignTemporaryChatModelsWithCatalog,
  type ChatModel,
} from './temporaryChatSettings';

describe('channelCatalog & temporary chat alignment', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('orders and groups channels consistently with main chat including MyGemini Google account', () => {
    addCachedModels('provider:gemini:google-account', [
      'gemini-4-neon-medium',
      'gemini-4-hydrogen-medium',
    ]);
    const providers: Provider[] = [
      {
        id: 'kuro-gemini',
        kind: 'gemini',
        name: 'KuroGemini',
        apiKey: 'sk-1',
        baseUrl: 'https://ai-gateway.kurogames.com',
        model: 'gemini-4-neon',
        models: ['gemini-4-neon', 'gemini-3.8-flash'],
      },
      {
        id: 'my-gemini',
        kind: 'gemini',
        name: 'MyGemini',
        apiKey: '',
        baseUrl: '',
        model: 'gemini-4-neon-medium',
        models: ['gemini-4-neon-medium'],
      },
      {
        id: 'kuro-cc',
        kind: 'anthropic',
        name: 'KuroCC',
        apiKey: 'sk-2',
        baseUrl: 'https://ai-gateway.kurogames.com',
        model: 'claude-opus-5.5',
      },
    ];

    const catalog = listDefaultChannelCatalog({
      providers,
      pinnedChannelIds: [defaultProviderOptionId('my-gemini')],
      locale: 'zh-CN',
    });

    expect(catalog.map((c) => c.provider.id)).toEqual([
      'kuro-cc',
      'my-gemini',
      'kuro-gemini',
    ]);
    expect(catalog[1].group).toBe('默认渠道 · Gemini');
    expect(catalog[1].models).toEqual([
      'gemini-4-neon-medium',
      'gemini-4-hydrogen-medium',
    ]);

    const backendModels: ChatModel[] = [
      {
        providerId: 'kuro-gemini',
        providerName: 'KuroGemini',
        model: 'gemini-3.8-flash',
        label: 'KuroGemini · gemini-3.8-flash',
      },
      {
        providerId: 'kuro-gemini',
        providerName: 'KuroGemini',
        model: 'gemini-4-neon',
        label: 'KuroGemini · gemini-4-neon',
      },
      {
        providerId: 'my-gemini',
        providerName: 'MyGemini',
        model: 'gemini-4-neon-medium',
        label: 'MyGemini · gemini-4-neon-medium',
      },
      {
        providerId: 'kuro-cc',
        providerName: 'KuroCC',
        model: 'claude-opus-5.5',
        label: 'KuroCC · claude-opus-5.5',
      },
      {
        providerId: 'unlisted',
        providerName: 'Custom',
        model: 'custom-m',
        label: 'Custom · custom-m',
      },
    ];

    const aligned = alignTemporaryChatModelsWithCatalog(backendModels, catalog);
    expect(aligned.map((m) => `${m.providerId}:${m.model}`)).toEqual([
      'kuro-cc:claude-opus-5.5',
      'my-gemini:gemini-4-neon-medium',
      'kuro-gemini:gemini-4-neon',
      'kuro-gemini:gemini-3.8-flash',
      'unlisted:custom-m',
    ]);
    expect(aligned[0].group).toBe('默认渠道 · Claude Code');
    expect(aligned[1].group).toBe('默认渠道 · Gemini');
    expect(aligned[4].group).toBeUndefined();
  });
});
