export const VOICE_SAMPLE_RATE = 16000;
export const DEFAULT_LIVE_FRAME_SAMPLES = 320; // 20ms at 16kHz

export type VoiceCaptureErrorCode =
  | 'permission-denied'
  | 'no-device'
  | 'device-busy'
  | 'unsupported'
  | 'unknown';

export class VoiceCaptureError extends Error {
  constructor(
    public readonly code: VoiceCaptureErrorCode,
    message?: string,
    public readonly cause?: unknown,
  ) {
    super(message || code);
    this.name = 'VoiceCaptureError';
  }
}

export function mapGetUserMediaError(err: unknown): VoiceCaptureError {
  if (err instanceof VoiceCaptureError) return err;
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name)
      : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return new VoiceCaptureError('permission-denied', undefined, err);
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return new VoiceCaptureError('no-device', undefined, err);
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return new VoiceCaptureError('device-busy', undefined, err);
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return new VoiceCaptureError('unsupported', undefined, err);
  }
  return new VoiceCaptureError('unknown', err instanceof Error ? err.message : undefined, err);
}

export async function getMicrophoneStream(): Promise<MediaStream> {
  const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
    throw new VoiceCaptureError('unsupported');
  }
  try {
    return await mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
      video: false,
    });
  } catch (err) {
    const mapped = mapGetUserMediaError(err);
    if (mapped.code === 'unsupported' && mapped.cause) {
      try {
        return await mediaDevices.getUserMedia({ audio: true, video: false });
      } catch (retryErr) {
        throw mapGetUserMediaError(retryErr);
      }
    }
    throw mapped;
  }
}

export function resampleLinear(input: Float32Array, fromRate: number, toRate = VOICE_SAMPLE_RATE): Float32Array {
  if (input.length === 0) return new Float32Array(0);
  if (!Number.isFinite(fromRate) || fromRate <= 0 || fromRate === toRate) return new Float32Array(input);
  const outLength = Math.max(1, Math.round((input.length * toRate) / fromRate));
  const out = new Float32Array(outLength);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[Math.min(idx, input.length - 1)];
    const b = input[Math.min(idx + 1, input.length - 1)];
    out[i] = a + (b - a) * frac;
  }
  return out;
}

export function float32ToPcm16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
  }
  return out;
}

export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

export function encodeWavPcm16(pcm: Int16Array, sampleRate = VOICE_SAMPLE_RATE): Uint8Array {
  const dataBytes = pcm.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);
  const bytes = new Uint8Array(buffer, 44);
  bytes.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
  return new Uint8Array(buffer);
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/^data:[^;]*;base64,/i, '').replace(/\s+/g, '');
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function int16ToBase64(pcm: Int16Array): string {
  return uint8ToBase64(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
}

export function base64Pcm16ToFloat32(base64: string): Float32Array {
  const bytes = base64ToUint8Array(base64);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.floor(bytes.byteLength / 2);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) out[i] = view.getInt16(i * 2, true) / 32768;
  return out;
}

export function encodeWavBase64(pcm: Int16Array, sampleRate = VOICE_SAMPLE_RATE): string {
  return uint8ToBase64(encodeWavPcm16(pcm, sampleRate));
}

