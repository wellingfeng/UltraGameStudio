import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilePreviewTabs, shouldDetachPreviewTabDrag } from './FilePreviewTabs';
import { useFilePreviewTabs } from '@/store/filePreviewTabs';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  tauriAvailable: vi.fn(() => true),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mocks.invoke,
  convertFileSrc: (path: string) => path,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: mocks.listen,
}));

vi.mock('@/lib/tauri', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/tauri')>();
  return {
    ...actual,
    tauriAvailable: mocks.tauriAvailable,
  };
});

describe('FilePreviewTabs detached window support', () => {
  let root: Root;
  let host: HTMLDivElement;
  let reattachHandler: ((event: { payload: unknown }) => void) | undefined;

  beforeEach(async () => {
    mocks.invoke.mockReset();
    mocks.invoke.mockResolvedValue('p1');
    mocks.tauriAvailable.mockReturnValue(true);
    reattachHandler = undefined;
    mocks.listen.mockReset();
    mocks.listen.mockImplementation(async (eventName: string, handler: (event: { payload: unknown }) => void) => {
      if (eventName === 'ugs:preview-window-reattach') {
        reattachHandler = handler;
      }
      return () => {};
    });
    useFilePreviewTabs.setState(useFilePreviewTabs.getInitialState());
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root.render(
        <FilePreviewTabs>
          <button type="button">会话</button>
        </FilePreviewTabs>,
      );
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    useFilePreviewTabs.setState(useFilePreviewTabs.getInitialState());
  });

  it('evaluates tear-off threshold for vertical pull and out-of-window drag', () => {
    expect(shouldDetachPreviewTabDrag(20, 120, 30, 1200, 800)).toBe(false);
    expect(shouldDetachPreviewTabDrag(20, 120, 60, 1200, 800)).toBe(true);
    expect(shouldDetachPreviewTabDrag(20, -10, 22, 1200, 800)).toBe(true);
    expect(shouldDetachPreviewTabDrag(20, 1250, 22, 1200, 800)).toBe(true);
  });

  it('detaches a file preview tab into a standalone window via button click', async () => {
    await act(async () => {
      useFilePreviewTabs.getState().open({
        ref: { path: 'E:/Docs/Guide.md', basename: 'Guide.md' },
        cwd: 'E:/Docs',
        previewFile: vi.fn(),
        diffEnabled: true,
        canOpenExternally: true,
      });
    });

    const detachButton = host.querySelector<HTMLButtonElement>('[aria-label="在独立窗口打开：Guide.md"]');
    expect(detachButton).not.toBeNull();

    await act(async () => {
      detachButton!.click();
    });

    expect(mocks.invoke).toHaveBeenCalledWith('preview_window_open', {
      request: expect.objectContaining({
        title: 'Guide.md',
        useCursorPosition: false,
        payload: expect.objectContaining({
          kind: 'file',
          ref: { path: 'E:/Docs/Guide.md', basename: 'Guide.md' },
          cwd: 'E:/Docs',
          diffEnabled: true,
          canOpenExternally: true,
        }),
      }),
    });
    expect(useFilePreviewTabs.getState().tabs).toHaveLength(0);
  });

  it('detaches a file preview tab when dragged away from the tab strip', async () => {
    await act(async () => {
      useFilePreviewTabs.getState().open({
        ref: { path: 'E:/Docs/Flow.md', basename: 'Flow.md' },
        cwd: 'E:/Docs',
        previewFile: vi.fn(),
        diffEnabled: false,
        canOpenExternally: true,
      });
    });

    const tabButton = host.querySelector<HTMLButtonElement>('.ugs-preview-file-tab [role="tab"]')!;
    expect(tabButton).not.toBeNull();

    const createPointer = (type: string, init: MouseEventInit & { pointerId: number }) => {
      const event = new MouseEvent(type, { bubbles: true, ...init });
      Object.defineProperty(event, 'pointerId', { value: init.pointerId });
      return event;
    };

    await act(async () => {
      tabButton.dispatchEvent(createPointer('pointerdown', {
        button: 0,
        pointerId: 1,
        clientX: 200,
        clientY: 16,
      }));
    });
    await act(async () => {
      window.dispatchEvent(createPointer('pointermove', {
        pointerId: 1,
        clientX: 210,
        clientY: 96,
      }));
    });

    expect(document.body.querySelector('.ugs-preview-tab-drag-ghost')?.getAttribute('data-detach')).toBe('true');

    await act(async () => {
      window.dispatchEvent(createPointer('pointerup', {
        pointerId: 1,
        clientX: 210,
        clientY: 96,
      }));
    });

    expect(mocks.invoke).toHaveBeenCalledWith('preview_window_open', {
      request: expect.objectContaining({
        title: 'Flow.md',
        useCursorPosition: true,
      }),
    });
    expect(useFilePreviewTabs.getState().tabs).toHaveLength(0);
  });

  it('reattaches a detached file preview back into the main tab strip', async () => {
    expect(reattachHandler).toBeDefined();

    await act(async () => {
      reattachHandler?.({
        payload: {
          id: 'p1',
          payload: {
            kind: 'file',
            ref: { path: 'E:/Docs/Return.md', basename: 'Return.md' },
            cwd: 'E:/Docs',
            diffEnabled: false,
            canOpenExternally: true,
          },
        },
      });
    });

    const state = useFilePreviewTabs.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0].ref.basename).toBe('Return.md');
    expect(state.activeId).toBe(state.tabs[0].id);
  });
});
