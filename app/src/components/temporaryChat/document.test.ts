import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_SHORTCUT_SETTINGS } from '@/lib/keyboardShortcuts';
import { temporaryChatDocument } from './document';

let frame: HTMLIFrameElement | undefined;
afterEach(() => { frame?.remove(); frame = undefined; vi.restoreAllMocks(); });

function mount() {
  const html = temporaryChatDocument({ fileTab: true, pasteImages: true });
  frame = document.createElement('iframe'); document.body.append(frame);
  const win = frame.contentWindow! as Window & typeof globalThis;
  const doc = win.document;
  doc.open(); doc.write(html.slice(0, html.indexOf('<script nonce')) + '</body></html>'); doc.close();
  const script = html.slice(html.indexOf('>', html.indexOf('<script nonce')) + 1, html.lastIndexOf('</script>'));
  const post = vi.fn();
  const parent = { postMessage: post };
  let receive: (event: { source: unknown; data: unknown }) => void = () => {};
  const fakeWindow = { addEventListener: (type: string, listener: typeof receive) => { if (type === 'message') receive = listener; } };
  new Function('window', 'document', 'parent', 'setInterval', script)(fakeWindow, doc, parent, () => 0);
  const publish = (next: unknown) => receive({ source: parent, data: { scope: 'ugs-temporary-chat', type: 'state', state: next } });
  return { doc, win, post, publish, receive, parent };
}

it('保存剪贴板截图后把路径插入选区，普通文字仍可直接粘贴', () => {
  const { doc, win, post, publish, receive, parent } = mount();
  const input = doc.querySelector('textarea')!;
  const send = doc.querySelector<HTMLButtonElement>('#send')!;
  publish({ models: [{ label: '模型' }], selected: 0, turns: [], sessions: [], sessionId: 'first' });
  const image = new win.File(['image'], 'screenshot.png', { type: 'image/png' });
  const textPaste = new win.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(textPaste, 'clipboardData', { value: { items: [{ kind: 'string', type: 'text/plain' }], files: [] } });
  expect(input.dispatchEvent(textPaste)).toBe(true);

  input.value = '看这张截图';
  input.setSelectionRange(1, 5);
  const imagePaste = new win.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(imagePaste, 'clipboardData', { value: {
    items: [{ kind: 'file', type: 'image/png', getAsFile: () => image }], files: [image],
  } });
  expect(input.dispatchEvent(imagePaste)).toBe(false);
  const action = post.mock.lastCall?.[0];
  expect(action).toMatchObject({ type: 'paste-images', files: [image] });
  expect(send.disabled).toBe(true);

  const path = 'E:\\Game Project\\.ultragamestudio\\clipboard-images\\shot.png';
  receive({ source: parent, data: { scope: 'ugs-temporary-chat', type: 'paste-result', id: action.id, paths: [path], error: '' } });
  expect(input.value).toBe('看`' + path + '`');
  expect(input.selectionStart).toBe(input.value.length);
  expect(send.disabled).toBe(false);
  send.click();
  expect(post.mock.lastCall?.[0]).toMatchObject({ type: 'send', text: input.value });
});

it('拖入路径后按选区插入反引号路径并回传授权路径', () => {
  const { doc, post, publish, receive, parent } = mount();
  const input = doc.querySelector('textarea')!;
  const send = doc.querySelector<HTMLButtonElement>('#send')!;
  publish({ models: [{ label: '模型' }], selected: 0, turns: [], sessions: [], sessionId: 'first' });
  input.value = '请看这两个文件';
  input.setSelectionRange(2, 2);
  receive({ source: parent, data: { scope: 'ugs-temporary-chat', type: 'insert-paths', paths: ['E:\\Drop\\a.txt', ' E:\\Drop\\b b.txt ', ''] } });
  expect(input.value).toBe('请看`E:\\Drop\\a.txt`\n`E:\\Drop\\b b.txt`这两个文件');
  expect(input.selectionStart).toBe('请看`E:\\Drop\\a.txt`\n`E:\\Drop\\b b.txt`'.length);
  expect(post).toHaveBeenLastCalledWith({ scope: 'ugs-temporary-chat', type: 'paths-dropped', paths: ['E:\\Drop\\a.txt', 'E:\\Drop\\b b.txt'] }, '*');
  expect(send.disabled).toBe(false);

  receive({ source: parent, data: { scope: 'ugs-temporary-chat', type: 'drop-active', active: true } });
  expect(doc.body.classList.contains('drop-active')).toBe(true);
  receive({ source: parent, data: { scope: 'ugs-temporary-chat', type: 'drop-active', active: false } });
  expect(doc.body.classList.contains('drop-active')).toBe(false);
});

