import { describe, expect, it, vi } from 'vitest';
import type { tauriFetch } from '@/lib/tauri';
import { OpenAiLiveSession, buildOpenAiLiveSessionBody } from './openaiLiveSession';

type FetchImpl = typeof tauriFetch;

function makeTrack() {
  return {
    kind: 'audio',
    enabled: true,
    stop: vi.fn(),
  };
}

function makeStream(tracks = [makeTrack()]) {
  return {
    getTracks: () => tracks,
    getAudioTracks: () => tracks,
  } as unknown as MediaStream;
}

function makeAudioEl() {
  return {
    autoplay: false,
    style: {},
    srcObject: null as unknown,
    play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
    remove: vi.fn(),
  } as unknown as HTMLAudioElement;
}

function setupMockPc() {
  type Listener = (ev: unknown) => void;
  const dcListeners = new Map<string, Listener[]>();
  const dc = {
    label: 'oai-events',
    readyState: 'open' as string,
    sent: [] as string[],
    send: vi.fn((data: string) => {
      dc.sent.push(data);
    }),
    close: vi.fn(() => {
      dc.readyState = 'closed';
    }),
    addEventListener: (type: string, fn: Listener) => {
      dcListeners.set(type, [...(dcListeners.get(type) ?? []), fn]);
    },
  };
  const pcListeners = new Map<string, Listener[]>();
  const pc = {
    iceGatheringState: 'complete',
    connectionState: 'new',
    localDescription: null as { type: string; sdp: string } | null,
    remoteDescription: null as { type: string; sdp: string } | null,
    tracksAdded: [] as unknown[],
    dataChannel: dc,
    closed: false,
    createDataChannel: vi.fn(() => dc),
    addTrack: vi.fn((track: unknown) => {
      pc.tracksAdded.push(track);
    }),
    addEventListener: (type: string, fn: Listener) => {
      pcListeners.set(type, [...(pcListeners.get(type) ?? []), fn]);
    },
    removeEventListener: (type: string, fn: Listener) => {
      pcListeners.set(
        type,
        (pcListeners.get(type) ?? []).filter((f) => f !== fn),
      );
    },
    createOffer: vi.fn().mockResolvedValue({ type: 'offer', sdp: 'v=0\r\noffer-sdp\r\n' }),
    setLocalDescription: vi.fn(async (desc: { type: string; sdp: string }) => {
      pc.localDescription = desc;
    }),
    setRemoteDescription: vi.fn(async (desc: { type: string; sdp: string }) => {
      pc.remoteDescription = desc;
    }),
    close: vi.fn(() => {
      pc.closed = true;
    }),
  };
  return {
    pc,
    dc,
    emitDc(data: unknown) {
      for (const fn of dcListeners.get('message') ?? []) fn({ data: JSON.stringify(data) });
    },
  };
}

