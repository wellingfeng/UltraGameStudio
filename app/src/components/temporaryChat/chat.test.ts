import { describe, expect, it, vi } from 'vitest';
import { loadTemporaryChatSettings, saveTemporaryChatSettings } from '@/lib/temporaryChatSettings';
import { TemporaryChat, handleChatAction, type ChatEvent, type ChatPort, type ChatRequest } from './chat';
import { allChatSessionGroups, ChatSessions, type ChatSession } from './sessions';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({ ...await importOriginal<typeof import('@tauri-apps/api/core')>(), invoke: mocks.invoke }));

function isolateTemporaryChatHistory() {
  const groups = allChatSessionGroups().map(group => ({ group, sessions: group.sessions }));
  for (const item of groups) item.group.sessions = [];
  const storagePrefix = 'ultragamestudio.temporaryChat.sessions.v1:';
  const saved: [string, string][] = [];
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const key = localStorage.key(i);
    if (key?.startsWith(storagePrefix)) {
      const value = localStorage.getItem(key);
      if (value !== null) saved.push([key, value]);
      localStorage.removeItem(key);
    }
  }
  return () => {
    for (const item of groups) item.group.sessions = item.sessions as ChatSession[];
    for (const [key, value] of saved) localStorage.setItem(key, value);
  };
}

