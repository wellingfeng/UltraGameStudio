import {
  GEMINI_API_BASE_URL,
  getProviderRuntimeInfo,
  providerTransport,
  usesGeminiGoogleAccount,
  usesGrokAccount,
  usesMiniMaxLogin,
  type Provider,
} from '@/lib/apiConfig';
import { getCachedModels, providerModelCacheKey, providerModelOptions } from '@/lib/modelLists';
import type { VoiceChatModelPolicy, VoiceModelOverride } from '@/lib/voice/voiceSettings';

export type VoiceInputAdapterKind =
  | 'openai-responses-audio'
  | 'openai-chat-audio'
  | 'gemini-generate-audio';

export type VoiceLiveAdapterKind =
  | 'openai-gpt-live-webrtc'
  | 'gemini-bidi-live-ws';

export interface VoiceCapabilities {
  showInput: boolean;
  showLive: boolean;
  inputAdapter?: VoiceInputAdapterKind;
  liveAdapter?: VoiceLiveAdapterKind;
  resolvedInputModel?: string;
  resolvedLiveModel?: string;
  isOfficialHost: boolean;
  reason?: string;
}

export interface VoiceCapabilityInput {
  provider?: Provider | null;
  model?: string;
  generationMode?: string | null;
  isChatLayout: boolean;
  isRemoteRunner?: boolean;
  allowCustomGateway?: boolean;
  voiceChatModelPolicy?: VoiceChatModelPolicy;
  override?: VoiceModelOverride;
  availableModels?: string[];
  hasFetchedModelList?: boolean;
}

export const GEMINI_AUDIO_INPUT_MODELS = ['gemini-helium'] as const;
export const GEMINI_LIVE_MODELS = ['gemini-live-1', 'gemini-4-live'] as const;
export const DEFAULT_OPENAI_LIVE_MODEL = 'gpt-live-1.2';
export const DEFAULT_GEMINI_LIVE_MODEL = 'gemini-live-1';

const NON_INPUT_MODEL_RE =
  /transcribe|whisper|tts|translate|translation|embedding|rerank|moderation/i;
const NON_LIVE_CURRENT_MODEL_RE =
  /transcribe|whisper|tts|translate|translation|duplex|embedding|rerank|moderation|image|realtime/i;

const EMPTY_CAPABILITIES: VoiceCapabilities = {
  showInput: false,
  showLive: false,
  isOfficialHost: false,
};

function hidden(reason: string, isOfficialHost = false): VoiceCapabilities {
  return { ...EMPTY_CAPABILITIES, isOfficialHost, reason };
}

export function isOpenAiLiveModel(model: string): boolean {
  const id = model.trim().toLowerCase();
  if (NON_INPUT_MODEL_RE.test(id) || id.includes('duplex') || id.includes('realtime')) {
    return false;
  }
  return /^gpt-live-\d+\.\d+(?:-\d{4}-\d{2}-\d{2})?$/.test(id);
}

export function isGeminiLiveModel(model: string): boolean {
  const id = model.trim().toLowerCase();
  return id === 'gemini-live-1' || id === 'gemini-4-live';
}

export function matchOpenAiInputAdapter(model: string): VoiceInputAdapterKind | undefined {
  const id = model.trim().toLowerCase();
  if (NON_INPUT_MODEL_RE.test(id)) return undefined;
  if (/^gpt-6\.3-astra(?:-\d{4}-\d{2}-\d{2})?$/.test(id)) {
    return 'openai-responses-audio';
  }
  if (/^gpt-audio-(?!mini)\d+(?:\.\d+)?(?:-\d{4}-\d{2}-\d{2})?$/.test(id)) {
    return 'openai-chat-audio';
  }
  return undefined;
}

export function matchGeminiInputAdapter(model: string): VoiceInputAdapterKind | undefined {
  const id = model.trim().toLowerCase();
  if (NON_INPUT_MODEL_RE.test(id)) return undefined;
  if (GEMINI_AUDIO_INPUT_MODELS.some((name) => name === id)) {
    return 'gemini-generate-audio';
  }
  return undefined;
}

function compareLiveVersionDesc(a: string, b: string): number {
  const pa = a.match(/^gpt-live-(\d+)\.(\d+)/i);
  const pb = b.match(/^gpt-live-(\d+)\.(\d+)/i);
  if (pa && pb) {
    const major = Number(pb[1]) - Number(pa[1]);
    if (major !== 0) return major;
    const minor = Number(pb[2]) - Number(pa[2]);
    if (minor !== 0) return minor;
  }
  return a.length - b.length;
}

function resolveOpenAiFamilyLiveModel(
  currentModel: string,
  availableModels: string[],
  hasFetchedModelList: boolean,
  isOfficialHost: boolean,
): string | undefined {
  if (isOpenAiLiveModel(currentModel)) return currentModel;
  const fromList = availableModels.filter(isOpenAiLiveModel).sort(compareLiveVersionDesc);
  if (fromList.length > 0) return fromList[0];
  if (!isOfficialHost) {
    // Custom gateways must explicitly expose a supported Live model in their
    // model list (or have the current model itself be one); never guess a slug.
    return undefined;
  }
  if (hasFetchedModelList && availableModels.length > 0) {
    return DEFAULT_OPENAI_LIVE_MODEL;
  }
  return DEFAULT_OPENAI_LIVE_MODEL;
}

