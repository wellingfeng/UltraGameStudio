import { describe, expect, it } from 'vitest';
import { appendPreviousRoundContext, formatChatTranscript, stripReasoningTags } from './useStore';

type TranscriptMessage = Parameters<typeof formatChatTranscript>[0][number];

const msg = (id: string, role: 'user' | 'assistant', text: string): TranscriptMessage => ({
  id,
  role,
  text,
  createdAt: 1,
});

describe('stripReasoningTags', () => {
  it('strips closed <think> and <thinking> blocks while preserving answer prose', () => {
    const raw =
      '<think>很长的内部推理\n第二行</think>\n正文第一段\n<THINKING>more thoughts</THINKING>\n正文第二段';
    expect(stripReasoningTags(raw)).toBe('正文第一段\n\n正文第二段');
  });

  it('strips unclosed trailing <think> and nested think tags', () => {
    expect(stripReasoningTags('<think>外层<thinking>内层</thinking>外层尾部</think>答案正文<think>未闭合推理')).toBe(
      '答案正文',
    );
  });

  it('returns empty string when message contains only reasoning', () => {
    expect(stripReasoningTags('<think>only reasoning</think>')).toBe('');
  });
});

describe('formatChatTranscript', () => {
  it('removes assistant <think> blocks so huge DeepSeek reasoning does not bloat follow-up prompts', () => {
    const hugeThink = '推'.repeat(70_000);
    const messages: TranscriptMessage[] = [
      msg('u1', 'user', '把文档改成 V2'),
      msg('a1', 'assistant', `⏱ 19:00:00 → 19:02:00 · 耗时 2m\n⚙ 模型：deepseek\n<think>${hugeThink}</think>\n已完成 V2 修改。`),
      msg('u2', 'user', '现在重写成 V3'),
    ];

    const out = formatChatTranscript(messages);
    expect(out).not.toContain('<think>');
    expect(out).not.toContain('推推推');
    expect(out).toContain('用户：把文档改成 V2');
    expect(out).toContain('助手：已完成 V2 修改。');
    expect(out).toContain('用户：现在重写成 V3');
    expect(out.length).toBeLessThan(200);
  });

  it('keeps <think> literal text inside user messages intact', () => {
    const messages: TranscriptMessage[] = [
      msg('u1', 'user', '为什么 <think>标签</think> 没剥离？'),
      msg('a1', 'assistant', '<think>内部思考</think>因为旧代码没处理。'),
    ];

    const out = formatChatTranscript(messages);
    expect(out).toContain('用户：为什么 <think>标签</think> 没剥离？');
    expect(out).toContain('助手：因为旧代码没处理。');
    expect(out).not.toContain('内部思考');
  });

  it('enforces maxChars budget by dropping oldest turns first and keeping newest turns', () => {
    const messages: TranscriptMessage[] = [
      msg('u1', 'user', '旧消息一：' + 'A'.repeat(120)),
      msg('a1', 'assistant', '旧回复一：' + 'B'.repeat(120)),
      msg('u2', 'user', '最新问题：生成 V3 版本'),
      msg('a2', 'assistant', '最新回复：好的'),
    ];

    const out = formatChatTranscript(messages, 20, 100);
    expect(out.length).toBeLessThanOrEqual(100);
    expect(out).not.toContain('旧消息一');
    expect(out).not.toContain('旧回复一');
    expect(out).toContain('用户：最新问题：生成 V3 版本');
    expect(out).toContain('助手：最新回复：好的');
  });

  it('clips a single oversized latest entry instead of exceeding budget or returning empty', () => {
    const messages: TranscriptMessage[] = [
      msg('u1', 'user', '早期消息'),
      msg('a1', 'assistant', '开头标志-' + 'X'.repeat(500) + '-结尾标志'),
    ];

    const out = formatChatTranscript(messages, 20, 120);
    expect(out.length).toBeLessThanOrEqual(120);
    expect(out).toContain('开头标志-');
    expect(out).toContain('-结尾标志');
    expect(out).toContain('已省略中间过长历史');
  });

  it('still respects maxChars when maxTurns is Infinity (model switch unseen transcript)', () => {
    const messages: TranscriptMessage[] = Array.from({ length: 10 }, (_, idx) =>
      msg(`m${idx}`, idx % 2 === 0 ? 'user' : 'assistant', `第${idx}条：` + '文'.repeat(80)),
    );

    const out = formatChatTranscript(messages, Number.POSITIVE_INFINITY, 220);
    expect(out.length).toBeLessThanOrEqual(220);
    expect(out).toContain('第9条：');
    expect(out).not.toContain('第0条：');
  });
});

describe('appendPreviousRoundContext', () => {
  it('collapses massive <<UGS_TOOL>> sentinels into a compact digest and strips <think> blocks so continuation prompts stay well under Codex 1 MiB limit', () => {
    const hugeToolSentinel = `<<UGS_TOOL>>${JSON.stringify({
      id: 'exec-1',
      name: 'shell',
      subject: 'build android apk',
      status: 'done',
      result: '编译完成：' + 'X'.repeat(1_200_000),
    })}<<UGS_TOOL_END>>`;
    const body = `⏱ 09:59:41 → 11:00:38 · 耗时 1h 00m 57s\n⚙ 路由：KuroCodeX · 模型：gpt-6.2-sol\n<think>内部推理</think>\nM0 已通过，M1 编译打包完成。\n${hugeToolSentinel}\n请选择后续验收方式。`;

    const out = appendPreviousRoundContext('', body);
    expect(out).not.toContain('<<UGS_TOOL>>');
    expect(out).not.toContain('<<UGS_TOOL_END>>');
    expect(out).not.toContain('内部推理');
    expect(out).not.toContain('⏱ ');
    expect(out).not.toContain('⚙ 路由：');
    expect(out).toContain('M0 已通过，M1 编译打包完成。');
    expect(out).toContain('请选择后续验收方式。');
    expect(out).toContain('build android apk');
    expect(out).toContain('编译完成：');
    expect(out.length).toBeLessThan(1_000);
  });

  it('caps accumulated multi-round context to maxChars budget', () => {
    const round1 = '第一轮开头-' + 'A'.repeat(400) + '-第一轮结尾';
    const round2 = '第二轮开头-' + 'B'.repeat(400) + '-第二轮结尾';
    let ctx = appendPreviousRoundContext('', round1, 200);
    ctx = appendPreviousRoundContext(ctx, round2, 200);

    expect(ctx.length).toBeLessThanOrEqual(200);
    expect(ctx).toContain('第二轮结尾');
    expect(ctx).toContain('已省略中间过长历史');
  });

  it('keeps existing context unchanged when round body only contains ephemeral tools or reasoning', () => {
    const existing = '\n本轮已完成的过程（仅作上下文；不要重复执行已完成的工具调用）：\n上一轮结论\n';
    const onlyEphemeral = '<<UGS_TOOL>>{"id":"t1","name":"status","status":"running","ephemeral":true}<<UGS_TOOL_END>><think>思考</think>';
    expect(appendPreviousRoundContext(existing, onlyEphemeral)).toBe(existing);
  });
});
