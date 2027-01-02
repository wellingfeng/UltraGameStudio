import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { MainSurfaceProvider } from '@/components/MainSurface';
import { TitleBarLayout } from '@/components/TitleBar';
import { simpleBlueprint } from '@/core/defaultBlueprint';
import { previewLocalFile } from '@/lib/tauri';
import Sidebar from '@/panels/Sidebar';
import { defaultComposer, samplePromptGroups } from '@/store/sampleSessions';
import { PROJECT_FILE_DRAG_MIME } from '@/lib/projectFileDrag';
import { useFilePreviewTabs } from '@/store/filePreviewTabs';
import { historyStore } from '@/store/history/store';
import { sessionFromRecord, useStore } from '@/store/useStore';
import WorkspaceToolsLayout from './WorkspaceToolsLayout';

vi.mock('@/lib/tauri', async (importOriginal) => {
  const tauri = await importOriginal<typeof import('@/lib/tauri')>();
  return { ...tauri, previewLocalFile: async (path: string, { cwd }: { cwd?: string } = {}) => {
    const resolved = cwd ? `${cwd}/${path}` : path;
    return { path: resolved, fileName: path.split('/').at(-1), kind: 'text', mime: 'text/markdown',
      text: `# ${resolved} 的正文`, sizeBytes: 40, truncated: false, base64: null };
  } };
});

