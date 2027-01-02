import { invoke } from '@tauri-apps/api/core';
import { listDefaultChannelCatalog, type DefaultChannelCatalogEntry } from './channelCatalog';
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
export type TemporaryChatVisualTheme = 'paper' | 'dark';
export type TemporaryChatSettings = {
  defaultModel: TemporaryChatModelSelection | null;
  thinkingLevel?: string;
  replyPreferences: string;
  interactiveVisuals?: boolean;
  visualTheme?: TemporaryChatVisualTheme;
};
export type ChatModel = TemporaryChatModelSelection & {
  label: string;
  providerName?: string;
  group?: string;
  hint?: string;
  adapter?: string;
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
const DEFAULT_REPLY_PREFERENCES = [
  '假设我是初学者。用通俗、自然的语言回答，术语第一次出现时简单解释，避免网络黑话。',
  '讲清背景、原因和结果。解释步骤、管线、参数阈值、档位对比或数据结构时，优先配合交互式图解（ugs-visual）直观说明。',
  '先解释思路，只有我明确要求或确实需要时，才给最少量的代码。',
].join('\n');
export const TEMPORARY_CHAT_SETTINGS_CHANGED = 'ugs:temporary-chat-settings-changed';

export function isTemporaryChatVisualsEnabled(settings: Pick<TemporaryChatSettings, 'interactiveVisuals'>): boolean {
  return settings.interactiveVisuals !== false;
}

export function temporaryChatVisualTheme(settings: Pick<TemporaryChatSettings, 'visualTheme'>): TemporaryChatVisualTheme {
  return settings.visualTheme === 'dark' ? 'dark' : 'paper';
}

/**
 * 将后端返回的可执行模型列表与普通会话的统一渠道目录对齐，
 * 保持相同的渠道顺序、分组名称、去重与模型排列顺序。
 */
export function alignTemporaryChatModelsWithCatalog(
  models: readonly ChatModel[],
  catalog: readonly DefaultChannelCatalogEntry[] = listDefaultChannelCatalog(),
): ChatModel[] {
  if (!models.length || !catalog.length) return [...models];
  const byProvider = new Map<string, ChatModel[]>();
  for (const item of models) {
    const list = byProvider.get(item.providerId);
    if (list) list.push(item);
    else byProvider.set(item.providerId, [item]);
  }
  const aligned: ChatModel[] = [];
  const consumed = new Set<string>();
  for (const entry of catalog) {
    const providerModels = byProvider.get(entry.provider.id);
    if (!providerModels?.length) continue;
    consumed.add(entry.provider.id);
    const order = new Map(entry.models.map((model, index) => [model.toLowerCase(), index]));
    const sorted = [...providerModels].sort((a, b) => {
      const ia = order.get(a.model.toLowerCase());
      const ib = order.get(b.model.toLowerCase());
      if (ia === undefined && ib === undefined) return 0;
      if (ia === undefined) return 1;
      if (ib === undefined) return -1;
      return ia - ib;
    });
    for (const item of sorted) {
      aligned.push({
        ...item,
        providerName: entry.label,
        label: `${entry.label} · ${item.model}`,
        group: entry.group,
        hint: entry.hint,
        adapter: entry.adapter,
      });
    }
  }
  for (const item of models) {
    if (!consumed.has(item.providerId)) aligned.push(item);
  }
  return aligned;
}

export async function loadTemporaryChatModels(): Promise<ChatModel[]> {
  await flushGenerationSettings();
  const models = await invoke<ChatModel[]>('temporary_chat_models');
  return alignTemporaryChatModelsWithCatalog(models);
}

export function loadTemporaryChatSettings(): TemporaryChatSettings {
  const defaults = { defaultModel: null, replyPreferences: DEFAULT_REPLY_PREFERENCES };
  const raw = readSettingsRaw(REL_PATH, STORAGE_KEY);
  if (!raw) return defaults;
  try {
    const settings = JSON.parse(raw);
    const selection = settings?.defaultModel;
    const defaultModel = typeof selection?.providerId === 'string' && selection.providerId &&
      typeof selection.model === 'string' && selection.model
      ? { providerId: selection.providerId, model: selection.model } : null;
    const thinkingLevel = typeof settings?.thinkingLevel === 'string' ? settings.thinkingLevel : undefined;
    const replyPreferences = typeof settings?.replyPreferences === 'string' ? settings.replyPreferences : defaults.replyPreferences;
    const result: TemporaryChatSettings = { defaultModel, thinkingLevel, replyPreferences };
    if (typeof settings?.interactiveVisuals === 'boolean') result.interactiveVisuals = settings.interactiveVisuals;
    if (settings?.visualTheme === 'paper' || settings?.visualTheme === 'dark') result.visualTheme = settings.visualTheme;
    return result;
  } catch {
    return defaults;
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
  if (source.nativeGemini) {
    if (typeof effort === 'string' && /^(minimal|low|medium|high)$/i.test(effort)) {
      return { type: 'openaiEffort', effort };
    }
    if (plan.openaiBody?.thinking) return { type: 'openaiDisabled' };
    return undefined;
  }
  if (typeof effort === 'string' && /^[a-z0-9_-]{1,64}$/i.test(effort)) return { type: 'openaiEffort', effort };
  if (plan.openaiBody?.thinking) return { type: 'openaiDisabled' };
  return undefined;
}

export function temporaryChatThinkingOptions(model: ChatModel) {
  const source = temporaryChatThinkingSource(model);
  return thinkingLevelOptions(source).filter(({ id }) => temporaryChatThinking(source, id));
}
