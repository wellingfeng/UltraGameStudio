import {
  MicrophoneCapture,
  getMicrophoneStream,
  int16ToBase64,
  type MicrophoneCaptureOptions,
} from './audioCapture';
import type {
  LiveSession,
  LiveSessionCallbacks,
  LiveSnapshot,
  VoiceHistoryItem,
} from './liveTypes';
import { PcmPlayer } from './pcmPlayer';
import { VoiceTurnGrouper } from './turnGrouper';

export const DEFAULT_GEMINI_BIDI_WS_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export function geminiBidiWsUrl(baseUrl: string | undefined, apiKey: string): string {
  let wsBase = DEFAULT_GEMINI_BIDI_WS_BASE;
  const raw = baseUrl?.trim();
  if (raw) {
    try {
      const u = new URL(raw);
      if (u.hostname.toLowerCase() !== 'generativelanguage.googleapis.com') {
        const proto = u.protocol === 'http:' ? 'ws:' : 'wss:';
        const pathPrefix = u.pathname.replace(/\/+$/, '').replace(/\/v1(beta)?(\/openai)?$/i, '');
        wsBase = `${proto}//${u.host}${pathPrefix}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent`;
      }
    } catch {
      // fall back to official endpoint
    }
  }
  return `${wsBase}?key=${encodeURIComponent(apiKey.trim())}`;
}

export function buildGeminiSetupMessage(options: {
  model: string;
  voice?: string;
  instructions: string;
}): Record<string, unknown> {
  const modelId = options.model.trim().replace(/^models\//i, '');
  const generationConfig: Record<string, unknown> = { responseModalities: ['AUDIO'] };
  const voiceName = options.voice?.trim();
  if (voiceName) {
    generationConfig.speechConfig = {
      voiceConfig: { prebuiltVoiceConfig: { voiceName } },
    };
  }
  return {
    setup: {
      model: `models/${modelId}`,
      generationConfig,
      systemInstruction: { parts: [{ text: options.instructions }] },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    },
  };
}

export function buildGeminiClientContentTurns(history: VoiceHistoryItem[]): Array<{
  role: 'user' | 'model';
  parts: Array<{ text: string }>;
}> {
  return history
    .filter((item) => item.text.trim())
    .slice(-16)
    .map((item) => ({
      role: item.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: item.text.trim().slice(0, 300) }],
    }));
}

export interface GeminiLiveSessionOptions {
  model: string;
  apiKey: string;
  baseUrl?: string;
  voice?: string;
  instructions: string;
  history?: VoiceHistoryItem[];
  callbacks: LiveSessionCallbacks;
  createWebSocket?: (url: string) => WebSocket;
  captureFactory?: (options: MicrophoneCaptureOptions) => MicrophoneCapture;
  player?: PcmPlayer;
  getUserMedia?: () => Promise<MediaStream>;
}

interface GeminiServerMessage {
  setupComplete?: unknown;
  goAway?: unknown;
  error?: { message?: string };
  serverContent?: {
    modelTurn?: { parts?: Array<{ inlineData?: { data?: string } }> };
    inputTranscription?: { text?: string };
    outputTranscription?: { text?: string };
    interrupted?: boolean;
    turnComplete?: boolean;
    interactionStatus?: string;
  };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err ?? 'Unknown error');
}

export class GeminiLiveSession implements LiveSession {
  private micStream: MediaStream | null = null;
  private capture: MicrophoneCapture | null = null;
  private player: PcmPlayer;
  private ws: WebSocket | null = null;
  private grouper: VoiceTurnGrouper;

  private started = false;
  private finished = false;
  private closingRequested = false;
  private setupComplete = false;
  private muted = false;
  private phase: LiveSnapshot['phase'] = 'connecting';
  private userCaption = '';
  private assistantCaption = '';
  private lastUserText = '';
  private lastAssistantText = '';
  private errorMessage: string | undefined;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private epochWallMs = Date.now();
  private sessionHistory: VoiceHistoryItem[];
  private stopPromise: Promise<void> | null = null;

