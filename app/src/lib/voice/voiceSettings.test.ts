import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_VOICE_SETTINGS,
  VOICE_SETTINGS_LEGACY_KEY,
  loadVoiceSettings,
  normalizeVoiceSettings,
  parseVoiceSettings,
  saveVoiceSettings,
  setVoiceModelOverride,
  voiceOverrideKey,
} from './voiceSettings';

describe('voiceSettings', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('returns defaults for missing or broken payloads', () => {
    expect(parseVoiceSettings(null)).toEqual(DEFAULT_VOICE_SETTINGS);
    expect(parseVoiceSettings('{broken')).toEqual(DEFAULT_VOICE_SETTINGS);
    expect(loadVoiceSettings()).toEqual(DEFAULT_VOICE_SETTINGS);
  });

  it('normalizes invalid fields and clamps maxRecordingSeconds', () => {
    const normalized = normalizeVoiceSettings({
      openaiVoice: 'bad voice with spaces!!',
      geminiVoice: 'Kore1',
      maxRecordingSeconds: 9999,
      voiceChatModelPolicy: 'bogus',
      allowCustomGateway: 'yes',
      overrides: {
        good: { input: true, live: false, extra: 1 },
        empty: { input: 'yes' },
      },
    });
    expect(normalized.openaiVoice).toBe('marin');
    expect(normalized.geminiVoice).toBe('');
    expect(normalized.maxRecordingSeconds).toBe(300);
    expect(normalized.voiceChatModelPolicy).toBe('family-native');
    expect(normalized.allowCustomGateway).toBe(false);
    expect(normalized.overrides).toEqual({ good: { input: true, live: false } });

    expect(normalizeVoiceSettings({ maxRecordingSeconds: 1 }).maxRecordingSeconds).toBe(15);
    expect(normalizeVoiceSettings({ geminiVoice: 'Kore' }).geminiVoice).toBe('Kore');
  });

  it('persists settings to localStorage mirror', () => {
    saveVoiceSettings({ ...DEFAULT_VOICE_SETTINGS, allowCustomGateway: true });
    expect(window.localStorage.getItem(VOICE_SETTINGS_LEGACY_KEY)).toBeTruthy();
    expect(loadVoiceSettings().allowCustomGateway).toBe(true);
  });

  it('sets and prunes per-provider model overrides', () => {
    const key = voiceOverrideKey('p1', 'GPT-6.4-New');
    setVoiceModelOverride('p1', 'GPT-6.4-New', { input: true });
    expect(loadVoiceSettings().overrides[key]).toEqual({ input: true });

    setVoiceModelOverride('p1', 'gpt-6.4-new', { live: false });
    expect(loadVoiceSettings().overrides[key]).toEqual({ input: true, live: false });

    setVoiceModelOverride('p1', 'GPT-6.4-NEW', { input: undefined });
    expect(loadVoiceSettings().overrides[key]).toEqual({ live: false });

    setVoiceModelOverride('p1', 'gpt-6.4-new', { live: undefined });
    expect(loadVoiceSettings().overrides[key]).toBeUndefined();
  });
});