function fixture() {
  const requests: ChatRequest[] = [];
  const callbacks: ((event: ChatEvent) => void)[] = [];
  const port: ChatPort = {
    models: async () => [{ providerId: 'test', model: 'gemini-test', label: '测试渠道' }],
    start: vi.fn(async (r, cb) => { requests.push(r); callbacks.push(cb); }),
    cancel: vi.fn(async () => {}),
  };
  const changed = vi.fn();
  return { chat: new TemporaryChat(changed, port), port, requests, callbacks, changed };
}
describe('isolated temporary chat', () => {
  it('sends dropped paths with workspace-authorized extra paths', async () => {
    const f = fixture();
    f.port.extraWorkspacePaths = () => ['E:/Extra'];
    try {
      await f.chat.refresh();
      handleChatAction(f.chat, { scope: 'ugs-temporary-chat', type: 'paths-dropped', paths: ['E:\\Drop\\a.txt'] });
      f.chat.send('看这个文件');
      expect(f.requests[0]).toMatchObject({ extraPaths: ['E:/Extra', 'E:\\Drop\\a.txt'] });
      f.callbacks[0]({ type: 'done' });
    } finally {
      f.chat.dispose();
    }
  });
  it('switches channels and sends the chosen model with its thinking level', async () => {
    const f = fixture();
    f.port.models = async () => [
      { providerId: 'deepseek', model: 'deepseek-v4.1-flash', label: 'DeepSeek' },
      { providerId: 'kuro', model: 'gemini-4-hydrogen', label: 'KuroGemini' },
      { providerId: 'kuro', model: 'gemini-4-neon', label: 'KuroGemini' },
    ];
    try {
      await f.chat.refresh();
      handleChatAction(f.chat, { scope: 'ugs-temporary-chat', type: 'select-provider', providerId: 'kuro' });
      expect(f.chat.state.selected).toBe(1);
      const selectNeon = { scope: 'ugs-temporary-chat', type: 'select', providerId: 'kuro', model: 'gemini-4-neon' };
      handleChatAction(f.chat, { ...selectNeon, level: 'high' });
      f.chat.send('使用指定思考深度');
      expect(f.requests[0]).toMatchObject({ providerId: 'kuro', model: 'gemini-4-neon', thinking: { type: 'openaiEffort', effort: 'high' } });
      f.callbacks[0]({ type: 'done' });

      handleChatAction(f.chat, { ...selectNeon, level: 'invalid' });
      expect(f.chat.state.thinkingLevel).toBe('high');
      f.chat.select(1);
      f.chat.send('切换模型后使用默认档位');
      expect(f.requests[1].thinking).toBeUndefined();
    } finally {
      f.chat.dispose();
    }
  });
  it('uses the Quick Chat default and resets a manual choice for new chats', async () => {
    const f = fixture();
    const gemini = { providerId: 'gemini', model: 'gemini-4-hydrogen', label: 'Gemini' };
    const deepSeek = { providerId: 'deepseek', model: 'deepseek-v4.1-flash', label: 'DeepSeek' };
    const otherDeepSeek = { ...deepSeek, providerId: 'other', label: '另一个 DeepSeek 渠道' };
    const key = 'ultragamestudio.temporaryChat.v1';
    const previous = localStorage.getItem(key);
    try {
      const cachedDeepSeek = { ...deepSeek, providerId: 'gemini', configured: false };
      f.port.models = async () => [gemini, cachedDeepSeek, deepSeek, otherDeepSeek];
      await f.chat.refresh();
      expect(f.chat.state.models[f.chat.state.selected]).toEqual(deepSeek);

      saveTemporaryChatSettings({ ...loadTemporaryChatSettings(), defaultModel: otherDeepSeek });
      expect(f.chat.state.models[f.chat.state.selected]).toEqual(otherDeepSeek);
      f.chat.select(0);
      f.port.models = async () => [deepSeek, otherDeepSeek, gemini];
      await f.chat.refresh();
      expect(f.chat.state.models[f.chat.state.selected]).toEqual(gemini);

      f.chat.newSession();
      f.chat.send('你好');
      expect(f.requests[0]).toMatchObject({ providerId: otherDeepSeek.providerId, model: otherDeepSeek.model });
      f.callbacks[0]({ type: 'done' });
      f.port.models = async () => [deepSeek, gemini];
      await f.chat.refresh();
      expect(f.chat.state.selected).toBe(-1);
      f.chat.send('请勿发往其他渠道');
      expect(f.requests).toHaveLength(1);
    } finally {
      f.chat.dispose();
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    }
  });
  it('applies the saved thinking depth to the default model only', async () => {
    const f = fixture();
    const deepSeek = { providerId: 'deepseek', model: 'deepseek-v4.1-flash', label: 'DeepSeek' };
    const claude = { providerId: 'claude', model: 'claude-sonnet-4-5', label: 'Claude', transport: 'anthropic' as const };
    const key = 'ultragamestudio.temporaryChat.v1';
    const previous = localStorage.getItem(key);
    try {
      localStorage.setItem(key, JSON.stringify({ defaultModel: deepSeek, thinkingLevel: 'max' }));
      window.dispatchEvent(new Event('ugs:temporary-chat-settings-changed'));
      f.port.models = async () => [deepSeek, claude];
      await f.chat.refresh();
      f.chat.send('使用默认档位');
      expect(f.requests[0].thinking).toEqual({ type: 'openaiEffort', effort: 'max' });
      f.callbacks[0]({ type: 'done' });

      f.chat.select(1);
      f.chat.send('临时更换模型');
      expect(f.requests[1].thinking).toBeUndefined();
      f.callbacks[1]({ type: 'done' });

      localStorage.setItem(key, JSON.stringify({ defaultModel: claude, thinkingLevel: 'high' }));
      window.dispatchEvent(new Event('ugs:temporary-chat-settings-changed'));
      f.chat.newSession();
      f.chat.send('使用另一渠道的默认档位');
      expect(f.requests[2].thinking).toEqual({ type: 'anthropicBudget', tokens: 16384 });
    } finally {
      f.chat.dispose();
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    }
  });
  it('streams and carries only this panel’s successful text history', async () => {
    const a = fixture(); const b = fixture(); await a.chat.refresh(); await b.chat.refresh();
    a.chat.send('记住：海鸥'); a.callbacks[0]({ type: 'delta', text: '已记' }); a.callbacks[0]({ type: 'delta', text: '住' }); a.callbacks[0]({ type: 'done' });
    expect(a.chat.state.turns[0].assistant).toBe('已记住');
    a.chat.send('刚才是什么？');
    expect(a.requests[1].messages).toEqual([{ role: 'user', content: '记住：海鸥' }, { role: 'assistant', content: '已记住' }, { role: 'user', content: '刚才是什么？' }]);
    b.chat.send('你好'); expect(b.requests[0].messages).toEqual([{ role: 'user', content: '你好' }]);
    expect(Object.keys(a.requests[0]).sort()).toEqual(['messages', 'model', 'providerId', 'replyPreferences', 'requestId']);
  });
  it('loads default preferences for older settings and applies saves to the next reply in open chats', async () => {
    const key = 'ultragamestudio.temporaryChat.v1';
    const previous = localStorage.getItem(key);
    const defaultModel = { providerId: 'test', model: 'gemini-test' };
    localStorage.setItem(key, JSON.stringify({ defaultModel }));
    const f = fixture();
    try {
      await f.chat.refresh();
      f.chat.send('第一问');
      expect(f.requests[0].replyPreferences).toContain('假设我是初学者');
      f.callbacks[0]({ type: 'delta', text: '第一条回答' });
      f.callbacks[0]({ type: 'done' });

      saveTemporaryChatSettings({ defaultModel, replyPreferences: '先给结论，再解释原因。\n用短句。' });
      f.chat.send('继续追问');
      expect(f.requests[1].replyPreferences).toBe('先给结论，再解释原因。\n用短句。');
      expect(f.requests[1].messages.map(({ content }) => content)).toEqual(['第一问', '第一条回答', '继续追问']);
      f.callbacks[1]({ type: 'done' });

      saveTemporaryChatSettings({ defaultModel, replyPreferences: '' });
      f.chat.send('清空后再问');
      expect(f.requests[2]).not.toHaveProperty('replyPreferences');
      expect(loadTemporaryChatSettings()).toEqual({ defaultModel, replyPreferences: '' });
    } finally {
      f.chat.dispose();
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    }
  });
  it('cancels close/stop even when IPC admission resolves late; discards late deltas', async () => {
    const f = fixture(); let admitted!: () => void;
    f.port.start = async (r, cb) => { f.requests.push(r); f.callbacks.push(cb); await new Promise<void>(resolve => { admitted = resolve; }); };
    await f.chat.refresh(); f.chat.send('长回答'); f.chat.stop(); f.callbacks[0]({ type: 'delta', text: '迟到的文本' });
    expect(f.chat.state.turns[0].assistant).toBe(''); expect(f.port.cancel).not.toHaveBeenCalled();
    admitted(); await new Promise(resolve => setTimeout(resolve, 0));
    expect(f.port.cancel).toHaveBeenCalledWith(f.requests[0].requestId);
    f.chat.dispose(); expect(f.chat.state.turns[0].status).toBe('stopped');
  });
  it('retries errors without duplicating the user turn and rejects unsupported bridge actions', async () => {
    const f = fixture(); await f.chat.refresh();
    handleChatAction(f.chat, { scope: 'ugs-temporary-chat', type: 'invoke', command: 'write_file' });
    handleChatAction(f.chat, { scope: 'wrong', type: 'send', text: '不能发送' });
    handleChatAction(f.chat, { scope: 'ugs-temporary-chat', type: 'send', text: {} });
    expect(f.requests).toHaveLength(0);
    f.chat.send('你好'); f.chat.send('重复点击'); expect(f.requests).toHaveLength(1);
    f.callbacks[0]({ type: 'error', message: 'HTTP 429' }); f.chat.retry();
    expect(f.chat.state.turns).toHaveLength(1); expect(f.requests[1].messages).toEqual(f.requests[0].messages);
  });
  it('shares the loaded snapshot on every request and allows removing it', async () => {
    const f = fixture();
    const chat = new TemporaryChat(f.changed, f.port, { label: '文件', load: async () => ({ label: '测试.png', text: '文件内容', image: { mime: 'image/jpeg', base64: 'YWJj' } }) });
    await chat.refresh(); await Promise.resolve();
    expect(chat.state.reference).toMatchObject({ label: '测试.png', status: 'ready' });
    chat.send('这是什么');
    expect(f.requests[0].context).toEqual({ text: '文件内容', image: { mime: 'image/jpeg', base64: 'YWJj' } });
    f.callbacks[0]({ type: 'delta', text: '图片' }); f.callbacks[0]({ type: 'done' });
    chat.send('继续'); expect(f.requests[1].context).toEqual(f.requests[0].context);
    f.callbacks[1]({ type: 'done' }); chat.removeContext(); chat.send('不引用');
    expect(f.requests[2].context).toBeUndefined();
  });
  it('reloads a live session reference before every send and keeps the last snapshot when a reload fails', async () => {
    const f = fixture(); let round = 0;
    const chat = new TemporaryChat(f.changed, f.port, { label: '当前会话', live: true, load: async () => {
      round += 1;
      if (round === 3) throw new Error('会话已切换');
      return { label: '会话', text: `会话第 ${round} 版` };
    } });
    await chat.refresh(); await Promise.resolve();
    chat.send('总结一下');
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    expect(f.requests[0].context?.text).toBe('会话第 2 版');
    f.callbacks[0]({ type: 'done' });
    chat.send('再看看');
    await vi.waitFor(() => expect(f.requests).toHaveLength(2));
    expect(f.requests[1].context?.text).toBe('会话第 2 版');
    f.callbacks[1]({ type: 'done' }); chat.removeContext(); chat.send('不引用');
    await vi.waitFor(() => expect(f.requests).toHaveLength(3));
    expect(f.requests[2].context).toBeUndefined(); expect(round).toBe(3);
  });
  it('skips the request when a live send is stopped while its reference reloads', async () => {
    const f = fixture(); let release!: () => void; let round = 0;
    const chat = new TemporaryChat(f.changed, f.port, { label: '当前会话', live: true, load: async () => {
      if (++round === 2) await new Promise<void>(resolve => { release = resolve; });
      return { label: '会话', text: '内容' };
    } });
    await chat.refresh(); await Promise.resolve();
    chat.send('问题'); chat.stop(); release();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(f.requests).toHaveLength(0); expect(chat.state.turns[0].status).toBe('stopped');
  });
  it('pins the project and reference at send time and keeps project access after removing a reference', async () => {
    const f = fixture();
    let workspace = 'E:/First';
    let release!: () => void;
    let loads = 0;
    f.port.projectRoot = () => workspace;
    const chat = new TemporaryChat(f.changed, f.port, { key: `old-${crypto.randomUUID()}`, label: '旧引用', live: true, load: async () => {
      if (++loads > 1) await new Promise<void>(resolve => { release = resolve; });
      return { label: '旧引用', text: '旧项目内容' };
    } });
    try {
      await chat.refresh();
      chat.send('读取旧项目');
      workspace = 'E:/Second';
      chat.setSource({ key: `new-${crypto.randomUUID()}`, label: '新引用', load: async () => ({ label: '新引用', text: '新项目内容' }) });
      await Promise.resolve();
      release();
      await vi.waitFor(() => expect(f.requests).toHaveLength(1));
      expect(f.requests[0]).toMatchObject({ projectRoot: 'E:/First', context: { text: '旧项目内容' } });
      f.callbacks[0]({ type: 'done' });
      chat.removeContext();
      handleChatAction(chat, { scope: 'ugs-temporary-chat', type: 'send', text: '读取新项目', projectRoot: 'C:/其他目录' });
      expect(f.requests[1].projectRoot).toBe('E:/Second');
      expect(f.requests[1].context).toBeUndefined();
    } finally {
      chat.dispose();
      f.chat.dispose();
    }
  });
  it('does not send while a reference fails or after it was removed during loading', async () => {
    const f = fixture(); let resolve!: (value: { label: string; text: string }) => void;
    const chat = new TemporaryChat(f.changed, f.port, { label: '网页', load: () => new Promise(r => { resolve = r; }) });
    await chat.refresh(); chat.send('问题'); expect(f.requests).toHaveLength(0);
    chat.removeContext(); resolve({ label: '旧网页', text: '旧内容' }); await Promise.resolve();
    chat.send('问题'); expect(f.requests[0].context).toBeUndefined();
    const failed = new TemporaryChat(f.changed, f.port, { label: '文件', load: async () => { throw new Error('读取失败'); } });
    await failed.refresh(); await Promise.resolve(); failed.send('问题');
    expect(failed.state.reference).toMatchObject({ status: 'error', note: '读取失败' });
    expect(f.requests).toHaveLength(1);
  });
  it('keeps multiple sessions isolated while replies finish after switching', async () => {
    const f = fixture(); await f.chat.refresh();
    f.chat.send('第一条');
    const first = f.chat.state.sessionId;
    f.chat.newSession();
    const second = f.chat.state.sessionId;
    f.chat.send('第二条');
    f.callbacks[0]({ type: 'delta', text: '第一答' }); f.callbacks[0]({ type: 'done' });
    expect(f.chat.state.turns[0].user).toBe('第二条');
    f.callbacks[1]({ type: 'delta', text: '第二答' }); f.callbacks[1]({ type: 'done' });
    f.chat.selectSession(first);
    expect(f.chat.state.turns[0]).toMatchObject({ user: '第一条', assistant: '第一答', status: 'done' });
    f.chat.send('追问');
    expect(f.requests[2].messages).toEqual([{ role: 'user', content: '第一条' }, { role: 'assistant', content: '第一答' }, { role: 'user', content: '追问' }]);
    f.callbacks[2]({ type: 'done' });
    f.chat.deleteSession(second);
    expect(f.chat.state.sessions.map(s => s.id)).toEqual([first]);
  });
  it('shares one source across windows, separates other sources, and restores saved turns', async () => {
    const f = fixture();
    const key = `file-a-${crypto.randomUUID()}`;
    const a = { key, label: '文件 A', load: async () => ({ label: '文件 A', text: '仅引用，不存储' }) };
    const b = { key: `${key}-other`, label: '文件 B', load: async () => ({ label: '文件 B', text: '文件 B 内容' }) };
    const one = new TemporaryChat(f.changed, f.port, a);
    const otherWindow = new TemporaryChat(f.changed, f.port, a);
    await one.refresh(); await otherWindow.refresh(); await Promise.resolve();
    one.send('文件 A 问题'); f.callbacks[0]({ type: 'delta', text: '文件 A 回答' }); f.callbacks[0]({ type: 'done' });
    expect(otherWindow.state.turns[0].assistant).toBe('文件 A 回答');
    one.newSession(); one.send('新会话问题'); f.callbacks[1]({ type: 'done' });
    one.setSource(b); await Promise.resolve();
    expect(one.state.sessions).toHaveLength(1); expect(one.state.turns).toEqual([]);
    one.send('文件 B 问题'); f.callbacks[2]({ type: 'done' });
    one.setSource(a); await Promise.resolve();
    expect(one.state.sessions).toHaveLength(2);
    const restored = new ChatSessions(key);
    expect(restored.sessions.flatMap(s => s.turns.map(t => t.user))).toEqual(expect.arrayContaining(['文件 A 问题', '新会话问题']));
    expect(JSON.stringify(restored.sessions)).not.toContain('仅引用，不存储');
    one.dispose(); otherWindow.dispose();
  });
  it('protects unreadable stored history and reports write failures', () => {
    const key = `invalid-${crypto.randomUUID()}`;
    const storageKey = `ultragamestudio.temporaryChat.sessions.v1:${encodeURIComponent(key)}`;
    localStorage.setItem(storageKey, '{');
    const group = new ChatSessions(key); group.create();
    expect(group.storageError).toContain('停止写入');
    expect(localStorage.getItem(storageKey)).toBe('{');
    localStorage.removeItem(storageKey);
    const quota = new ChatSessions(`quota-${crypto.randomUUID()}`);
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    quota.create();
    expect(quota.storageError).toContain('保存失败');
    write.mockRestore();
  });
  it('propagates status progress immediately and batches rapid deltas before flushing on done', async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      await f.chat.refresh();
      f.chat.send('核实一下引擎源码');
      f.changed.mockClear();

      f.callbacks[0]({ type: 'status', label: '正在搜索「MobileBasePass」…' });
      expect(f.chat.state.status).toBe('正在搜索「MobileBasePass」…');
      expect(f.chat.state.turns[0].progress).toBe('正在搜索「MobileBasePass」…');
      expect(f.changed).toHaveBeenCalledTimes(1);

      f.callbacks[0]({ type: 'delta', text: '先' });
      expect(f.chat.state.turns[0].progress).toBeUndefined();
      expect(f.changed).toHaveBeenCalledTimes(2);

      f.callbacks[0]({ type: 'delta', text: '查' });
      f.callbacks[0]({ type: 'delta', text: '看' });
      expect(f.chat.state.turns[0].assistant).toBe('先查看');
      expect(f.changed).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(45);
      expect(f.changed).toHaveBeenCalledTimes(3);

      f.callbacks[0]({ type: 'delta', text: '完毕' });
      f.callbacks[0]({ type: 'done' });
      expect(f.changed).toHaveBeenCalledTimes(4);
      expect(f.chat.state.turns[0]).toMatchObject({ assistant: '先查看完毕', status: 'done' });
      expect(f.chat.state.turns[0].progress).toBeUndefined();
      f.chat.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
  it('trims outbound history to the most recent 10 turns while keeping all turns in UI state', async () => {
    const f = fixture();
    try {
      await f.chat.refresh();
      for (let i = 1; i <= 12; i++) {
        f.chat.send(`问${i}`);
        f.callbacks[i - 1]({ type: 'delta', text: `答${i}` });
        f.callbacks[i - 1]({ type: 'done' });
      }
      f.chat.send('问13');
      expect(f.chat.state.turns).toHaveLength(13);
      const sent = f.requests[12].messages;
      expect(sent).toHaveLength(21);
      expect(sent[0]).toEqual({ role: 'user', content: '问3' });
      expect(sent[1]).toEqual({ role: 'assistant', content: '答3' });
      expect(sent.at(-1)).toEqual({ role: 'user', content: '问13' });
    } finally {
      f.chat.dispose();
    }
  });
  it('derives up to 3 input recommendations from temporary chat history and excludes current session turns', async () => {
    const restore = isolateTemporaryChatHistory();
    const key = `recommend-${crypto.randomUUID()}`;
    const now = Date.now();
    localStorage.setItem(`ultragamestudio.temporaryChat.sessions.v1:${encodeURIComponent(key)}`, JSON.stringify({
      selectedId: 's1',
      sessions: [
        { id: 's1', title: '当前', updatedAt: now, turns: [{ user: '反馈最新进度', assistant: '进度如下', status: 'done' }] },
        { id: 's2', title: '历史', updatedAt: now, turns: [
          { user: '你用易于理解的方式解释给我听', assistant: '好', status: 'done' },
          { user: '你用易于理解的方式解释给我听', assistant: '好', status: 'done' },
          { user: '你用易于理解的方式解释给我听', assistant: '好', status: 'done' },
          { user: '找到原因了吗', assistant: '找到了', status: 'done' },
          { user: '找到原因了吗', assistant: '找到了', status: 'done' },
        ] },
      ],
    }));
    const port: ChatPort = { models: async () => [], start: async () => {}, cancel: async () => {} };
    const chat = new TemporaryChat(() => {}, port, { key, label: '测试', load: async () => undefined });
    try {
      await vi.waitFor(() => expect(chat.state.recommendations).toEqual([
        '你用易于理解的方式解释给我听',
        '找到原因了吗',
      ]));
      expect(chat.state.recommendations).not.toContain('反馈最新进度');
      chat.selectSession(chat.state.sessions.find(s => s.id !== chat.state.sessionId)!.id);
      await vi.waitFor(() => expect(chat.state.recommendations).toEqual(['反馈最新进度']));
    } finally {
      chat.dispose();
      localStorage.removeItem(`ultragamestudio.temporaryChat.sessions.v1:${encodeURIComponent(key)}`);
      restore();
    }
  });
  it('keeps recommendations empty on cold start without history data', async () => {
    const restore = isolateTemporaryChatHistory();
    const port: ChatPort = { models: async () => [], start: async () => {}, cancel: async () => {} };
    const chat = new TemporaryChat(() => {}, port);
    try {
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(chat.state.recommendations).toEqual([]);
    } finally {
      chat.dispose();
      restore();
    }
  });
  it('toggles interactive visuals and card theme via bridge actions and omits flag when enabled by default', async () => {
    const key = 'ultragamestudio.temporaryChat.v1';
    const previous = localStorage.getItem(key);
    const f = fixture();
    try {
      await f.chat.refresh();
      expect(f.chat.state.interactiveVisuals).toBe(true);
      expect(f.chat.state.visualTheme).toBe('paper');
      f.chat.send('默认带图解');
      expect(f.requests[0]).not.toHaveProperty('interactiveVisuals');
      f.callbacks[0]({ type: 'done' });

      handleChatAction(f.chat, { scope: 'ugs-temporary-chat', type: 'set-interactive-visuals', enabled: false });
      handleChatAction(f.chat, { scope: 'ugs-temporary-chat', type: 'set-visual-theme', theme: 'dark' });
      expect(f.chat.state.interactiveVisuals).toBe(false);
      expect(f.chat.state.visualTheme).toBe('dark');
      f.chat.send('关闭图解后发送');
      expect(f.requests[1].interactiveVisuals).toBe(false);
      f.callbacks[1]({ type: 'done' });
    } finally {
      f.chat.dispose();
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    }
  });
  it('opens only http(s) source links externally', () => {
    const f = fixture();
    mocks.invoke.mockClear();
    try {
      handleChatAction(f.chat, { scope: 'ugs-temporary-chat', type: 'open-url', url: 'https://github.com/foo/bar' });
      handleChatAction(f.chat, { scope: 'ugs-temporary-chat', type: 'open-url', url: 'http://example.com/a' });
      handleChatAction(f.chat, { scope: 'ugs-temporary-chat', type: 'open-url', url: 'javascript:alert(1)' });
      handleChatAction(f.chat, { scope: 'ugs-temporary-chat', type: 'open-url', url: 'file:///C:/Windows/win.ini' });
      expect(mocks.invoke).toHaveBeenCalledTimes(2);
      expect(mocks.invoke).toHaveBeenNthCalledWith(1, 'open_external', { url: 'https://github.com/foo/bar' });
      expect(mocks.invoke).toHaveBeenNthCalledWith(2, 'open_external', { url: 'http://example.com/a' });
    } finally {
      f.chat.dispose();
    }
  });
});
