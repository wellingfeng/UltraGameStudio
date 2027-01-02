import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ tauri: false, invoke: vi.fn() }));
vi.mock('@/lib/tauri', () => ({ tauriAvailable: () => native.tauri }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));

import {
  cleanCandidateText,
  collectTemporaryChatInputEntries,
  extractHistoryEntriesFromJson,
  resetInputRecommendationCacheForTests,
  selectInputRecommendations,
} from './inputRecommendations';
import { CHAT_SESSIONS_STORAGE_PREFIX, type ChatSessions } from './sessions';

const NOW = Date.parse('2026-12-28T00:00:00Z');
const daysAgo = (days: number) => NOW - days * 86_400_000;

beforeEach(() => {
  native.tauri = false;
  native.invoke.mockReset();
  localStorage.clear();
  resetInputRecommendationCacheForTests();
});
afterEach(() => { vi.restoreAllMocks(); });

describe('随手聊输入推荐筛选', () => {
  it('冷启动没有任何历史输入时返回空数组', () => {
    expect(selectInputRecommendations([], { now: NOW })).toEqual([]);
    expect(selectInputRecommendations([{ text: '   ', updatedAt: NOW }], { now: NOW })).toEqual([]);
  });

  it('优先给出 3 个高频且近期的真实输入，不足 3 个时给实际数量、不填默认项', () => {
    const entries = [
      ...Array.from({ length: 4 }, (_, i) => ({ text: '你用易于理解的方式解释给我听', updatedAt: daysAgo(i + 1) })),
      ...Array.from({ length: 2 }, (_, i) => ({ text: '反馈最新进度', updatedAt: daysAgo(i + 1) })),
      { text: '找到原因了吗', updatedAt: daysAgo(2) },
      { text: '很低频的一次性长问题，只问过一次而且时间很久远，不应该排进前三的位置，先看看排序结果如何再说', updatedAt: daysAgo(120) },
    ];
    expect(selectInputRecommendations(entries, { now: NOW })).toEqual([
      '你用易于理解的方式解释给我听',
      '反馈最新进度',
      '找到原因了吗',
    ]);
    expect(selectInputRecommendations(entries.slice(0, 5), { now: NOW })).toHaveLength(2);
    expect(selectInputRecommendations(entries.slice(0, 4), { limit: 1, now: NOW })).toEqual(['你用易于理解的方式解释给我听']);
  });

  it('过滤路径、截图临时文件、代码块、斜杠命令、编号引用和过短过长内容', () => {
    expect(cleanCandidateText('`E:\\Game\\a.png`')).toBeNull();
    expect(cleanCandidateText('E:\\Game\\a.png')).toBeNull();
    expect(cleanCandidateText('看这张截图 `E:\\Game\\.ultragamestudio\\clipboard-images\\pasted-1798442590153-abc-0.png`')).toBeNull();
    expect(cleanCandidateText('```\nconst a = 1;\n```')).toBeNull();
    expect(cleanCandidateText('/clear')).toBeNull();
    expect(cleanCandidateText('6. P2：后半帧碎片化 这个是什么意思')).toBeNull();
    expect(cleanCandidateText('9、小 pass 碎裂 这个是什么意思')).toBeNull();
    expect(cleanCandidateText('https://example.com/page')).toBeNull();
    expect(cleanCandidateText('1')).toBeNull();
    expect(cleanCandidateText('？？？')).toBeNull();
    expect(cleanCandidateText('x'.repeat(121))).toBeNull();
    expect(cleanCandidateText('第一行\n第二行\n第三行\n第四行')).toBeNull();
    expect(cleanCandidateText('3D 渲染管线是什么')).toBe('3D 渲染管线是什么');
  });

  it('折叠多余空白、按归一化文本合并重复次数，并抑制近似重复占位', () => {
    const entries = [
      { text: '  反馈   当前\n最新进度 ', updatedAt: daysAgo(1) },
      { text: '反馈当前最新进度', updatedAt: daysAgo(1) },
      { text: '反馈当前进度', updatedAt: daysAgo(1) },
      { text: 'Android 画质档位怎么配置', updatedAt: daysAgo(2) },
    ];
    expect(cleanCandidateText('  反馈   当前\n最新进度 ')).toBe('反馈 当前 最新进度');
    const picked = selectInputRecommendations(entries, { now: NOW });
    expect(picked[0]).toBe('反馈 当前 最新进度');
    expect(picked).toContain('Android 画质档位怎么配置');
    expect(picked.some(item => item === '反馈当前进度')).toBe(false);
  });

  it('排除当前会话已经问过的问题', () => {
    const entries = [
      { text: '反馈最新进度', updatedAt: daysAgo(1) },
      { text: '你用易于理解的方式解释给我听', updatedAt: daysAgo(1) },
    ];
    expect(selectInputRecommendations(entries, { excludeTexts: ['反馈最新进度。'], now: NOW }))
      .toEqual(['你用易于理解的方式解释给我听']);
  });

  it('解析历史 JSON 时忽略坏数据并为同一会话内较晚轮次给出较新时间', () => {
    expect(extractHistoryEntriesFromJson('not json')).toEqual([]);
    expect(extractHistoryEntriesFromJson(JSON.stringify({ sessions: 'bad' }))).toEqual([]);
    const entries = extractHistoryEntriesFromJson(JSON.stringify({
      sessions: [{ updatedAt: 100_000, turns: [{ user: '第一个问题' }, { user: '' }, { user: '第三个问题' }] }],
    }));
    expect(entries).toEqual([
      { text: '第一个问题', updatedAt: 98_000 },
      { text: '第三个问题', updatedAt: 100_000 },
    ]);
  });

  it('桌面模式下聚合所有随手聊历史文件并合并内存中新输入，单文件或命令失败不影响整体', async () => {
    native.tauri = true;
    const files = new Map<string, string>([
      ['temporary-chat/a.json', JSON.stringify({ sessions: [{ updatedAt: daysAgo(1), turns: [{ user: '渲染管线优化怎么分析' }, { user: '渲染管线优化怎么分析' }] }] })],
      ['temporary-chat/b.json', JSON.stringify({ sessions: [{ updatedAt: daysAgo(1), turns: [{ user: '安卓阴影带宽如何降低' }, { user: '安卓阴影带宽如何降低' }] }] })],
      ['temporary-chat/broken.json', '{broken'],
      ['temporary-chat/read-fail.json', ''],
      ['temporary-chat/subdir', 'ignore'],
    ]);
    native.invoke.mockImplementation(async (command: string, args: { relPath: string }) => {
      if (command === 'history_list_dir') return [...files.keys()].map(path => path.replace('temporary-chat/', ''));
      if (command === 'history_read_json') {
        if (args.relPath.endsWith('read-fail.json')) throw new Error('io error');
        return files.get(args.relPath) ?? null;
      }
      throw new Error(`unexpected command: ${command}`);
    });
    const legacyKey = CHAT_SESSIONS_STORAGE_PREFIX + encodeURIComponent('legacy');
    localStorage.setItem(legacyKey, JSON.stringify({
      sessions: [{ updatedAt: daysAgo(1), turns: [{ user: '材质编译报错怎么排查' }, { user: '材质编译报错怎么排查' }] }],
    }));
    const liveGroup = {
      key: `live-${crypto.randomUUID()}`,
      sessions: [{ id: 'm1', title: '内存', updatedAt: NOW, turns: [
        { user: '缓存命中率低是什么原因', assistant: '', status: 'done' },
        { user: '缓存命中率低是什么原因', assistant: '', status: 'done' },
      ] }],
    } as unknown as ChatSessions;

    const entries = await collectTemporaryChatInputEntries([liveGroup]);
    expect(selectInputRecommendations(entries, { now: NOW })).toHaveLength(3);
    expect(selectInputRecommendations(entries, { limit: 10, now: NOW })).toEqual(expect.arrayContaining([
      '渲染管线优化怎么分析', '安卓阴影带宽如何降低', '材质编译报错怎么排查', '缓存命中率低是什么原因',
    ]));
    expect(native.invoke).toHaveBeenCalledWith('history_list_dir', { relPath: 'temporary-chat' });
  });

  it('history_list_dir 不可用时退回到内存与 localStorage 数据且不抛错', async () => {
    native.tauri = true;
    native.invoke.mockImplementation(async (command: string) => {
      throw new Error(`unexpected command: ${command}`);
    });
    localStorage.setItem(CHAT_SESSIONS_STORAGE_PREFIX + encodeURIComponent('only-local'), JSON.stringify({
      sessions: [{ updatedAt: daysAgo(1), turns: [{ user: '仅本地存储的问题' }, { user: '仅本地存储的问题' }] }],
    }));
    const entries = await collectTemporaryChatInputEntries();
    expect(selectInputRecommendations(entries, { now: NOW })).toEqual(['仅本地存储的问题']);
  });
});
