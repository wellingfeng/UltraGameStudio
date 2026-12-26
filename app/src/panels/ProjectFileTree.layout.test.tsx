import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultComposer } from '@/store/sampleSessions';
import { useStore } from '@/store/useStore';
import ProjectFileTree from './ProjectFileTree';
import WorkspaceMainSurface from '@/components/WorkspaceMainSurface';
import SessionChangesSummary from '@/components/ai/SessionChangesSummary';
import { collectSessionFileChanges } from '@/lib/turnFileChanges';
import * as sessionChanges from '@/lib/sessionChanges';
import { encodeToolPatch } from '@/components/ai/lib/toolEvent';
import { requestProjectRightPanelFilePreview, requestProjectRightPanelToggle, requestProjectRightPanelSessionFiles, requestProjectRightPanelTab } from './projectRightPanelEvents';
import { listWorkspaceDirectory, previewLocalFile, workspaceFileDiff } from '@/lib/tauri';
import FilePreviewLightboxHost from '@/components/ai/FilePreviewLightboxHost';
import { useFilePreviewLightbox } from '@/store/filePreviewLightbox';
import { useFilePreviewTabs } from '@/store/filePreviewTabs';

// Only the desktop filesystem boundary is stubbed; the panel, store, resize
// hook, file tree, and embedded preview remain their real implementations.
vi.mock('@/lib/tauri', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/tauri')>();
  return {
    ...actual,
    listWorkspaceDirectory: vi.fn(async (rootPath: string, relativePath: string) => ({
      rootPath,
      relativePath,
      entries: [],
      truncated: false,
      totalEntries: 0,
    })),
    previewLocalFile: vi.fn(async (path: string) => ({
      path,
      fileName: path.split(/[\\/]/).pop() ?? path,
      kind: 'text' as const,
      text: '',
      mime: 'text/plain',
      sizeBytes: 0,
      truncated: false,
    })),
    workspaceFileDiff: vi.fn(async () => null),
  };
});

const originalInnerWidth = window.innerWidth;
let root: Root | null = null;
let container: HTMLDivElement;

beforeEach(() => {
  useFilePreviewLightbox.getState().close();
  useFilePreviewTabs.setState({ tabs: [], activeId: null, browserTabs: [], tabOrder: [], chatOpen: false });
  window.localStorage.clear();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1600 });
  useStore.setState({
    locale: 'zh-CN',
    workspaces: [],
    activeWorkspaceId: null,
    activeSessionId: 'file-panel-layout',
    composer: { ...defaultComposer, workspace: '', workspaceFolders: [] },
    messages: [],
    aiEditingSessions: [],
    chattingSessions: [],
    runningSessions: [],
  });
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  useFilePreviewLightbox.getState().close();
  useFilePreviewTabs.setState({ tabs: [], activeId: null, browserTabs: [], tabOrder: [], chatOpen: false });
  root = null;
  container.remove();
  window.localStorage.clear();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
  vi.restoreAllMocks();
});

async function renderPanel(): Promise<void> {
  root = createRoot(container);
  await act(async () => { root!.render(<><ProjectFileTree /><FilePreviewLightboxHost /></>); });
}

function panel(): HTMLElement {
  const aside = container.querySelector('aside');
  expect(aside).toBeInstanceOf(HTMLElement);
  return aside!;
}

