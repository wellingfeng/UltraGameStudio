import { historyStore } from '@/store/history/store';
import { sessionLiveStatus, useStore } from '@/store/useStore';
import { getAiEditViewSource } from '@/store/channelRegistry';
import type { Message } from '@/store/types';
import {
  addBotItem,
  appendBotMemory,
  findBot,
  getBotsSnapshot,
  updateBot,
  updateBotAutomation,
  updateBotItem,
} from './store';
import {
  buildBotPrompt,
  extractBotMemory,
  stripBotPromptContext,
} from './prompt';
import { matchBotEventAutomations } from './automations';
import type { Bot, BotAutomation, BotEventSource } from './types';

export interface BotTurnOptions {
  chatId?: string;
  reason?: 'chat' | 'schedule' | 'event' | 'manual';
  title?: string;
  automationName?: string;
  eventPayload?: string;
  automationId?: string;
}

export interface BotTurnResult {
  text: string;
  status: 'completed' | 'waiting';
  sessionId: string;
  workspaceId: string;
  itemId?: string;
}

const queues = new Map<string, Promise<unknown>>();

function serialized<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  queues.set(key, next);
  void next.finally(() => {
    if (queues.get(key) === next) queues.delete(key);
  });
  return next;
}

function botReplyText(messages: Message[]): string {
  return messages
    .map((message) => stripBotPromptContext(message.text))
    .filter(Boolean)
    .join('\n\n');
}

function interactionText(message: Message | undefined): string {
  if (!message?.interaction) return '';
  const interaction = message.interaction;
  const prompt = 'prompt' in interaction ? String(interaction.prompt) : '';
  const options =
    'options' in interaction && Array.isArray(interaction.options)
      ? interaction.options
          .map((option: unknown) =>
            typeof option === 'string' ? option : (option as { label?: string }).label ?? '',
          )
          .filter(Boolean)
          .join(' / ')
      : '';
  return [prompt, options].filter(Boolean).join('\n');
}

