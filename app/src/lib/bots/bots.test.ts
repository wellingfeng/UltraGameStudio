import { beforeEach, describe, expect, it } from 'vitest';
import {
  BOT_TEMPLATES,
  BOT_TEMPLATE_CATEGORIES,
  buildSoulFromTemplate,
  templateCategoryName,
} from './templates';
import {
  BOT_CONNECTORS,
  connectorHowToAsk,
  connectorMeta,
  defaultHandleForBot,
} from './connectors';
import {
  addBotAutomation,
  addBotConnector,
  addBotItem,
  appendBotMemory,
  botMarkdownFiles,
  createBot,
  createBotChat,
  findBot,
  getBotsSnapshot,
  removeBotItem,
  resetBotsForTests,
  updateBot,
  updateBotAutomation,
  updateBotConnector,
  updateBotItem,
} from './store';
import {
  buildBotPrompt,
  extractBotMemory,
  stripBotPromptContext,
} from './prompt';
import {
  botScheduleOccurrence,
  describeBotAutomation,
  matchBotEventAutomations,
  nextBotScheduleRun,
} from './automations';
import type { BotAutomation } from './types';

beforeEach(() => {
  window.localStorage.clear();
  resetBotsForTests();
});

describe('Bot 模板目录（参考 Orca Bots）', () => {
  it('内置 24 个模板，覆盖 6 个分类，ID 唯一', () => {
    expect(BOT_TEMPLATES).toHaveLength(24);
    expect(new Set(BOT_TEMPLATES.map((template) => template.id)).size).toBe(24);
    const categories = new Set(BOT_TEMPLATES.map((template) => template.category));
    expect([...categories].sort()).toEqual(
      BOT_TEMPLATE_CATEGORIES.map((entry) => entry.id).sort(),
    );
    for (const entry of BOT_TEMPLATE_CATEGORIES) {
      expect(templateCategoryName(entry.id)).toBe(entry.name);
    }
  });

  it('包含 Orca 文档中的具体 Bot 模板', () => {
    const ids = new Set(BOT_TEMPLATES.map((template) => template.id));
    for (const id of [
      'pr-review',
      'bug-investigation',
      'dependency-updates',
      'unreviewed-work',
      'workspace-cleanup',
      'security-check',
      'release',
      'release-notes',
      'ci-failures',
      'deploy-watch',
      'support',
      'feedback',
      'bug-intake',
      'issue-triage',
      'briefing',
      'docs-upkeep',
      'spec-drafts',
      'backlog-cleanup',
      'incident-notes',
      'oncall-handoff',
      'followup',
      'standup',
      'email-digest',
      'meeting-prep',
    ]) {
      expect(ids.has(id), id).toBe(true);
    }
  });

  it('模板字段完整，定时使用五段 Cron，连接器合法', () => {
    const connectorIds = new Set(BOT_CONNECTORS.map((connector) => connector.id));
    for (const template of BOT_TEMPLATES) {
      expect(template.name.length, template.id).toBeGreaterThan(0);
      expect(template.line.length, template.id).toBeGreaterThan(0);
      expect(template.firstChat.length, template.id).toBeGreaterThan(0);
      expect(template.example).toHaveLength(2);
      for (const connector of template.connectors) {
        expect(connectorIds.has(connector), `${template.id}:${connector}`).toBe(true);
      }
      for (const schedule of template.schedules) {
        expect(schedule.cron.trim().split(/\s+/), `${template.id}:${schedule.id}`).toHaveLength(5);
        expect(schedule.prompt.length).toBeGreaterThan(0);
      }
      for (const event of template.events) {
        expect(event.source).toBeTruthy();
        expect(event.event).toBeTruthy();
        expect(event.prompt.length).toBeGreaterThan(0);
      }
    }
  });

  it('Soul 生成包含使命、技能与准则', () => {
    const template = BOT_TEMPLATES.find((entry) => entry.id === 'pr-review')!;
    const soul = buildSoulFromTemplate(template, '审稿人', '审查 PR');
    expect(soul).toContain('# SOUL.md');
    expect(soul).toContain('审稿人');
    expect(soul).toContain('审查 PR');
    expect(soul).toContain('pr-review-checklist');
  });
});

