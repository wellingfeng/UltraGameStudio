import { tauriFetch } from '@/lib/tauri';
import { getMicrophoneStream } from './audioCapture';
import type {
  LiveSession,
  LiveSessionCallbacks,
  LiveSnapshot,
  VoiceHistoryItem,
} from './liveTypes';
import { VoiceTurnGrouper } from './turnGrouper';

export const DEFAULT_OPENAI_LIVE_SIGNALING_URL = 'https://api.openai.com/v1/live/sessions';
export const DEFAULT_OPENAI_LIVE_VOICE = 'marin';

export function buildOpenAiSessionInput(history: VoiceHistoryItem[]): Array<{
  type: 'message';
  role: 'user' | 'assistant';
  content: Array<{ type: 'input_text' | 'output_text'; text: string }>;
}> {
  const out: Array<{
    type: 'message';
    role: 'user' | 'assistant';
    content: Array<{ type: 'input_text' | 'output_text'; text: string }>;
  }> = [];
  let totalChars = 0;
  for (let i = history.length - 1; i >= 0 && out.length < 32; i--) {
    const item = history[i];
    const text = item.text.trim().slice(0, 1500);
    if (!text) continue;
    if (totalChars + text.length > 20000 && out.length > 0) break;
    out.unshift({
      type: 'message',
      role: item.role,
      content: [{ type: item.role === 'assistant' ? 'output_text' : 'input_text', text }],
    });
    totalChars += text.length;
  }
  return out;
}

export function buildOpenAiLiveSessionBody(options: {
  model: string;
  voice?: string;
  instructions: string;
  sdp: string;
  history?: VoiceHistoryItem[];
}): Record<string, unknown> {
  const historyItems = options.history?.length ? buildOpenAiSessionInput(options.history) : [];
  return {
    session: {
      model: options.model,
      instructions: options.instructions,
      audio: { output: { voice: options.voice?.trim() || DEFAULT_OPENAI_LIVE_VOICE } },
      ...(historyItems.length > 0 ? { input: historyItems } : {}),
    },
    transport: { type: 'webrtc', sdp: options.sdp },
  };
}

export interface OpenAiLiveSessionOptions {
  model: string;
  apiKey: string;
  voice?: string;
  instructions: string;
  history?: VoiceHistoryItem[];
  signalingUrl?: string;
  callbacks: LiveSessionCallbacks;
  createPeerConnection?: () => RTCPeerConnection;
  createAudioElement?: () => HTMLAudioElement;
  fetchImpl?: typeof tauriFetch;
  getUserMedia?: () => Promise<MediaStream>;
  now?: () => number;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err ?? 'Unknown error');
}

export class OpenAiLiveSession implements LiveSession {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private micStream: MediaStream | null = null;
  private grouper: VoiceTurnGrouper;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;

  private started = false;
  private finished = false;
  private closingRequested = false;
  private muted = false;
  private phase: LiveSnapshot['phase'] = 'connecting';
  private userCaption = '';
  private assistantCaption = '';
  private lastUserText = '';
  private lastAssistantText = '';
  private usageSeconds: number | undefined;
  private lastOutputDeltaWallMs = 0;
  private closeResolve: (() => void) | null = null;
  private stopPromise: Promise<void> | null = null;

  constructor(private readonly options: OpenAiLiveSessionOptions) {
    this.grouper = new VoiceTurnGrouper(
      ({ userText, assistantText }) => {
        if (userText) this.lastUserText = userText;
        if (assistantText) this.lastAssistantText = assistantText;
        if (!this.finished) {
          this.options.callbacks.onTurn(userText, assistantText);
        }
      },
      (turn) => {
        if (turn.userText) this.userCaption = turn.userText;
        if (turn.assistantText) this.assistantCaption = turn.assistantText;
        this.emitSnapshot();
      },
    );
  }

  isActive(): boolean {
    return this.started && !this.finished;
  }

