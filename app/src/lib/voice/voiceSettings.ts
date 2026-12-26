import {
  readSettingsRaw,
  writeSettingsRaw,
  type SettingsProfileOptions,
} from '@/lib/generationSettingsStore';

export const VOICE_SETTINGS_REL_PATH = 'settings/voiceCapabilities.v1.json';
export const VOICE_SETTINGS_LEGACY_KEY = 'ultragamestudio.voiceCapabilities.v1';
export const VOICE_SETTINGS_CHANGED_EVENT = 'ugs:voice-settings-changed';

export type VoiceChatModelPolicy = 'family-native' | 'strict-current';

export interface VoiceModelOverride {
  input?: boolean;
  live?: boolean;
}

export interface VoiceSettings {
  version: 1;
  openaiVoice: string;
  geminiVoice: string;
  maxRecordingSeconds: number;
  voiceChatModelPolicy: VoiceChatModelPolicy;
  allowCustomGateway: boolean;
  overrides: Record<string, VoiceModelOverride>;
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  version: 1,
  openaiVoice: 'marin',
  geminiVoice: '',
  maxRecordingSeconds: 120,
  voiceChatModelPolicy: 'family-native',
  allowCustomGateway: false,
  overrides: {},
};

export const OPENAI_VOICE_OPTIONS = [
  'marin',
  'bailin',
  'tanyang',
  'gleam',
  'meridian',
  'pearl',
] as const;

export const GEMINI_VOICE_OPTIONS = [
  '',
  'Zephyr',
  'Kore',
  'Aoede',
  'Puck',
  'Charon',
  'Fenrir',
] as const;

export const MIN_RECORDING_SECONDS = 15;
export const MAX_RECORDING_SECONDS = 300;

function clampRecordingSeconds(value: unknown): number {
  const num = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(num)) return DEFAULT_VOICE_SETTINGS.maxRecordingSeconds;
  return Math.min(
    MAX_RECORDING_SECONDS,
    Math.max(MIN_RECORDING_SECONDS, Math.round(num)),
  );
}

function normalizeOverrides(raw: unknown): Record<string, VoiceModelOverride> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, VoiceModelOverride> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key.trim() || !value || typeof value !== 'object' || Array.isArray(value)) {
      continue;
    }
    const entry: VoiceModelOverride = {};
    const rec = value as Record<string, unknown>;
    if (typeof rec.input === 'boolean') entry.input = rec.input;
    if (typeof rec.live === 'boolean') entry.live = rec.live;
    if (entry.input !== undefined || entry.live !== undefined) {
      out[key] = entry;
    }
  }
  return out;
}

export function normalizeVoiceSettings(raw: unknown): VoiceSettings {
  const rec =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const openaiVoice =
    typeof rec.openaiVoice === 'string' && /^[a-z0-9_-]{1,40}$/i.test(rec.openaiVoice.trim())
      ? rec.openaiVoice.trim()
      : DEFAULT_VOICE_SETTINGS.openaiVoice;
  const geminiVoice =
    typeof rec.geminiVoice === 'string' &&
    (rec.geminiVoice.trim() === '' || /^[A-Za-z]{2,30}$/.test(rec.geminiVoice.trim()))
      ? rec.geminiVoice.trim()
      : DEFAULT_VOICE_SETTINGS.geminiVoice;
  return {
    version: 1,
    openaiVoice,
    geminiVoice,
    maxRecordingSeconds: clampRecordingSeconds(rec.maxRecordingSeconds),
    voiceChatModelPolicy:
      rec.voiceChatModelPolicy === 'strict-current'
        ? 'strict-current'
        : DEFAULT_VOICE_SETTINGS.voiceChatModelPolicy,
    allowCustomGateway: rec.allowCustomGateway === true,
    overrides: normalizeOverrides(rec.overrides),
  };
}

export function parseVoiceSettings(json: string | null | undefined): VoiceSettings {
  if (!json) return { ...DEFAULT_VOICE_SETTINGS };
  try {
    return normalizeVoiceSettings(JSON.parse(json));
  } catch {
    return { ...DEFAULT_VOICE_SETTINGS };
  }
}

export function loadVoiceSettings(options: SettingsProfileOptions = {}): VoiceSettings {
  return parseVoiceSettings(
    readSettingsRaw(
      VOICE_SETTINGS_REL_PATH,
      VOICE_SETTINGS_LEGACY_KEY,
      options,
    ),
  );
}

export function saveVoiceSettings(
  next: VoiceSettings,
  options: SettingsProfileOptions = {},
): VoiceSettings {
  const normalized = normalizeVoiceSettings(next);
  writeSettingsRaw(
    VOICE_SETTINGS_REL_PATH,
    VOICE_SETTINGS_LEGACY_KEY,
    JSON.stringify(normalized),
    options,
  );
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(VOICE_SETTINGS_CHANGED_EVENT));
  }
  return normalized;
}

export function voiceOverrideKey(providerId: string, model: string): string {
  return `${providerId.trim()}\n${model.trim().toLowerCase()}`;
}

export function getVoiceModelOverride(
  settings: VoiceSettings,
  providerId: string | undefined,
  model: string | undefined,
): VoiceModelOverride | undefined {
  if (!providerId || !model) return undefined;
  const resolvedModel =
    model === 'default' || model === 'auto' ? '' : model;
  if (!resolvedModel.trim()) return undefined;
  return settings.overrides[voiceOverrideKey(providerId, resolvedModel)];
}

export function setVoiceModelOverride(
  providerId: string,
  model: string,
  patch: { input?: boolean | undefined; live?: boolean | undefined },
  options: SettingsProfileOptions = {},
): VoiceSettings {
  const current = loadVoiceSettings(options);
  const key = voiceOverrideKey(providerId, model);
  const merged: VoiceModelOverride = { ...(current.overrides[key] ?? {}) };
  if ('input' in patch) {
    if (typeof patch.input === 'boolean') merged.input = patch.input;
    else delete merged.input;
  }
  if ('live' in patch) {
    if (typeof patch.live === 'boolean') merged.live = patch.live;
    else delete merged.live;
  }
  const overrides = { ...current.overrides };
  if (merged.input === undefined && merged.live === undefined) {
    delete overrides[key];
  } else {
    overrides[key] = merged;
  }
  return saveVoiceSettings({ ...current, overrides }, options);
}
