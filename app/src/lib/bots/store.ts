import {
  BOT_TEMPLATES,
  botTemplate,
  buildSoulFromScratch,
  buildSoulFromTemplate,
} from './templates';
import { defaultHandleForBot } from './connectors';
import type {
  Bot,
  BotAutomation,
  BotChat,
  BotConnectorConfig,
  BotConnectorId,
  BotItem,
  BotItemStatus,
  BotSettings,
  BotsState,
  CreateBotInput,
} from './types';

const STORAGE_KEY = 'ultragamestudio.bots.v1';

function emptyState(): BotsState {
  return {
    version: 1,
    enabled: true,
    useWorkerAgents: true,
    trackItems: true,
    bots: [],
    folders: [],
    activeChatByBot: {},
    updatedAt: Date.now(),
  };
}

export function makeBotId(prefix: string): string {
  const raw =
    typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}_${raw}`;
}

export function botSessionId(botId: string, chatId: string): string {
  return `ses_${botId}_${chatId}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
}

function loadState(): BotsState {
  if (typeof window === 'undefined' || !window.localStorage) return emptyState();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyState();
    const parsed = JSON.parse(raw) as Partial<BotsState>;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.bots)) return emptyState();
    return {
      ...emptyState(),
      ...parsed,
      bots: parsed.bots,
      folders: Array.isArray(parsed.folders) ? parsed.folders : [],
      activeChatByBot:
        parsed.activeChatByBot && typeof parsed.activeChatByBot === 'object'
          ? parsed.activeChatByBot
          : {},
    };
  } catch {
    return emptyState();
  }
}

let state: BotsState = loadState();
const subscribers = new Set<() => void>();

export function getBotsSnapshot(): BotsState {
  return state;
}

export function subscribeBots(listener: () => void): () => void {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}

function persist(next: BotsState): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* Keep in-memory state when storage is unavailable or full. */
  }
}

function update(updater: (current: BotsState) => BotsState): void {
  const next = updater(state);
  if (next === state) return;
  state = { ...next, updatedAt: Date.now() };
  persist(state);
  for (const listener of subscribers) listener();
}

function mapBot(botId: string, mapper: (bot: Bot) => Bot): void {
  update((current) => {
    let changed = false;
    const bots = current.bots.map((bot) => {
      if (bot.id !== botId) return bot;
      const next = mapper(bot);
      if (next !== bot) changed = true;
      return next;
    });
    return changed ? { ...current, bots } : current;
  });
}

export function reloadBotsFromStorage(): void {
  state = loadState();
  for (const listener of subscribers) listener();
}

export function resetBotsForTests(): void {
  state = emptyState();
  for (const listener of subscribers) listener();
}

export function findBot(botId: string | undefined | null): Bot | undefined {
  if (!botId) return undefined;
  return state.bots.find((bot) => bot.id === botId);
}

export function templateForBot(bot: Bot | undefined) {
  return botTemplate(bot?.templateId);
}

export function createBot(input: CreateBotInput): Bot {
  const template = botTemplate(input.templateId);
  const now = Date.now();
  const id = makeBotId('bot');
  const homeChatId = 'chat_home';
  const name = input.name.trim() || template?.name || '未命名 Bot';
  const purpose = input.purpose.trim() || template?.line || '帮助我完成交给你的工作。';
  const handle = defaultHandleForBot(name);
  const connectors: BotConnectorConfig[] = (template?.connectors ?? []).map((connectorId) => ({
    id: connectorId,
    enabled: false,
    handle,
    addedAt: now,
  }));
  const automations: BotAutomation[] = [
    ...(template?.schedules ?? []).map((schedule) => ({
      id: makeBotId('auto'),
      kind: 'schedule' as const,
      name: schedule.what,
      enabled: false,
      prompt: schedule.prompt,
      cron: schedule.cron,
      when: schedule.when,
      what: schedule.what,
      updatedAt: now,
    })),
    ...(template?.events ?? []).map((event) => ({
      id: makeBotId('auto'),
      kind: 'event' as const,
      name: event.name,
      enabled: false,
      prompt: event.prompt,
      source: event.source,
      event: event.event,
      updatedAt: now,
    })),
  ];
  const chat: BotChat = {
    id: homeChatId,
    title: '主页对话',
    kind: 'home',
    sessionId: botSessionId(id, homeChatId),
    createdAt: now,
    updatedAt: now,
  };
  const bot: Bot = {
    id,
    name,
    purpose,
    mascot: input.mascot?.trim() || template?.mascot || 'B1',
    ...(template ? { templateId: template.id } : {}),
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
    soul: template ? buildSoulFromTemplate(template, name, purpose) : buildSoulFromScratch(name, purpose),
    memory: '# MEMORY.md\n\n- 尚未记录长期记忆。\n',
    skills: template ? [...template.skills] : [],
    connectors,
    automations,
    items: [],
    chats: [chat],
    homeChatId,
    settings: {
      useWorkerAgents: state.useWorkerAgents,
      trackItems: state.trackItems,
    },
    enabled: true,
    createdAt: now,
    updatedAt: now,
  };
  update((current) => ({
    ...current,
    bots: [bot, ...current.bots],
    selectedBotId: bot.id,
    activeChatByBot: { ...current.activeChatByBot, [bot.id]: homeChatId },
  }));
  return bot;
}

