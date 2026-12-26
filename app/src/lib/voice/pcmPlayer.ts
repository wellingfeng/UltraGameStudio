import { base64Pcm16ToFloat32 } from './audioCapture';

export class PcmPlayer {
  private ctx: AudioContext | null;
  private ownsContext: boolean;
  private gain: GainNode | null = null;
  private sources = new Set<AudioBufferSourceNode>();
  private nextStartTime = 0;
  private closed = false;

  constructor(
    private readonly options: {
      sampleRate?: number;
      audioContext?: AudioContext | null;
      onPlaybackChange?: (playing: boolean) => void;
    } = {},
  ) {
    this.ctx = options.audioContext ?? null;
    this.ownsContext = !options.audioContext;
  }

  get sampleRate(): number {
    return this.options.sampleRate ?? 24000;
  }

  get isPlaying(): boolean {
    return this.sources.size > 0;
  }

  private ensureContext(): AudioContext | null {
    if (this.closed) return null;
    if (this.ctx) return this.ctx;
    if (typeof window === 'undefined') return null;
    const w = window as unknown as {
      AudioContext?: new () => AudioContext;
      webkitAudioContext?: new () => AudioContext;
    };
    const Ctor = w.AudioContext ?? w.webkitAudioContext;
    if (!Ctor) return null;
    this.ctx = new Ctor();
    this.ownsContext = true;
    return this.ctx;
  }

  enqueueBase64(base64: string): void {
    if (!base64 || this.closed) return;
    this.enqueueSamples(base64Pcm16ToFloat32(base64));
  }

  enqueueSamples(samples: Float32Array): void {
    if (samples.length === 0 || this.closed) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        void ctx.resume().catch(() => undefined);
      }
      const buffer = ctx.createBuffer(1, samples.length, this.sampleRate);
      buffer.getChannelData(0).set(samples);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      if (!this.gain) {
        this.gain = ctx.createGain();
        this.gain.connect(ctx.destination);
      }
      source.connect(this.gain);
      const startAt = Math.max(this.nextStartTime, ctx.currentTime + 0.02);
      this.nextStartTime = startAt + buffer.duration;
      source.onended = () => {
        this.sources.delete(source);
        try {
          source.disconnect();
        } catch {
          // ignore
        }
        if (this.sources.size === 0) this.options.onPlaybackChange?.(false);
      };
      source.start(startAt);
      this.sources.add(source);
      this.options.onPlaybackChange?.(true);
    } catch (err) {
      console.warn('[voice] failed to schedule PCM playback', err);
    }
  }

  interrupt(): void {
    for (const source of this.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // already stopped
      }
      try {
        source.disconnect();
      } catch {
        // ignore
      }
    }
    this.sources.clear();
    this.nextStartTime = 0;
    this.options.onPlaybackChange?.(false);
  }

  close(): void {
    if (this.closed) return;
    this.interrupt();
    this.closed = true;
    if (this.gain) {
      try {
        this.gain.disconnect();
      } catch {
        // ignore
      }
      this.gain = null;
    }
    if (this.ctx && this.ownsContext) {
      void this.ctx.close().catch(() => undefined);
    }
    this.ctx = null;
  }
}
