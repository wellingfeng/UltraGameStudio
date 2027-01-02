import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { simpleBlueprint } from '@/core/defaultBlueprint';
import { defaultComposer } from '@/store/sampleSessions';

const mocks = vi.hoisted(() => ({ complete: vi.fn() }));
vi.mock('@/lib/tauri', async (original) => ({
  ...(await original<typeof import('@/lib/tauri')>()),
  isTauri: () => false,
  tauriAvailable: () => false,
}));
vi.mock('@/lib/modelGateway/modelGateway', async (original) => ({
  ...(await original<typeof import('@/lib/modelGateway/modelGateway')>()),
  resolveDirectGatewayRoute: () => ({
    selection: { adapter: 'claude-code', modelClass: 'sonnet' },
    adapter: 'claude-code',
    modelClass: 'sonnet',
    apiKey: 'test',
    model: 'sonnet',
    transport: 'anthropic',
    mode: 'direct',
    label: '测试模型',
    source: 'global',
  }),
  completeGatewayText: mocks.complete,
}));

import { __resetSimpleChatRuntimeForTests, useStore } from '@/store/useStore';
import { historyStore } from '@/store/history/store';
import { getAiEditViewSource } from '@/store/channelRegistry';
import { stripBotPromptContext } from './prompt';
import {
  addBotAutomation,
  createBot,
  findBot,
  resetBotsForTests,
  updateBotAutomation,
} from './store';
import { runBotAutomation, runBotTurn, triggerBotEvent } from './runner';
import type { WorkspaceSummary } from '@/store/history/types';

beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto);
  window.localStorage.clear();
  resetBotsForTests();
  await historyStore.ready();
  mocks.complete.mockResolvedValue('测试回复');
});

afterEach(() => {
  __resetSimpleChatRuntimeForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  mocks.complete.mockReset();
});

async function setupWorkspaces(tag: string): Promise<{ foreground: WorkspaceSummary; target: WorkspaceSummary }> {
  const foreground = await historyStore.resolveWorkspaceByPath(`E:/bots-active-${tag}`);
  const target = await historyStore.resolveWorkspaceByPath(`E:/bots-target-${tag}`);
  useStore.setState({
    locale: 'zh-CN',
    historyReady: true,
    workspaces: [foreground, target],
    activeWorkspaceId: foreground.id,
    activeSessionId: 'foreground',
    workflow: simpleBlueprint('当前会话'),
    composer: { ...defaultComposer, workspace: foreground.path },
    composerBySession: {},
    messages: [{ id: 'fg', role: 'user', text: '当前会话内容', createdAt: 1 }],
    sessions: [],
    sessionTree: { [foreground.id]: [], [target.id]: [] },
    mode: 'design',
    aiEditingSessions: [],
    runningSessions: [],
    chattingSessions: [],
    waitingInputSessions: [],
    jobSessions: [],
  });
  return { foreground, target };
}

describe('Bot 使用真实 UGS 会话与模型入口运行', () => {
  it('对话写入独立 Bot 会话，不改变前台会话，并保留可清理的隐藏上下文', async () => {
    const { foreground, target } = await setupWorkspaces('chat');
    const bot = createBot({
      name: '审稿人',
      purpose: '审查 PR',
      workspaceId: target.id,
      templateId: 'pr-review',
    });
    const result = await runBotTurn(bot.id, '检查工程', { reason: 'chat' });
    expect(result.text).toContain('测试回复');
    expect(result.status).toBe('completed');
    expect(useStore.getState().activeWorkspaceId).toBe(foreground.id);
    expect(useStore.getState().activeSessionId).toBe('foreground');
    expect(useStore.getState().messages).toEqual([
      { id: 'fg', role: 'user', text: '当前会话内容', createdAt: 1 },
    ]);
    expect(useStore.getState().sessionTree[target.id].some((session) => session.id === result.sessionId)).toBe(true);
    const history = getAiEditViewSource(target.id, result.sessionId)!.messages;
    const user = history.find((message) => message.role === 'user')!;
    expect(user.text).toContain('<ugs-bot-context>');
    expect(stripBotPromptContext(user.text)).toBe('检查工程');
    expect(history.some((message) => message.role === 'assistant' && message.text.includes('测试回复'))).toBe(true);
    expect(findBot(bot.id)!.lastRunAt).toBeTypeOf('number');
  }, 20_000);

  it('回复里的 BOT_MEMORY 标记写入记忆并从回复中移除；自动化运行生成并关闭事项', async () => {
    const { target } = await setupWorkspaces('memory');
    mocks.complete.mockResolvedValue('已完成检查。\n<<BOT_MEMORY>>用户偏好先看风险<<BOT_MEMORY_END>>');
    const bot = createBot({ name: '助手', purpose: '帮我盯项目', workspaceId: target.id });
    const automation = addBotAutomation(bot.id, {
      kind: 'schedule',
      name: '每日摘要',
      enabled: true,
      prompt: '写今天的摘要',
      cron: '0 9 * * *',
      when: '每天 9:00',
    })!;
    const result = await runBotAutomation(bot.id, automation.id);
    expect(result.text).toContain('已完成检查。');
    expect(result.text).not.toContain('BOT_MEMORY');
    const current = findBot(bot.id)!;
    expect(current.memory).toContain('- 用户偏好先看风险');
    expect(current.automations.find((entry) => entry.id === automation.id)?.lastRunAt).toBeTypeOf('number');
    expect(current.items).toHaveLength(1);
    expect(current.items[0].status).toBe('closed');
    expect(current.items[0].detail).toContain('已完成检查');
  }, 20_000);

  it('事件入口只触发启用的匹配事件自动化', async () => {
    const { target } = await setupWorkspaces('event');
    mocks.complete.mockResolvedValue('建议标签：bug、windows');
    const bot = createBot({
      name: '分诊员',
      purpose: '分诊 issue',
      workspaceId: target.id,
      templateId: 'issue-triage',
    });
    const eventAutomation = bot.automations[0];
    expect(await triggerBotEvent('github', 'issue_opened', '#2210')).toBe(0);
    updateBotAutomation(bot.id, eventAutomation.id, { enabled: true });
    expect(await triggerBotEvent('github', 'issue_opened', '#2210')).toBe(1);
    expect(await triggerBotEvent('github', 'pr_merged', '#1')).toBe(0);
    expect(findBot(bot.id)!.items[0].status).toBe('closed');
    expect(findBot(bot.id)!.items[0].title).toBe(eventAutomation.name);
  }, 20_000);
});
