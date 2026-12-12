import { afterEach, describe, expect, it, vi } from 'vitest';

import type { GatewayTextRequest } from '../types';
import { completeOpenAICompatible } from './openaiCompatible';

function mockOpenAIStream(text: string): Response {
  const sse =
    `data: {"choices":[{"delta":{"content":${JSON.stringify(text)}}}]}\n\n` +
    'data: [DONE]\n\n';
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(sse));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function mockOpenAIStreamWithMessageContent(text: string): Response {
  const sse =
    `data: {"choices":[{"message":{"content":${JSON.stringify(text)}}}]}\n\n` +
    'data: [DONE]\n\n';
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(sse));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function mockOpenAIJson(text: string): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: text } }],
      usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
    }),
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
    },
  );
}

describe('completeOpenAICompatible', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Gemini service overload', () => {
    const request: GatewayTextRequest = {
      route: {
        selection: { adapter: 'gemini', modelClass: 'models/gemini-4-hydrogen' },
        adapter: 'gemini',
        modelClass: 'models/gemini-4-hydrogen',
        model: 'models/gemini-4-hydrogen',
        transport: 'openai-compatible',
        mode: 'direct',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        apiKey: 'test-key',
        label: 'MyGemini',
        source: 'global',
      },
      system: 's',
      userContent: 'hello',
    };

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it('retries with the same request before streaming any text', async () => {
      vi.useFakeTimers();
      const fetchMock = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(new Response('busy', { status: 503 }))
        .mockResolvedValueOnce(new Response('busy', { status: 503 }))
        .mockResolvedValueOnce(mockOpenAIStream('ok'));
      vi.stubGlobal('fetch', fetchMock);

      const onDelta = vi.fn();
      const result = expect(completeOpenAICompatible({ ...request, onDelta })).resolves.toBe('ok');
      await vi.advanceTimersByTimeAsync(1000);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(onDelta).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2000);
      await result;
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock.mock.calls[1]).toEqual(fetchMock.mock.calls[0]);
      expect(fetchMock.mock.calls[2]).toEqual(fetchMock.mock.calls[0]);
      expect(onDelta).toHaveBeenCalledOnce();
    });

    it('reports a persistent 503 after two retries', async () => {
      vi.useFakeTimers();
      const fetchMock = vi.fn<typeof fetch>(async () => new Response('busy', { status: 503 }));
      vi.stubGlobal('fetch', fetchMock);

      const result = expect(completeOpenAICompatible(request)).rejects.toThrow('HTTP 503: busy');
      await vi.advanceTimersByTimeAsync(3000);
      await result;
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('skips the retry when the caller aborts during the wait', async () => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const fetchMock = vi.fn<typeof fetch>(async () => new Response('busy', { status: 503 }));
      vi.stubGlobal('fetch', fetchMock);

      const result = expect(completeOpenAICompatible({ ...request, signal: controller.signal }))
        .rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(100);
      controller.abort();
      await vi.advanceTimersByTimeAsync(1000);
      await result;
      expect(fetchMock).toHaveBeenCalledOnce();
    });
  });

  it('allows keyless localhost proxies without sending authorization', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => mockOpenAIStream('ok'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      completeOpenAICompatible({
        route: {
          selection: { adapter: 'codex', modelClass: 'gpt-oss' },
          adapter: 'codex',
          modelClass: 'gpt-oss',
          model: 'gpt-oss',
          transport: 'openai-compatible',
          mode: 'direct',
          baseUrl: 'http://localhost:1234/v1',
          label: 'Local OpenAI-compatible',
          source: 'global',
        },
        system: 's',
        userContent: 'hello',
      }),
    ).resolves.toBe('ok');

    const call = fetchMock.mock.calls[0];
    if (!call) throw new Error('Missing fetch call');
    const init = call[1] as RequestInit;
    expect(call[0]).toBe('http://localhost:1234/v1/chat/completions');
    expect(
      (init.headers as Record<string, string>).authorization,
    ).toBeUndefined();
  });

  it.each([
    [
      'https://generativelanguage.googleapis.com/v1beta/openai',
      'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    ],
    [
      'https://ark.cn-beijing.volces.com/api/v3',
      'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
    ],
    [
      'https://qianfan.baidubce.com/v2',
      'https://qianfan.baidubce.com/v2/chat/completions',
    ],
  ])('preserves versioned OpenAI-compatible bases: %s', async (baseUrl, endpoint) => {
    const fetchMock = vi.fn<typeof fetch>(async () => mockOpenAIStream('ok'));
    vi.stubGlobal('fetch', fetchMock);

    await completeOpenAICompatible({
      route: {
        selection: { adapter: 'codex', modelClass: 'vision-model' },
        adapter: 'codex',
        modelClass: 'vision-model',
        model: 'vision-model',
        transport: 'openai-compatible',
        mode: 'direct',
        apiKey: 'key',
        baseUrl,
        label: 'Vision',
        source: 'global',
      },
      system: 's',
      userContent: 'describe',
      userImages: ['data:image/png;base64,AAAA'],
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe(endpoint);
  });

  it('still rejects keyless official OpenAI-compatible calls', async () => {
    const fetchMock = vi.fn(async () => mockOpenAIStream('ok'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      completeOpenAICompatible({
        route: {
          selection: { adapter: 'codex', modelClass: 'gpt-oss' },
          adapter: 'codex',
          modelClass: 'gpt-oss',
          model: 'gpt-oss',
          transport: 'openai-compatible',
          mode: 'direct',
          label: 'OpenAI-compatible',
          source: 'global',
        },
        system: 's',
        userContent: 'hello',
      }),
    ).rejects.toThrow('NO_API_KEY');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reads GLM-style streamed message content chunks', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      mockOpenAIStreamWithMessageContent('GLM标题'),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      completeOpenAICompatible({
        route: {
          selection: { adapter: 'codex', modelClass: 'gpt-oss' },
          adapter: 'codex',
          modelClass: 'gpt-oss',
          model: 'glm-5.2',
          transport: 'openai-compatible',
          mode: 'direct',
          apiKey: 'test-key',
          baseUrl: 'https://example.com/v1',
          label: 'GLM',
          source: 'global',
        },
        system: 's',
        userContent: 'hello',
      }),
    ).resolves.toBe('GLM标题');
  });

  it('reads non-streaming OpenAI-compatible JSON replies', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => mockOpenAIJson('JSON标题'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      completeOpenAICompatible({
        route: {
          selection: { adapter: 'codex', modelClass: 'gpt-oss' },
          adapter: 'codex',
          modelClass: 'gpt-oss',
          model: 'glm-5.2',
          transport: 'openai-compatible',
          mode: 'direct',
          apiKey: 'test-key',
          baseUrl: 'https://example.com/v1',
          label: 'GLM',
          source: 'global',
        },
        system: 's',
        userContent: 'hello',
      }),
    ).resolves.toBe('JSON标题');
  });

  it('sends reasoning_effort for the selected thinking level', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => mockOpenAIStream('ok'));
    vi.stubGlobal('fetch', fetchMock);

    await completeOpenAICompatible({
      route: {
        selection: {
          adapter: 'deepseek-harness',
          modelClass: 'deepseek-v4-pro',
          thinkingLevel: 'max',
        },
        adapter: 'deepseek-harness',
        modelClass: 'deepseek-v4-pro',
        model: 'deepseek-v4-pro',
        transport: 'openai-compatible',
        mode: 'direct',
        apiKey: 'test-key',
        baseUrl: 'https://gateway.example.com/v1',
        label: 'Gateway',
        source: 'global',
      },
      system: 's',
      userContent: 'hello',
    });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.reasoning_effort).toBe('max');
    expect(body.thinking).toBeUndefined();
  });

  it('sends service_tier fast only when that model supports it and the switch is on', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => mockOpenAIStream('ok'));
    vi.stubGlobal('fetch', fetchMock);

    await completeOpenAICompatible({
      route: {
        selection: {
          adapter: 'codex',
          modelClass: 'gpt-6.2-sol',
          fastModeModels: ['gpt-6.2-sol'],
        },
        adapter: 'codex',
        modelClass: 'gpt-6.2-sol',
        model: 'gpt-6.2-sol',
        transport: 'openai-compatible',
        mode: 'direct',
        apiKey: 'test-key',
        baseUrl: 'https://api.openai.com/v1',
        label: 'OpenAI',
        source: 'global',
      },
      system: 's',
      userContent: 'hello',
    });

    const body = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body)) as Record<string, unknown>;
    expect(body.service_tier).toBe('fast');
  });

  it('maps "thinking off" to the family-specific disabled field', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => mockOpenAIStream('ok'));
    vi.stubGlobal('fetch', fetchMock);

    await completeOpenAICompatible({
      route: {
        selection: {
          adapter: 'deepseek-harness',
          modelClass: 'deepseek-v4-pro',
          thinkingLevel: 'off',
        },
        adapter: 'deepseek-harness',
        modelClass: 'deepseek-v4-pro',
        model: 'deepseek-v4-pro',
        transport: 'openai-compatible',
        mode: 'direct',
        apiKey: 'test-key',
        baseUrl: 'https://gateway.example.com/v1',
        label: 'Gateway',
        source: 'global',
      },
      system: 's',
      userContent: 'hello',
    });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    // DeepSeek 系端点关闭思考是 thinking.type=disabled，而不是 reasoning_effort。
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.reasoning_effort).toBeUndefined();
  });

  it('adds no thinking field when no level is selected', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => mockOpenAIStream('ok'));
    vi.stubGlobal('fetch', fetchMock);

    await completeOpenAICompatible({
      route: {
        selection: { adapter: 'deepseek-harness', modelClass: 'deepseek-v4-pro' },
        adapter: 'deepseek-harness',
        modelClass: 'deepseek-v4-pro',
        model: 'deepseek-v4-pro',
        transport: 'openai-compatible',
        mode: 'direct',
        apiKey: 'test-key',
        baseUrl: 'https://gateway.example.com/v1',
        label: 'Gateway',
        source: 'global',
      },
      system: 's',
      userContent: 'hello',
    });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.reasoning_effort).toBeUndefined();
    expect(body.thinking).toBeUndefined();
  });
});