it('缩放工具条与 Ctrl 滚轮同步，并在上限和下限禁用对应按钮', () => {
  const { doc, win } = mount();
  const wheel = (target: Element, deltaY: number, ctrlKey: boolean, deltaMode = 0) => target.dispatchEvent(
    new win.WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey, deltaY, deltaMode }),
  );
  const main = doc.querySelector('main')!;
  const input = doc.querySelector('textarea')!;
  const percent = doc.querySelector<HTMLOutputElement>('#zoom-percent')!;
  const zoomIn = doc.querySelector<HTMLButtonElement>('#zoom-in')!;
  const zoomOut = doc.querySelector<HTMLButtonElement>('#zoom-out')!;
  const reset = doc.querySelector<HTMLButtonElement>('#zoom-reset')!;
  const zoom = () => doc.documentElement.style.getPropertyValue('--chat-zoom');

  expect(percent.value).toBe('100%');
  expect(wheel(main, -100, false)).toBe(true);
  expect(zoom()).toBe('');
  zoomIn.click();
  expect(zoom()).toBe('1.2');
  expect(percent.value).toBe('120%');
  reset.click();
  expect(zoom()).toBe('1');
  expect(percent.value).toBe('100%');

  expect(wheel(main, -100, true)).toBe(false);
  expect(Number(zoom())).toBeCloseTo(Math.exp(0.2));
  expect(percent.value).toBe('122%');
  zoomOut.click();
  expect(Number(zoom())).toBeCloseTo(Math.exp(0.2) / 1.2);
  expect(percent.value).toBe('102%');
  expect(wheel(input, -1000, true)).toBe(false);
  expect(zoom()).toBe('4');
  expect(percent.value).toBe('400%');
  expect(zoomIn.disabled).toBe(true);
  expect(zoomOut.disabled).toBe(false);
  expect(wheel(main, 100, true, 1)).toBe(false);
  expect(zoom()).toBe('0.25');
  expect(percent.value).toBe('25%');
  expect(zoomOut.disabled).toBe(true);
  expect(zoomIn.disabled).toBe(false);
  reset.click();
  expect(zoom()).toBe('1');
  expect(percent.value).toBe('100%');
  expect(zoomOut.disabled).toBe(false);
});