  private now(): number {
    return this.options.now ? this.options.now() : Date.now();
  }

  private emitSnapshot(): void {
    if (this.finished) return;
    const snapshot: LiveSnapshot = {
      active: true,
      phase: this.phase,
      muted: this.muted,
      userCaption: this.userCaption,
      assistantCaption: this.assistantCaption,
      lastUserText: this.lastUserText,
      lastAssistantText: this.lastAssistantText,
      model: this.options.model,
      usageSeconds: this.usageSeconds,
    };
    this.options.callbacks.onSnapshot(snapshot);
  }

  async start(): Promise<void> {
    if (this.started || this.finished) return;
    this.started = true;
    this.emitSnapshot();

    try {
      const getUserMedia = this.options.getUserMedia ?? (() => getMicrophoneStream());
      const micStream = await getUserMedia();
      if (this.finished || this.closingRequested) {
        for (const track of micStream.getTracks()) track.stop();
        return;
      }
      this.micStream = micStream;

      const createPc =
        this.options.createPeerConnection ??
        (() => new RTCPeerConnection());
      const pc = createPc();
      this.pc = pc;

      const createAudio =
        this.options.createAudioElement ??
        (() => {
          const el = document.createElement('audio');
          el.autoplay = true;
          el.style.display = 'none';
          document.body?.appendChild(el);
          return el;
        });
      this.audioEl = createAudio();

      for (const track of micStream.getAudioTracks()) {
        pc.addTrack(track, micStream);
      }

      pc.addEventListener('track', (event: RTCTrackEvent) => {
        if (this.finished || !this.audioEl) return;
        const stream = event.streams?.[0] ?? new MediaStream([event.track]);
        this.audioEl.srcObject = stream;
        void this.audioEl.play().catch(() => undefined);
      });
      pc.addEventListener('connectionstatechange', () => {
        if (this.finished) return;
        if (pc.connectionState === 'failed') {
          this.fail('WebRTC connection failed (check network / UDP access)');
        }
      });

      const dc = pc.createDataChannel('oai-events');
      this.dc = dc;
      const onMessage = (event: MessageEvent) => {
        if (this.finished) return;
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = typeof event.data === 'string' ? JSON.parse(event.data) : null;
        } catch {
          parsed = null;
        }
        if (parsed) this.handleEvent(parsed);
      };
      dc.addEventListener('message', onMessage);
      dc.addEventListener('close', () => {
        if (!this.finished && this.closingRequested) this.finalize();
      });

      const offer = await pc.createOffer();
      if (this.finished) return;
      await pc.setLocalDescription(offer);
      await this.waitForIceGathering(pc);
      if (this.finished || this.closingRequested) return;

      const sdp = pc.localDescription?.sdp ?? offer.sdp ?? '';
      if (!sdp) throw new Error('WebRTC offer SDP is empty');
      const fetchImpl = this.options.fetchImpl ?? tauriFetch;
      const res = await fetchImpl(
        this.options.signalingUrl ?? DEFAULT_OPENAI_LIVE_SIGNALING_URL,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.options.apiKey.trim()}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(
            buildOpenAiLiveSessionBody({
              model: this.options.model,
              voice: this.options.voice,
              instructions: this.options.instructions,
              sdp,
              history: this.options.history,
            }),
          ),
        },
        { timeoutMs: 45000, maxResponseBytes: 2 * 1024 * 1024 },
      );

      if (!res.ok) {
        let detail = '';
        try {
          detail = (await res.text()).slice(0, 400);
        } catch {
          detail = '';
        }
        throw new Error(`GPT-Live session create failed: HTTP ${res.status}${detail ? ` (${detail})` : ''}`);
      }

      const json = (await res.json()) as { transport?: { sdp?: string } };
      const answerSdp = json?.transport?.sdp;
      if (!answerSdp) throw new Error('GPT-Live session create response missing transport.sdp');
      if (this.finished) return;

      await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
    } catch (err) {
      this.fail(errorText(err));
    }
  }

  private waitForIceGathering(pc: RTCPeerConnection): Promise<void> {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        pc.removeEventListener?.('icegatheringstatechange', check);
        resolve();
      };
      const check = () => {
        if (pc.iceGatheringState === 'complete') done();
      };
      const timer = setTimeout(done, 10000);
      pc.addEventListener?.('icegatheringstatechange', check);
      check();
    });
  }

  private handleEvent(event: Record<string, unknown>): void {
    const type = String(event.type ?? '');
    switch (type) {
      case 'session.started': {
        if (this.phase === 'connecting' && !this.closingRequested) {
          this.phase = this.muted ? 'listening' : 'listening';
          this.startTickTimer();
        }
        this.emitSnapshot();
        break;
      }
      case 'session.input_transcript.delta': {
        const delta = typeof event.delta === 'string' ? event.delta : '';
        if (!delta || this.closingRequested) break;
        const startMs = Number(event.start_ms ?? 0) || 0;
        const endMs = Number(event.end_ms ?? 0) || startMs;
        this.grouper.pushInput(delta, startMs, endMs, this.now());
        if (this.phase !== 'speaking' && this.phase !== 'closing') this.phase = 'listening';
        break;
      }
      case 'session.output_transcript.delta': {
        const delta = typeof event.delta === 'string' ? event.delta : '';
        if (!delta || this.closingRequested) break;
        const startMs = Number(event.start_ms ?? 0) || 0;
        const endMs = Number(event.end_ms ?? 0) || startMs;
        this.lastOutputDeltaWallMs = this.now();
        this.grouper.pushOutput(delta, startMs, endMs, this.now());
        if (this.phase !== 'closing') this.phase = 'speaking';
        break;
      }
      case 'session.input_audio.muted': {
        if (!this.muted) {
          this.muted = true;
          this.applyMicEnabled();
        }
        this.emitSnapshot();
        break;
      }
      case 'session.input_audio.unmuted': {
        if (this.muted) {
          this.muted = false;
          this.applyMicEnabled();
        }
        this.emitSnapshot();
        break;
      }
      case 'session.usage.updated': {
        const usage = event.usage as { seconds?: unknown } | undefined;
        const seconds = Number(usage?.seconds);
        if (Number.isFinite(seconds)) {
          this.usageSeconds = seconds;
          this.emitSnapshot();
        }
        break;
      }
      case 'session.closed': {
        const usage = event.usage as { seconds?: unknown } | undefined;
        const seconds = Number(usage?.seconds);
        if (Number.isFinite(seconds)) this.usageSeconds = seconds;
        this.resolveCloseWait();
        const wasUserClose = this.closingRequested;
        this.grouper.flush();
        this.cleanupResources();
        if (wasUserClose) {
          this.finishCleanly();
        } else {
          if (this.finished) break;
          const reason = '语音会话已由服务端结束（会话到期或远端挂断）';
          this.markFinishedOnly();
          this.phase = 'error';
          this.options.callbacks.onSnapshot({
            active: true,
            phase: 'error',
            muted: this.muted,
            userCaption: this.userCaption,
            assistantCaption: this.assistantCaption,
            lastUserText: this.lastUserText,
            lastAssistantText: this.lastAssistantText,
            model: this.options.model,
            errorMessage: reason,
          });
          this.options.callbacks.onError?.(reason);
          this.options.callbacks.onEnded?.();
        }
        break;
      }
      case 'error': {
        const errObj = event.error as { message?: unknown; code?: unknown } | undefined;
        const message =
          (typeof errObj?.message === 'string' && errObj.message) ||
          (typeof event.message === 'string' && event.message) ||
          (typeof errObj?.code === 'string' && errObj.code) ||
          'GPT-Live error';
        this.fail(message);
        break;
      }
      default:
        break;
    }
  }

  private startTickTimer(): void {
    if (this.tickTimer) return;
    this.tickTimer = setInterval(() => {
      if (this.finished) return;
      const now = this.now();
      this.grouper.tick(now);
      if (this.phase === 'speaking' && now - this.lastOutputDeltaWallMs > 1200) {
        this.phase = 'listening';
        this.emitSnapshot();
      }
    }, 500);
  }

  setMuted(muted: boolean): void {
    if (this.finished) return;
    this.muted = muted;
    this.applyMicEnabled();
    if (this.dc && this.dc.readyState === 'open') {
      try {
        this.dc.send(JSON.stringify({ type: muted ? 'session.input_audio.mute' : 'session.input_audio.unmute' }));
      } catch {
        // ignore send failures during shutdown
      }
    }
    this.emitSnapshot();
  }

  private applyMicEnabled(): void {
    if (!this.micStream) return;
    for (const track of this.micStream.getAudioTracks()) {
      track.enabled = !this.muted;
    }
  }

  stop(): Promise<void> {
    if (this.stopPromise) {
      this.finalize();
      return this.stopPromise;
    }
    if (this.finished) return Promise.resolve();

    this.closingRequested = true;
    this.phase = 'closing';
    this.emitSnapshot();

    this.stopPromise = new Promise<void>((resolve) => {
      const closedPromise = new Promise<void>((done) => {
        this.closeResolve = done;
      });
      const timeoutPromise = new Promise<void>((done) => {
        this.closeTimer = setTimeout(done, 15000);
      });
      void Promise.race([closedPromise, timeoutPromise]).then(() => {
        this.finalize();
        resolve();
      });
    });

    if (this.dc && this.dc.readyState === 'open') {
      try {
        this.dc.send(JSON.stringify({ type: 'session.close' }));
      } catch {
        this.finalize();
      }
    } else {
      this.finalize();
    }
    return this.stopPromise;
  }

  private resolveCloseWait(): void {
    if (this.closeTimer) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
    this.closeResolve?.();
    this.closeResolve = null;
  }

  private finalize(): void {
    if (this.finished) return;
    this.resolveCloseWait();
    this.grouper.flush();
    this.cleanupResources();
    this.finishCleanly();
  }

  private finishCleanly(): void {
    if (this.finished) return;
    this.markFinishedOnly();
    this.options.callbacks.onSnapshot({
      active: false,
      phase: 'listening',
      muted: this.muted,
      userCaption: this.userCaption,
      assistantCaption: this.assistantCaption,
      lastUserText: this.lastUserText,
      lastAssistantText: this.lastAssistantText,
      model: this.options.model,
    });
    this.options.callbacks.onEnded?.();
  }

  private markFinishedOnly(): void {
    this.finished = true;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.closeTimer) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
  }

  private cleanupResources(): void {
    const dc = this.dc;
    this.dc = null;
    if (dc) {
      try {
        dc.close();
      } catch {
        // ignore
      }
    }
    const pc = this.pc;
    this.pc = null;
    if (pc) {
      try {
        pc.close();
      } catch {
        // ignore
      }
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.micStream = null;
    }
    if (this.audioEl) {
      try {
        this.audioEl.pause();
        this.audioEl.srcObject = null;
        this.audioEl.remove();
      } catch {
        // ignore
      }
      this.audioEl = null;
    }
  }

  private fail(message: string): void {
    if (this.finished) return;
    this.resolveCloseWait();
    this.cleanupResources();
    this.markFinishedOnly();
    this.phase = 'error';
    this.options.callbacks.onSnapshot({
      active: true,
      phase: 'error',
      muted: this.muted,
      userCaption: this.userCaption,
      assistantCaption: this.assistantCaption,
      lastUserText: this.lastUserText,
      lastAssistantText: this.lastAssistantText,
      model: this.options.model,
      errorMessage: message,
    });
    this.options.callbacks.onError?.(message);
    this.options.callbacks.onEnded?.();
  }
}
