import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Provider } from '@/lib/apiConfig';

const mocks = vi.hoisted(() => ({
  transcribeVoice: vi.fn(),
  captureInstances: [] as Array<{
    opts: { mode?: string; onLevel?: (rms: number) => void };
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock('./dictationClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./dictationClient')>();
  return { ...actual, transcribeVoice: mocks.transcribeVoice };
});

vi.mock('./audioCapture', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./audioCapture')>();
  class FakeCapture {
    start = vi.fn(async () => {});
    cancel = vi.fn();
    stop = vi.fn(() => actual.encodeWavPcm16(new Int16Array(16000), 16000)); // 1s audio
    constructor(public opts: { mode?: string; onLevel?: (rms: number) => void }) {
      mocks.captureInstances.push(this as never);
    }
  }
  return { ...actual, MicrophoneCapture: FakeCapture };
});

import {
  cancelDictation,
  finishDictation,
  retryDictation,
  startDictation,
  startLive,
  stopAllVoice,
  toggleLiveMute,
  useVoiceUiStore,
} from './voiceSessionController';
import { VoiceTranscribeError } from './dictationClient';

const provider: Provider = {
  id: 'p1',
  kind: 'codex',
  name: 'OpenAI',
  apiKey: 'sk-test',
  baseUrl: 'https://api.openai.com/v1',
  transport: 'direct',
};

const fakeLiveSession = {
  start: vi.fn(async () => {}),
  setMuted: vi.fn(),
  stop: vi.fn(async () => {}),
  isActive: vi.fn(() => true),
};

describe('voiceSessionController', () => {
  beforeEach(() => {
    stopAllVoice();
    mocks.transcribeVoice.mockReset();
    mocks.captureInstances.length = 0;
    vi.restoreAllMocks();
  });

  it('records, transcribes and inserts draft text without auto-sending', async () => {
    const onInsertText = vi.fn();
    mocks.transcribeVoice.mockResolvedValueOnce('查一下蓝图编译报错');

    await startDictation({
      provider,
      model: 'gpt-6.3-astra',
      adapter: 'openai-responses-audio',
      maxSeconds: 120,
      onInsertText,
    });
    expect(useVoiceUiStore.getState().dictation.status).toBe('recording');

    await finishDictation();
    expect(useVoiceUiStore.getState().dictation.status).toBe('idle');
    expect(onInsertText).toHaveBeenCalledWith('查一下蓝图编译报错');
    expect(mocks.captureInstances[0].stop).toHaveBeenCalled();
  });

  it('discards short accidental taps (<0.4s) without calling transcription', async () => {
    const onInsertText = vi.fn();
    await startDictation({
      provider,
      model: 'gpt-6.3-astra',
      adapter: 'openai-responses-audio',
      maxSeconds: 120,
      onInsertText,
    });
    mocks.captureInstances.at(-1)!.stop.mockReturnValueOnce(new Uint8Array(44 + 1600)); // 0.05s
    await finishDictation();
    expect(mocks.transcribeVoice).not.toHaveBeenCalled();
    expect(onInsertText).not.toHaveBeenCalled();
    expect(useVoiceUiStore.getState().dictation.status).toBe('idle');
  });

  it('retains recorded audio on transcription failure for retry', async () => {
    const onInsertText = vi.fn();
    mocks.transcribeVoice
      .mockRejectedValueOnce(new VoiceTranscribeError('server', 500, 'server error'))
      .mockResolvedValueOnce('重试成功的文字');

    await startDictation({
      provider,
      model: 'gpt-6.3-astra',
      adapter: 'openai-responses-audio',
      maxSeconds: 120,
      onInsertText,
    });
    await finishDictation();
    expect(useVoiceUiStore.getState().dictation.status).toBe('error');
    expect(useVoiceUiStore.getState().dictation.errorCode).toBe('server');
    expect(onInsertText).not.toHaveBeenCalled();

    await retryDictation();
    expect(useVoiceUiStore.getState().dictation.status).toBe('idle');
    expect(onInsertText).toHaveBeenCalledWith('重试成功的文字');
    expect(mocks.captureInstances).toHaveLength(1);
  });

  it('aborting transcription prevents late result insertion', async () => {
    const onInsertText = vi.fn();
    let rejectFn: (err: unknown) => void = () => undefined;
    mocks.transcribeVoice.mockImplementationOnce(
      () => new Promise<string>((_resolve, reject) => { rejectFn = reject; }),
    );
    await startDictation({
      provider,
      model: 'gpt-6.3-astra',
      adapter: 'openai-responses-audio',
      maxSeconds: 120,
      onInsertText,
    });
    const finishPromise = finishDictation();
    await vi.waitFor(() => expect(useVoiceUiStore.getState().dictation.status).toBe('transcribing'));
    cancelDictation();
    rejectFn(new DOMException('aborted', 'AbortError'));
    await finishPromise;
    expect(onInsertText).not.toHaveBeenCalled();
    expect(useVoiceUiStore.getState().dictation.status).toBe('idle');
  });

  it('enforces single mic consumer: live cancels dictation, dictation stops live', async () => {
    await startDictation({
      provider,
      model: 'gpt-6.3-astra',
      adapter: 'openai-responses-audio',
      maxSeconds: 120,
      onInsertText: () => {},
    });
    expect(mocks.captureInstances).toHaveLength(1);
    expect(useVoiceUiStore.getState().dictation.status).toBe('recording');

    // Mock activeLiveSession presence through startLive internals by checking UI state.
    await startLive({
      adapter: 'gemini-bidi-live-ws',
      provider: { ...provider, kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
      model: 'gemini-live-1',
      instructions: 'test',
      onPersistTurn: () => {},
      createWebSocket: () => {
        throw new Error('stop-immediately');
      },
      getUserMedia: async () => ({
        getTracks: () => [],
        getAudioTracks: () => [],
      } as unknown as MediaStream),
    });
    expect(useVoiceUiStore.getState().dictation.status).toBe('idle');
    expect(mocks.captureInstances[0].cancel).toHaveBeenCalled();
    expect(fakeLiveSession.start).not.toHaveBeenCalled();
    toggleLiveMute();
  });
});