describe('Bot 连接器', () => {
  it('覆盖 Orca Bots 文档中的 9 种连接器', () => {
    expect(BOT_CONNECTORS.map((connector) => connector.id)).toEqual([
      'telegram',
      'feishu',
      'imessage',
      'slack',
      'discord',
      'github',
      'linear',
      'google',
      'webhooks',
    ]);
  });

  it('按 handle 生成具体提问方式', () => {
    const linear = connectorMeta('linear')!;
    expect(connectorHowToAsk(linear, 'scout')).toBe('在 issue 中 @scout，或添加标签 bot:scout');
    const slack = connectorMeta('slack')!;
    expect(connectorHowToAsk(slack, 'scout')).toBe('在频道 @scout，或私信它');
    expect(defaultHandleForBot('Scout Bot')).toBe('scout-bot');
    expect(defaultHandleForBot('审查机器人')).toMatch(/[a-z\u4e00-\u9fff]/);
  });
});

describe('Bot 存储', () => {
  it('从模板创建 Bot：自动化与连接器默认关闭，灵魂/记忆为 Markdown，主页对话就绪', () => {
    const bot = createBot({
      name: '审稿人',
      purpose: '审查等待我的 PR',
      workspaceId: 'ws_1',
      templateId: 'pr-review',
    });
    expect(bot.id).toMatch(/^bot_/);
    expect(bot.templateId).toBe('pr-review');
    expect(bot.soul).toContain('# SOUL.md');
    expect(bot.memory).toContain('# MEMORY.md');
    expect(bot.skills).toContain('pr-review-checklist');
    expect(bot.connectors.map((connector) => connector.id)).toEqual(['github']);
    expect(bot.connectors.every((connector) => !connector.enabled)).toBe(true);
    expect(bot.automations).toHaveLength(1);
    expect(bot.automations[0].kind).toBe('event');
    expect(bot.automations[0].enabled).toBe(false);
    expect(bot.chats).toHaveLength(1);
    expect(bot.homeChatId).toBe(bot.chats[0].id);
    expect(bot.chats[0].sessionId).toMatch(/^ses_bot_/);
    expect(getBotsSnapshot().bots[0].id).toBe(bot.id);
    expect(getBotsSnapshot().selectedBotId).toBe(bot.id);
    expect(window.localStorage.getItem('ultragamestudio.bots.v1')).toContain('审稿人');
  });

  it('自定义 Bot 可增删连接器、自动化、记忆与事项', () => {
    const bot = createBot({ name: 'Scout', purpose: '帮我盯着项目' });
    expect(bot.skills).toEqual([]);
    addBotConnector(bot.id, 'slack', { handle: 'scout' });
    expect(findBot(bot.id)!.connectors).toHaveLength(1);
    updateBotConnector(bot.id, 'slack', { enabled: true, fields: { channels: '#bugs' } });
    expect(findBot(bot.id)!.connectors[0]).toMatchObject({
      enabled: true,
      handle: 'scout',
      fields: { channels: '#bugs' },
    });
    const automation = addBotAutomation(bot.id, {
      kind: 'schedule',
      name: '晨报',
      enabled: false,
      prompt: '总结昨天的变化',
      cron: '0 9 * * 1-5',
      when: '工作日 9:00',
    })!;
    expect(findBot(bot.id)!.automations).toHaveLength(1);
    updateBotAutomation(bot.id, automation.id, { enabled: true });
    expect(findBot(bot.id)!.automations[0].enabled).toBe(true);
    appendBotMemory(bot.id, ['偏好结论先行', '默认中文']);
    expect(findBot(bot.id)!.memory).toContain('- 偏好结论先行');
    const item = addBotItem(bot.id, { title: '等你确认', status: 'needs_you' })!;
    expect(findBot(bot.id)!.items).toHaveLength(1);
    updateBotItem(bot.id, item.id, { status: 'closed' });
    expect(findBot(bot.id)!.items[0].status).toBe('closed');
    removeBotItem(bot.id, item.id);
    expect(findBot(bot.id)!.items).toHaveLength(0);
    const chat = createBotChat(bot.id, '专项任务')!;
    expect(findBot(bot.id)!.chats.some((entry) => entry.id === chat.id)).toBe(true);
    const files = botMarkdownFiles(findBot(bot.id)!);
    expect(Object.keys(files)).toEqual(['SOUL.md', 'MEMORY.md', 'BOT.md']);
    expect(files['SOUL.md']).toContain('# SOUL.md');
    expect(updateBot(bot.id, { name: 'Scout 2' })?.name).toBe('Scout 2');
  });
});

