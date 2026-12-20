import { afterEach, describe, expect, it, vi } from 'vitest';
import { FREE_CHANNELS } from './freeChannels';
import {
  addCachedModel,
  addCachedModels,
  addUserModel,
  cachedModelLabels,
  editableModelOptions,
  freeChannelModelCacheKey,
  freeChannelModelOptions,
  getCachedModels,
  providerModelCacheKey,
  providerModelOptions,
  refreshEndpointModels,
  removeCachedModel,
  removeUserModel,
  refreshFreeChannelModels,
  refreshProviderModels,
} from './modelLists';

const tauriMocks = vi.hoisted(() => ({
  listGeminiAccountCatalog: vi.fn(),
  listGrokAccountModels: vi.fn(),
  listLocalModels: vi.fn(),
  listRemoteModels: vi.fn(),
}));

vi.mock('@/lib/tauri', () => ({
  listGeminiAccountCatalog: tauriMocks.listGeminiAccountCatalog,
  listGrokAccountModels: tauriMocks.listGrokAccountModels,
  listLocalModels: tauriMocks.listLocalModels,
  listRemoteModels: tauriMocks.listRemoteModels,
  tauriAvailable: () => false,
}));

afterEach(() => {
  window.localStorage.clear();
  tauriMocks.listGeminiAccountCatalog.mockReset();
  tauriMocks.listGrokAccountModels.mockReset();
  tauriMocks.listLocalModels.mockReset();
  tauriMocks.listRemoteModels.mockReset();
});

describe('manual model cache', () => {
  it('adds provider models to the cached option list without duplicates', () => {
    const provider = {
      kind: 'anthropic' as const,
      apiKey: 'sk-test',
      baseUrl: 'https://relay.example/v1',
      model: undefined,
    };
    const key = providerModelCacheKey(provider);

    addCachedModel(key, ' custom-model ');
    addCachedModel(key, 'custom-model');
    addCachedModel(key, 'second-model');

    expect(getCachedModels(key)?.models).toEqual([
      'second-model',
      'custom-model',
    ]);
    expect(providerModelOptions(provider)).toEqual([
      'second-model',
      'custom-model',
    ]);
  });

  it('includes provider-persisted models in the option list', () => {
    const provider = {
      kind: 'anthropic' as const,
      apiKey: 'sk-test',
      baseUrl: 'https://relay.example/v1',
      model: 'glm-5.3',
      models: ['glm-5.3', 'glm-5.2', ' GLM-5.2 '],
    };

    expect(providerModelOptions(provider)).toEqual(['glm-5.3', 'glm-5.2']);
  });

  it('makes manually added free-channel models selectable', () => {
    const channel = FREE_CHANNELS.find((item) => item.id === 'groq')!;

    addCachedModel(freeChannelModelCacheKey(channel.id), 'groq-custom');

    expect(freeChannelModelOptions(channel)).toContain('groq-custom');
  });

  it('adds multiple cached models atomically and removes them by name', () => {
    const provider = {
      kind: 'anthropic' as const,
      apiKey: 'sk-test',
      baseUrl: 'https://relay.example/v1',
      model: undefined,
    };
    const key = providerModelCacheKey(provider);

    addCachedModels(key, ['glm-5.3', 'glm-5.2']);

    expect(getCachedModels(key)?.models).toEqual(['glm-5.3', 'glm-5.2']);

    removeCachedModel(key, ' GLM-5.3 ');

    expect(getCachedModels(key)?.models).toEqual(['glm-5.2']);
  });

  it('fetches Gemini account models from the CLI and keeps the API cache separate', async () => {
    const account = { kind: 'gemini' as const, apiKey: '', baseUrl: '' };
    const api = { ...account, apiKey: 'api-key' };
    tauriMocks.listGeminiAccountCatalog.mockResolvedValue([
      {
        id: 'gemini-4-hydrogen-medium',
        label: 'Hydrogen (Medium)',
        family: 'gemini',
        baseModel: 'gemini-4-hydrogen',
        effort: 'medium',
      },
      {
        id: 'claude-opus-5-5-high',
        label: 'Claude Opus 5.5 (High)',
        family: 'claude',
        baseModel: 'claude-opus-5-5',
        effort: 'high',
      },
    ]);
    tauriMocks.listRemoteModels.mockResolvedValue({ models: ['models/gemini-3.1-flash-lite'] });

    expect((await refreshProviderModels(account)).models).toEqual([
      'gemini-4-hydrogen-medium',
      'claude-opus-5-5-high',
    ]);
    expect(tauriMocks.listRemoteModels).not.toHaveBeenCalled();
    expect((await refreshProviderModels(api)).models).toEqual(['models/gemini-3.1-flash-lite']);
    expect(providerModelOptions(account)).toEqual([
      'gemini-4-hydrogen-medium',
      'claude-opus-5-5-high',
    ]);
    // 结构化目录的官方展示名登记在标签表里，供分组下拉使用。
    expect(cachedModelLabels(providerModelCacheKey(account)).get('claude-opus-5-5-high'))
      .toBe('Claude Opus 5.5 (High)');
  });

  it('fetches grok account models through the CLI instead of the remote API', async () => {
    const account = { kind: 'grok' as const, apiKey: '', baseUrl: '' };
    tauriMocks.listGrokAccountModels.mockResolvedValue([
      'grok-4.7',
      'claude-opus-5-5',
      'gpt-6.2-sol',
    ]);
    tauriMocks.listRemoteModels.mockResolvedValue({ models: ['ignored-model'] });

    const result = await refreshProviderModels(account);

    expect(result.models).toEqual(['grok-4.7', 'claude-opus-5-5', 'gpt-6.2-sol']);
    expect(tauriMocks.listRemoteModels).not.toHaveBeenCalled();
    expect(providerModelCacheKey(account)).toBe('provider:grok:account');
    expect(providerModelOptions(account)).toEqual([
      'grok-4.7',
      'claude-opus-5-5',
      'gpt-6.2-sol',
    ]);
  });

  it('keeps manual provider models when remote fetch succeeds', async () => {
    const provider = {
      kind: 'anthropic' as const,
      apiKey: 'sk-test',
      baseUrl: 'https://relay.example/v1',
      model: 'saved-model',
      models: ['persisted-model'],
    };
    const key = providerModelCacheKey(provider);
    addCachedModel(key, 'manual-model');
    tauriMocks.listRemoteModels.mockResolvedValueOnce({
      models: ['remote-model', 'manual-model'],
      url: 'https://relay.example/v1/models',
    });

    const result = await refreshProviderModels(provider);

    expect(result.models).toEqual([
      'remote-model',
      'manual-model',
      'persisted-model',
    ]);
    expect(getCachedModels(key)?.models).toEqual([
      'remote-model',
      'manual-model',
      'persisted-model',
    ]);
    expect(providerModelOptions(provider)).toEqual([
      'saved-model',
      'persisted-model',
      'remote-model',
      'manual-model',
    ]);
  });

  it('keeps manual free-channel models when remote fetch succeeds', async () => {
    const channel = FREE_CHANNELS.find((item) => item.id === 'groq')!;
    const key = freeChannelModelCacheKey(channel.id);
    addCachedModel(key, 'groq-manual');
    tauriMocks.listRemoteModels.mockResolvedValueOnce({
      models: ['groq-remote', 'groq-manual'],
      url: 'https://api.groq.com/openai/v1/models',
    });

    const result = await refreshFreeChannelModels(channel);

    expect(result.models).toEqual(['groq-remote', 'groq-manual']);
    expect(getCachedModels(key)?.models).toEqual([
      'groq-remote',
      'groq-manual',
    ]);
  });
});