it('默认用 Ctrl+Enter 发送，更新快捷键时保留草稿并避开输入法确认键', () => {
  const { doc, win, post, publish, receive, parent } = mount();
  const state = { models: [{ providerId: 'p', model: 'm', label: '测试' }], selected: 0,
    busy: false, status: '', error: '', storageError: '', sessionId: 'a', sessions: [], turns: [] };
  publish(state);
  const input = doc.querySelector('textarea')!;
  const send = doc.querySelector<HTMLButtonElement>('#send')!;
  const press = (options: KeyboardEventInit) => input.dispatchEvent(new win.KeyboardEvent('keydown', {
    key: 'Enter', bubbles: true, cancelable: true, ...options,
  }));
  const sends = () => post.mock.calls.filter(([message]) => message.type === 'send');

  input.value = '草稿';
  expect(send.title).toBe('发送（Ctrl+Enter）');
  expect(press({})).toBe(true);
  expect(press({ ctrlKey: true, shiftKey: true })).toBe(true);
  expect(press({ ctrlKey: true, isComposing: true })).toBe(true);
  expect(sends()).toHaveLength(0);
  expect(press({ ctrlKey: true })).toBe(false);
  expect(sends()).toHaveLength(1);

  input.value = '保留新草稿';
  const setting = { scope: 'ugs-temporary-chat', type: 'send-shortcut',
    binding: DEFAULT_SHORTCUT_SETTINGS['composer-newline'], label: 'Enter' };
  receive({ source: {}, data: setting });
  expect(send.title).toBe('发送（Ctrl+Enter）');
  receive({ source: parent, data: setting });
  expect(send.title).toBe('发送（Enter）');
  expect(input.value).toBe('保留新草稿');
  expect(press({ ctrlKey: true })).toBe(true);
  expect(press({})).toBe(false);
  expect(sends()).toHaveLength(2);
  expect(sends()[1][0].text).toBe('保留新草稿');

  publish({ ...state, busy: true });
  expect(send.title).toBe('停止生成');
  expect(press({})).toBe(false);
  expect(sends()).toHaveLength(2);
  expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'stop' }), '*');
});

it('会话列表支持新建、切换和二次确认删除，并在切换时恢复空状态及草稿', () => {
  const { doc, post, publish } = mount();
  const state = { models: [], selected: 0, busy: false, status: '', error: '', storageError: '',
    sessionId: 'a', sessions: [{ id: 'a', title: '第一条', updatedAt: 1 }, { id: 'b', title: '第二条', updatedAt: 2 }],
    turns: [{ user: '第一条', assistant: ['回答 $x^2$', '', String.raw`$$\frac{a}{b}$$`].join('\n'), status: 'done' }] };
  publish(state);
  expect(doc.querySelectorAll('.assistant math')).toHaveLength(2);
  expect(doc.querySelector('.assistant mfrac')).not.toBeNull();
  const draft = doc.querySelector('textarea')!;
  draft.value = '第一会话草稿';
  (doc.querySelector('.session-toggle') as HTMLButtonElement).click();
  expect(doc.querySelectorAll('.session-row')).toHaveLength(2);
  (doc.querySelector('[aria-label="打开会话：第二条"]') as HTMLButtonElement).click();
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'select-session', id: 'b' }), '*');
  publish({ ...state, sessionId: 'b', turns: [] });
  expect(doc.querySelector('main')?.textContent).toContain('有什么想聊的');
  expect(draft.value).toBe('');
  publish(state);
  expect(draft.value).toBe('第一会话草稿');
  (doc.querySelector('.session-toggle') as HTMLButtonElement).click();
  (doc.querySelector('[aria-label="删除会话：第二条"]') as HTMLButtonElement).click();
  expect((doc.querySelector('.session-menu') as HTMLElement).hidden).toBe(false);
  expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'delete-session' }), '*');
  (doc.querySelector('.session-confirm') as HTMLButtonElement).click();
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'delete-session', id: 'b' }), '*');
  (doc.querySelector('.session-new') as HTMLButtonElement).click();
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'new-session' }), '*');
});

