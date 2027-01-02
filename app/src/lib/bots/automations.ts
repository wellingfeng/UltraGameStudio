import type { ScheduledTaskConfig } from '@/store/types';
import { nextScheduledTaskRun, scheduledTaskOccurrence } from '@/lib/scheduledTasks';
import type { Bot, BotAutomation, BotEventSource } from './types';

const EVENT_SOURCE_LABEL: Record<BotEventSource, string> = {
  github: 'GitHub',
  linear: 'Linear',
  slack: 'Slack',
  discord: 'Discord',
  telegram: 'Telegram',
  feishu: '飞书 / Lark',
  imessage: 'iMessage',
  google: 'Google',
  calendar: 'Google 日历',
  webhooks: 'Webhooks',
};

export function eventSourceLabel(source: BotEventSource | undefined): string {
  return source ? EVENT_SOURCE_LABEL[source] : '未知';
}

function pseudoTask(automation: BotAutomation): ScheduledTaskConfig {
  return {
    name: automation.name,
    cronExpression: automation.cron,
    enabled: automation.enabled && automation.kind === 'schedule',
    reminderText: automation.prompt,
    hour: 0,
    minute: 0,
    second: 0,
    weekdays: [],
    repeat: true,
    remindOnRun: false,
    updatedAt: automation.updatedAt,
    ...(automation.lastRunAt === undefined ? {} : { lastRunAt: automation.lastRunAt }),
  };
}

/** Latest due schedule occurrence between `since` and `now`, if any. */
export function botScheduleOccurrence(
  automation: BotAutomation,
  now: Date,
  since: number,
): number | null {
  if (automation.kind !== 'schedule' || !automation.enabled || !automation.cron) return null;
  return scheduledTaskOccurrence(pseudoTask(automation), now, since);
}

export function nextBotScheduleRun(
  automation: BotAutomation,
  after = new Date(),
): Date | null {
  if (automation.kind !== 'schedule' || !automation.enabled || !automation.cron) return null;
  return nextScheduledTaskRun(pseudoTask(automation), after);
}

export function describeBotAutomation(automation: BotAutomation): string {
  if (automation.kind === 'schedule') {
    if (automation.when) return automation.when;
    return automation.cron ? `Cron ${automation.cron}` : '未设置时间';
  }
  return `${eventSourceLabel(automation.source)} · ${automation.event ?? '事件'}`;
}

export interface MatchedBotEvent {
  bot: Bot;
  automation: BotAutomation;
}

export function matchBotEventAutomations(
  bots: readonly Bot[],
  source: BotEventSource,
  event: string,
): MatchedBotEvent[] {
  const matches: MatchedBotEvent[] = [];
  for (const bot of bots) {
    if (!bot.enabled) continue;
    for (const automation of bot.automations) {
      if (automation.kind !== 'event' || !automation.enabled) continue;
      if (automation.source === source && automation.event === event) {
        matches.push({ bot, automation });
      }
    }
  }
  return matches;
}
