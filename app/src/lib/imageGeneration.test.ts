import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateCloudflareImage, generateGeminiAccountImage, tauriAvailable } from '@/lib/tauri';
import {
  DEFAULT_IMAGE_GENERATION_SETTINGS,
  IMAGE_PROVIDERS,
  generateImage,
  imageProviderBaseUrl,
  imageProviderById,
  imageProviderReady,
  imageProviderSupportsComfyUiGraph,
  imageProviders,
  looksLikeImageGenerationRequest,
  normalizeImageGenerationSettings,
  preferredReadyImageProviderId,
  stripImageCommand,
} from './imageGeneration';

vi.mock('@/lib/tauri', async () => ({
  ...(await vi.importActual<object>('@/lib/tauri')),
  generateCloudflareImage: vi.fn(),
  generateGeminiAccountImage: vi.fn(),
  tauriAvailable: vi.fn(() => false),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(generateCloudflareImage).mockReset();
  vi.mocked(generateGeminiAccountImage).mockReset();
  vi.mocked(tauriAvailable).mockReset();
  vi.mocked(tauriAvailable).mockReturnValue(false);
});

describe('image generation settings and routing', () => {
  it('marks only ComfyUI-deployment channels as node-graph capable', () => {
    expect(imageProviderSupportsComfyUiGraph('local-comfyui')).toBe(true);
    // Every other online/aggregator channel only accepts a text prompt.
    expect(imageProviderSupportsComfyUiGraph('siliconflow')).toBe(false);
    expect(imageProviderSupportsComfyUiGraph('replicate')).toBe(false);
    expect(imageProviderSupportsComfyUiGraph('google-gemini-image')).toBe(false);
    const supported = IMAGE_PROVIDERS.filter((p) =>
      imageProviderSupportsComfyUiGraph(p.id),
    );
    expect(supported.map((p) => p.id)).toEqual(['local-comfyui']);
  });

  it('exposes the ComfyUI channel with an expanded README-aligned model list', () => {
    const comfy = imageProviderById('local-comfyui');
    expect(comfy.models).toEqual(expect.arrayContaining([
      'flux2',
      'qwen-image',
      'hidream',
      'z-image-turbo',
      'sd3.5-large',
    ]));
    expect(comfy.models.length).toBeGreaterThan(15);
  });

  it('detects explicit image generation requests', () => {
    expect(looksLikeImageGenerationRequest('帮我生成一张赛博朋克头像')).toBe(true);
    expect(looksLikeImageGenerationRequest('/image a minimal app icon')).toBe(true);
    expect(looksLikeImageGenerationRequest('create a poster for launch')).toBe(true);
    expect(looksLikeImageGenerationRequest('修复这个 TypeScript 类型错误')).toBe(false);
  });

  it('strips image command prefixes without eating the actual prompt', () => {
    expect(stripImageCommand('/image a red robot')).toBe('a red robot');
    expect(stripImageCommand('请帮我生成一张山水海报')).toBe('山水海报');
  });

  it('normalizes persisted settings conservatively', () => {
    const settings = normalizeImageGenerationSettings({
      enabled: false,
      showComposerModelSelect: true,
      preferredProviderId: 'pollinations',
      providerKeys: { pollinations: ' token ', unknown: 'x' },
      providerModels: { pollinations: ' flux ' },
      providerModelLists: {
        pollinations: [' custom-image ', 'CUSTOM-IMAGE', '', 42],
        unknown: ['ignored'],
      },
    });
    expect(settings.enabled).toBe(true);
    expect(settings.showComposerModelSelect).toBe(true);
    expect(settings.preferredProviderId).toBe('pollinations');
    expect(settings.providerKeys.pollinations).toBe('token');
    expect(settings.providerModels.pollinations).toBe('flux');
    expect(settings.providerModelLists.pollinations).toEqual(['custom-image']);
  });

  it('normalizes custom image providers and keeps them selectable', () => {
    const settings = normalizeImageGenerationSettings({
      preferredProviderId: 'custom:my-router',
      customProviders: [
        {
          id: 'custom:my-router',
          label: 'My Router',
          category: 'commercial',
          apiKind: 'openai-images',
          defaultModel: 'router-image',
          models: ['router-image', 'router-image-fast'],
          needsKey: true,
          local: false,
          defaultBaseUrl: 'https://images.example.com/v1/',
          supportsBaseUrl: true,
          endpointPlaceholder: '',
          note: 'Custom OpenAI-compatible route.',
        },
      ],
      providerKeys: { 'custom:my-router': ' key ', unknown: 'x' },
      providerModels: { 'custom:my-router': ' router-image-fast ' },
    });

    expect(settings.preferredProviderId).toBe('custom:my-router');
    expect(settings.customProviders).toHaveLength(1);
    expect(settings.providerKeys['custom:my-router']).toBe('key');
    expect(imageProviders(settings).some((provider) => provider.id === 'custom:my-router')).toBe(true);
    expect(imageProviderById('custom:my-router', settings).label).toBe('My Router');
    expect(imageProviderBaseUrl('custom:my-router', settings)).toBe('https://images.example.com/v1');
    expect(imageProviderReady('custom:my-router', settings)).toBe(true);
  });

  it('does not route anonymous fallback traffic to Pollinations', () => {
    const settings = {
      ...DEFAULT_IMAGE_GENERATION_SETTINGS,
      preferredProviderId: 'cloudflare' as const,
      providerKeys: {},
      providerAccountIds: {},
    };
    expect(imageProviderReady('cloudflare', settings)).toBe(false);
    expect(imageProviderReady('pollinations', settings)).toBe(false);
    expect(imageProviderReady('google-gemini-image', settings)).toBe(true);
    expect(preferredReadyImageProviderId(settings)).toBe('ai-horde');
  });

  it('uses direct credential and endpoint links for image providers', () => {
    expect(imageProviderBaseUrl('pollinations')).toBe('https://gen.pollinations.ai');
    expect(imageProviderBaseUrl('recraft')).toBe('https://external.api.recraft.ai/v1');
    expect(imageProviderBaseUrl('google-imagen')).toBe(
      'https://generativelanguage.googleapis.com/v1beta',
    );
    expect(imageProviderById('pollinations').credentialUrl).toBe(
      'https://enter.pollinations.ai',
    );
    expect(imageProviderById('siliconflow').credentialUrl).toBe(
      'https://cloud.siliconflow.cn/account/ak',
    );
    expect(imageProviderById('zhipu-cogview').credentialUrl).toBe(
      'https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys',
    );
    expect(imageProviderById('dashscope-wanx').credentialUrl).toBe(
      'https://bailian.console.aliyun.com/?apiKey=1#/api-key-center',
    );
    expect(imageProviderById('ai-horde').credentialUrl).toBe(
      'https://stablehorde.net/register',
    );
    expect(imageProviderById('replicate').credentialUrl).toBe(
      'https://replicate.com/account/api-tokens',
    );
  });

  it('splits image providers into free-credit and commercial categories', () => {
    const freeCredit = IMAGE_PROVIDERS.filter(
      (provider) => provider.category === 'free-credit',
    ).map((provider) => provider.id);
    const commercial = IMAGE_PROVIDERS.filter(
      (provider) => provider.category === 'commercial',
    ).map((provider) => provider.id);

    expect(freeCredit).toEqual([
      'agnes-image',
      'siliconflow',
      'cloudflare',
      'pollinations',
      'ai-horde',
      'local-comfyui',
      'local-vllm-image',
      'replicate',
      'fal-ai',
      'runware',
    ]);
    expect(commercial).toEqual([
      'openai-image',
      'openai-compatible-image-router',
      'google-gemini-image',
      'google-imagen',
      'bfl-flux',
      'ideogram',
      'recraft',
      'stability-ai',
      'adobe-firefly',
      'luma-photon',
      'xai-grok-imagine',
      'zhipu-cogview',
      'dashscope-wanx',
      'minimax',
      'volcengine-seedream',
      'byteplus-seedream',
    ]);
  });

  it('parses OpenAI-style and nested image provider responses', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            image_urls: ['https://example.com/generated.png'],
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );
    const result = await generateImage(
      {
        prompt: '/image 一张中文海报',
        providerId: 'minimax',
      },
      {
        ...DEFAULT_IMAGE_GENERATION_SETTINGS,
        providerKeys: { minimax: 'test-key' },
        providerAccountIds: {},
        providerBaseUrls: {},
        providerModels: {},
      },
    );

    expect(result.providerId).toBe('minimax');
    expect(result.prompt).toBe('一张中文海报');
    expect(result.images).toEqual(['https://example.com/generated.png']);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.minimax.io/v1/image_generation',
      expect.objectContaining({
        method: 'POST',
      }),
    );
  });

  it('calls OpenAI-compatible image providers such as Recraft', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [{ url: 'https://example.com/recraft.png' }],
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const result = await generateImage(
      {
        prompt: '/image brand icon',
        providerId: 'recraft',
      },
      {
        ...DEFAULT_IMAGE_GENERATION_SETTINGS,
        providerKeys: { recraft: 'test-key' },
        providerAccountIds: {},
        providerBaseUrls: {},
        providerModels: {},
      },
    );

    expect(result.images).toEqual(['https://example.com/recraft.png']);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://external.api.recraft.ai/v1/images/generations',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer test-key',
          'Content-Type': 'application/json',
        }),
      }),
    );
  });

  it('calls custom OpenAI-compatible image providers', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [{ url: 'https://example.com/custom.png' }],
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );
    const settings = normalizeImageGenerationSettings({
      enabled: true,
      preferredProviderId: 'custom:my-router',
      customProviders: [
        {
          id: 'custom:my-router',
          label: 'My Router',
          category: 'commercial',
          apiKind: 'openai-images',
          defaultModel: 'router-image',
          models: ['router-image'],
          needsKey: true,
          local: false,
          defaultBaseUrl: 'https://images.example.com/v1',
          supportsBaseUrl: true,
          endpointPlaceholder: 'https://images.example.com/v1',
          note: 'Custom OpenAI-compatible route.',
        },
      ],
      providerKeys: { 'custom:my-router': 'test-key' },
      providerAccountIds: {},
      providerBaseUrls: {},
      providerModels: {},
    });

    const result = await generateImage(
      {
        prompt: '/image brand icon',
      },
      settings,
    );

    expect(result.providerId).toBe('custom:my-router');
    expect(result.images).toEqual(['https://example.com/custom.png']);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://images.example.com/v1/images/generations',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer test-key',
          'Content-Type': 'application/json',
        }),
      }),
    );
  });

  it('routes Cloudflare image generation through the desktop backend when available', async () => {
    vi.mocked(tauriAvailable).mockReturnValue(true);
    vi.mocked(generateCloudflareImage).mockResolvedValue('data:image/png;base64,aW1hZ2U=');
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    const result = await generateImage(
      {
        prompt: '/image 海岛猫带领同伴准备战斗',
        providerId: 'cloudflare',
      },
      {
        ...DEFAULT_IMAGE_GENERATION_SETTINGS,
        providerKeys: { cloudflare: 'cfut-test' },
        providerAccountIds: { cloudflare: 'account-id' },
        providerBaseUrls: {},
        providerModels: {
          cloudflare: '@cf/black-forest-labs/flux-1-schnell',
        },
      },
    );

    expect(result.images).toEqual(['data:image/png;base64,aW1hZ2U=']);
    expect(generateCloudflareImage).toHaveBeenCalledWith({
      accountId: 'account-id',
      apiKey: 'cfut-test',
      model: '@cf/black-forest-labs/flux-1-schnell',
      prompt: '海岛猫带领同伴准备战斗',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('routes Google Gemini image generation through the Google account when the key is empty', async () => {
    vi.mocked(tauriAvailable).mockReturnValue(true);
    vi.mocked(generateGeminiAccountImage).mockResolvedValue('data:image/jpeg;base64,aW1hZ2U=');
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    const result = await generateImage(
      {
        prompt: '/image a tiny red cube',
        providerId: 'google-gemini-image',
      },
      {
        ...DEFAULT_IMAGE_GENERATION_SETTINGS,
        providerKeys: {},
        providerAccountIds: {},
        providerBaseUrls: {},
        providerModels: { 'google-gemini-image': 'gemini-3.1-flash-image' },
      },
    );

    expect(result.images).toEqual(['data:image/jpeg;base64,aW1hZ2U=']);
    expect(generateGeminiAccountImage).toHaveBeenCalledWith({
      model: 'gemini-3.1-flash-image',
      prompt: 'a tiny red cube',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the Gemini API key path when a Google image key is present', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: 'image/png',
                      data: 'aW1hZ2U=',
                    },
                  },
                ],
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const result = await generateImage(
      {
        prompt: '/image a tiny red cube',
        providerId: 'google-gemini-image',
      },
      {
        ...DEFAULT_IMAGE_GENERATION_SETTINGS,
        providerKeys: { 'google-gemini-image': 'test-key' },
        providerAccountIds: {},
        providerBaseUrls: {},
        providerModels: {},
      },
    );

    expect(result.images[0]).toMatch(/^data:image\/png;base64,/);
    expect(generateGeminiAccountImage).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/models/gemini-3.1-flash-image:generateContent?key=test-key'),
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('parses Google Imagen base64 predictions', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          predictions: [
            {
              bytesBase64Encoded: 'aW1hZ2U=',
              mimeType: 'image/png',
            },
          ],
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    const result = await generateImage(
      {
        prompt: '/image product photo',
        providerId: 'google-imagen',
      },
      {
        ...DEFAULT_IMAGE_GENERATION_SETTINGS,
        providerKeys: { 'google-imagen': 'test-key' },
        providerAccountIds: {},
        providerBaseUrls: {},
        providerModels: {},
      },
    );

    expect(result.images).toEqual(['data:image/png;base64,aW1hZ2U=']);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://generativelanguage.googleapis.com/v1beta/models/imagen-4.0-generate-001:predict?key=test-key',
      expect.objectContaining({
        method: 'POST',
      }),
    );
  });
});