it('模型下拉按渠道搜索，思考深度从对应模型的子菜单提交', () => {
  const { doc, win, post, publish } = mount();
  const models = [
    { providerId: 'kuro', providerName: 'KuroGemini', model: 'gemini-4-argon' },
    { providerId: 'kuro', providerName: 'KuroGemini', model: 'gemini-4-neon' },
    { providerId: 'other', providerName: '其他渠道', model: 'neon-other' },
  ];
  const state = { models, selected: 0, thinkingOptions: [[], [{ id: 'high', label: '高' }], []], showThinking: true,
    busy: false, status: '', error: '', storageError: '', sessionId: 'a', sessions: [], turns: [] };
  publish(state);
  doc.querySelector<HTMLButtonElement>('#channel-picker')!.click();
  expect(doc.querySelector('.picker-results')?.textContent).toBe('KuroGemini其他渠道');
  doc.querySelectorAll<HTMLButtonElement>('.picker-choice')[1].click();
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'select-provider', providerId: 'other' }), '*');

  doc.querySelector<HTMLButtonElement>('#model-picker')!.click();
  const search = doc.querySelector<HTMLInputElement>('.picker-search')!;
  search.value = 'neon';
  search.dispatchEvent(new win.Event('input', { bubbles: true }));
  expect(Array.from(doc.querySelectorAll('.picker-choice'), node => node.textContent)).toEqual(['gemini-4-neon']);
  doc.querySelector<HTMLButtonElement>('[aria-label="gemini-4-neon 的思考深度"]')!.click();
  doc.querySelectorAll<HTMLButtonElement>('.picker-choice')[1].click();
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'select', providerId: 'kuro', model: 'gemini-4-neon', level: 'high' }), '*');
  publish({ ...state, selected: 1, thinkingLevel: 'high' });
  expect(doc.querySelector('#model-picker small')?.textContent).toBe('高');
});

it('在每个失败回合展示明确的失败状态，并允许重试最后一轮', () => {
  const { doc, post, publish } = mount();
  publish({
    models: [], selected: -1, busy: false, status: '', error: '', storageError: '', sessionId: 'a', sessions: [],
    turns: [
      { user: '查项目', assistant: '', status: 'error', error: '项目工具调用未执行。' },
      { user: '读文件', assistant: '', status: 'error', error: '渠道返回的工具调用不完整。' },
    ],
  });
  expect(Array.from(doc.querySelectorAll('.turn .error'), node => node.textContent)).toEqual([
    '回答失败：项目工具调用未执行。',
    '回答失败：渠道返回的工具调用不完整。',
  ]);
  expect(doc.querySelectorAll('.turn [aria-label="重试"]')).toHaveLength(1);
  doc.querySelector<HTMLButtonElement>('[aria-label="重试"]')!.click();
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'retry' }), '*');
});

