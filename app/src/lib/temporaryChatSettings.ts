import { invoke } from '@tauri-apps/api/core';
import { loadThinkingLevelOverrides } from './composerStorage';
import { flushGenerationSettings, readSettingsRaw, writeSettingsRaw } from './generationSettingsStore';
import {
  declaredLevelsFor,
  parseThinkingLevelOverrides,
  resolveThinkingPlan,
  thinkingLevelOptions,
  type ThinkingLevelSource,
} from './thinkingLevels';

export type TemporaryChatModelSelection = { providerId: string; model: string };
export type TemporaryChatSettings = { defaultModel: TemporaryChatModelSelection | null; thinkingLevel?: string };
export type ChatModel = TemporaryChatModelSelection & {
  label: string;
  providerName?: string;
  configured?: boolean;
  transport?: 'anthropic' | 'openai-compatible' | 'gemini-native';
};
export type TemporaryChatThinking =
  | { type: 'openaiEffort'; effort: string }
  | { type: 'openaiDisabled' }
  | { type: 'anthropicBudget'; tokens: number }
  | { type: 'anthropicDisabled' };

const REL_PATH = 'settings/temporaryChat.v1.json';
const STORAGE_KEY = 'ultragamestudio.temporaryChat.v1';
export const TEMPORARY_CHAT_SETTINGS_CHANGED = 'ugs:temporary-chat-settings-changed';

export async function loadTemporaryChatModels(): Promise<ChatModel[]> {
  await flushGenerationSettings();
  return invoke('temporary_chat_models');
}

export function loadTemporaryChatSettings(): TemporaryChatSettings {
  const raw = readSettingsRaw(REL_PATH, STORAGE_KEY);
  if (!raw) return { defaultModel: null };
  try {
    const settings = JSON.parse(raw);
    const selection = settings?.defaultModel;
    const defaultModel = typeof selection?.providerId === 'string' && selection.providerId &&
      typeof selection.model === 'string' && selection.model
      ? { providerId: selection.providerId, model: selection.model } : null;
    const thinkingLevel = typeof settings?.thinkingLevel === 'string' ? settings.thinkingLevel : undefined;
    return { defaultModel, thinkingLevel };
  } catch {
    return { defaultModel: null };
  }
}

export function saveTemporaryChatSettings(settings: TemporaryChatSettings): boolean {
  if (!writeSettingsRaw(REL_PATH, STORAGE_KEY, JSON.stringify(settings))) return false;
  window.dispatchEvent(new Event(TEMPORARY_CHAT_SETTINGS_CHANGED));
  return true;
}

export function temporaryChatModelIndex(
  models: readonly ChatModel[],
  selection: TemporaryChatModelSelection | null,
): number {
  if (selection) {
    return models.findIndex(({ providerId, model }) => providerId === selection.providerId && model === selection.model);
  }
  const configuredOnly = models.some(model => model.configured !== false);
  const eligible = (model: ChatModel) => !configuredOnly || model.configured !== false;
  for (const preferred of ['deepseek-v4.1-flash', 'deepseek-v4-flash']) {
    const index = models.findIndex(item => eligible(item) && item.model.toLowerCase().split('/').at(-1) === preferred);
    if (index >= 0) return index;
  }
  const deepSeek = models.findIndex(item => eligible(item) && /(^|\/)deepseek(?:$|[-_.])/i.test(item.model));
  return deepSeek >= 0 ? deepSeek : models.findIndex(eligible);
}

export function temporaryChatThinkingSource(model: ChatModel): ThinkingLevelSource & { nativeGemini: boolean } {
  return {
    adapter: model.providerId,
    model: model.model,
    transport: model.transport === 'anthropic' ? 'anthropic' : 'openai-compatible',
    nativeGemini: model.transport === 'gemini-native',
    declaredLevels: declaredLevelsFor(model.model, parseThinkingLevelOverrides(loadThinkingLevelOverrides())),
  };
}

export function temporaryChatThinking(source: ReturnType<typeof temporaryChatThinkingSource>, level?: string): TemporaryChatThinking | undefined {
  const plan = resolveThinkingPlan(source, level);
  if (!plan) return undefined;
  if (plan.channel === 'http-anthropic') {
    const thinking = plan.anthropicThinking;
    if (thinking?.type === 'enabled') return { type: 'anthropicBudget', tokens: thinking.budget_tokens };
    if (thinking?.type === 'disabled') return { type: 'anthropicDisabled' };
  }
  const effort = plan.openaiBody?.reasoning_effort;
  if (source.nativeGemini && (typeof effort !== 'string' || !/^(minimal|low|medium|high)$/i.test(effort))) return undefined;
  if (typeof effort === 'string' && /^[a-z0-9_-]{1,64}$/i.test(effort)) return { type: 'openaiEffort', effort };
  if (plan.openaiBody?.thinking) return { type: 'openaiDisabled' };
  return undefined;
}

export function temporaryChatThinkingOptions(model: ChatModel) {
  const source = temporaryChatThinkingSource(model);
  return thinkingLevelOptions(source).filter(({ id }) => temporaryChatThinking(source, id));
}