export function updateBot(botId: string, patch: Partial<Bot>): Bot | undefined {
  let result: Bot | undefined;
  mapBot(botId, (bot) => {
    result = { ...bot, ...patch, id: bot.id, updatedAt: Date.now() };
    return result;
  });
  return result;
}

export function deleteBot(botId: string): void {
  update((current) => {
    if (!current.bots.some((bot) => bot.id === botId)) return current;
    const bots = current.bots.filter((bot) => bot.id !== botId);
    const activeChatByBot = { ...current.activeChatByBot };
    delete activeChatByBot[botId];
    return {
      ...current,
      bots,
      folders: current.folders.map((folder) => ({
        ...folder,
        botIds: folder.botIds.filter((id) => id !== botId),
      })),
      selectedBotId: current.selectedBotId === botId ? bots[0]?.id : current.selectedBotId,
      activeChatByBot,
    };
  });
}

export function selectBot(botId: string | undefined): void {
  update((current) => ({ ...current, selectedBotId: botId }));
}

export function setActiveBotChat(botId: string, chatId: string): void {
  update((current) => ({
    ...current,
    activeChatByBot: { ...current.activeChatByBot, [botId]: chatId },
  }));
}

export function setBotsEnabled(enabled: boolean): void {
  update((current) => ({ ...current, enabled }));
}

export function setBotsGlobalSettings(patch: { useWorkerAgents?: boolean; trackItems?: boolean }): void {
  update((current) => ({
    ...current,
    ...(patch.useWorkerAgents === undefined ? {} : { useWorkerAgents: patch.useWorkerAgents }),
    ...(patch.trackItems === undefined ? {} : { trackItems: patch.trackItems }),
  }));
}

export function setBotPinned(botId: string, pinned: boolean): void {
  updateBot(botId, { pinned });
}

export function updateBotSettings(botId: string, patch: Partial<BotSettings>): void {
  mapBot(botId, (bot) => ({
    ...bot,
    settings: { ...bot.settings, ...patch },
    updatedAt: Date.now(),
  }));
}

export function createBotChat(botId: string, title = '新对话'): BotChat | undefined {
  let created: BotChat | undefined;
  mapBot(botId, (bot) => {
    const now = Date.now();
    const chat: BotChat = {
      id: makeBotId('chat'),
      title,
      kind: 'chat',
      sessionId: botSessionId(bot.id, makeBotId('c')),
      createdAt: now,
      updatedAt: now,
    };
    created = chat;
    return { ...bot, chats: [...bot.chats, chat], updatedAt: now };
  });
  if (created) setActiveBotChat(botId, created.id);
  return created;
}

export function addBotConnector(
  botId: string,
  connectorId: BotConnectorId,
  config: Partial<Omit<BotConnectorConfig, 'id' | 'addedAt'>> = {},
): void {
  mapBot(botId, (bot) => {
    if (bot.connectors.some((connector) => connector.id === connectorId)) return bot;
    const connector: BotConnectorConfig = {
      id: connectorId,
      enabled: config.enabled ?? false,
      handle: config.handle ?? defaultHandleForBot(bot.name),
      ...(config.fields ? { fields: config.fields } : {}),
      addedAt: Date.now(),
    };
    return { ...bot, connectors: [...bot.connectors, connector], updatedAt: Date.now() };
  });
}

export function updateBotConnector(
  botId: string,
  connectorId: BotConnectorId,
  patch: Partial<Omit<BotConnectorConfig, 'id'>>,
): void {
  mapBot(botId, (bot) => ({
    ...bot,
    connectors: bot.connectors.map((connector) =>
      connector.id === connectorId ? { ...connector, ...patch } : connector,
    ),
    updatedAt: Date.now(),
  }));
}

