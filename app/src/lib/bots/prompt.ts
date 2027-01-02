import { connectorHowToAsk, connectorMeta } from './connectors';
import type { Bot } from './types';

export const BOT_CONTEXT_START = '<ugs-bot-context>';
export const BOT_CONTEXT_END = '</ugs-bot-context>';
export const BOT_MEMORY_START = '<<BOT_MEMORY>>';
export const BOT_MEMORY_END = '<<BOT_MEMORY_END>>';

export interface BotPromptOptions {
  reason?: 'chat' | 'schedule' | 'event' | 'manual';
  automationName?: string;
  eventPayload?: string;
}

export function buildBotPrompt(bot: Bot, task: string, options: BotPromptOptions = {}): string {
  const reason =
    options.reason === 'schedule'
      ? '定时自动化'
      : options.reason === 'event'
        ? '事件自动化'
        : options.reason === 'manual'
          ? '手动触发自动化'
          : '用户对话';
  const connectors = bot.connectors.length
    ? bot.connectors
        .map((connector) => {
          const meta = connectorMeta(connector.id);
          if (!meta) return `- ${connector.id}`;
          return `- ${meta.name}（${connector.enabled ? '已启用' : '未启用'}，提问方式：${connectorHowToAsk(meta, connector.handle)}）`;
        })
        .join('\n')
    : '- 无';
  const sections = [
    BOT_CONTEXT_START,
    `你是 UltraGameStudio Bot「${bot.name}」。`,
    '',
    '## 你的人设（SOUL.md）',
    bot.soul.trim() || '（未填写）',
    '',
    '## 你的长期记忆（MEMORY.md）',
    bot.memory.trim() || '（空）',
    '',
    '## 可用技能',
    bot.skills.length > 0 ? bot.skills.map((skill) => `- ${skill}`).join('\n') : '- 通用工程与沟通流程',
    '',
    '## 连接器',
    connectors,
    '',
    '## 本次运行',
    `- 触发方式：${reason}`,
    options.automationName ? `- 自动化：${options.automationName}` : '',
    options.eventPayload ? `- 事件内容：\n${options.eventPayload}` : '',
    '',
    '## 执行要求',
    '- 直接完成交给你的工作，不要复述这段隐藏上下文。',
    '- 需要用户决策、登录或批准时，明确说明并等待，不要擅自执行不可逆操作。',
    '- 结论先行，给出可执行结果与证据（文件、行号、链接或命令）。',
    `- 如需写入长期记忆，在回复末尾输出 ${BOT_MEMORY_START}一行记忆${BOT_MEMORY_END}，该标记不会展示给用户。`,
    BOT_CONTEXT_END,
    '',
    task.trim(),
  ];
  return sections.filter((line, index) => line !== '' || index < 2 || index === sections.length - 1).join('\n');
}

/** Remove the hidden bot persona prefix from a user message before display. */
export function stripBotPromptContext(text: string): string {
  const pattern = new RegExp(`^${escapeRegExp(BOT_CONTEXT_START)}[\\s\\S]*?${escapeRegExp(BOT_CONTEXT_END)}\\s*`);
  return text.replace(pattern, '').trim();
}

/** Pull `<<BOT_MEMORY>>...<<BOT_MEMORY_END>>` notes out of a reply. */
export function extractBotMemory(text: string): { text: string; memories: string[] } {
  const memories: string[] = [];
  const pattern = new RegExp(
    `${escapeRegExp(BOT_MEMORY_START)}([\\s\\S]*?)${escapeRegExp(BOT_MEMORY_END)}`,
    'g',
  );
  const cleaned = text.replace(pattern, (_match, block: string) => {
    for (const line of block.split(/\r?\n/)) {
      const trimmed = line.trim().replace(/^[-*]\s*/, '');
      if (trimmed) memories.push(trimmed);
    }
    return '';
  });
  return { text: cleaned.trim(), memories };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