it('会话标题栏保留各浏览器网页与拖放文件，并可切换和关闭标签', async () => {
  const originalResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  } as unknown as typeof ResizeObserver;
  useFilePreviewTabs.setState(useFilePreviewTabs.getInitialState());
  useStore.setState({
    mode: 'design', workflow: simpleBlueprint('浏览器测试'), selectedNodeId: null,
    aiStreaming: false, aiEditingSessions: [], chattingSessions: [], blockedSendTip: null,
    locale: 'zh-CN', promptAutoTranslate: false, promptGroups: samplePromptGroups,
    composer: { ...defaultComposer, workspace: 'E:/Game' }, composerDraft: '', composerDrafts: {},
    composerFocusVersion: 0, messages: [], activeWorkspaceId: null, activeSessionId: 's_browser_test',
    workspaceHistory: [], runningSessionProgress: {},
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<MainSurfaceProvider><TitleBarLayout><WorkspaceToolsLayout /></TitleBarLayout></MainSurfaceProvider>));
    const action = host.querySelector<HTMLButtonElement>('.ugs-titlebar-end .ugs-chat-header-actions [aria-label="打开浏览器"]');
    expect(action).not.toBeNull();
    const actions = action!.parentElement!;
    expect(Array.from(actions.querySelectorAll<HTMLButtonElement>('button')).map((button) => button.getAttribute('aria-label'))).toEqual([
      '新会话', 'Review', '打开浏览器', '分屏布局', '模型用量与限额', 'Agent 使用情况', '模型榜单', '复制', '导出', '搜索 AI 返回内容', '显示右侧栏',
    ]);
    expect(host.querySelectorAll('.ugs-provider-usage')).toHaveLength(1);
    expect(host.querySelectorAll('.ugs-agent-usage')).toHaveLength(1);
    expect(host.querySelectorAll('.ugs-model-rankings')).toHaveLength(1);
    for (const [trigger, panel] of [['.ugs-agent-usage-trigger', '#ugs-agent-usage-panel'], ['.ugs-model-rankings-trigger', '#ugs-model-rankings-panel']] as const) {
      await act(async () => host.querySelector<HTMLButtonElement>(trigger)!.click());
      expect(actions.querySelector(panel)).not.toBeNull();
      await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      expect(actions.querySelector(panel)).toBeNull();
    }
    expect(host.querySelector('[aria-label="快捷工具"]')).toBeNull();
    await act(async () => action!.click());
    const pane = host.querySelector<HTMLElement>('[data-ugs-browser-panel]')!;
    expect(pane?.dataset.expanded).toBe('true');
    expect(pane.hidden).toBe(false);
    expect(host.querySelector('[role="tab"][aria-label="浏览器"]')?.getAttribute('aria-selected')).toBe('true');
    await act(async () => host.querySelector<HTMLElement>('[aria-label="会话信息流"]')!.click());
    expect(pane.hidden).toBe(true);
    await act(async () => host.querySelector<HTMLButtonElement>('[role="tab"][aria-label="浏览器"]')!.click());
    expect(pane.hidden).toBe(false);
    const navigate = async (panel: HTMLElement, value: string) => {
      const input = panel.querySelector<HTMLInputElement>('[aria-label="浏览器地址"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
    };
    await navigate(pane, 'https://first.example/');
    await act(async () => action!.click());
    const panes = host.querySelectorAll<HTMLElement>('[data-ugs-browser-panel]');
    const tabs = host.querySelectorAll<HTMLButtonElement>('.ugs-preview-file-tab [role="tab"]');
    expect(panes).toHaveLength(2);
    expect(tabs).toHaveLength(2);
    expect(tabs[0].textContent).toContain('first.example');
    expect(tabs[1].textContent).toContain('浏览器');
    expect(pane.hidden).toBe(true);
    await navigate(panes[1], 'https://second.example/');
    expect(panes[0].querySelector('iframe')?.getAttribute('src')).toBe('https://first.example/');
    expect(panes[1].querySelector('iframe')?.getAttribute('src')).toBe('https://second.example/');
    await act(async () => tabs[0].click());
    expect(pane.hidden).toBe(false);
    expect(panes[1].hidden).toBe(true);
    expect(pane.querySelector<HTMLInputElement>('[aria-label="浏览器地址"]')?.value).toBe('https://first.example/');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="关闭预览：first.example"]')!.click());
    expect(host.querySelectorAll('[data-ugs-browser-panel]')).toHaveLength(1);
    expect(panes[1].hidden).toBe(false);
    expect(panes[1].querySelector<HTMLInputElement>('[aria-label="浏览器地址"]')?.value).toBe('https://second.example/');

    const drop = async (target: HTMLElement, paths: string[]) => {
      const event = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: {
        types: [PROJECT_FILE_DRAG_MIME],
        getData: () => JSON.stringify({ paths }),
      } });
      await act(async () => target.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(true);
    };

    await act(async () => action!.click());
    const empty = host.querySelector<HTMLElement>('[data-ugs-browser-panel]:not([hidden])')!;
    await drop(empty, ['E:/Game/初稿.md']);
    expect(host.querySelectorAll('[data-ugs-browser-panel]')).toHaveLength(2);
    expect(host.querySelector('[role="tab"][aria-label="初稿.md"]')?.getAttribute('aria-selected')).toBe('true');
    expect(empty.querySelector('h1')?.textContent).toBe('E:/Game/初稿.md 的正文');

    const documentBody = empty.querySelector('h1');
    await act(async () => useStore.setState({
      activeWorkspaceId: 'other', activeSessionId: 's_browser_other',
      composer: { ...useStore.getState().composer, workspace: 'E:/Other' },
    }));
    expect(host.querySelector<HTMLElement>('[data-ugs-browser-panel]:not([hidden])')).toBe(empty);
    expect(empty.querySelector('h1')).toBe(documentBody);
    expect(host.querySelector('[role="tab"][aria-label="初稿.md"]')?.getAttribute('aria-selected')).toBe('true');
    expect(host.querySelector('[role="tab"][aria-label="second.example"]')).not.toBeNull();

    await drop(empty, ['E:/Game/定稿.md', 'E:/Game/备注.md']);
    expect(host.querySelectorAll('[data-ugs-browser-panel]')).toHaveLength(4);
    expect(empty.hidden).toBe(true);
    expect(host.querySelector('[role="tab"][aria-label="备注.md"]')?.getAttribute('aria-selected')).toBe('true');
    await act(async () => host.querySelector<HTMLButtonElement>('[role="tab"][aria-label="初稿.md"]')!.click());
    expect(empty.hidden).toBe(false);
    expect(empty.querySelector('h1')?.textContent).toBe('E:/Game/初稿.md 的正文');

    await act(async () => host.querySelector<HTMLButtonElement>('[role="tab"][aria-label="second.example"]')!.click());
    const webPage = panes[1].querySelector('iframe');
    await act(async () => useStore.setState({ activeSessionId: 's_browser_other_second' }));
    expect(panes[1].hidden).toBe(false);
    expect(panes[1].querySelector('iframe')).toBe(webPage);
    await drop(panes[1], ['E:/Game/网页旁的文件.md']);
    expect(panes[1].querySelector('iframe')?.getAttribute('src')).toBe('https://second.example/');
    expect(host.querySelector('[role="tab"][aria-label="网页旁的文件.md"]')?.getAttribute('aria-selected')).toBe('true');

    await act(async () => {
      const { previewLocalFile } = await import('@/lib/tauri');
      useFilePreviewTabs.getState().open({ ref: { path: '说明.md', basename: '说明.md' },
        cwd: 'E:/Other', previewFile: previewLocalFile, diffEnabled: false, canOpenExternally: false });
    });
    const mainFile = host.querySelector('.ugs-main-file-preview h1');
    expect(mainFile?.textContent).toBe('E:/Other/说明.md 的正文');
    await act(async () => useStore.setState({
      activeWorkspaceId: 'game', activeSessionId: 's_browser_test',
      composer: { ...useStore.getState().composer, workspace: 'E:/Game' },
    }));
    expect(host.querySelector('.ugs-main-file-preview:not([hidden]) h1')).toBe(mainFile);
    expect(host.querySelector('[role="tab"][title="E:/Other/说明.md"]')?.getAttribute('aria-selected')).toBe('true');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useFilePreviewTabs.setState(useFilePreviewTabs.getInitialState());
    globalThis.ResizeObserver = originalResizeObserver;
  }
});

