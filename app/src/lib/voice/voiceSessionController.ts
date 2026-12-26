import { create } from 'zustand';
import type { Provider } from '@/lib/apiConfig';
import type { tauriFetch } from '@/lib/tauri';
import type { VoiceInputAdapterKind, VoiceLiveAdapterKind } from '@/lib/voiceCapabilities';
import { MicrophoneCapture, VoiceCaptureError } from './audioCapture';
import { VoiceTranscribeError, transcribeVoice } from './dictationClient';
import {
  GeminiLiveSession,
  type GeminiLiveSessionOptions,
} from './geminiLiveSession';
import type {
  LiveSession,
  LiveSessionCallbacks,
  LiveSnapshot,
  VoiceHistoryItem,
} from './liveTypes';
import { OpenAiLiveSession, type OpenAiLiveSessionOptions } from './openaiLiveSession';

export type DictationStatus = 'idle' | 'recording' | 'transcribing' | 'error' | 'empty';

export interface DictationUiState {
  status: DictationStatus;
  elapsedMs: number;
  transcribeElapsedMs: number;
  level: number;
  maxSeconds: number;
  errorCode: string;
  errorDetail: string;
  slowNotice: boolean;
}

const INITIAL_DICTATION: DictationUiState = {
  status: 'idle',
  elapsedMs: 0,
  transcribeElapsedMs: 0,
  level: 0,
  maxSeconds: 120,
  errorCode: '',
  errorDetail: '',
  slowNotice: false,
};

const INITIAL_LIVE: LiveSnapshot = {
  active: false,
  phase: 'listening',
  muted: false,
  userCaption: '',
  assistantCaption: '',
  lastUserText: '',
  lastAssistantText: '',
  model: '',
  errorMessage: undefined,
};

interface VoiceUiStore {
  dictation: DictationUiState;
  live: LiveSnapshot;
  setDictation: (patch: Partial<DictationUiState>) => void;
  setLive: (patch: Partial<LiveSnapshot>) => void;
}

export const useVoiceUiStore = create<VoiceUiStore>((set) => ({
  dictation: INITIAL_DICTATION,
  live: INITIAL_LIVE,
  setDictation: (patch) => set((s) => ({ dictation: { ...s.dictation, ...patch } })),
  setLive: (patch) => set((s) => ({ live: { ...s.live, ...patch } })),
}));

export interface DictationStartContext {
  provider: Provider;
  model: string;
  adapter: VoiceInputAdapterKind;
  maxSeconds: number;
  onInsertText: (text: string) => void;
  fetchImpl?: typeof tauriFetch;
}

export interface LiveStartContext {
  adapter: VoiceLiveAdapterKind;
  provider: Provider;
  model: string;
  voice?: string;
  instructions: string;
  history?: VoiceHistoryItem[];
  signalingUrl?: string;
  onPersistTurn: (userText: string, assistantText: string) => void;
  createPeerConnection?: () => RTCPeerConnection;
  fetchImpl?: typeof tauriFetch;
  createWebSocket?: (url: string) => WebSocket;
  getUserMedia?: () => Promise<MediaStream>;
}

let activeCapture: MicrophoneCapture | null = null;
let currentCaptureStart: Promise<void> | null = null;
let dictationAbort: AbortController | null = null;
let dictationInterval: ReturnType<typeof setInterval> | null = null;
let dictationSlowTimer: ReturnType<typeof setTimeout> | null = null;
let dictationEmptyTimer: ReturnType<typeof setTimeout> | null = null;
let dictationGen = 0;
let lastDictationWav: Uint8Array | null = null;
let lastDictationCtx: DictationStartContext | null = null;
let lastDictationFailedStage: 'capture' | 'transcribe' = 'capture';

let activeLiveSession: LiveSession | null = null;
let liveGen = 0;
let beforeUnloadInstalled = false;

function ensureBeforeUnloadListener(): void {
  if (beforeUnloadInstalled || typeof window === 'undefined') return;
  beforeUnloadInstalled = true;
  window.addEventListener('beforeunload', () => {
    cancelDictation();
    forceStopLiveInternal();
  });
}

function clearDictationTimers(): void {
  if (dictationInterval) {
    clearInterval(dictationInterval);
    dictationInterval = null;
  }
  if (dictationSlowTimer) {
    clearTimeout(dictationSlowTimer);
    dictationSlowTimer = null;
  }
}

function clearEmptyTimer(): void {
  if (dictationEmptyTimer) {
    clearTimeout(dictationEmptyTimer);
    dictationEmptyTimer = null;
  }
}

function captureErrorCode(err: unknown): string {
  if (err instanceof VoiceCaptureError) return err.code;
  return 'unknown';
}

function transcribeErrorCode(err: unknown): string {
  if (err instanceof VoiceTranscribeError) return err.code;
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : '';
  return name === 'AbortError' ? 'aborted' : 'network';
}

