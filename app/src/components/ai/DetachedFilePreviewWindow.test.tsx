import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DetachedFilePreviewWindow from './DetachedFilePreviewWindow';
import type { PreviewDockTargetEvent, PreviewWindowState } from '@/lib/previewWindow';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  startDragging: vi.fn().mockResolvedValue(undefined),
  setTitle: vi.fn().mockResolvedValue(undefined),
  isMaximized: vi.fn().mockResolvedValue(false),
  isFocused: vi.fn().mockResolvedValue(true),
  onResized: vi.fn().mockResolvedValue(() => {}),
  onFocusChanged: vi.fn().mockResolvedValue(() => {}),
  close: vi.fn().mockResolvedValue(undefined),
  minimize: vi.fn().mockResolvedValue(undefined),
  toggleMaximize: vi.fn().mockResolvedValue(undefined),
  startResizeDragging: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mocks.invoke,
  convertFileSrc: (path: string) => path,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: mocks.listen,
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    startDragging: mocks.startDragging,
    setTitle: mocks.setTitle,
    isMaximized: mocks.isMaximized,
    isFocused: mocks.isFocused,
    onResized: mocks.onResized,
    onFocusChanged: mocks.onFocusChanged,
    close: mocks.close,
    minimize: mocks.minimize,
    toggleMaximize: mocks.toggleMaximize,
    startResizeDragging: mocks.startResizeDragging,
  }),
}));

vi.mock('@/lib/tauri', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/tauri')>();
  return {
    ...actual,
    tauriAvailable: () => true,
    previewLocalFile: vi.fn(),
  };
});

vi.mock('./FilePreviewDrawer', () => ({
  default: ({
    refData,
    active,
    onOpenChat,
  }: {
    refData: { basename: string };
    active: boolean;
    onOpenChat?: () => void;
  }) => (
    <div data-testid={`drawer-${refData.basename}`} data-active={String(active)}>
      {refData.basename}
      {onOpenChat && (
        <button type="button" data-testid={`open-chat-${refData.basename}`} onClick={onOpenChat}>
          随手聊
        </button>
      )}
    </div>
  ),
}));

vi.mock('@/components/temporaryChat/TemporaryChatFrame', () => ({
  default: ({
    source,
    title,
    fileTab,
  }: {
    source?: { key?: string; cwd?: string };
    title: string;
    fileTab?: boolean;
  }) => (
    <div
      data-testid="temporary-chat-frame"
      data-title={title}
      data-source-key={source?.key ?? ''}
      data-source-cwd={source?.cwd ?? ''}
      data-file-tab={String(Boolean(fileTab))}
    />
  ),
}));

vi.mock('@/components/floatingTools/BrowserPane', () => ({
  default: ({ browserId, visible }: { browserId: string; visible: boolean }) => (
    <div data-testid={`browser-${browserId}`} data-visible={String(visible)} />
  ),
}));

function makeState(tabs: PreviewWindowState['tabs'], activeTabId: string): PreviewWindowState {
  return { id: 'p1', tabs, activeTabId };
}

function createPointer(type: string, init: MouseEventInit & { pointerId: number }) {
  const event = new MouseEvent(type, { bubbles: true, ...init });
  Object.defineProperty(event, 'pointerId', { value: init.pointerId });
  return event;
}