describe('Bot 提示词与记忆协议', () => {
  it('把 SOUL/MEMORY/技能/连接器带入隐藏上下文，并可还原用户消息', () => {
    const bot = createBot({ name: '审稿人', purpose: '审查 PR', templateId: 'pr-review' });
    const prompt = buildBotPrompt(bot, '帮我看看 #12', { reason: 'event', eventPayload: 'PR #12 opened' });
    expect(prompt).toContain('<ugs-bot-context>');
    expect(prompt).toContain(bot.soul.trim());
    expect(prompt).toContain('pr-review-checklist');
    expect(prompt).toContain('事件自动化');
    expect(prompt).toContain('PR #12 opened');
    expect(prompt.endsWith('帮我看看 #12')).toBe(true);
    expect(stripBotPromptContext(prompt)).toBe('帮我看看 #12');
  });

  it('提取并移除 BOT_MEMORY 标记', () => {
    const parsed = extractBotMemory(
      '审查完成。\n<<BOT_MEMORY>>用户偏好先看风险<<BOT_MEMORY_END>>\n<<BOT_MEMORY>>- 审查时附行号<<BOT_MEMORY_END>>',
    );
    expect(parsed.text).toBe('审查完成。');
    expect(parsed.memories).toEqual(['用户偏好先看风险', '审查时附行号']);
  });
});

describe('Bot 自动化', () => {
  const enabledSchedule: BotAutomation = {
    id: 'auto_1',
    kind: 'schedule',
    name: '晨报',
    enabled: true,
    prompt: '总结',
    cron: '0 9 * * 1-5',
    when: '工作日 9:00',
    updatedAt: 1,
  };

  it('按 Cron 计算到期与下次运行', () => {
    const monday = new Date('2026-03-02T09:00:00');
    expect(monday.getDay()).toBe(1);
    expect(botScheduleOccurrence(enabledSchedule, monday, monday.getTime() - 60_000)).toBe(
      monday.getTime(),
    );
    const sunday = new Date('2026-03-01T09:00:00');
    expect(botScheduleOccurrence(enabledSchedule, sunday, sunday.getTime() - 60_000)).toBeNull();
    const next = nextBotScheduleRun(enabledSchedule, new Date('2026-03-02T09:00:01'));
    expect(next?.getDate()).toBe(3);
    expect(next?.getHours()).toBe(9);
    expect(botScheduleOccurrence({ ...enabledSchedule, enabled: false }, monday, monday.getTime() - 60_000)).toBeNull();
    expect(describeBotAutomation(enabledSchedule)).toBe('工作日 9:00');
  });

  it('事件自动化只匹配启用 Bot 的启用事件', () => {
    const bot = createBot({ name: '分诊', purpose: '分诊 issue', templateId: 'issue-triage' });
    const auto = bot.automations[0];
    expect(matchBotEventAutomations(getBotsSnapshot().bots, 'github', 'issue_opened')).toHaveLength(0);
    updateBotAutomation(bot.id, auto.id, { enabled: true });
    expect(
      matchBotEventAutomations(getBotsSnapshot().bots, 'github', 'issue_opened').map(
        (match) => match.automation.id,
      ),
    ).toEqual([auto.id]);
    expect(matchBotEventAutomations(getBotsSnapshot().bots, 'github', 'pr_merged')).toHaveLength(0);
  });
});