describe('editable model options (add / delete incl. built-ins)', () => {
  const KEY = 'image:test-provider:https://api.example.com/v1';
  const BUILTINS = ['model-a', 'model-b'];

  it('lists current + cached + builtins, de-duplicated', () => {
    addUserModel(KEY, 'manual-1');
    const options = editableModelOptions(KEY, BUILTINS, 'current-x');
    expect(options).toEqual(['current-x', 'manual-1', 'model-a', 'model-b']);
  });

  it('addUserModel un-hides a previously deleted model', () => {
    removeUserModel(KEY, 'model-a'); // hide a built-in
    expect(editableModelOptions(KEY, BUILTINS, '')).not.toContain('model-a');
    addUserModel(KEY, 'model-a'); // re-add it
    expect(editableModelOptions(KEY, BUILTINS, '')).toContain('model-a');
  });

  it('removeUserModel hides built-in models and keeps them hidden across a fetch', async () => {
    // Delete a built-in: it disappears from the options.
    removeUserModel(KEY, 'model-b');
    expect(editableModelOptions(KEY, BUILTINS, '')).not.toContain('model-b');

    // A later fetch that returns model-b must NOT resurrect it.
    tauriMocks.listRemoteModels.mockResolvedValueOnce({
      models: ['model-b', 'fetched-c'],
      url: 'https://api.example.com/v1/models',
    });
    await refreshEndpointModels({
      cacheKey: KEY,
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
    });
    const options = editableModelOptions(KEY, BUILTINS, '');
    expect(options).toContain('fetched-c');
    expect(options).not.toContain('model-b');
  });

  it('refreshEndpointModels merges fetched models with existing manual ones', async () => {
    addUserModel(KEY, 'manual-keep');
    tauriMocks.listRemoteModels.mockResolvedValueOnce({
      models: ['fetched-1'],
      url: 'https://api.example.com/v1/models',
    });
    const result = await refreshEndpointModels({
      cacheKey: KEY,
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
    });
    expect(result.models).toContain('fetched-1');
    expect(result.models).toContain('manual-keep');
  });

  it('refreshEndpointModels can use provider-specific model list URLs', async () => {
    tauriMocks.listRemoteModels.mockResolvedValueOnce({
      models: ['@cf/black-forest-labs/flux-1-schnell'],
      url: 'https://api.cloudflare.com/client/v4/accounts/account-id/ai/models/search',
    });

    const result = await refreshEndpointModels({
      cacheKey: KEY,
      baseUrl: 'https://api.cloudflare.com/client/v4/accounts/account-id/ai/models/search',
      apiKey: 'cfut-test',
      urls: [
        'https://api.cloudflare.com/client/v4/accounts/account-id/ai/models/search',
      ],
    });

    expect(tauriMocks.listRemoteModels).toHaveBeenCalledWith({
      urls: [
        'https://api.cloudflare.com/client/v4/accounts/account-id/ai/models/search',
      ],
      apiKey: 'cfut-test',
      transport: 'openai',
    });
    expect(result.models).toEqual(['@cf/black-forest-labs/flux-1-schnell']);
  });
});