async function ensureBotSession(bot: Bot, chatId: string, workspaceId: string): Promise<string> {
  const chat = bot.chats.find((entry) => entry.id === chatId) ?? bot.chats[0];
  const sessionId = chat?.sessionId ?? `ses_${bot.id}_${chatId}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
  const existing = await historyStore.getSession(workspaceId, sessionId);
  if (existing) return sessionId;
  const record = await historyStore.createSession({
    workspaceId,
    id: sessionId,
    title: `Bot · ${bot.name}`,
    isWorkflow: false,
    messages: [],
    metadata: { botId: bot.id, botChatId: chatId },
  });
  const session = {
    id: record.id,
    workspaceId: record.workspaceId,
    title: record.title,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    isWorkflow: false,
    messageCount: 0,
  };
  useStore.setState((current) => ({
    sessions:
      current.activeWorkspaceId === workspaceId
        ? [session, ...current.sessions.filter((entry) => entry.id !== session.id)]
        : current.sessions,
    sessionTree: {
      ...current.sessionTree,
      [workspaceId]: [
        session,
        ...(current.sessionTree[workspaceId] ?? []).filter((entry) => entry.id !== session.id),
      ],
    },
  }));
  return sessionId;
}

function resolveWorkspaceId(bot: Bot, explicit?: string): string {
  const state = useStore.getState();
  const candidates = [
    explicit,
    bot.workspaceId,
    state.activeWorkspaceId ?? undefined,
    state.workspaces[0]?.id,
  ];
  for (const candidate of candidates) {
    if (candidate && state.workspaces.some((workspace) => workspace.id === candidate)) {
      return candidate;
    }
  }
  throw new Error('请先为这个 Bot 选择一个可用项目。');
}

export async function runBotTurn(
  botId: string,
  prompt: string,
  options: BotTurnOptions = {},
): Promise<BotTurnResult> {
  const task = prompt.trim();
  if (!task) throw new Error('消息不能为空。');
  const snapshot = getBotsSnapshot();
  if (!snapshot.enabled) throw new Error('Bots 功能已关闭，请先在 Bots 设置中启用。');
  const bot = findBot(botId);
  if (!bot) throw new Error('找不到这个 Bot。');
  if (!bot.enabled) throw new Error('这个 Bot 已停用。');
  const chatId = options.chatId ?? bot.homeChatId;
  const workspaceId = resolveWorkspaceId(bot);

  return serialized(`${bot.id}/${chatId}`, async () => {
    const state = useStore.getState();
    if (!state.historyReady) throw new Error('项目历史尚未就绪，请稍后再试。');
    const sessionId = await ensureBotSession(bot, chatId, workspaceId);
    const record = await historyStore.getSession(workspaceId, sessionId);
    const base = getAiEditViewSource(workspaceId, sessionId)?.messages ?? record?.messages ?? [];
    const previousIds = new Set(base.map((message) => message.id));
    const reason = options.reason ?? 'chat';
    const tracked = snapshot.trackItems && bot.settings.trackItems;
    let itemId: string | undefined;
    if (tracked && reason !== 'chat') {
      const item = addBotItem(bot.id, {
        title: options.title || task.slice(0, 80),
        detail: task.slice(0, 500),
        status: 'in_progress',
        source: reason,
        workspaceId,
        sessionId,
        ...(options.automationId ? { automationId: options.automationId } : {}),
      });
      itemId = item?.id;
    }

    try {
      const accepted = useStore.getState().sendPrompt(
        buildBotPrompt(bot, task, {
          reason,
          automationName: options.automationName,
          eventPayload: options.eventPayload,
        }),
        { locale: 'zh-CN', externalSession: { workspaceId, sessionId, messages: base } },
      );
      if (!accepted) throw new Error('模型未接受消息，请检查项目模型配置。');

      const target = { workspaceId, sessionId };
      let status = sessionLiveStatus(target, useStore.getState());
      const deadline = Date.now() + 30 * 60 * 1000;
      while (status && status !== 'waiting') {
        if (Date.now() > deadline) throw new Error('Bot 运行超时，请稍后在会话中查看。');
        await new Promise<void>((resolve) => setTimeout(resolve, 250));
        status = sessionLiveStatus(target, useStore.getState());
      }

      const source = getAiEditViewSource(workspaceId, sessionId);
      const messages =
        source?.messages ?? (await historyStore.getSession(workspaceId, sessionId))?.messages ?? [];
      const fresh = messages.filter(
        (message) => message.role === 'assistant' && !message.localOnly && !previousIds.has(message.id),
      );
      const memories: string[] = [];
      const cleaned = fresh.map((message) => {
        const parsed = extractBotMemory(message.text);
        memories.push(...parsed.memories);
        return { message, text: parsed.text };
      });
      const lastInteractionMessage = [...messages]
        .reverse()
        .find((message) => message.role === 'assistant' && message.interaction);
      const waiting = status === 'waiting';
      const reply =
        [
          botReplyText(cleaned.filter((entry) => entry.text).map((entry) => ({ ...entry.message, text: entry.text }))),
          waiting ? interactionText(lastInteractionMessage) : '',
        ]
          .filter(Boolean)
          .join('\n\n') || '本轮处理结束，未产生文字回复。';

      if (memories.length > 0) appendBotMemory(bot.id, memories);
      updateBot(bot.id, { lastRunAt: Date.now(), lastError: undefined });

      if (itemId) {
        updateBotItem(bot.id, itemId, {
          status: waiting ? 'needs_you' : 'closed',
          detail: reply.slice(0, 800),
        });
      } else if (tracked && waiting) {
        const item = addBotItem(bot.id, {
          title: `等待你回复：${task.slice(0, 60)}`,
          detail: reply.slice(0, 800),
          status: 'needs_you',
          source: 'chat',
          workspaceId,
          sessionId,
        });
        itemId = item?.id;
      }

      return {
        text: reply,
        status: waiting ? 'waiting' : 'completed',
        sessionId,
        workspaceId,
        ...(itemId ? { itemId } : {}),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      updateBot(bot.id, { lastError: message });
      if (itemId) {
        updateBotItem(bot.id, itemId, { status: 'needs_you', detail: `运行失败：${message}` });
      }
      throw error;
    }
  });
}

/** Run one automation now (manual trigger or schedule/event runner). */
export async function runBotAutomation(
  botId: string,
  automationId: string,
  eventPayload?: string,
): Promise<BotTurnResult> {
  const bot = findBot(botId);
  const automation = bot?.automations.find((entry) => entry.id === automationId);
  if (!bot || !automation) throw new Error('找不到这个自动化。');
  try {
    const result = await runBotTurn(bot.id, automation.prompt, {
      chatId: bot.homeChatId,
      reason: automation.kind,
      title: automation.name || automation.what || '自动化任务',
      automationName: automation.name,
      automationId: automation.id,
      eventPayload:
        eventPayload ??
        (automation.kind === 'event'
          ? `事件 ${automation.source ?? ''}/${automation.event ?? ''} 触发`
          : undefined),
    });
    updateBotAutomation(bot.id, automation.id, { lastRunAt: Date.now(), lastError: undefined });
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    updateBotAutomation(bot.id, automation.id, { lastRunAt: Date.now(), lastError: message });
    throw error;
  }
}

/** Dispatch an event from a connector or integration to matching enabled automations. */
export async function triggerBotEvent(
  source: BotEventSource,
  event: string,
  payload = '',
): Promise<number> {
  const snapshot = getBotsSnapshot();
  if (!snapshot.enabled) return 0;
  const matches = matchBotEventAutomations(snapshot.bots, source, event);
  let ran = 0;
  for (const match of matches) {
    try {
      await runBotAutomation(match.bot.id, match.automation.id, payload || `事件 ${source}/${event}`);
      ran += 1;
    } catch (error) {
      console.error('[bots] 事件自动化运行失败', match.bot.id, match.automation.id, error);
    }
  }
  return ran;
}

export function botNeedsYouCount(botId: string): number {
  const bot = findBot(botId);
  if (!bot) return 0;
  return bot.items.filter((item) => item.status === 'needs_you').length;
}

export type { BotAutomation };