it('左栏会话与顶部预览以最后一次点击为准', async () => {
  const previousState = useStore.getState();
  const workspace = await historyStore.resolveWorkspaceByPath('E:/PreviewNavigation');
  const first = await historyStore.createSession({ workspaceId: workspace.id, title: '原会话', isWorkflow: false });
  const second = await historyStore.createSession({ workspaceId: workspace.id, title: '目标会话', isWorkflow: false,
    messages: [{ id: 'target-message', role: 'user', text: '目标会话正文', createdAt: 1 }] });
  const sessions = [first, second].map(sessionFromRecord);
  useStore.setState({
    historyReady: true, workspaces: [workspace], sessions, sessionTree: { [workspace.id]: sessions },
    activeWorkspaceId: workspace.id, activeSessionId: first.id, workflow: simpleBlueprint(first.title), messages: [],
    composer: { ...defaultComposer, workspace: workspace.path },
  });
  useFilePreviewTabs.setState(useFilePreviewTabs.getInitialState());
  for (const name of ['原稿.md', '定稿.md']) useFilePreviewTabs.getState().open({
    ref: { path: name, basename: name }, cwd: workspace.path, previewFile: previewLocalFile,
    diffEnabled: false, canOpenExternally: false,
  });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const chatTab = () => host.querySelector('[aria-label="会话信息流"]')!;
  const fileTab = () => host.querySelector<HTMLButtonElement>('[role="tab"][title$="定稿.md"]')!;
  const visiblePreview = () => host.querySelector('.ugs-main-file-preview:not([hidden]) .ugs-main-file-preview-content:not([hidden]) h1');
  const targetRow = () => Array.from(host.querySelectorAll<HTMLButtonElement>('.ugs-sidebar-session'))
    .find((button) => button.textContent?.includes(second.title))!;
  const pending = Promise.withResolvers<typeof second>();
  try {
    await act(async () => root.render(<MainSurfaceProvider><TitleBarLayout>
      <Sidebar /><WorkspaceToolsLayout />
    </TitleBarLayout></MainSurfaceProvider>));
    const preview = visiblePreview();
    expect(preview?.textContent).toContain('定稿.md 的正文');

    let readTarget = false;
    const getSession = historyStore.getSession.bind(historyStore);
    vi.spyOn(historyStore, 'getSession').mockImplementation((workspaceId, sessionId) => {
      if (workspaceId === workspace.id && sessionId === second.id && !readTarget) {
        readTarget = true;
        return pending.promise;
      }
      return getSession(workspaceId, sessionId);
    });
    await act(async () => targetRow().click());
    expect(readTarget).toBe(true);
    expect(chatTab().getAttribute('aria-selected')).toBe('true');
    expect(visiblePreview()).toBeNull();

    await act(async () => fileTab().click());
    await act(async () => pending.resolve(second));
    expect(targetRow().getAttribute('aria-current')).toBe('true');
    expect(chatTab().textContent).toContain(second.title);
    expect(fileTab().getAttribute('aria-selected')).toBe('true');
    expect(visiblePreview()).toBe(preview);

    await act(async () => targetRow().click());
    expect(chatTab().getAttribute('aria-selected')).toBe('true');
    expect(visiblePreview()).toBeNull();
    expect(host.querySelector('#ugs-stream-surface')?.textContent).toContain('目标会话正文');
    expect(host.querySelector('[role="tab"][title$="原稿.md"]')).not.toBeNull();
  } finally {
    await act(async () => { pending.resolve(second); root.unmount(); });
    host.remove();
    vi.restoreAllMocks();
    useFilePreviewTabs.setState(useFilePreviewTabs.getInitialState());
    useStore.setState(previousState);
  }
});