export function concatPcm16(chunks: Int16Array[], totalLength: number): Int16Array {
  const out = new Int16Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

const WORKLET_PROCESSOR_SOURCE = `
class UgsVoiceCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel && channel.length) {
      const copy = new Float32Array(channel.length);
      copy.set(channel);
      this.port.postMessage(copy);
    }
    return true;
  }
}
registerProcessor('ugs-voice-capture', UgsVoiceCaptureProcessor);
`;

export interface MicrophoneCaptureOptions {
  stream?: MediaStream;
  mode?: 'dictation' | 'stream';
  frameSamples?: number;
  onFrame?: (frame: Int16Array) => void;
  onLevel?: (rms: number) => void;
}

type AudioContextLike = AudioContext & { webkitAudioContext?: never };

function getAudioContextCtor(): (new (contextOptions?: AudioContextOptions) => AudioContext) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: new (contextOptions?: AudioContextOptions) => AudioContext;
    webkitAudioContext?: new (contextOptions?: AudioContextOptions) => AudioContext;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

export class MicrophoneCapture {
  private stream: MediaStream | null = null;
  private ownsStream = true;
  private ctx: AudioContextLike | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioNode | null = null;
  private sink: GainNode | null = null;
  private blobUrl: string | null = null;
  private chunks: Int16Array[] = [];
  private totalSamples = 0;
  private pending = new Int16Array(2048);
  private pendingLength = 0;
  private lastLevelAt = 0;
  private running = false;
  private disposed = false;

  constructor(private readonly options: MicrophoneCaptureOptions = {}) {}

  get sampleRate(): number {
    return this.ctx?.sampleRate ?? VOICE_SAMPLE_RATE;
  }

  get durationSeconds(): number {
    return this.totalSamples / VOICE_SAMPLE_RATE;
  }

  get isRunning(): boolean {
    return this.running;
  }

  async start(existingStream?: MediaStream): Promise<void> {
    if (this.running) return;
    if (this.disposed) throw new VoiceCaptureError('unsupported', 'Capture already disposed');
    if (existingStream) {
      this.stream = existingStream;
      this.ownsStream = false;
    } else if (this.options.stream) {
      this.stream = this.options.stream;
      this.ownsStream = false;
    } else {
      this.stream = await getMicrophoneStream();
      this.ownsStream = true;
    }

    const Ctor = getAudioContextCtor();
    if (!Ctor) {
      this.stopTracksIfOwned();
      throw new VoiceCaptureError('unsupported', 'AudioContext unavailable');
    }
    try {
      const ctx = new Ctor();
      this.ctx = ctx;
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        await ctx.resume().catch(() => undefined);
      }
      const source = ctx.createMediaStreamSource(this.stream);
      this.source = source;
      const sink = ctx.createGain();
      sink.gain.value = 0;
      this.sink = sink;

      let activeNode: AudioNode | null = null;
      if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined' && typeof Blob !== 'undefined') {
        try {
          const blob = new Blob([WORKLET_PROCESSOR_SOURCE], { type: 'application/javascript' });
          this.blobUrl = URL.createObjectURL(blob);
          await ctx.audioWorklet.addModule(this.blobUrl);
          const workletNode = new AudioWorkletNode(ctx, 'ugs-voice-capture');
          workletNode.port.onmessage = (event: MessageEvent) => {
            const data = event.data as Float32Array;
            if (data && typeof data.length === 'number') this.handleSamples(data);
          };
          activeNode = workletNode;
        } catch {
          activeNode = null;
        }
      }
      if (!activeNode) {
        const scriptNode = ctx.createScriptProcessor(4096, 1, 1);
        scriptNode.onaudioprocess = (event: AudioProcessingEvent) => {
          this.handleSamples(event.inputBuffer.getChannelData(0));
        };
        activeNode = scriptNode;
      }
      this.node = activeNode;
      source.connect(activeNode);
      activeNode.connect(sink);
      sink.connect(ctx.destination);
      this.running = true;
    } catch (err) {
      this.disposeGraph();
      this.stopTracksIfOwned();
      throw mapGetUserMediaError(err);
    }
  }

  private handleSamples(input: Float32Array): void {
    if (!this.running) return;
    const now = Date.now();
    if (this.options.onLevel && now - this.lastLevelAt >= 60) {
      this.lastLevelAt = now;
      this.options.onLevel(computeRms(input));
    }
    const resampled = resampleLinear(input, this.ctx?.sampleRate ?? VOICE_SAMPLE_RATE, VOICE_SAMPLE_RATE);
    const pcm = float32ToPcm16(resampled);
    if (this.options.mode !== 'stream') {
      this.chunks.push(pcm);
      this.totalSamples += pcm.length;
    }
    if (this.options.onFrame) {
      const frameSamples = this.options.frameSamples ?? DEFAULT_LIVE_FRAME_SAMPLES;
      let offset = 0;
      while (offset < pcm.length) {
        const take = Math.min(frameSamples - this.pendingLength, pcm.length - offset);
        this.pending.set(pcm.subarray(offset, offset + take), this.pendingLength);
        this.pendingLength += take;
        offset += take;
        if (this.pendingLength === frameSamples) {
          const frame = this.pending.slice(0, frameSamples);
          this.pendingLength = 0;
          try {
            this.options.onFrame(frame);
          } catch (err) {
            console.error('[voice] onFrame callback failed', err);
          }
        }
      }
    }
  }

  stop(): Uint8Array {
    this.flushPendingTail();
    const pcm = concatPcm16(this.chunks, this.totalSamples);
    this.chunks = [];
    this.totalSamples = 0;
    this.cleanup();
    return encodeWavPcm16(pcm, VOICE_SAMPLE_RATE);
  }

  cancel(): void {
    this.chunks = [];
    this.totalSamples = 0;
    this.pendingLength = 0;
    this.cleanup();
  }

  private flushPendingTail(): void {
    if (this.options.mode === 'stream' && this.options.onFrame && this.pendingLength > 0) {
      const tail = this.pending.slice(0, this.pendingLength);
      this.pendingLength = 0;
      try {
        this.options.onFrame(tail);
      } catch {
        // best-effort tail delivery during shutdown
      }
    }
  }

  private cleanup(): void {
    if (!this.disposed) {
      this.disposeGraph();
      this.stopTracksIfOwned();
      this.disposed = true;
    }
    this.running = false;
  }

  private stopTracksIfOwned(): void {
    if (this.ownsStream && this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore track stop errors
        }
      }
    }
    this.stream = null;
  }

  private disposeGraph(): void {
    try {
      this.source?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.node?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.sink?.disconnect();
    } catch {
      // ignore
    }
    const node = this.node as AudioWorkletNode | ScriptProcessorNode | null;
    if (node && 'port' in node && node.port) {
      try {
        node.port.onmessage = null;
        node.port.close();
      } catch {
        // ignore
      }
    }
    if (node && 'onaudioprocess' in node) {
      (node as ScriptProcessorNode).onaudioprocess = null;
    }
    if (this.ctx && typeof this.ctx.close === 'function') {
      void this.ctx.close().catch(() => undefined);
    }
    if (this.blobUrl) {
      try {
        URL.revokeObjectURL(this.blobUrl);
      } catch {
        // ignore
      }
    }
    this.source = null;
    this.node = null;
    this.sink = null;
    this.ctx = null;
    this.blobUrl = null;
    this.running = false;
  }
}
