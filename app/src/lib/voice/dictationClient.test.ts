import { describe, expect, it, vi } from 'vitest';
import type { Provider } from '@/lib/apiConfig';
import type { tauriFetch } from '@/lib/tauri';
import {
  DICTATION_PROMPT,
  VoiceTranscribeError,
  geminiNativeV1BetaBaseUrl,
  openaiV1BaseUrl,
  transcribeVoice,
} from './dictationClient';
import { encodeWavPcm16 } from './audioCapture';

type FetchImpl = typeof tauriFetch;

function makeProvider(overrides: Partial<Provider> = {}): Provider {
  return {
    id: 'p1',
    kind: 'codex',
    name: 'Test',
    apiKey: 'sk-secret-key',
    baseUrl: 'https://api.openai.com/v1',
    transport: 'direct',
    model: 'gpt-6.3-astra',
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const wav = encodeWavPcm16(new Int16Array(1600));

describe('dictationClient', () => {
  it('builds endpoint URLs without duplicating Gemini /v1beta/openai or /v1', () => {
    expect(openaiV1BaseUrl('https://api.openai.com')).toBe('https://api.openai.com/v1');
    expect(openaiV1BaseUrl('https://api.openai.com/v1/chat/completions')).toBe('https://api.openai.com/v1');
    expect(openaiV1BaseUrl('https://api.openai.com/v1/')).toBe('https://api.openai.com/v1');
    expect(geminiNativeV1BetaBaseUrl('https://generativelanguage.googleapis.com/v1beta/openai')).toBe(
      'https://generativelanguage.googleapis.com/v1beta',
    );
    expect(geminiNativeV1BetaBaseUrl('https://gw.example.com/v1beta/openai/')).toBe(
      'https://gw.example.com/v1beta',
    );
    expect(geminiNativeV1BetaBaseUrl('https://gw.example.com')).toBe('https://gw.example.com/v1beta');
  });

  it('sends Responses input_audio without chat history and parses output_text', async () => {
    const spy = vi.fn<FetchImpl>().mockResolvedValue(jsonResponse(200, { output_text: '  帮我改一下蓝图  ' }));
    const text = await transcribeVoice({
      adapter: 'openai-responses-audio',
      provider: makeProvider(),
      model: 'gpt-6.3-astra',
      wavBytes: wav,
      fetchImpl: spy,
    });
    expect(text).toBe('帮我改一下蓝图');
    expect(spy).toHaveBeenCalledTimes(1);
    const [url, init] = spy.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer sk-secret-key');
    const body = JSON.parse(String(init?.body));
    expect(body.model).toBe('gpt-6.3-astra');
    expect(body.stream).toBe(false);
    expect(body.instructions).toBe(DICTATION_PROMPT);
    expect(body.input).toHaveLength(1);
    expect(body.input[0].content[1].type).toBe('input_audio');
    expect(body.input[0].content[1].audio_url.startsWith('data:audio/wav;base64,')).toBe(true);
  });

  it('parses Responses output array fallback', async () => {
    const spy = vi.fn<FetchImpl>().mockResolvedValue(
      jsonResponse(200, {
        output: [{ content: [{ type: 'output_text', text: 'hello ' }, { type: 'reasoning', text: 'x' }, { type: 'output_text', text: 'world' }] }],
      }),
    );
    const text = await transcribeVoice({
      adapter: 'openai-responses-audio',
      provider: makeProvider(),
      model: 'gpt-6.3-astra',
      wavBytes: wav,
      fetchImpl: spy,
    });
    expect(text).toBe('hello world');
  });

  it('sends Chat input_audio and falls back to text+audio modalities on 400', async () => {
    const spy = vi
      .fn<FetchImpl>()
      .mockResolvedValueOnce(jsonResponse(400, { error: { message: 'modalities must include audio' } }))
      .mockResolvedValueOnce(jsonResponse(200, { choices: [{ message: { audio: { transcript: 'open level blueprint' }, content: null } }] }));
    const text = await transcribeVoice({
      adapter: 'openai-chat-audio',
      provider: makeProvider(),
      model: 'gpt-audio-1.5',
      wavBytes: wav,
      fetchImpl: spy,
    });
    expect(text).toBe('open level blueprint');
    expect(spy).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse(String(spy.mock.calls[0][1]?.body));
    const secondBody = JSON.parse(String(spy.mock.calls[1][1]?.body));
    expect(firstBody.modalities).toEqual(['text']);
    expect(secondBody.modalities).toEqual(['text', 'audio']);
    expect(secondBody.audio).toEqual({ voice: 'alloy', format: 'wav' });
    expect(secondBody.messages[0].content[1].input_audio.format).toBe('wav');
  });

  it('sends Gemini inlineData with x-goog-api-key on native v1beta endpoint', async () => {
    const spy = vi.fn<FetchImpl>().mockResolvedValue(
      jsonResponse(200, {
        candidates: [{ content: { parts: [{ text: '思考过程', thought: true }, { text: '打开灯光设置' }] } }],
      }),
    );
    const text = await transcribeVoice({
      adapter: 'gemini-generate-audio',
      provider: makeProvider({ kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKey: 'AIza-test' }),
      model: 'models/gemini-helium',
      wavBytes: wav,
      fetchImpl: spy,
    });
    expect(text).toBe('打开灯光设置');
    const [url, init] = spy.mock.calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:generateContent');
    const headers = init?.headers as Record<string, string>;
    expect(headers['x-goog-api-key']).toBe('AIza-test');
    expect(headers.Authorization).toBeUndefined();
    const body = JSON.parse(String(init?.body));
    expect(body.contents[0].parts[1].inlineData.mimeType).toBe('audio/wav');
    expect(body.generationConfig.temperature).toBe(0);
  });

  it('maps HTTP errors and masks apiKey in error details', async () => {
    const spy = vi.fn<FetchImpl>().mockImplementation(async () =>
      jsonResponse(401, { error: { message: 'invalid key sk-secret-key' } }),
    );
    const err = await transcribeVoice({
      adapter: 'openai-responses-audio',
      provider: makeProvider(),
      model: 'gpt-6.3-astra',
      wavBytes: wav,
      fetchImpl: spy,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(VoiceTranscribeError);
    expect((err as VoiceTranscribeError).code).toBe('auth');
    expect((err as VoiceTranscribeError).status).toBe(401);
    expect((err as VoiceTranscribeError).message).not.toContain('sk-secret-key');
  });
});