describe('ProjectFileTree on-demand layout', () => {
  it('通过快捷工具打开、切换并收起指定文件标签', async () => {
    await renderPanel();
    await act(async () => requestProjectRightPanelTab('session'));
    expect(panel().querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('会话文件');
    await act(async () => requestProjectRightPanelTab('files'));
    expect(panel().querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('文件');
    await act(async () => requestProjectRightPanelTab('files'));
    expect(container.querySelector('aside')).toBeNull();
  });
  it('随手聊独立于文件面板，按会话恢复开关，并保留打开窗口的内容', async () => {
    await act(async () => useStore.setState({
      messages: [{ id: 'chat-input', role: 'user', text: '测试问题', createdAt: 1 }],
    }));
    const renderWorkspace = async () => {
      root = createRoot(container);
      await act(async () => root!.render(<><WorkspaceMainSurface /><ProjectFileTree /></>));
    };
    const visibleChat = () => container.querySelector('aside[aria-label="会话随手聊"]:not([hidden])');
    const click = async (selector: string) => {
      const button = container.querySelector<HTMLButtonElement>(selector);
      expect(button).not.toBeNull();
      await act(async () => button!.click());
    };
    const selectSession = async (activeSessionId: string) => {
      await act(async () => useStore.setState({ activeSessionId }));
    };
    await renderWorkspace();
    expect(visibleChat()).toBeNull();
    await click('[aria-label="针对当前会话随手聊"]');
    const firstFrame = visibleChat()?.querySelector('iframe');
    expect(firstFrame?.title).toBe('会话随手聊');
    expect(visibleChat()?.querySelector('[aria-pressed]')).toBeNull();
    expect(container.querySelector('#ugs-project-file-panel')).toBeNull();

    await act(async () => requestProjectRightPanelToggle());
    expect(container.querySelectorAll('#ugs-project-file-panel [role="tab"]')).toHaveLength(3);
    await act(async () => requestProjectRightPanelSessionFiles());
    expect(visibleChat()?.querySelector('iframe')).toBe(firstFrame);
    await act(async () => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
    expect(container.querySelector('#ugs-project-file-panel')).toBeNull();
    expect(visibleChat()?.querySelector('iframe')).toBe(firstFrame);

    await selectSession('another-session');
    expect(visibleChat()).toBeNull();
    await click('[aria-label="针对当前会话随手聊"]');
    const secondFrame = visibleChat()?.querySelector('iframe');
    expect(secondFrame).toBeInstanceOf(HTMLIFrameElement);
    expect(secondFrame).not.toBe(firstFrame);
    await selectSession('file-panel-layout');
    expect(visibleChat()?.querySelector('iframe')).toBe(firstFrame);
    await selectSession('another-session');
    expect(visibleChat()?.querySelector('iframe')).toBe(secondFrame);
    await act(async () => requestProjectRightPanelSessionFiles());
    const closeChat = visibleChat()!.querySelector<HTMLButtonElement>('[aria-label="关闭会话随手聊"]')!;
    await act(async () => {
      closeChat.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      closeChat.click();
    });
    expect(visibleChat()).toBeNull();
    expect(container.querySelector('#ugs-project-file-panel')).not.toBeNull();

    await act(async () => root!.unmount());
    await renderWorkspace();
    expect(visibleChat()).toBeNull();
    await selectSession('file-panel-layout');
    expect(visibleChat()?.querySelector('iframe')?.title).toBe('会话随手聊');
    await selectSession('another-session');
    expect(visibleChat()).toBeNull();
  });
  it('reads line changes when a local file is opened from the file tree', async () => {
    useStore.setState({ composer: { ...defaultComposer, workspace: 'E:/Game' } });
    vi.mocked(listWorkspaceDirectory).mockResolvedValueOnce({
      rootPath: 'E:/Game', relativePath: '', truncated: false, totalEntries: 1,
      entries: [{ path: 'E:/Game/main.cpp', relativePath: 'main.cpp', name: 'main.cpp', kind: 'file', hidden: false }],
    });
    vi.mocked(workspaceFileDiff).mockClear();
    await renderPanel();
    await act(async () => requestProjectRightPanelToggle());
    const file = panel().querySelector<HTMLButtonElement>('button[title="E:/Game/main.cpp"]');
    expect(file).not.toBeNull();
    await act(async () => file!.click());
    expect(workspaceFileDiff).toHaveBeenCalledWith('E:/Game', 'E:/Game/main.cpp');
  });
  it.each(['files', 'session'])('locks the %s tab across outside clicks, session changes and remounts', async (tab) => {
    await renderPanel();
    await act(async () => {
      if (tab === 'session') requestProjectRightPanelSessionFiles();
      else requestProjectRightPanelToggle();
    });
    const lock = panel().querySelector<HTMLButtonElement>('[aria-label="锁定文件面板"]')!;
    expect(lock.previousElementSibling?.getAttribute('aria-label')).toBe('收起文件面板');
    await act(async () => lock.click());
    expect(lock.getAttribute('aria-pressed')).toBe('true');
    expect(window.localStorage.getItem('ultragamestudio.projectRightPanelLocked.v1')).toBe('true');
    await act(async () => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
    expect(panel()).not.toBeNull();
    await act(async () => useStore.setState({ activeSessionId: 'another-session', activeWorkspaceId: 'another-workspace' }));
    expect(panel()).not.toBeNull();
    await act(async () => root!.unmount());
    await renderPanel();
    expect(panel().querySelector('[aria-pressed="true"][aria-label="解锁文件面板"]')).not.toBeNull();
    await act(async () => panel().querySelector<HTMLButtonElement>('[aria-label="解锁文件面板"]')!.click());
    expect(panel()).not.toBeNull();
    await act(async () => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
    expect(container.querySelector('aside')).toBeNull();
    expect(window.localStorage.getItem('ultragamestudio.projectRightPanelLocked.v1')).toBe('false');
  });

  it('allows manual close while locked and returns to locked tabs when a preview closes', async () => {
    window.localStorage.setItem('ultragamestudio.projectRightPanelLocked.v1', 'true');
    await renderPanel();
    await act(async () => panel().querySelector<HTMLButtonElement>('[aria-label="收起文件面板"]')!.click());
    expect(container.querySelector('aside')).toBeNull();
    await act(async () => requestProjectRightPanelFilePreview({ ref: { path: 'app.ts', basename: 'app.ts' }, cwd: 'E:/Game' }));
    expect(container.querySelector('#ugs-project-file-panel')).not.toBeNull();
    expect(container.querySelector('[data-ugs-file-preview-overlay]')).toBeNull();
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(panel().querySelector('[role="tablist"]')).not.toBeNull();
    expect(panel().querySelector('[aria-label="解锁文件面板"]')).not.toBeNull();
  });

  it.each(['files', 'session'])('closes the %s tab on an outside blank-area pointer press', async (tab) => {
    await renderPanel();
    await act(async () => {
      if (tab === 'session') requestProjectRightPanelSessionFiles();
      else requestProjectRightPanelToggle();
    });
    expect(panel()).not.toBeNull();
    await act(async () => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
    expect(container.querySelector('aside')).toBeNull();
  });

  it('keeps file tabs open for inside clicks and resize gestures', async () => {
    await renderPanel();
    await act(async () => requestProjectRightPanelSessionFiles());
    const projectTab = container.querySelector<HTMLButtonElement>('[role="tab"]')!;
    await act(async () => {
      projectTab.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      projectTab.click();
    });
    expect(panel().querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('项目文件');
    const handle = panel().querySelector<HTMLElement>('[title="拖动调整宽度"]')!;
    await act(async () => handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
    expect(panel()).not.toBeNull();
  });

  it('preserves the toggle button through pointerdown so a real click closes the panel', async () => {
    const toggle = document.createElement('button');
    toggle.setAttribute('aria-controls', 'ugs-project-file-panel');
    toggle.addEventListener('click', requestProjectRightPanelToggle);
    await renderPanel();
    document.body.appendChild(toggle);
    try {
      await act(async () => toggle.click());
      await act(async () => toggle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
      expect(panel()).not.toBeNull();
      await act(async () => toggle.click());
      expect(container.querySelector('aside')).toBeNull();
    } finally {
      toggle.remove();
    }
  });

  it('closes on a chat blank-area press even if its handler stops propagation', async () => {
    await renderPanel();
    await act(async () => requestProjectRightPanelSessionFiles());
    const blank = document.createElement('div');
    blank.addEventListener('pointerdown', (event) => event.stopPropagation());
    document.body.appendChild(blank);
    try {
      await act(async () => blank.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
      expect(container.querySelector('aside')).toBeNull();
    } finally {
      blank.remove();
    }
  });

  it('keeps the project file context menu clickable outside the aside', async () => {
    vi.mocked(listWorkspaceDirectory).mockResolvedValueOnce({
      rootPath: 'E:/Game', relativePath: '', truncated: false, totalEntries: 1,
      entries: [{ name: 'app.ts', relativePath: 'app.ts', path: 'E:/Game/app.ts', kind: 'file', hidden: false }],
    });
    useStore.setState({ composer: { ...defaultComposer, workspace: 'E:/Game' } });
    await renderPanel();
    await act(async () => requestProjectRightPanelToggle());
    const file = panel().querySelector<HTMLButtonElement>('button[draggable="true"]')!;
    await act(async () => file.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
    const menu = container.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu).not.toBeNull();
    expect(panel().contains(menu)).toBe(false);
    await act(async () => menu.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
    expect(panel()).not.toBeNull();
    expect(container.querySelector('[role="menu"]')).not.toBeNull();
  });

  it('starts hidden with a remembered tab and collapses again when switching sessions', async () => {
    window.localStorage.setItem('ultragamestudio.projectRightPanelTab.v1', 'session');
    await renderPanel();
    expect(container.querySelector('aside')).toBeNull();
    await act(async () => requestProjectRightPanelSessionFiles());
    expect(panel()).not.toBeNull();
    await act(async () => useStore.setState({ activeSessionId: 'another-session' }));
    expect(container.querySelector('aside')).toBeNull();
  });

  it('opens the hidden session tab from the summary with the same confirmed files', async () => {
    const event = (id: string, status: 'done' | 'running' | 'error', path: string) =>
      encodeToolPatch({ id, name: 'Edit', status, args: { file_path: path } });
    useStore.setState({
      composer: { ...defaultComposer, workspace: 'E:/Game' },
      messages: [
        { id: 'u1', role: 'user', text: 'first turn', createdAt: 1 },
        { id: 'saved', role: 'assistant', createdAt: 2,
          text: event('saved-tool', 'done', 'src/app.ts'),
          fileChanges: { source: 'agent', rootPath: 'E:/Game', files: [
            { path: 'src/app.ts', added: 3, deleted: 1 },
            { path: '.ultragamestudio/docs/report.md', added: 2, deleted: 0 },
          ] } },
        { id: 'u2', role: 'user', text: 'second turn', createdAt: 3 },
        { id: 'live', role: 'assistant', createdAt: 4,
          text: event('live-tool', 'done', 'E:\\Game\\src\\APP.ts') +
            event('unfinished', 'running', 'unfinished.ts') +
            event('failed', 'error', 'failed.ts') },
        { id: 'note', role: 'assistant', localOnly: true, createdAt: 5,
          text: event('local-tool', 'done', 'unrelated.ts') },
      ],
    });
    const changes = collectSessionFileChanges(useStore.getState().messages, 'E:/Game')!;
    root = createRoot(container);
    await act(async () => root!.render(<>
      <SessionChangesSummary changes={changes} locale="zh-CN" onOpenSessionFiles={requestProjectRightPanelSessionFiles} />
      <ProjectFileTree />
    </>));
    expect(container.querySelector('aside')).toBeNull();
    const summary = container.querySelector<HTMLButtonElement>('[data-ugs-session-changes] button')!;
    expect(summary.textContent).toContain('已修改 2 个文件');
    await act(async () => summary.click());
    for (let i = 0; i < 3; i++) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    }
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('会话文件2');
    const paths = Array.from(panel().querySelectorAll<HTMLButtonElement>('button[draggable="true"]')).map((button) => button.title);
    expect(paths).toHaveLength(changes.files.length);
    expect(paths).toEqual(expect.arrayContaining(changes.files.map((file) => file.path)));
    expect(container.querySelector('[data-ugs-session-changes] details')).toBeNull();
    await act(async () => summary.click());
    expect(panel()).not.toBeNull();
    expect(window.localStorage.getItem('ultragamestudio.projectRightPanelTab.v1')).toBe('session');
  });
  it('does not add files from the cached workspace diff to session files', async () => {
    const cachedDiff = vi.spyOn(sessionChanges, 'readPersistedSessionChanges').mockResolvedValue({
      rootPath: 'E:/Game', generatedAtMs: 10, source: 'snapshot', truncated: false,
      files: [{ path: 'unrelated-diff.ts', status: 'modified', binary: false,
        truncated: false, lines: [{ kind: 'added', content: 'unrelated' }] }],
    });
    useStore.setState({
      activeWorkspaceId: 'workspace-with-diff',
      composer: { ...defaultComposer, workspace: 'E:/Game' },
      messages: [{ id: 'edit', role: 'assistant', createdAt: 1,
        text: encodeToolPatch({ id: 'tool', name: 'Edit', status: 'done',
          args: { file_path: 'actual-edit.ts' } }) }],
    });
    await renderPanel();
    await act(async () => requestProjectRightPanelSessionFiles());
    for (let i = 0; i < 3; i++) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    }
    expect(cachedDiff).toHaveBeenCalled();
    const paths = Array.from(panel().querySelectorAll<HTMLButtonElement>('button[draggable="true"]'))
      .map((button) => button.title);
    expect(paths).toEqual(['E:/Game/actual-edit.ts']);
    expect(panel().textContent).not.toContain('unrelated-diff.ts');
  });
  it('returns to the session-files tab after closing the surface preview', async () => {
    await renderPanel();
    await act(async () => requestProjectRightPanelFilePreview({ ref: { path: 'app.ts', basename: 'app.ts' }, cwd: 'E:/Game' }));
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    await act(async () => requestProjectRightPanelSessionFiles());
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('会话文件');
    expect(container.querySelector('[aria-label="关闭"]')).toBeNull();
  });
  it('starts completely hidden instead of reserving a file rail', async () => {
    await renderPanel();
    expect(container.querySelector('aside')).toBeNull();
    expect(container.querySelector('[role="tablist"]')).toBeNull();
  });
  it('does not read workspace files until the hidden panel is opened', async () => {
    vi.mocked(listWorkspaceDirectory).mockClear();
    vi.mocked(previewLocalFile).mockClear();
    useStore.setState({ composer: { ...defaultComposer, workspace: 'E:/Game' } });
    await renderPanel();
    expect(listWorkspaceDirectory).not.toHaveBeenCalled();
    expect(previewLocalFile).not.toHaveBeenCalled();
    await act(async () => requestProjectRightPanelToggle());
    expect(listWorkspaceDirectory).toHaveBeenCalled();
  });
  it('resets a preview when switching sessions instead of displaying the previous file', async () => {
    await renderPanel();
    await act(async () => requestProjectRightPanelFilePreview({ ref: { path: 'old.ts', basename: 'old.ts' } }));
    expect(container.querySelector('#ugs-project-file-panel')).not.toBeNull();
    expect(container.querySelector('[data-ugs-file-preview-overlay]')).toBeNull();
    await act(async () => useStore.setState({ activeSessionId: 'new-session' }));
    expect(container.querySelector('aside')).toBeNull();
  });
  it('opens a requested preview and releases all width when it closes', async () => {
    await renderPanel();
    let accepted = false;
    await act(async () => {
      accepted = requestProjectRightPanelFilePreview({
        ref: { path: 'app.ts', basename: 'app.ts' }, cwd: 'E:/Game',
      });
    });
    expect(accepted).toBe(true);
    expect(container.querySelector('#ugs-project-file-panel')).not.toBeNull();
    expect(container.querySelector('[data-ugs-file-preview-overlay]')).toBeNull();
    expect(container.textContent).toContain('app.ts');
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(container.querySelector('[data-ugs-file-preview-overlay]')).toBeNull();
    expect(container.querySelector('aside')).toBeNull();
  });
  it('已有随手聊时，文件预览以侧边浮层盖在随手聊和信息流上（非全屏、不挤压随手聊）', async () => {
    await act(async () => useStore.setState({
      messages: [{ id: 'chat-input', role: 'user', text: '测试问题', createdAt: 1 }],
    }));
    root = createRoot(container);
    await act(async () => root!.render(<><WorkspaceMainSurface /><ProjectFileTree /></>));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="针对当前会话随手聊"]')!.click());
    const surface = container.querySelector('[data-ugs-chat-surface]')!;
    const chat = () => surface.querySelector('aside[aria-label="会话随手聊"]:not([hidden])');
    expect(chat()).not.toBeNull();
    await act(async () => requestProjectRightPanelFilePreview({ ref: { path: 'note.md', basename: 'note.md' }, cwd: 'E:/Game' }));
    const overlay = surface.querySelector<HTMLElement>('[data-ugs-file-preview-overlay="surface"]');
    expect(overlay).not.toBeNull();
    expect(overlay?.className).toContain('absolute');
    expect(overlay?.className).toContain('inset-y-0');
    expect(overlay?.className).toContain('right-0');
    expect(overlay?.className).toContain('z-40');
    expect(overlay?.className).not.toContain('inset-0');
    expect(overlay?.style.width).toBe('280px');
    expect(overlay?.querySelector('[title="拖动调整宽度"]')).not.toBeNull();
    expect(surface.contains(chat()!)).toBe(true);
    expect(surface.contains(overlay!)).toBe(true);
    // 随手聊关闭后，文件预览自动切回常规右侧栏
    await act(async () => surface.querySelector<HTMLButtonElement>('[aria-label="关闭会话随手聊"]')!.click());
    expect(surface.querySelector('[data-ugs-file-preview-overlay="surface"]')).toBeNull();
    const docked = container.querySelector<HTMLElement>('#ugs-project-file-panel');
    expect(docked).not.toBeNull();
    expect(surface.contains(docked!)).toBe(false);
  });
  it('opens the file tabs manually and closes without leaving a rail', async () => {
    await renderPanel();
    await act(async () => requestProjectRightPanelToggle());
    expect(container.querySelector('[role="tablist"]')).not.toBeNull();
    expect(panel().id).toBe('ugs-project-file-panel');
    const close = container.querySelector<HTMLButtonElement>('[aria-label="收起文件面板"]');
    expect(close).not.toBeNull();
    await act(async () => close!.click());
    expect(container.querySelector('aside')).toBeNull();
    await act(async () => requestProjectRightPanelToggle());
    expect(panel().style.width).toBe('280px');
  });
  it('retains scrollbar feedback after the initially hidden file list mounts', async () => {
    await renderPanel();
    await act(async () => requestProjectRightPanelToggle());
    const list = container.querySelector<HTMLElement>('.ugs-autohide-scroll')!;
    list.dispatchEvent(new Event('scroll'));
    expect(list.classList.contains('is-scrolling')).toBe(true);
  });
  it('embeds image previews in the right panel and switches to stream lightbox without losing the sidebar', async () => {
    vi.mocked(previewLocalFile).mockImplementation(async (path: string) => ({
      path,
      fileName: 'pic.png',
      kind: 'image' as const,
      text: null,
      base64: 'cG5n',
      mime: 'image/png',
      sizeBytes: 3,
      truncated: false,
    }));
    await renderPanel();
    await act(async () => {
      requestProjectRightPanelFilePreview({
        ref: { path: 'E:/Game/pic.png', basename: 'pic.png' }, cwd: 'E:/Game',
      });
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(container.querySelector('#ugs-project-file-panel')).not.toBeNull();
    expect(container.querySelector('#ugs-project-file-panel .ai-file-preview-image')).not.toBeNull();
    expect(document.querySelector('[data-image-lightbox="true"]')).toBeNull();

    const lightboxButton = panel().querySelector<HTMLButtonElement>('button[aria-label="放大预览模式"]');
    expect(lightboxButton).not.toBeNull();
    await act(async () => { lightboxButton!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    const lightbox = document.querySelector<HTMLElement>('[data-image-lightbox="true"]');
    expect(lightbox).not.toBeNull();
    expect(lightbox?.classList.contains('backdrop-blur-xl')).toBe(false);
    expect(lightbox?.classList.contains('bg-transparent')).toBe(true);
    const dialog = lightbox?.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.classList.contains('h-[82%]')).toBe(true);
    expect(dialog?.classList.contains('w-[89%]')).toBe(true);
    expect(container.querySelector('#ugs-project-file-panel .ai-file-preview-image')).not.toBeNull();

    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(document.querySelector('[data-image-lightbox="true"]')).toBeNull();
    expect(container.querySelector('#ugs-project-file-panel .ai-file-preview-image')).not.toBeNull();
  });

  it('pins sidebar previews requested with lock so outside clicks do not dismiss them', async () => {
    await renderPanel();
    await act(async () => {
      requestProjectRightPanelFilePreview({
        ref: { path: 'E:/Game/pinned.ts', basename: 'pinned.ts' }, cwd: 'E:/Game', lock: true,
      });
    });
    expect(container.querySelector('#ugs-project-file-panel')).not.toBeNull();
    expect(window.localStorage.getItem('ultragamestudio.projectRightPanelLocked.v1')).toBe('true');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    await act(async () => { document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
    expect(panel().querySelector('header')?.textContent).toContain('pinned.ts');

    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(panel().querySelector('[role="tablist"]')).not.toBeNull();
    expect(panel().querySelector('[aria-label="解锁文件面板"]')).not.toBeNull();
  });
  it('declines embedded preview at narrow widths so the caller can use its overlay', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 900 });
    await renderPanel();
    expect(requestProjectRightPanelFilePreview({ ref: { path: 'app.ts', basename: 'app.ts' } })).toBe(false);
    expect(container.querySelector('aside')).toBeNull();
  });
});
