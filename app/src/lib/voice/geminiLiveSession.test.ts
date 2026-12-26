import { describe, expect, it, vi } from 'vitest';
import { base64ToUint8Array } from './audioCapture';
import type { MicrophoneCapture, MicrophoneCaptureOptions } from './audioCapture';
import type { PcmPlayer } from './pcmPlayer';
import { GeminiLiveSession, geminiBidiWsUrl } from './geminiLiveSession';

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  static OPEN = 1;
  url: string;
  readyState = 0;
  sent: string[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  closedWith: { code?: number; reason?: string } | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close(code?: number, reason?: string) {
    this.closedWith = { code, reason };
    this.readyState = 3;
  }

  open() {
    this.readyState = 1;
    this.onopen?.({});
  }

  server(obj: unknown) {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }

  serverClose(code = 1006, reason = '') {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }

  parsedSent() {
    return this.sent.map((s) => JSON.parse(s));
  }
}

function fakeStream() {
  const track = { kind: 'audio', enabled: true, stop: vi.fn() };
  return {
    stream: { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream,
    track,
  };
}

function setupSession(opts: { voice?: string } = {}) {
  MockWebSocket.instances = [];
  let captureOpts: MicrophoneCaptureOptions | null = null;
  const cancel = vi.fn();
  const start = vi.fn(async () => {});
  const captureFactory = (o: MicrophoneCaptureOptions) => {
    captureOpts = o;
    return { start, cancel } as unknown as MicrophoneCapture;
  };
  const player = {
    enqueueBase64: vi.fn(),
    interrupt: vi.fn(),
    close: vi.fn(),
  };
  const turns: Array<{ u: string; a: string }> = [];
  const { stream, track } = fakeStream();

  const session = new GeminiLiveSession({
    model: 'gemini-live-1',
    apiKey: 'AIza-test-key',
    voice: opts.voice,
    instructions: '简短口语回答',
    history: [{ role: 'user', text: '先前聊天上下文' }],
    callbacks: {
      onSnapshot: () => {},
      onTurn: (u, a) => turns.push({ u, a }),
    },
    createWebSocket: (url) => new MockWebSocket(url) as unknown as WebSocket,
    captureFactory,
    player: player as unknown as PcmPlayer,
    getUserMedia: async () => stream,
  });

  return { session, turns, track, cancel, player, getCaptureOpts: () => captureOpts! };
}

describe('GeminiLiveSession (BidiGenerateContent WS)', () => {
  it('builds Bidi URL and setup with optional voice', () => {
    expect(geminiBidiWsUrl('https://generativelanguage.googleapis.com/v1beta/openai', 'k')).toBe(
      'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=k',
    );
    expect(geminiBidiWsUrl('', 'a+b/c')).toContain('key=a%2Bb%2Fc');
  });

  it('waits for setupComplete, streams PCM, persists completed turns, mutes via zero frames, and interrupts cleanly', async () => {
    const { session, turns, track, cancel, player, getCaptureOpts } = setupSession({ voice: 'Kore' });
    await session.start();

    expect(MockWebSocket.instances).toHaveLength(1);
    const ws = MockWebSocket.instances[0];
    ws.open();

    const setup = ws.parsedSent()[0];
    expect(setup.setup.model).toBe('models/gemini-live-1');
    expect(setup.setup.generationConfig.responseModalities).toEqual(['AUDIO']);
    expect(setup.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Kore');
    expect(setup.setup.inputAudioTranscription).toEqual({});
    expect(setup.setup.outputAudioTranscription).toEqual({});

    // Before setupComplete no audio frames are sent.
    getCaptureOpts().onFrame!(new Int16Array(320).fill(100));
    expect(ws.parsedSent().some((m) => m.realtimeInput)).toBe(false);

    ws.server({ setupComplete: {} });
    const afterSetup = ws.parsedSent();
    expect(afterSetup.some((m) => m.clientContent && m.clientContent.turnComplete === false)).toBe(true);

    const pcm = new Int16Array(320).fill(500);
    getCaptureOpts().onFrame!(pcm);
    const audioMsg = ws.parsedSent().filter((m) => m.realtimeInput).at(-1);
    expect(audioMsg.realtimeInput.audio.mimeType).toBe('audio/pcm;rate=16000');
    const raw = base64ToUint8Array(audioMsg.realtimeInput.audio.data);
    expect(new DataView(raw.buffer).getInt16(0, true)).toBe(500);

    // Mute: keep sending 20ms PCM frames with all-zero samples (120s keepalive).
    session.setMuted(true);
    getCaptureOpts().onFrame!(pcm);
    const mutedAudio = ws.parsedSent().filter((m) => m.realtimeInput).at(-1);
    const mutedRaw = base64ToUint8Array(mutedAudio.realtimeInput.audio.data);
    expect(new DataView(mutedRaw.buffer).getInt16(0, true)).toBe(0);
    session.setMuted(false);

    ws.server({
      serverContent: {
        modelTurn: { parts: [{ inlineData: { data: int16TestB64() } }] },
        outputTranscription: { text: '这是回答' },
      },
    });
    expect(player.enqueueBase64).toHaveBeenCalledTimes(1);

    ws.server({ serverContent: { inputTranscription: { text: '这是问题' } } });
    ws.server({ serverContent: { turnComplete: true } });
    expect(turns).toEqual([{ u: '这是问题', a: '这是回答' }]);
    expect(turns).toHaveLength(1);

    // Next turn interrupted mid-reply -> partial turn flushed once, player interrupted.
    ws.server({ serverContent: { outputTranscription: { text: '被打断的话' } } });
    ws.server({ serverContent: { interrupted: true } });
    expect(player.interrupt).toHaveBeenCalledTimes(1);
    expect(turns).toHaveLength(2);
    expect(turns[1]).toEqual({ u: '', a: '被打断的话' });
    ws.server({ serverContent: { turnComplete: true } });
    expect(turns).toHaveLength(2);

    await session.stop();
    expect(cancel).toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
    expect(ws.closedWith?.code).toBe(1000);
    expect(player.close).toHaveBeenCalled();
  });

  it('omits speechConfig by default and reconnects on abnormal close replaying context', async () => {
    vi.useFakeTimers();
    try {
      const { session } = setupSession();
      await session.start();
      const ws1 = MockWebSocket.instances[0];
      ws1.open();
      const setup1 = ws1.parsedSent()[0];
      expect('speechConfig' in setup1.setup.generationConfig).toBe(false);
      ws1.server({ setupComplete: {} });

      ws1.serverClose(1006, '');
      vi.advanceTimersByTime(700);
      expect(MockWebSocket.instances).toHaveLength(2);
      const ws2 = MockWebSocket.instances[1];
      ws2.open();
      expect(ws2.parsedSent()[0].setup).toBeDefined();
      ws2.server({ setupComplete: {} });
      expect(ws2.parsedSent().some((m) => m.clientContent)).toBe(true);
      await session.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

function int16TestB64(): string {
  const bytes = new Uint8Array([1, 0, 2, 0]);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