describe('DetachedFilePreviewWindow multi-tab docking', () => {
  let root: Root;
  let host: HTMLDivElement;
  let stateHandler: ((event: { payload: PreviewWindowState }) => void) | undefined;
  let dockHandler: ((event: { payload: PreviewDockTargetEvent }) => void) | undefined;

  const initialTwoTabs = makeState(
    [
      {
        tabId: 't1',
        title: 'ChannelFlow.md',
        payload: {
          kind: 'file',
          ref: { path: 'E:/Docs/ChannelFlow.md', basename: 'ChannelFlow.md' },
          cwd: 'E:/Docs',
          diffEnabled: false,
          canOpenExternally: true,
        },
      },
      {
        tabId: 't2',
        title: 'compare.png',
        payload: {
          kind: 'file',
          ref: { path: 'E:/Tests/compare.png', basename: 'compare.png' },
          cwd: 'E:/Tests',
          diffEnabled: false,
          canOpenExternally: true,
        },
      },
    ],
    't1',
  );

  beforeEach(() => {
    mocks.invoke.mockReset();
    mocks.listen.mockReset();
    mocks.startDragging.mockClear();
    mocks.setTitle.mockClear();
    stateHandler = undefined;
    dockHandler = undefined;

    mocks.listen.mockImplementation(async (eventName: string, handler: (event: { payload: unknown }) => void) => {
      if (eventName === 'ugs:preview-window-state') {
        stateHandler = handler as (event: { payload: PreviewWindowState }) => void;
      } else if (eventName === 'ugs:preview-dock-target') {
        dockHandler = handler as (event: { payload: PreviewDockTargetEvent }) => void;
      }
      return () => {};
    });

    mocks.invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'preview_window_get_state') return initialTwoTabs;
      if (cmd === 'preview_window_select_tab') {
        return makeState(initialTwoTabs.tabs, String(args?.tabId ?? 't1'));
      }
      if (cmd === 'preview_window_close_tab') {
        return makeState([initialTwoTabs.tabs[0]], 't1');
      }
      if (cmd === 'preview_window_tab_drag_hover') return null;
      if (cmd === 'preview_window_drop_tab') return 'detached';
      return undefined;
    });

    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('renders multiple docked tabs, switches active tab, and reattaches active tab', async () => {
    await act(async () => {
      root.render(<DetachedFilePreviewWindow id="p1" />);
    });

    const tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    expect(tabs).toHaveLength(2);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(tabs[1].getAttribute('aria-selected')).toBe('false');

    await act(async () => {
      tabs[1].click();
    });

    expect(mocks.invoke).toHaveBeenCalledWith('preview_window_select_tab', { id: 'p1', tabId: 't2' });
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');

    const reattachBtn = host.querySelector<HTMLButtonElement>('[aria-label="移回主窗口"]')!;
    await act(async () => {
      reattachBtn.click();
    });
    expect(mocks.invoke).toHaveBeenCalledWith('preview_window_reattach', { id: 'p1', tabId: 't2' });
  });

  it('shows dock target highlight banner when another window hovers over titlebar', async () => {
    await act(async () => {
      root.render(<DetachedFilePreviewWindow id="p1" />);
    });

    await act(async () => {
      dockHandler?.({
        payload: {
          active: true,
          sourceWindowId: 'p2',
          sourceTitle: 'compare.png',
          tabCount: 1,
        },
      });
    });

    expect(host.querySelector('.ugs-detached-preview')?.getAttribute('data-dock-target')).toBe('true');
    expect(host.querySelector('.ugs-detached-dock-banner')?.textContent).toContain('compare.png');

    await act(async () => {
      dockHandler?.({
        payload: { active: false, tabCount: 0 },
      });
    });
    expect(host.querySelector('.ugs-detached-dock-banner')).toBeNull();
  });

  it('updates tab list live when receiving ugs:preview-window-state event', async () => {
    await act(async () => {
      root.render(<DetachedFilePreviewWindow id="p1" />);
    });

    const merged = makeState(
      [
        ...initialTwoTabs.tabs,
        {
          tabId: 't3',
          title: 'Notes.md',
          payload: {
            kind: 'file',
            ref: { path: 'E:/Docs/Notes.md', basename: 'Notes.md' },
            cwd: 'E:/Docs',
            diffEnabled: false,
            canOpenExternally: true,
          },
        },
      ],
      't3',
    );

    await act(async () => {
      stateHandler?.({ payload: merged });
    });

    const tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    expect(tabs).toHaveLength(3);
    expect(tabs[2].getAttribute('aria-selected')).toBe('true');
  });

  it('drags a tab out of a multi-tab window to dock or detach via preview_window_drop_tab', async () => {
    await act(async () => {
      root.render(<DetachedFilePreviewWindow id="p1" />);
    });

    const tabBtn = host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1];
    await act(async () => {
      tabBtn.dispatchEvent(createPointer('pointerdown', { button: 0, pointerId: 7, clientX: 160, clientY: 16 }));
    });
    await act(async () => {
      window.dispatchEvent(createPointer('pointermove', { pointerId: 7, clientX: 170, clientY: 90 }));
    });
    expect(document.body.querySelector('.ugs-detached-tab-drag-ghost')?.getAttribute('data-extract')).toBe('true');

    await act(async () => {
      window.dispatchEvent(createPointer('pointerup', { pointerId: 7, clientX: 170, clientY: 90 }));
    });

    expect(mocks.invoke).toHaveBeenCalledWith('preview_window_drop_tab', {
      sourceId: 'p1',
      tabId: 't2',
      detachIfOutside: true,
    });
  });

  it('starts native window drag when dragging the sole tab in a single-tab window', async () => {
    const singleTab = makeState([initialTwoTabs.tabs[0]], 't1');
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'preview_window_get_state') return singleTab;
      return false;
    });

    await act(async () => {
      root.render(<DetachedFilePreviewWindow id="p1" />);
    });

    const tabBtn = host.querySelector<HTMLButtonElement>('[role="tab"]')!;
    await act(async () => {
      tabBtn.dispatchEvent(createPointer('pointerdown', { button: 0, pointerId: 3, clientX: 100, clientY: 16 }));
    });
    await act(async () => {
      window.dispatchEvent(createPointer('pointermove', { pointerId: 3, clientX: 120, clientY: 22 }));
    });

    expect(mocks.invoke).toHaveBeenCalledWith('preview_window_begin_drag', { id: 'p1' });
    expect(mocks.startDragging).toHaveBeenCalled();
  });

  it('opens and closes the embedded quick chat panel for file tabs in detached window', async () => {
    await act(async () => {
      root.render(<DetachedFilePreviewWindow id="p1" />);
    });

    expect(host.querySelector('.ugs-preview-chat')).toBeNull();

    const openBtn = host.querySelector<HTMLButtonElement>('[data-testid="open-chat-ChannelFlow.md"]');
    expect(openBtn).not.toBeNull();

    await act(async () => {
      openBtn!.click();
    });

    const chatSection = host.querySelector<HTMLElement>('.ugs-preview-chat');
    expect(chatSection).not.toBeNull();
    expect(chatSection?.hidden).toBe(false);
    const frame = chatSection?.querySelector<HTMLElement>('[data-testid="temporary-chat-frame"]');
    expect(frame?.getAttribute('data-title')).toBe('文件随手聊：ChannelFlow.md');
    expect(frame?.getAttribute('data-source-cwd')).toBe('E:/Docs');
    expect(frame?.getAttribute('data-file-tab')).toBe('true');

    const closeBtn = chatSection?.querySelector<HTMLButtonElement>('[aria-label="关闭文件随手聊"]');
    await act(async () => {
      closeBtn?.click();
    });
    expect(chatSection?.hidden).toBe(true);
  });

  it('passes payload browserId to the embedded browser pane for agent-opened previews', async () => {
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'preview_window_get_state') {
        return makeState(
          [
            {
              tabId: 't9',
              title: '测试网页',
              payload: {
                kind: 'browser',
                url: 'https://example.com/',
                title: '测试网页',
                browserId: 'agent-test',
              },
            },
          ],
          't9',
        );
      }
      return undefined;
    });

    await act(async () => {
      root.render(<DetachedFilePreviewWindow id="p1" />);
    });

    expect(host.querySelector('[data-testid="browser-agent-test"]')).not.toBeNull();
  });
});
