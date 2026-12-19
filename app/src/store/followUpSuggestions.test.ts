import { describe, expect, it, vi } from 'vitest';
import {
  generateFollowUpSuggestions,
  parseFollowUpSuggestions,
} from './followUpSuggestions';
import type { ResolvedGatewayRoute } from '@/lib/modelGateway/types';

vi.mock('@/lib/modelGateway/modelGateway', () => ({
  completeGatewayText: vi.fn(),
}));

import { completeGatewayText } from '@/lib/modelGateway/modelGateway';

const mockRoute = {
  channelId: 'anthropic',
  providerId: 'kuro',
  modelId: 'claude-sonnet',
  adapter: 'claude-code',
  apiKey: 'test-key',
  baseUrl: 'https://example.invalid',
} as unknown as ResolvedGatewayRoute;

describe('parseFollowUpSuggestions', () => {
  it('parses standard JSON object with lead and items', () => {
    const raw = JSON.stringify({
      lead: '如果你想把其中一项落到具体实现上，我们可以继续：',
      items: [
        '设计 Moon 脸部与衣料环境漫反射权重规则',
        '细化 Moon 角色级主光防跳变与锚点混合逻辑',
        '梳理 Moon 1/4/12/24 人分 Pass 基线测试清单',
      ],
    });
    expect(parseFollowUpSuggestions(raw)).toEqual({
      lead: '如果你想把其中一项落到具体实现上，我们可以继续：',
      items: [
        '设计 Moon 脸部与衣料环境漫反射权重规则',
        '细化 Moon 角色级主光防跳变与锚点混合逻辑',
        '梳理 Moon 1/4/12/24 人分 Pass 基线测试清单',
      ],
    });
  });

  it('handles markdown code fences, deduplicates, and caps to 3 items', () => {
    const raw = [
      '```json',
      '{"lead":"继续推进：","items":["1. 补充单元测试","补充单元测试","2. 检查边界条件","3. 输出性能对比","4. 多余条目"]}',
      '```',
    ].join('\n');
    expect(parseFollowUpSuggestions(raw)).toEqual({
      lead: '继续推进：',
      items: ['补充单元测试', '检查边界条件', '输出性能对比'],
    });
  });

  it('accepts bare JSON string array without lead', () => {
    expect(
      parseFollowUpSuggestions('["对比两套渲染管线开销", "编写自动回归脚本"]'),
    ).toEqual({
      items: ['对比两套渲染管线开销', '编写自动回归脚本'],
    });
  });

  it('returns null for empty items or invalid JSON', () => {
    expect(parseFollowUpSuggestions('{"items":[]}')).toBeNull();
    expect(parseFollowUpSuggestions('not json at all')).toBeNull();
  });
});

describe('generateFollowUpSuggestions', () => {
  it('skips very short assistant replies without calling gateway', async () => {
    vi.mocked(completeGatewayText).mockClear();
    const res = await generateFollowUpSuggestions({
      route: mockRoute,
      userText: '你好',
      assistantText: '你好！',
      locale: 'zh-CN',
    });
    expect(res).toBeNull();
    expect(completeGatewayText).not.toHaveBeenCalled();
  });

  it('calls completeGatewayText and returns parsed suggestions', async () => {
    vi.mocked(completeGatewayText).mockResolvedValueOnce(
      JSON.stringify({
        lead: '可以继续深入：',
        items: ['补充渲染管线基准测试脚本', '对比移动端带宽占用'],
      }),
    );
    const res = await generateFollowUpSuggestions({
      route: mockRoute,
      userText: '帮我对比 Moon 与白银之城的角色渲染管线差异',
      assistantText:
        'Moon 桌面端通过只读主深度等值测试直接写入 SceneColor，省去了独立中间颜色与深度缓冲回写带宽。',
      locale: 'zh-CN',
    });
    expect(completeGatewayText).toHaveBeenCalledTimes(1);
    expect(res).toEqual({
      lead: '可以继续深入：',
      items: ['补充渲染管线基准测试脚本', '对比移动端带宽占用'],
    });
  });
});