export function toggleDictation(ctx: DictationStartContext): void {
  const { status } = useVoiceUiStore.getState().dictation;
  if (status === 'recording') {
    void finishDictation();
    return;
  }
  if (status === 'transcribing') {
    cancelDictation();
    return;
  }
  void startDictation(ctx);
}

export async function startDictation(ctx: DictationStartContext): Promise<void> {
  ensureBeforeUnloadListener();
  clearEmptyTimer();
  if (activeLiveSession || useVoiceUiStore.getState().live.active) {
    forceStopLiveInternal();
  }
  cancelDictationInternal();

  const gen = ++dictationGen;
  const capture = new MicrophoneCapture({
    mode: 'dictation',
    onLevel: (rms) => {
      if (gen === dictationGen) {
        useVoiceUiStore.getState().setDictation({ level: Math.min(1, rms * 5) });
      }
    },
  });
  activeCapture = capture;
  lastDictationCtx = ctx;
  lastDictationWav = null;

  useVoiceUiStore.getState().setDictation({
    ...INITIAL_DICTATION,
    status: 'recording',
    maxSeconds: ctx.maxSeconds,
  });

  const startPromise = capture.start();
  currentCaptureStart = startPromise;
  try {
    await startPromise;
  } catch (err) {
    if (gen !== dictationGen) return;
    lastDictationFailedStage = 'capture';
    lastDictationWav = null;
    if (activeCapture === capture) activeCapture = null;
    useVoiceUiStore.getState().setDictation({
      status: 'error',
      errorCode: captureErrorCode(err),
      errorDetail: err instanceof Error ? err.message : String(err ?? ''),
      level: 0,
    });
    return;
  } finally {
    if (currentCaptureStart === startPromise) currentCaptureStart = null;
  }

  if (gen !== dictationGen || activeCapture !== capture) return;

  const startedAt = Date.now();
  dictationInterval = setInterval(() => {
    if (gen !== dictationGen) return;
    const elapsedMs = Date.now() - startedAt;
    useVoiceUiStore.getState().setDictation({ elapsedMs });
    if (elapsedMs >= ctx.maxSeconds * 1000) {
      void finishDictation();
    }
  }, 200);
}

export async function finishDictation(): Promise<void> {
  const state = useVoiceUiStore.getState();
  if (state.dictation.status !== 'recording') return;

  const gen = ++dictationGen;
  clearDictationTimers();
  const capture = activeCapture;
  activeCapture = null;
  if (currentCaptureStart) {
    await currentCaptureStart.catch(() => undefined);
  }
  if (gen !== dictationGen) return;

  const wavBytes = capture ? capture.stop() : new Uint8Array(44);
  lastDictationWav = wavBytes;
  const pcmBytes = Math.max(0, wavBytes.byteLength - 44);
  const durationSeconds = pcmBytes / 2 / 16000;
  if (durationSeconds < 0.4 || !lastDictationCtx) {
    useVoiceUiStore.getState().setDictation({ ...INITIAL_DICTATION });
    return;
  }
  await runDictationTranscribe(gen);
}

export async function retryDictation(): Promise<void> {
  if (!lastDictationCtx) {
    resetDictationUi();
    return;
  }
  if (lastDictationFailedStage === 'capture' || !lastDictationWav) {
    await startDictation(lastDictationCtx);
    return;
  }
  clearEmptyTimer();
  const gen = ++dictationGen;
  await runDictationTranscribe(gen);
}

async function runDictationTranscribe(gen: number): Promise<void> {
  const ctx = lastDictationCtx;
  const wavBytes = lastDictationWav;
  if (!ctx || !wavBytes) return;

  dictationAbort?.abort();
  const abort = new AbortController();
  dictationAbort = abort;
  const transcribeStart = Date.now();

  useVoiceUiStore.getState().setDictation({
    status: 'transcribing',
    errorCode: '',
    errorDetail: '',
    level: 0,
    slowNotice: false,
    transcribeElapsedMs: 0,
  });

  clearDictationTimers();
  dictationInterval = setInterval(() => {
    if (gen !== dictationGen || abort.signal.aborted) return;
    useVoiceUiStore.getState().setDictation({
      transcribeElapsedMs: Date.now() - transcribeStart,
    });
  }, 250);
  dictationSlowTimer = setTimeout(() => {
    if (gen === dictationGen && !abort.signal.aborted) {
      useVoiceUiStore.getState().setDictation({ slowNotice: true });
    }
  }, 15000);

  try {
    const text = await transcribeVoice({
      adapter: ctx.adapter,
      provider: ctx.provider,
      model: ctx.model,
      wavBytes,
      signal: abort.signal,
      fetchImpl: ctx.fetchImpl,
    });
    clearDictationTimers();
    if (abort.signal.aborted || gen !== dictationGen) return;
    if (!text.trim()) {
      useVoiceUiStore.getState().setDictation({ status: 'empty' });
      dictationEmptyTimer = setTimeout(() => {
        dictationEmptyTimer = null;
        if (gen === dictationGen) {
          useVoiceUiStore.getState().setDictation({ ...INITIAL_DICTATION });
        }
      }, 4000);
      return;
    }
    ctx.onInsertText(text);
    useVoiceUiStore.getState().setDictation({ ...INITIAL_DICTATION });
  } catch (err) {
    clearDictationTimers();
    if (abort.signal.aborted || gen !== dictationGen) return;
    const code = transcribeErrorCode(err);
    if (code === 'aborted') {
      useVoiceUiStore.getState().setDictation({ ...INITIAL_DICTATION });
      return;
    }
    lastDictationFailedStage = 'transcribe';
    useVoiceUiStore.getState().setDictation({
      status: 'error',
      errorCode: code,
      errorDetail: err instanceof Error ? err.message.slice(0, 240) : String(err ?? '').slice(0, 240),
    });
  }
}