it('拖拽输入区顶部调整高度，并在输入、窗口变化和取消拖拽时保持正确行为', () => {
  const html = temporaryChatDocument({ fileTab: true });
  frame = document.createElement('iframe'); document.body.append(frame);
  const win = frame.contentWindow! as Window & typeof globalThis;
  const doc = win.document;
  doc.open(); doc.write(html.slice(0, html.indexOf('<script nonce')) + '</body></html>'); doc.close();
  const script = html.slice(html.indexOf('>', html.indexOf('<script nonce')) + 1, html.lastIndexOf('</script>'));
  const listeners = new Map<string, EventListener>();
  const fakeWindow = { addEventListener: (type: string, listener: EventListener) => listeners.set(type, listener) };
  const input = doc.querySelector<HTMLTextAreaElement>('textarea')!;
  const handle = doc.querySelector<HTMLElement>('[aria-label="拖动调整输入框高度"]')!;
  const main = doc.querySelector<HTMLElement>('main')!;
  let availableHeight = 400;
  let visible = true;
  const inputHeight = () => Math.max(64, parseFloat(input.style.height) || 64);
  vi.spyOn(input, 'getClientRects').mockImplementation(() => ({ length: visible ? 1 : 0 } as DOMRectList));
  vi.spyOn(input, 'getBoundingClientRect').mockImplementation(() => ({ height: inputHeight() } as DOMRect));
  vi.spyOn(main, 'getBoundingClientRect').mockImplementation(() => ({ height: Math.max(0, availableHeight - inputHeight()) } as DOMRect));
  vi.spyOn(doc.documentElement, 'clientHeight', 'get').mockReturnValue(600);
  vi.spyOn(doc.body, 'scrollHeight', 'get').mockImplementation(() => 600 + Math.max(0, inputHeight() - availableHeight));
  handle.setPointerCapture = vi.fn();
  new Function('window', 'document', 'parent', 'setInterval', script)(fakeWindow, doc, { postMessage: vi.fn() }, () => 0);
  const pointer = (type: string, y: number, pointerId = 1, button = 0) => {
    const event = new win.MouseEvent(type, { bubbles: true, clientY: y, button });
    Object.defineProperty(event, 'pointerId', { value: pointerId });
    handle.dispatchEvent(event);
  };

  pointer('pointerdown', 300);
  expect(handle.setPointerCapture).toHaveBeenCalledWith(1);
  pointer('pointermove', 160, 2);
  expect(inputHeight()).toBe(64);
  pointer('pointermove', 160);
  pointer('pointerup', 160);
  expect(inputHeight()).toBe(204);
  input.value = '输入后保留高度';
  input.dispatchEvent(new win.Event('input', { bubbles: true }));
  expect(inputHeight()).toBe(204);
  expect(input.style.maxHeight).toBe('none');

  availableHeight = 160;
  listeners.get('resize')!(new win.Event('resize'));
  expect(inputHeight()).toBe(80);
  availableHeight = 400;
  listeners.get('resize')!(new win.Event('resize'));
  expect(inputHeight()).toBe(204);

  pointer('pointerdown', 160);
  pointer('pointermove', -1000);
  expect(inputHeight()).toBe(320);
  pointer('pointercancel', -1000);
  expect(inputHeight()).toBe(204);
  pointer('pointerdown', 160);
  pointer('pointermove', 1000);
  pointer('pointerup', 1000);
  expect(inputHeight()).toBe(64);
  handle.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true }));
  expect(inputHeight()).toBe(114);

  availableHeight = 160;
  listeners.get('resize')!(new win.Event('resize'));
  expect(inputHeight()).toBe(80);
  visible = false;
  availableHeight = 400;
  listeners.get('resize')!(new win.Event('resize'));
  expect(inputHeight()).toBe(80);
  visible = true;
  listeners.get('resize')!(new win.Event('resize'));
  expect(inputHeight()).toBe(114);
});

it('运行态持续展示工具进度并隐藏复制按钮，且增量更新时不重建历史回合 DOM', () => {
  const { doc, publish } = mount();
  const base = {
    models: [{ providerId: 'p', model: 'm', label: '测试' }],
    selected: 0,
    busy: true,
    status: '正在搜索「MobileBasePass」…',
    error: '',
    storageError: '',
    sessionId: 's1',
    sessions: [{ id: 's1', title: '测试', updatedAt: 1 }],
  };
  publish({
    ...base,
    turns: [
      { user: '历史问题', assistant: '历史回答', status: 'done' },
      { user: '核实源码', assistant: '我先去引擎源码里核实。', status: 'running', progress: '正在搜索「MobileBasePass」…' },
    ],
  });
  const firstTurnBefore = doc.querySelectorAll('.turn')[0];
  expect(doc.querySelector('.turn-progress')?.textContent).toContain('正在搜索「MobileBasePass」…');
  expect(doc.querySelectorAll('.turn')[1].querySelector('[aria-label="复制回答 2"]')).toBeNull();

  publish({
    ...base,
    turns: [
      { user: '历史问题', assistant: '历史回答', status: 'done' },
      { user: '核实源码', assistant: '我先去引擎源码里核实。\n\n已确认。', status: 'running', progress: '正在读取 MobileBasePass.cpp…' },
    ],
  });
  expect(doc.querySelectorAll('.turn')[0]).toBe(firstTurnBefore);
  expect(doc.querySelector('.turn-progress')?.textContent).toContain('正在读取 MobileBasePass.cpp…');

  publish({
    ...base,
    busy: false,
    status: '可以继续追问',
    turns: [
      { user: '历史问题', assistant: '历史回答', status: 'done' },
      { user: '核实源码', assistant: '我先去引擎源码里核实。\n\n已确认。', status: 'done' },
    ],
  });
  expect(doc.querySelectorAll('.turn')[0]).toBe(firstTurnBefore);
  expect(doc.querySelector('.turn-progress')).toBeNull();
  expect(doc.querySelectorAll('.turn')[1].querySelector('[aria-label="复制回答 2"]')).not.toBeNull();
});