  constructor(private readonly options: GeminiLiveSessionOptions) {
    this.player = options.player ?? new PcmPlayer({ sampleRate: 24000 });
    this.sessionHistory = (options.history ?? []).map((item) => ({ ...item }));
    this.grouper = new VoiceTurnGrouper(
      ({ userText, assistantText }) => {
        if (userText) this.lastUserText = userText;
        if (assistantText) this.lastAssistantText = assistantText;
        if (userText) this.sessionHistory.push({ role: 'user', text: userText });
        if (assistantText) this.sessionHistory.push({ role: 'assistant', text: assistantText });
        this.options.callbacks.onTurn(userText, assistantText);
      },
      (turn) => {
        if (turn.userText) this.userCaption = turn.userText;
        if (turn.assistantText) this.assistantCaption = turn.assistantText;
        this.emitSnapshot();
      },
      { manualFlushOnly: true },
    );
  }

  isActive(): boolean {
    return this.started && !this.finished;
  }

  private sessionMs(): number {
    return Math.max(0, Date.now() - this.epochWallMs);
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
      errorMessage: this.errorMessage,
    };
    this.options.callbacks.onSnapshot(snapshot);
  }

  async start(): Promise<void> {
    if (this.started || this.finished) return;
    this.started = true;
    this.epochWallMs = Date.now();
    this.emitSnapshot();

    try {
      const micStream = this.options.getUserMedia
        ? await this.options.getUserMedia()
        : await getMicrophoneStream();
      if (this.finished || this.closingRequested) {
        for (const track of micStream.getTracks()) track.stop();
        return;
      }
      this.micStream = micStream;
      const captureFactory =
        this.options.captureFactory ?? ((opts: MicrophoneCaptureOptions) => new MicrophoneCapture(opts));
      this.capture = captureFactory({
        mode: 'stream',
        stream: micStream,
        onFrame: (frame) => this.sendAudioFrame(frame),
      });
      await this.capture.start(micStream);
      if (this.finished || this.closingRequested) return;
      this.openSocket();
    } catch (err) {
      this.fail(errorText(err));
    }
  }

  private openSocket(): void {
    if (this.finished || this.closingRequested) return;
    const url = geminiBidiWsUrl(this.options.baseUrl, this.options.apiKey);
    const ws = this.options.createWebSocket
      ? this.options.createWebSocket(url)
      : new WebSocket(url);
    this.ws = ws;
    this.setupComplete = false;

    ws.onopen = () => {
      if (this.ws !== ws || this.finished || this.closingRequested) return;
      try {
        ws.send(
          JSON.stringify(
            buildGeminiSetupMessage({
              model: this.options.model,
              voice: this.options.voice,
              instructions: this.options.instructions,
            }),
          ),
        );
      } catch (err) {
        this.fail(errorText(err));
      }
    };

    ws.onmessage = (event: MessageEvent) => {
      if (this.ws !== ws || this.finished) return;
      const raw = event.data;
      if (typeof raw === 'string') {
        this.handleServerPayload(raw);
      } else if (raw instanceof ArrayBuffer) {
        this.handleServerPayload(new TextDecoder().decode(raw));
      } else if (typeof Blob !== 'undefined' && raw instanceof Blob) {
        void raw.text().then((text) => {
          if (this.ws === ws && !this.finished) this.handleServerPayload(text);
        });
      }
    };

    ws.onerror = () => {
      // The subsequent close event drives reconnect or terminal failure.
    };

    ws.onclose = (event: CloseEvent) => {
      if (this.ws !== ws || this.finished || this.closingRequested) return;
      this.ws = null;
      this.setupComplete = false;
      this.grouper.flush();
      if (event.code === 1007 || (event.code === 1008 && Boolean(event.reason?.trim()))) {
        const reason = event.reason ? `${event.reason} ` : '';
        this.fail(`${reason}WebSocket closed (${event.code})`.trim());
        return;
      }
      if (this.reconnectAttempts < 2) {
        this.reconnectAttempts += 1;
        this.phase = 'connecting';
        this.emitSnapshot();
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          this.openSocket();
        }, 600);
      } else {
        const reason = event.reason ? `${event.reason} ` : '';
        this.fail(`${reason}WebSocket disconnected (${event.code || 1006})`.trim());
      }
    };
  }

  private handleServerPayload(raw: string): void {
    let msg: GeminiServerMessage;
    try {
      msg = JSON.parse(raw) as GeminiServerMessage;
    } catch {
      return;
    }

    if (msg.error?.message) {
      this.fail(msg.error.message);
      return;
    }

    if ('setupComplete' in msg) {
      this.setupComplete = true;
      this.reconnectAttempts = 0;
      const historyTurns = buildGeminiClientContentTurns(this.sessionHistory);
      if (historyTurns.length > 0) {
        this.sendJson({
          clientContent: { turns: historyTurns, turnComplete: false },
        });
      }
      if (this.phase !== 'closing') this.phase = 'listening';
      this.emitSnapshot();
      return;
    }

    if (msg.goAway !== undefined) {
      const current = this.ws;
      this.ws = null;
      this.setupComplete = false;
      try {
        current?.close();
      } catch {
        // ignore
      }
      this.grouper.flush();
      if (this.reconnectAttempts < 2) {
        this.reconnectAttempts += 1;
        this.phase = 'connecting';
        this.emitSnapshot();
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          this.openSocket();
        }, 300);
      } else {
        this.fail('Gemini Live session closed by server (goAway)');
      }
      return;
    }

    const sc = msg.serverContent;
    if (!sc || this.closingRequested) return;

    if (sc.interrupted) {
      this.player.interrupt();
      this.grouper.flush();
      if (this.phase !== 'closing') this.phase = 'listening';
      this.emitSnapshot();
      return;
    }

    const audioParts = sc.modelTurn?.parts ?? [];
    let hasAudio = false;
    for (const part of audioParts) {
      const data = part.inlineData?.data;
      if (data) {
        this.player.enqueueBase64(data);
        hasAudio = true;
      }
    }
    if (hasAudio && this.phase !== 'closing') {
      this.phase = 'speaking';
    }

    const inputText = sc.inputTranscription?.text;
    if (inputText) {
      const ms = this.sessionMs();
      this.grouper.pushInput(inputText, ms, ms + inputText.length * 30);
      if (this.phase !== 'speaking' && this.phase !== 'closing') this.phase = 'listening';
    }
    const outputText = sc.outputTranscription?.text;
    if (outputText) {
      const ms = this.sessionMs();
      this.grouper.pushOutput(outputText, ms, ms + outputText.length * 30);
      if (this.phase !== 'closing') this.phase = 'speaking';
    }

    if (sc.turnComplete && sc.interactionStatus !== 'IN_PROGRESS') {
      this.grouper.flush();
      if (this.phase !== 'closing') this.phase = 'listening';
    }

    this.emitSnapshot();
  }

  private sendAudioFrame(frame: Int16Array): void {
    if (this.finished || this.closingRequested || !this.setupComplete) return;
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return;
    const samples = this.muted ? new Int16Array(frame.length) : frame;
    this.sendJson({
      realtimeInput: {
        audio: {
          data: int16ToBase64(samples),
          mimeType: 'audio/pcm;rate=16000',
        },
      },
    });
  }

  private sendJson(payload: unknown): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // ignore transient send errors; onclose handles recovery
    }
  }

  setMuted(muted: boolean): void {
    if (this.finished) return;
    this.muted = muted;
    this.emitSnapshot();
  }

  stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.closingRequested = true;
    if (!this.finished) {
      this.phase = 'closing';
      this.grouper.flush();
      this.emitSnapshot();
    }
    this.stopPromise = Promise.resolve().then(() => {
      this.teardown();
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
    });
    return this.stopPromise;
  }

  private teardown(): void {
    this.capture?.cancel();
    this.capture = null;
    this.player.close();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close(1000, 'Done');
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
  }

  private markFinishedOnly(): void {
    this.finished = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private fail(message: string): void {
    if (this.finished) return;
    this.teardown();
    this.markFinishedOnly();
    this.errorMessage = message;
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
