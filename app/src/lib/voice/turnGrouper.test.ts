import { describe, expect, it, vi } from 'vitest';
import { VoiceTurnGrouper } from './turnGrouper';
import { buildVoiceInstructions, pickVoiceHistoryMessages } from './liveTypes';
import type { Message } from '@/store/types';

describe('VoiceTurnGrouper', () => {
  it('emits one Q/A turn on silence after assistant finishes and does not double emit', () => {
    const onTurn = vi.fn();
    const g = new VoiceTurnGrouper(onTurn);
    g.pushInput('你好', 0, 100, 1000);
    g.pushInput('，今天天气怎样', 100, 400, 1200);
    g.pushOutput('今天晴', 450, 800, 1500);
    g.pushOutput('，最高25度。', 800, 1200, 1800);

    g.tick(3000);
    expect(onTurn).not.toHaveBeenCalled();
    g.tick(5300);
    expect(onTurn).toHaveBeenCalledTimes(1);
    expect(onTurn).toHaveBeenCalledWith({ userText: '你好，今天天气怎样', assistantText: '今天晴，最高25度。' });

    g.tick(10000);
    g.flush();
    expect(onTurn).toHaveBeenCalledTimes(1);
  });

  it('flushes previous Q/A before a new user question starts after assistant speech', () => {
    const onTurn = vi.fn();
    const g = new VoiceTurnGrouper(onTurn);
    g.pushInput('第一句', 0, 300, 1000);
    g.pushOutput('回答一', 400, 1000, 1500);
    g.pushInput('第二句追问', 1400, 1800, 2500);
    expect(onTurn).toHaveBeenCalledTimes(1);
    expect(onTurn.mock.calls[0][0]).toEqual({ userText: '第一句', assistantText: '回答一' });
    expect(g.current()).toEqual({ userText: '第二句追问', assistantText: '' });

    g.pushOutput('回答二', 1900, 2400, 2800);
    g.flush();
    expect(onTurn).toHaveBeenCalledTimes(2);
    expect(onTurn.mock.calls[1][0]).toEqual({ userText: '第二句追问', assistantText: '回答二' });
  });

  it('merges consecutive user utterances with short pauses and ignores empty buffers', () => {
    const onTurn = vi.fn();
    const g = new VoiceTurnGrouper(onTurn);
    g.flush();
    g.pushInput('等一下', 0, 200, 1000);
    g.pushInput('，还有个问题', 500, 900, 1600);
    expect(g.current().userText).toBe('等一下，还有个问题');
    g.pushOutput('请说', 1000, 1200, 1800);
    g.flush();
    expect(onTurn).toHaveBeenCalledWith({ userText: '等一下，还有个问题', assistantText: '请说' });
  });
});

describe('voice liveTypes helpers', () => {
  it('picks recent non-localOnly user/assistant messages without code blocks and within char budget', () => {
    const mk = (role: Message['role'], text: string, localOnly = false, id = Math.random().toString()): Message => ({
      id,
      role,
      text,
      localOnly,
      createdAt: 1,
    });
    const msgs: Message[] = [
      mk('system' as Message['role'], 'system prompt'),
      mk('assistant', '本地中断提示', true),
      mk('user', '第一条问题'),
      mk('assistant', '回答里带代码```ts\nconst a = 1;\n```结束'),
      ...Array.from({ length: 20 }, (_, i) => mk('user', `后续问题${i}`)),
    ];
    const picked = pickVoiceHistoryMessages(msgs, 12, 2000);
    expect(picked.length).toBeLessThanOrEqual(12);
    expect(picked.every((p) => p.role === 'user' || p.role === 'assistant')).toBe(true);
    expect(picked.some((p) => p.text.includes('本地中断提示'))).toBe(false);
    const assistantItem = pickVoiceHistoryMessages([msgs[3]]).find((p) => p.role === 'assistant');
    expect(assistantItem?.text).not.toContain('const a = 1');
  });

  it('builds concise spoken-style instructions', () => {
    expect(buildVoiceInstructions({ locale: 'zh-CN', workspacePath: 'E:\\Game' })).toContain('E:\\Game');
    expect(buildVoiceInstructions({ locale: 'en-US' })).toContain('1 to 3 short sentences');
  });
});