it('输入推荐块冷启动隐藏、最多展示 3 条，点击填入输入框并在输入时收起', () => {
  const { doc, publish } = mount();
  const input = doc.querySelector('textarea')!;
  const box = doc.querySelector<HTMLElement>('.prompt-suggestions')!;
  const base = { models: [{ providerId: 'p', model: 'm', label: '模型' }], selected: 0, busy: false, status: '', error: '', storageError: '',
    sessions: [], sessionId: 's1', turns: [] as unknown[] };

  publish({ ...base, recommendations: [] });
  expect(box.hidden).toBe(true);
  expect(box.children).toHaveLength(0);

  publish({ ...base, recommendations: ['推荐一', '推荐二', '推荐三', '推荐四'] });
  expect(box.hidden).toBe(false);
  const buttons = doc.querySelectorAll<HTMLButtonElement>('.prompt-suggestion');
  expect(buttons).toHaveLength(3);
  expect(buttons[0].textContent).toBe('推荐一');
  expect(buttons[0].querySelector('svg')).not.toBeNull();
  expect(box.previousElementSibling?.classList.contains('storage-error')).toBe(true);
  expect(box.nextElementSibling?.classList.contains('composer')).toBe(true);

  buttons[1].click();
  expect(input.value).toBe('推荐二');
  expect(input.selectionStart).toBe('推荐二'.length);
  expect(box.hidden).toBe(true);

  input.value = '';
  input.dispatchEvent(new input.ownerDocument.defaultView!.Event('input'));
  expect(box.hidden).toBe(false);
  expect(doc.querySelectorAll('.prompt-suggestion')).toHaveLength(3);

  input.value = '手打内容';
  input.dispatchEvent(new input.ownerDocument.defaultView!.Event('input'));
  expect(box.hidden).toBe(true);

  publish({ ...base, sessionId: 's2', recommendations: ['另一条推荐'] });
  expect(box.hidden).toBe(false);
  expect(doc.querySelector('.prompt-suggestion-text')?.textContent).toBe('另一条推荐');
});