function resolveGeminiFamilyLiveModel(
  currentModel: string,
  availableModels: string[],
  isOfficialHost: boolean,
): string | undefined {
  if (isGeminiLiveModel(currentModel)) return currentModel;
  const lowerSet = new Set(availableModels.map((m) => m.trim().toLowerCase()));
  for (const candidate of GEMINI_LIVE_MODELS) {
    if (lowerSet.has(candidate)) return candidate;
  }
  if (!isOfficialHost) return undefined;
  return DEFAULT_GEMINI_LIVE_MODEL;
}

function resolveEffectiveBaseUrl(provider: Provider): string {
  const raw = provider.baseUrl.trim();
  if (raw) return raw;
  if (provider.kind === 'gemini') return GEMINI_API_BASE_URL;
  if (provider.kind !== 'anthropic') return 'https://api.openai.com/v1';
  return '';
}

export function evaluateVoiceCapabilities(input: VoiceCapabilityInput): VoiceCapabilities {
  const {
    provider,
    generationMode,
    isChatLayout,
    isRemoteRunner,
    allowCustomGateway = false,
    voiceChatModelPolicy = 'family-native',
    override,
  } = input;

  if (!isChatLayout) return hidden('not-chat-layout');
  if (generationMode) return hidden('generation-mode', false);
  if (isRemoteRunner) return hidden('remote-runner');
  if (!provider) return hidden('no-provider');
  if (
    usesGeminiGoogleAccount(provider) ||
    usesGrokAccount(provider) ||
    usesMiniMaxLogin(provider)
  ) {
    return hidden('account-oauth');
  }

  const runtime = getProviderRuntimeInfo(provider);
  if (runtime.status !== 'direct' || !runtime.hasApiKey || !provider.apiKey.trim()) {
    return hidden('not-direct-or-missing-key');
  }

  const requestedModel = (input.model ?? '').trim();
  const resolvedModel =
    requestedModel && requestedModel !== 'default' && requestedModel !== 'auto'
      ? requestedModel
      : (provider.model ?? '').trim();
  if (!resolvedModel || resolvedModel === 'default' || resolvedModel === 'auto') {
    return hidden('unresolved-model');
  }

  const baseUrl = resolveEffectiveBaseUrl(provider);
  let hostname = '';
  try {
    hostname = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return hidden('invalid-base-url');
  }

  const transport = providerTransport(provider);
  let family: 'openai' | 'gemini' | null = null;
  let isOfficialHost = false;
  if (provider.kind === 'gemini' && transport === 'openai-compatible') {
    family = 'gemini';
    isOfficialHost = hostname === 'generativelanguage.googleapis.com';
  } else if (
    provider.kind !== 'anthropic' &&
    provider.kind !== 'gemini' &&
    transport === 'openai-compatible'
  ) {
    family = 'openai';
    isOfficialHost = hostname === 'api.openai.com';
  }

  if (!family) return hidden('unsupported-provider-kind');
  if (!isOfficialHost && !allowCustomGateway) {
    return hidden('custom-gateway-disabled', false);
  }

  const availableModels = input.availableModels ?? providerModelOptions(provider);
  const hasFetchedModelList =
    input.hasFetchedModelList ??
    (providerModelCacheKey(provider)
      ? (getCachedModels(providerModelCacheKey(provider))?.models?.length ?? 0) > 0
      : false);

  const inputAdapter = family === 'openai'
    ? matchOpenAiInputAdapter(resolvedModel)
    : matchGeminiInputAdapter(resolvedModel);

  let showInput = Boolean(inputAdapter);
  if (override?.input === false) showInput = false;
  else if (override?.input === true) showInput = true;
  const effectiveInputAdapter = showInput
    ? inputAdapter ?? (family === 'openai' ? 'openai-responses-audio' : 'gemini-generate-audio')
    : undefined;

  const currentIsLive =
    family === 'openai' ? isOpenAiLiveModel(resolvedModel) : isGeminiLiveModel(resolvedModel);
  const familyLiveModel =
    family === 'openai'
      ? resolveOpenAiFamilyLiveModel(resolvedModel, availableModels, hasFetchedModelList, isOfficialHost)
      : resolveGeminiFamilyLiveModel(resolvedModel, availableModels, isOfficialHost);

  let showLive: boolean;
  let effectiveLiveModel: string | undefined;
  if (override?.live === false) {
    showLive = false;
  } else if (override?.live === true) {
    showLive = Boolean(familyLiveModel);
    effectiveLiveModel = currentIsLive ? resolvedModel : familyLiveModel;
  } else if (voiceChatModelPolicy === 'strict-current') {
    showLive = currentIsLive;
    effectiveLiveModel = currentIsLive ? resolvedModel : undefined;
  } else {
    showLive =
      Boolean(familyLiveModel) &&
      (currentIsLive || !NON_LIVE_CURRENT_MODEL_RE.test(resolvedModel));
    effectiveLiveModel = currentIsLive ? resolvedModel : familyLiveModel;
    if (!showLive) effectiveLiveModel = undefined;
  }

  return {
    showInput,
    showLive,
    inputAdapter: effectiveInputAdapter,
    liveAdapter: showLive
      ? family === 'openai'
        ? 'openai-gpt-live-webrtc'
        : 'gemini-bidi-live-ws'
      : undefined,
    resolvedInputModel: showInput ? resolvedModel : undefined,
    resolvedLiveModel: showLive ? effectiveLiveModel : undefined,
    isOfficialHost,
  };
}
