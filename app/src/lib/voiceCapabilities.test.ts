import { beforeEach, describe, expect, it } from 'vitest';
import type { Provider } from '@/lib/apiConfig';
import { evaluateVoiceCapabilities } from './voiceCapabilities';

function provider(overrides: Partial<Provider> = {}): Provider {
  return {
    id: 'p-openai',
    kind: 'codex',
    name: 'OpenAI Official',
    apiKey: 'sk-test',
    baseUrl: 'https://api.openai.com/v1',
    transport: 'direct',
    model: 'gpt-6.3-astra',
    ...overrides,
  };
}

describe('evaluateVoiceCapabilities', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('shows input for gpt-6.3-astra and hides live-transcribe / translate traps', () => {
    const astra = evaluateVoiceCapabilities({ provider: provider(), model: 'gpt-6.3-astra', isChatLayout: true });
    expect(astra).toMatchObject({
      showInput: true,
      inputAdapter: 'openai-responses-audio',
      resolvedInputModel: 'gpt-6.3-astra',
    });

    const chatAudio = evaluateVoiceCapabilities({
      provider: provider(),
      model: 'gpt-audio-1.5',
      isChatLayout: true,
    });
    expect(chatAudio).toMatchObject({
      showInput: true,
      inputAdapter: 'openai-chat-audio',
      resolvedInputModel: 'gpt-audio-1.5',
    });

    for (const model of [
      'gpt-live-transcribe',
      'gpt-4o-transcribe',
      'gpt-realtime-whisper',
      'whisper-1',
      'gpt-4o-mini-tts',
      'gemini-4-live-translate',
      'gemini-transcribe-live-1',
      'text-embedding-3-large',
    ]) {
      const caps = evaluateVoiceCapabilities({
        provider: provider({ kind: model.startsWith('gemini') ? 'gemini' : 'codex', model }),
        model,
        isChatLayout: true,
        allowCustomGateway: true,
      });
      expect(caps.showInput, model).toBe(false);
    }
  });

  it('treats empty baseUrl on OpenAI-compatible direct provider as official api.openai.com', () => {
    const caps = evaluateVoiceCapabilities({
      provider: provider({ baseUrl: '' }),
      model: 'gpt-6.3-astra',
      isChatLayout: true,
    });
    expect(caps).toMatchObject({ showInput: true, showLive: true, isOfficialHost: true });
  });

  it('rejects retired audio/realtime model ids for input and strict-current live', () => {
    for (const model of ['gpt-4o-audio-preview', 'gpt-audio', 'gpt-audio-mini', 'gpt-realtime-2.1', 'gpt-live-1']) {
      const caps = evaluateVoiceCapabilities({
        provider: provider(),
        model,
        isChatLayout: true,
        voiceChatModelPolicy: 'strict-current',
      });
      expect(caps.showInput, model).toBe(false);
      expect(caps.showLive, model).toBe(false);
    }
  });

  it('resolves family-native live model on official OpenAI host with semver max', () => {
    const caps = evaluateVoiceCapabilities({
      provider: provider({ model: 'gpt-6.3-astra', models: ['gpt-6.3-astra', 'gpt-live-1.1', 'gpt-live-1.2'] }),
      model: 'gpt-6.3-astra',
      isChatLayout: true,
      availableModels: ['gpt-6.3-astra', 'gpt-live-1.1', 'gpt-live-1.2'],
      hasFetchedModelList: true,
    });
    expect(caps.showLive).toBe(true);
    expect(caps.liveAdapter).toBe('openai-gpt-live-webrtc');
    expect(caps.resolvedLiveModel).toBe('gpt-live-1.2');

    const officialEmpty = evaluateVoiceCapabilities({
      provider: provider({ model: 'gpt-6.3-astra', models: ['gpt-6.3-astra'] }),
      model: 'gpt-6.3-astra',
      isChatLayout: true,
      availableModels: ['gpt-6.3-astra'],
      hasFetchedModelList: true,
    });
    expect(officialEmpty.showLive).toBe(true);
    expect(officialEmpty.resolvedLiveModel).toBe('gpt-live-1.2');
  });

  it('strict-current hides live for non-live text models but shows it for live ids', () => {
    const text = evaluateVoiceCapabilities({
      provider: provider(),
      model: 'gpt-6.3-astra',
      isChatLayout: true,
      voiceChatModelPolicy: 'strict-current',
    });
    expect(text.showLive).toBe(false);
    expect(text.showInput).toBe(true);

    const live = evaluateVoiceCapabilities({
      provider: provider(),
      model: 'gpt-live-1.2',
      isChatLayout: true,
      voiceChatModelPolicy: 'strict-current',
    });
    expect(live.showLive).toBe(true);
    expect(live.resolvedLiveModel).toBe('gpt-live-1.2');
    expect(live.showInput).toBe(false);
  });

  it('supports Gemini native audio input and Live models with baseUrl openai-compat suffix', () => {
    const gemini = provider({
      kind: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      model: 'gemini-helium',
    });
    const caps = evaluateVoiceCapabilities({
      provider: gemini,
      model: 'gemini-helium',
      isChatLayout: true,
      availableModels: ['gemini-helium', 'gemini-live-1'],
    });
    expect(caps.showInput).toBe(true);
    expect(caps.inputAdapter).toBe('gemini-generate-audio');
    expect(caps.showLive).toBe(true);
    expect(caps.resolvedLiveModel).toBe('gemini-live-1');
    expect(caps.liveAdapter).toBe('gemini-bidi-live-ws');

    const heliumDefaultBase = evaluateVoiceCapabilities({
      provider: provider({ kind: 'gemini', baseUrl: '', model: 'gemini-helium' }),
      model: 'gemini-helium',
      isChatLayout: true,
      availableModels: [],
      hasFetchedModelList: false,
    });
    expect(heliumDefaultBase.showInput).toBe(true);
    expect(heliumDefaultBase.showLive).toBe(true);

    for (const liveId of ['gemini-4-live-translate', 'gemini-transcribe-live-1', 'gemini-live-duplex-1']) {
      const bad = evaluateVoiceCapabilities({ provider: gemini, model: liveId, isChatLayout: true });
      expect(bad.showLive, liveId).toBe(false);
      expect(bad.showInput, liveId).toBe(false);
    }
  });

  it('hides on Claude, CLI transport, missing key, OAuth accounts, free/remote and non-chat modes', () => {
    const base = { model: 'gpt-6.3-astra', isChatLayout: true, allowCustomGateway: true };
    expect(
      evaluateVoiceCapabilities({ ...base, provider: provider({ kind: 'anthropic', baseUrl: 'https://api.anthropic.com' }) }).showInput,
    ).toBe(false);
    expect(
      evaluateVoiceCapabilities({ ...base, provider: provider({ transport: 'cli' }) }).showLive,
    ).toBe(false);
    expect(
      evaluateVoiceCapabilities({ ...base, provider: provider({ transport: undefined, kind: 'gemini' }) }).showLive,
    ).toBe(false);
    expect(
      evaluateVoiceCapabilities({ ...base, provider: provider({ apiKey: '' }) }).showInput,
    ).toBe(false);
    expect(
      evaluateVoiceCapabilities({ ...base, provider: provider({ kind: 'gemini', apiKey: '', baseUrl: '' }) }).showLive,
    ).toBe(false);

    expect(evaluateVoiceCapabilities({ ...base, provider: provider(), generationMode: 'speech', isChatLayout: true }).showInput).toBe(false);
    expect(evaluateVoiceCapabilities({ ...base, provider: provider(), isChatLayout: false }).showLive).toBe(false);
    expect(evaluateVoiceCapabilities({ ...base, provider: provider(), isChatLayout: true, isRemoteRunner: true }).showLive).toBe(false);
    expect(evaluateVoiceCapabilities({ ...base, provider: provider({ model: '' }), model: 'default', isChatLayout: true }).showInput).toBe(false);
    const fallbackDefault = evaluateVoiceCapabilities({ ...base, provider: provider({ model: 'gpt-6.3-astra' }), model: 'default', isChatLayout: true });
    expect(fallbackDefault.showInput).toBe(true);
  });

  it('custom gateway policy: hidden by default, strict on model list when enabled', () => {
    const kuro = provider({
      baseUrl: 'https://ai-gateway.kurogames.com',
      model: 'gpt-6.3-astra',
      models: ['gpt-6.3-astra', 'gpt-live-1', 'gemini-helium'],
    });
    const def = evaluateVoiceCapabilities({
      provider: kuro,
      model: 'gpt-6.3-astra',
      isChatLayout: true,
      availableModels: ['gpt-6.3-astra', 'gpt-live-1'],
      hasFetchedModelList: true,
    });
    expect(def.showInput).toBe(false);
    expect(def.showLive).toBe(false);

    const allowed = evaluateVoiceCapabilities({
      provider: kuro,
      model: 'gpt-6.3-astra',
      isChatLayout: true,
      allowCustomGateway: true,
      availableModels: ['gpt-6.3-astra', 'gpt-live-1'],
      hasFetchedModelList: true,
    });
    expect(allowed.showInput).toBe(true);
    expect(allowed.showLive).toBe(false);
    expect(allowed.isOfficialHost).toBe(false);

    const withLive12 = evaluateVoiceCapabilities({
      provider: kuro,
      model: 'gpt-6.3-astra',
      isChatLayout: true,
      allowCustomGateway: true,
      availableModels: ['gpt-6.3-astra', 'gpt-live-1.1'],
      hasFetchedModelList: true,
    });
    expect(withLive12.showLive).toBe(true);
    expect(withLive12.resolvedLiveModel).toBe('gpt-live-1.1');
  });

  it('model overrides only override model match, never hard gates', () => {
    const noHardGateBypass = evaluateVoiceCapabilities({
      provider: provider({ transport: 'cli' }),
      model: 'claude-sonnet-4-5',
      isChatLayout: true,
      override: { input: true, live: true },
    });
    expect(noHardGateBypass.showInput).toBe(false);
    expect(noHardGateBypass.showLive).toBe(false);

    const forceInput = evaluateVoiceCapabilities({
      provider: provider(),
      model: 'gpt-6.4-future',
      isChatLayout: true,
      override: { input: true, live: false },
    });
    expect(forceInput.showInput).toBe(true);
    expect(forceInput.inputAdapter).toBe('openai-responses-audio');
    expect(forceInput.resolvedInputModel).toBe('gpt-6.4-future');
    expect(forceInput.showLive).toBe(false);
  });
});