export function removeBotConnector(botId: string, connectorId: BotConnectorId): void {
  mapBot(botId, (bot) => ({
    ...bot,
    connectors: bot.connectors.filter((connector) => connector.id !== connectorId),
    updatedAt: Date.now(),
  }));
}

export function addBotAutomation(botId: string, input: Omit<BotAutomation, 'id' | 'updatedAt'>): BotAutomation | undefined {
  let created: BotAutomation | undefined;
  mapBot(botId, (bot) => {
    const automation: BotAutomation = {
      ...input,
      id: makeBotId('auto'),
      updatedAt: Date.now(),
    };
    created = automation;
    return { ...bot, automations: [...bot.automations, automation], updatedAt: Date.now() };
  });
  return created;
}

export function updateBotAutomation(
  botId: string,
  automationId: string,
  patch: Partial<Omit<BotAutomation, 'id'>>,
): void {
  mapBot(botId, (bot) => ({
    ...bot,
    automations: bot.automations.map((automation) =>
      automation.id === automationId
        ? { ...automation, ...patch, id: automation.id, updatedAt: Date.now() }
        : automation,
    ),
    updatedAt: Date.now(),
  }));
}

export function removeBotAutomation(botId: string, automationId: string): void {
  mapBot(botId, (bot) => ({
    ...bot,
    automations: bot.automations.filter((automation) => automation.id !== automationId),
    updatedAt: Date.now(),
  }));
}

export function addBotItem(botId: string, input: Omit<BotItem, 'id' | 'createdAt' | 'updatedAt'>): BotItem | undefined {
  let created: BotItem | undefined;
  mapBot(botId, (bot) => {
    const now = Date.now();
    const item: BotItem = { ...input, id: makeBotId('item'), createdAt: now, updatedAt: now };
    created = item;
    return { ...bot, items: [item, ...bot.items].slice(0, 200), updatedAt: now };
  });
  return created;
}

export function updateBotItem(
  botId: string,
  itemId: string,
  patch: Partial<Omit<BotItem, 'id' | 'createdAt'>>,
): void {
  mapBot(botId, (bot) => ({
    ...bot,
    items: bot.items.map((item) =>
      item.id === itemId
        ? { ...item, ...patch, id: item.id, updatedAt: Date.now() }
        : item,
    ),
    updatedAt: Date.now(),
  }));
}

export function removeBotItem(botId: string, itemId: string): void {
  mapBot(botId, (bot) => ({
    ...bot,
    items: bot.items.filter((item) => item.id !== itemId),
    updatedAt: Date.now(),
  }));
}

export function appendBotMemory(botId: string, lines: string[]): void {
  const cleaned = lines.map((line) => line.trim()).filter(Boolean);
  if (cleaned.length === 0) return;
  mapBot(botId, (bot) => {
    const suffix = cleaned.map((line) => `- ${line}`).join('\n');
    const base = bot.memory.trimEnd();
    return {
      ...bot,
      memory: `${base}\n${suffix}\n`,
      updatedAt: Date.now(),
    };
  });
}

export function needsYouCount(bot: Bot): number {
  return bot.items.filter((item) => item.status === 'needs_you').length;
}

export function itemStatusLabel(status: BotItemStatus): string {
  switch (status) {
    case 'needs_you':
      return '需要你';
    case 'in_progress':
      return '进行中';
    case 'waiting':
      return '等待中';
    case 'planned':
      return '计划中';
    case 'closed':
      return '已关闭';
  }
}

/** Markdown files that make up a bot folder, mirroring Orca's SOUL.md/MEMORY.md. */
export function botMarkdownFiles(bot: Bot): Record<string, string> {
  return {
    'SOUL.md': bot.soul,
    'MEMORY.md': bot.memory,
    'BOT.md': [
      `# ${bot.name}`,
      '',
      bot.purpose,
      '',
      `- 模板：${bot.templateId ?? '自定义'}`,
      `- 技能：${bot.skills.join(', ') || '无'}`,
      `- 连接器：${bot.connectors.map((connector) => connector.id).join(', ') || '无'}`,
      `- 自动化：${bot.automations.length} 个`,
      '',
    ].join('\n'),
  };
}

export const BOTS_TEMPLATE_COUNT = BOT_TEMPLATES.length;
