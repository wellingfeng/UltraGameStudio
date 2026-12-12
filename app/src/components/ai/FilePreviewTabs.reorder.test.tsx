import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilePreviewTabs } from './FilePreviewTabs';
import { previewTabStripIds, useFilePreviewTabs } from '@/store/filePreviewTabs';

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

function createPointer(type: string, init: MouseEventInit & { pointerId: number }) {
  const event = new MouseEvent(type, { bubbles: true, ...init });
  Object.defineProperty(event, 'pointerId', { value: init.pointerId });
  return event;
}

function mockTabRects(host: HTMLElement) {
  host.querySelectorAll<HTMLElement>('.ugs-preview-file-tab').forEach((tab, index) => {
    const left = 80 + index * 140;
    vi.spyOn(tab, 'getBoundingClientRect').mockReturnValue({
      x: left,
      y: 0,
      left,
      top: 0,
      right: left + 140,
      bottom: 32,
      width: 140,
      height: 32,
      toJSON: () => ({}),
    } as DOMRect);
  });
}

describe('FilePreviewTabs drag reorder', () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(async () => {
    mocks.invoke.mockReset();
    mocks.invoke.mockResolvedValue('p1');
    mocks.tauriAvailable.mockReturnValue(true);
    mocks.listen.mockReset();
    mocks.listen.mockResolvedValue(() => {});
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

  it('reorders file tabs when dragged horizontally along the strip', async () => {
    await act(async () => {
      useFilePreviewTabs.getState().open({
        ref: { path: 'E:/Docs/REAC.pdf', basename: 'REAC.pdf' },
        cwd: 'E:/Docs',
        previewFile: vi.fn(),
        diffEnabled: false,
        canOpenExternally: true,
      });
      useFilePreviewTabs.getState().open({
        ref: { path: 'E:/Docs/HDDA.md', basename: 'HDDA.md' },
        cwd: 'E:/Docs',
        previewFile: vi.fn(),
        diffEnabled: false,
        canOpenExternally: true,
      });
    });

    mockTabRects(host);
    const labels = [...host.querySelectorAll('.ugs-preview-file-tab [role="tab"] span')].map(
      (node) => node.textContent,
    );
    expect(labels).toEqual(['REAC.pdf', 'HDDA.md']);

    const second = host.querySelectorAll<HTMLButtonElement>('.ugs-preview-file-tab [role="tab"]')[1];
    await act(async () => {
      second.dispatchEvent(createPointer('pointerdown', {
        button: 0,
        pointerId: 7,
        clientX: 300,
        clientY: 16,
      }));
    });
    await act(async () => {
      window.dispatchEvent(createPointer('pointermove', {
        pointerId: 7,
        clientX: 120,
        clientY: 18,
      }));
    });

    expect(document.body.querySelector('.ugs-preview-tab-drag-ghost')?.getAttribute('data-detach')).not.toBe('true');
    expect(host.querySelector('.ugs-preview-file-tab')?.getAttribute('data-drop-target')).toBe('true');

    await act(async () => {
      window.dispatchEvent(createPointer('pointerup', {
        pointerId: 7,
        clientX: 120,
        clientY: 18,
      }));
    });

    const state = useFilePreviewTabs.getState();
    expect(previewTabStripIds(state).map((id) => state.tabs.find((tab) => tab.id === id)?.ref.basename)).toEqual([
      'HDDA.md',
      'REAC.pdf',
    ]);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});