export function cancelDictation(): void {
  cancelDictationInternal();
}

function cancelDictationInternal(): void {
  dictationGen += 1;
  clearDictationTimers();
  clearEmptyTimer();
  dictationAbort?.abort();
  dictationAbort = null;
  activeCapture?.cancel();
  activeCapture = null;
  currentCaptureStart = null;
  useVoiceUiStore.getState().setDictation({ ...INITIAL_DICTATION });
}

export function resetDictationUi(): void {
  cancelDictationInternal();
}

function buildLiveSession(ctx: LiveStartContext, callbacks: LiveSessionCallbacks): LiveSession {
  if (ctx.adapter === 'openai-gpt-live-webrtc') {
    const opts: OpenAiLiveSessionOptions = {
      model: ctx.model,
      apiKey: ctx.provider.apiKey,
      voice: ctx.voice,
      instructions: ctx.instructions,
      history: ctx.history,
      signalingUrl: ctx.signalingUrl,
      callbacks,
      createPeerConnection: ctx.createPeerConnection,
      fetchImpl: ctx.fetchImpl,
      getUserMedia: ctx.getUserMedia,
    };
    return new OpenAiLiveSession(opts);
  }
  const opts: GeminiLiveSessionOptions = {
    model: ctx.model,
    apiKey: ctx.provider.apiKey,
    baseUrl: ctx.provider.baseUrl,
    voice: ctx.voice,
    instructions: ctx.instructions,
    history: ctx.history,
    callbacks,
    createWebSocket: ctx.createWebSocket,
    getUserMedia: ctx.getUserMedia,
  };
  return new GeminiLiveSession(opts);
}

export async function startLive(ctx: LiveStartContext): Promise<void> {
  ensureBeforeUnloadListener();
  cancelDictationInternal();

  if (activeLiveSession) {
    const previous = activeLiveSession;
    activeLiveSession = null;
    void previous.stop();
  }
  const token = ++liveGen;

  useVoiceUiStore.getState().setLive({
    ...INITIAL_LIVE,
    active: true,
    phase: 'connecting',
    model: ctx.model,
  });

  const callbacks: LiveSessionCallbacks = {
    onSnapshot: (snapshot) => {
      if (token !== liveGen) return;
      useVoiceUiStore.getState().setLive(snapshot);
      if (!snapshot.active) activeLiveSession = null;
    },
    onTurn: (userText, assistantText) => {
      try {
        ctx.onPersistTurn(userText, assistantText);
      } catch (err) {
        console.error('[voice] failed to persist voice transcript turn', err);
      }
    },
    onEnded: () => {
      if (token === liveGen) activeLiveSession = null;
    },
  };

  const session = buildLiveSession(ctx, callbacks);
  activeLiveSession = session;
  await session.start();
}

export function toggleLiveMute(): void {
  const live = useVoiceUiStore.getState().live;
  if (!live.active || live.phase === 'error' || !activeLiveSession) return;
  activeLiveSession.setMuted(!live.muted);
}

export function stopLive(options: { force?: boolean } = {}): void {
  const session = activeLiveSession;
  if (!session) {
    if (useVoiceUiStore.getState().live.active) {
      useVoiceUiStore.getState().setLive({ active: false, phase: 'listening' });
    }
    return;
  }
  if (options.force) {
    forceStopLiveInternal();
    return;
  }
  void session.stop();
}

function forceStopLiveInternal(): void {
  liveGen += 1;
  const session = activeLiveSession;
  activeLiveSession = null;
  if (session) {
    void session.stop();
    void session.stop();
  }
  useVoiceUiStore.getState().setLive({ active: false, phase: 'listening' });
}

export function stopAllVoice(): void {
  cancelDictationInternal();
  forceStopLiveInternal();
}

export function isVoiceRecordingOrLive(): boolean {
  const { dictation, live } = useVoiceUiStore.getState();
  return dictation.status === 'recording' || dictation.status === 'transcribing' || live.active;
}