describe('OpenAiLiveSession (GPT-Live WebRTC)', () => {
  it('builds session body without delegation or audio.format', () => {
    const body = buildOpenAiLiveSessionBody({
      model: 'gpt-live-1.2',
      voice: 'bailin',
      instructions: 'be brief',
      sdp: 'v=0',
      history: [
        { role: 'user', text: '之前问题' },
        { role: 'assistant', text: '之前回答' },
      ],
    }) as Record<string, Record<string, unknown>>;
    expect(body.session.model).toBe('gpt-live-1.2');
    expect((body.session.audio as Record<string, Record<string, unknown>>).output).toEqual({ voice: 'bailin' });
    expect('format' in (body.session.audio as Record<string, unknown>)).toBe(false);
    expect('delegation' in body.session).toBe(false);
    const input = body.session.input as Array<{ role: string; content: Array<{ type: string }> }>;
    expect(input[0]).toEqual({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '之前问题' }] });
    expect(input[1].content[0].type).toBe('output_text');
  });

  it('runs WebRTC handshake, groups turns into onTurn, mutes and closes cleanly', async () => {
    const { pc, dc, emitDc } = setupMockPc();
    const track = makeTrack();
    const stream = makeStream([track]);
    const fetchSpy = vi.fn<FetchImpl>().mockResolvedValue(
      new Response(JSON.stringify({ session: { id: 'sess_1' }, transport: { sdp: 'answer-sdp' } }), { status: 201 }),
    );
    const turns: Array<{ u: string; a: string }> = [];
    const snapshots: Array<{ active: boolean; phase: string; muted: boolean }> = [];
    const onEnded = vi.fn();

    const session = new OpenAiLiveSession({
      model: 'gpt-live-1.2',
      apiKey: 'sk-live-key',
      voice: 'marin',
      instructions: '短句回答',
      history: [{ role: 'user', text: 'hello' }],
      callbacks: {
        onSnapshot: (s) => {
          snapshots.push({ active: s.active, phase: s.phase, muted: s.muted });
        },
        onTurn: (u, a) => turns.push({ u, a }),
        onEnded,
      },
      createPeerConnection: () => pc as unknown as RTCPeerConnection,
      createAudioElement: () => makeAudioEl(),
      fetchImpl: fetchSpy,
      getUserMedia: async () => stream,
    });

    await session.start();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/live/sessions');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer sk-live-key');
    const reqBody = JSON.parse(String(init?.body));
    expect('delegation' in reqBody.session).toBe(false);
    expect(reqBody.transport).toEqual({ type: 'webrtc', sdp: 'v=0\r\noffer-sdp\r\n' });
    expect(pc.remoteDescription).toEqual({ type: 'answer', sdp: 'answer-sdp' });

    emitDc({ type: 'session.started', session: { id: 'sess_1' } });
    expect(snapshots.some((s) => s.phase === 'listening')).toBe(true);

    emitDc({ type: 'session.input_transcript.delta', delta: '帮我看看', start_ms: 100, end_ms: 500 });
    emitDc({ type: 'session.input_transcript.delta', delta: '光照问题', start_ms: 500, end_ms: 900 });
    emitDc({ type: 'session.output_transcript.delta', delta: '先看', start_ms: 950, end_ms: 1200 });
    emitDc({ type: 'session.output_transcript.delta', delta: '曝光设置。', start_ms: 1200, end_ms: 1500 });
    emitDc({ type: 'session.usage.updated', usage: { seconds: 4 } });

    // Next user question triggers commit of turn 1.
    emitDc({ type: 'session.input_transcript.delta', delta: '再问一下阴影', start_ms: 2200, end_ms: 2800 });
    expect(turns).toHaveLength(1);
    expect(turns[0]).toEqual({ u: '帮我看看光照问题', a: '先看曝光设置。' });

    session.setMuted(true);
    expect(track.enabled).toBe(false);
    expect(dc.sent.map((m) => JSON.parse(m).type)).toContain('session.input_audio.mute');

    session.setMuted(false);
    expect(track.enabled).toBe(true);
    expect(dc.sent.map((m) => JSON.parse(m).type)).toContain('session.input_audio.unmute');

    const stopPromise = session.stop();
    expect(dc.sent.map((m) => JSON.parse(m).type)).toContain('session.close');
    expect(pc.closed).toBe(false);

    emitDc({ type: 'session.closed', reason: 'close_requested', usage: { seconds: 8 } });
    await stopPromise;

    expect(pc.closed).toBe(true);
    expect(track.stop).toHaveBeenCalled();
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(turns).toHaveLength(2);
    expect(turns[1]).toEqual({ u: '再问一下阴影', a: '' });
    expect(snapshots.at(-1)?.active).toBe(false);
  });

  it('never sends session.start on data channel and surfaces HTTP errors', async () => {
    const { pc, dc, emitDc } = setupMockPc();
    const fetchSpy = vi.fn<FetchImpl>().mockResolvedValue(new Response('forbidden', { status: 403 }));
    const errors: string[] = [];
    const session = new OpenAiLiveSession({
      model: 'gpt-live-1.2',
      apiKey: 'bad-key',
      instructions: 'x',
      callbacks: {
        onSnapshot: () => {},
        onTurn: () => {},
        onError: (m) => errors.push(m),
      },
      createPeerConnection: () => pc as unknown as RTCPeerConnection,
      createAudioElement: () => makeAudioEl(),
      fetchImpl: fetchSpy,
      getUserMedia: async () => makeStream(),
    });
    await session.start();
    expect(errors[0]).toContain('403');
    expect(pc.closed).toBe(true);
    expect(dc.sent.map((m) => JSON.parse(m).type)).not.toContain('session.start');
    emitDc({ type: 'session.started' });
  });
});
