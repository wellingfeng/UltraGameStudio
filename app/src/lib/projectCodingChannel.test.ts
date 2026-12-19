import { afterEach, describe, expect, it } from 'vitest';
import { GATEWAY_CONFIG_STORAGE } from './gatewayConfig';
import {
  projectCodingGatewaySelection,
  projectCodingGatewaySelectionFromMetadata,
} from './projectCodingChannel';
import { emptyProjectSettings } from './projectSettings';

afterEach(() => {
  window.localStorage.clear();
});

function seedProviders(): void {
  window.localStorage.setItem(
    GATEWAY_CONFIG_STORAGE,
    JSON.stringify({
      version: 1,
      providers: [
        {
          id: 'kuro-deepseek',
          kind: 'deepseek',
          name: 'Kuro DeepSeek',
          adapter: 'claude-code',
          channels: [
            {
              id: 'default',
              name: '默认渠道',
              model: 'deepseek-v4.1-flash',
              route: { transport: 'anthropic', model: 'deepseek-v4.1-flash' },
            },
          ],
        },
      ],
    }),
  );
}

describe('project coding channel gateway selection', () => {
  it('returns null when the project follows the global setting', () => {
    seedProviders();
    expect(projectCodingGatewaySelection(emptyProjectSettings())).toBeNull();
  });

  it('returns null when the pinned provider no longer exists', () => {
    expect(
      projectCodingGatewaySelection({
        codingChannel: { providerId: 'gone', model: 'deepseek-v4.1-flash' },
      }),
    ).toBeNull();
  });

  it('pins provider, channel and model override with thinking level', () => {
    seedProviders();
    const selection = projectCodingGatewaySelection({
      codingChannel: {
        providerId: 'kuro-deepseek',
        model: 'deepseek-v4.1-flash',
        thinkingLevel: 'high',
      },
    });
    expect(selection).toEqual({
      adapter: 'claude-code',
      modelClass: 'deepseek-v4.1-flash',
      providerId: 'kuro-deepseek',
      channelId: 'default',
      modelOverride: 'deepseek-v4.1-flash',
      thinkingLevel: 'high',
    });
  });

  it('resolves from raw workspace metadata', () => {
    seedProviders();
    const selection = projectCodingGatewaySelectionFromMetadata({
      projectSettings: {
        codingChannel: {
          providerId: 'kuro-deepseek',
          model: 'deepseek-v4.1-flash',
        },
      },
    });
    expect(selection?.providerId).toBe('kuro-deepseek');
    expect(selection?.modelOverride).toBe('deepseek-v4.1-flash');
    expect(selection?.thinkingLevel).toBeUndefined();
  });
});