it('渲染 ugs-visual 交互图卡：支持流式骨架、状态保活、正文词条联动、置顶停靠、主题切换与展开', () => {
  const { doc, post, publish } = mount();
  const base = {
    models: [{ providerId: 'p', model: 'm', label: '模型' }],
    selected: 0,
    busy: true,
    status: '正在回复…',
    error: '',
    storageError: '',
    sessions: [{ id: 's1', title: '图解', updatedAt: 1 }],
    sessionId: 's1',
    interactiveVisuals: true,
    visualTheme: 'paper',
  };
  const visualJson = JSON.stringify({
    type: 'relay',
    id: 'demo',
    kicker: 'DEMO / FLOW',
    title: '共享表面演示',
    defaultState: 'Q1',
    states: [
      { id: 'Q0', label: 'Q0', caption: '纯漫反射', stages: [{ head: '阶段一', inspect: 'Q0 第一步' }, { head: '阶段二', inspect: 'Q0 第二步' }] },
      { id: 'Q1', label: 'Q1', caption: '合并路径', stages: [{ head: '阶段一', inspect: 'Q1 第一步' }, { head: '阶段二', inspect: 'Q1 第二步' }] },
    ],
  });

  // 1) Streaming unclosed fence shows skeleton
  publish({ ...base, turns: [{ user: '画个图', assistant: '结论。\n\n```ugs-visual\n{"type":"relay","title":"共享表面演示"', status: 'running' }] });
  expect(doc.querySelector('.visual-card[data-visual-skeleton="true"]')).not.toBeNull();

  // 2) Closed fence during streaming renders interactive card; clicking Q0 persists after status -> done
  const fullReply = `结论。\n\n\`\`\`ugs-visual\n${visualJson}\n\`\`\`\n\n- 切到 [Q1 阶段二](#visual:state=Q1&stage=1)`;
  publish({ ...base, turns: [{ user: '画个图', assistant: fullReply, status: 'running' }] });
  const q0Btn = Array.from(doc.querySelectorAll<HTMLButtonElement>('.visual-card .vc-pill')).find((b) => b.textContent === 'Q0')!;
  q0Btn.click();
  expect(doc.querySelector('.visual-card .vc-caption')?.textContent).toBe('纯漫反射');

  publish({ ...base, busy: false, status: '可以继续追问', turns: [{ user: '画个图', assistant: fullReply, status: 'done' }] });
  expect(doc.querySelector('.visual-card .vc-caption')?.textContent).toBe('纯漫反射');

  // 3) Linked prose chip switches state & stage
  doc.querySelector<HTMLButtonElement>('button.term-chip')!.click();
  expect(doc.querySelector('.visual-card .vc-caption')?.textContent).toBe('合并路径');
  expect(doc.querySelector('.visual-card .vc-inspector')?.textContent).toContain('Q1 第二步');

  // 4) Pin to top dock & sync pill switching
  doc.querySelector<HTMLButtonElement>('[aria-label="置顶图卡"]')!.click();
  const dock = doc.querySelector<HTMLElement>('.pinned-visual-dock')!;
  expect(dock.hidden).toBe(false);
  Array.from(dock.querySelectorAll<HTMLButtonElement>('.vc-pill')).find((b) => b.textContent === 'Q0')!.click();
  expect(doc.querySelector('.visual-card .vc-caption')?.textContent).toBe('纯漫反射');
  Array.from(dock.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent === '取消置顶')!.click();
  expect(dock.hidden).toBe(true);

  // 5) Theme switch & visual mode toggle post actions
  Array.from(doc.querySelectorAll<HTMLButtonElement>('.visual-card .vc-icon-btn')).find((b) => b.textContent === '暗色')!.click();
  expect(doc.documentElement.getAttribute('data-visual-theme')).toBe('dark');
  expect(post).toHaveBeenCalledWith({ scope: 'ugs-temporary-chat', type: 'set-visual-theme', theme: 'dark' }, '*');

  doc.querySelector<HTMLButtonElement>('#visual-toggle')!.click();
  expect(post).toHaveBeenCalledWith({ scope: 'ugs-temporary-chat', type: 'set-interactive-visuals', enabled: false }, '*');

  // 6) In-frame modal fallback when hostExpand is false
  doc.querySelector<HTMLButtonElement>('[aria-label="横向展开图卡"]')!.click();
  const modal = doc.querySelector<HTMLElement>('.visual-modal')!;
  expect(modal.hidden).toBe(false);
  expect(modal.querySelector('.visual-card.is-landscape')).not.toBeNull();
  doc.querySelector<HTMLButtonElement>('.visual-modal-close')!.click();
  expect(modal.hidden).toBe(true);
});

it('点击来源链接投递 open-url 并忽略非 http 链接', () => {
  const { doc, post } = mount();
  const main = doc.querySelector('main')!;
  const ok = doc.createElement('a');
  ok.className = 'link';
  ok.setAttribute('data-url', 'https://github.com/octocat/Hello-World');
  ok.textContent = 'GitHub';
  main.append(ok);
  const bad = doc.createElement('a');
  bad.className = 'link';
  bad.setAttribute('data-url', 'javascript:alert(1)');
  main.append(bad);

  post.mockClear();
  bad.click();
  expect(post).not.toHaveBeenCalled();
  ok.click();
  expect(post).toHaveBeenCalledWith({ scope: 'ugs-temporary-chat', type: 'open-url', url: 'https://github.com/octocat/Hello-World' }, '*');
});
