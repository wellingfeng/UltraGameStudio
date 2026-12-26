import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkspaceReviewPane, {
  buildReviewDiffRows,
  buildReviewHunkBlocks,
} from './WorkspaceReviewPane';
import { useWorkspaceReviewStore } from '@/lib/workspaceReview';

vi.mock('@/lib/tauri', () => ({
  tauriAvailable: () => false,
  readWorkspaceVcsStatusCached: vi.fn().mockResolvedValue(null),
  scanWorkspaceVcsStatus: vi.fn().mockResolvedValue(undefined),
  cancelWorkspaceVcsStatusScan: vi.fn().mockResolvedValue(undefined),
  workspaceFileDiff: vi.fn().mockResolvedValue(null),
  previewLocalFile: vi.fn().mockResolvedValue(null),
}));

describe('WorkspaceReviewPane', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    window.localStorage.clear();
    useWorkspaceReviewStore.setState({ byProject: {} });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('builds diff rows and collapses unchanged context into hunks', () => {
    const text = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');
    const rows = buildReviewDiffRows(text, {
      path: 'src/demo.ts',
      oldPath: null,
      status: 'modified',
      binary: false,
      truncated: false,
      lines: [
        { kind: 'deleted', oldLine: 10, newLine: null, content: 'old line 10' },
        { kind: 'added', oldLine: null, newLine: 10, content: 'line 10' },
      ],
    });
    expect(rows.some((r) => r.marker === '-' && r.text === 'old line 10')).toBe(true);
    expect(rows.some((r) => r.marker === '+' && r.text === 'line 10')).toBe(true);

    const blocks = buildReviewHunkBlocks(rows, new Set());
    expect(blocks.some((b) => b.type === 'collapsed')).toBe(true);
  });

  it('renders Git staged/unstaged groups, line stats, and 30-min auto-refresh notice', async () => {
    useWorkspaceReviewStore.getState().applySnapshot('E:\\DemoGit', {
      rootPath: 'E:\\DemoGit',
      generatedAtMs: Date.now(),
      source: 'git',
      truncated: false,
      files: [
        {
          path: 'app/src/main.ts',
          oldPath: null,
          status: 'modified',
          binary: false,
          truncated: false,
          staged: true,
          addedLines: 12,
          removedLines: 3,
          lines: [
            { kind: 'added', oldLine: null, newLine: 1, content: 'export const ready = true;' },
          ],
        },
        {
          path: 'app/src/utils.ts',
          oldPath: null,
          status: 'added',
          binary: false,
          truncated: false,
          staged: false,
          addedLines: 8,
          removedLines: 0,
          lines: [],
        },
      ],
    });

    await act(async () => {
      root.render(<WorkspaceReviewPane rootPath={'E:\\DemoGit'} locale="zh-CN" panelWidth={780} />);
    });

    expect(container.textContent).toContain('Git');
    expect(container.textContent).toContain('+20');
    expect(container.textContent).toContain('-3');
    expect(container.textContent).toContain('已暂存更改');
    expect(container.textContent).toContain('更改');
    expect(container.textContent).toContain('默认每项目 30 分钟自动刷新');

    const refreshBtn = container.querySelector<HTMLButtonElement>('[data-ugs-review-refresh="true"]');
    expect(refreshBtn).not.toBeNull();
    await act(async () => {
      refreshBtn?.click();
    });
  });

  it('shows only code and shaders by default, then reveals selected file types', async () => {
    const file = (path: string, binary = false) => ({
      path,
      oldPath: null,
      status: 'modified' as const,
      binary,
      truncated: false,
      lines: [],
    });
    useWorkspaceReviewStore.getState().applySnapshot('E:\\DemoTypes', {
      rootPath: 'E:\\DemoTypes',
      generatedAtMs: Date.now(),
      source: 'p4',
      truncated: false,
      files: [
        file('Source/Actor.cpp'),
        file('Shaders/Shadow.usf'),
        file('Config/DefaultEngine.ini'),
        file('Content/Textures/Noise.PNG'),
        file('Content/Game.dll'),
        file('Docs/Notes.md'),
      ],
    });

    await act(async () => {
      root.render(<WorkspaceReviewPane rootPath={'E:\\DemoTypes'} locale="zh-CN" panelWidth={780} />);
    });

    const visibleFileNames = () =>
      Array.from(container.querySelectorAll('.ugs-review-file-name')).map(
        (element) => element.textContent,
      );
    expect(visibleFileNames()).toEqual(['Actor.cpp', 'Shadow.usf']);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-ugs-review-type-filter="true"]')?.click();
    });
    const typeInput = (type: string) =>
      container.querySelector<HTMLInputElement>(`[data-ugs-review-file-type="${type}"]`);
    expect(typeInput('code')?.checked).toBe(true);
    expect(typeInput('shader')?.checked).toBe(true);
    expect(typeInput('config')?.checked).toBe(false);
    expect(typeInput('image')?.checked).toBe(false);
    expect(typeInput('binary')?.checked).toBe(false);
    expect(typeInput('other')?.checked).toBe(false);

    for (const type of ['config', 'image', 'binary', 'other']) {
      await act(async () => {
        typeInput(type)?.click();
      });
    }
    expect(visibleFileNames()).toEqual([
      'Actor.cpp',
      'Shadow.usf',
      'DefaultEngine.ini',
      'Noise.PNG',
      'Game.dll',
      'Notes.md',
    ]);

    await act(async () => {
      typeInput('code')?.click();
      typeInput('shader')?.click();
    });
    expect(visibleFileNames()).toEqual([
      'DefaultEngine.ini',
      'Noise.PNG',
      'Game.dll',
      'Notes.md',
    ]);
  });

  it('resizes the diff and file list by dragging their divider', async () => {
    useWorkspaceReviewStore.getState().applySnapshot('E:\\DemoResize', {
      rootPath: 'E:\\DemoResize',
      generatedAtMs: Date.now(),
      source: 'p4',
      truncated: false,
      files: [
        {
          path: 'Source/Actor.cpp',
          oldPath: null,
          status: 'modified',
          binary: false,
          truncated: false,
          lines: [],
        },
      ],
    });

    await act(async () => {
      root.render(<WorkspaceReviewPane rootPath={'E:\\DemoResize'} locale="zh-CN" panelWidth={780} />);
    });

    const divider = container.querySelector<HTMLDivElement>('[data-ugs-review-split="true"]');
    const fileList = container.querySelector<HTMLDivElement>('.ugs-review-files-col');
    expect(divider).not.toBeNull();
    expect(fileList?.style.width).toBe('248px');

    await act(async () => {
      divider?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 500 }));
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 380 }));
    });
    expect(fileList?.style.width).toBe('368px');

    await act(async () => {
      window.dispatchEvent(new MouseEvent('mouseup'));
    });
    expect(document.body.style.cursor).toBe('');
    expect(document.body.style.userSelect).toBe('');

    await act(async () => {
      divider?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 500 }));
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 1000 }));
    });
    expect(fileList?.style.width).toBe('160px');
    await act(async () => {
      window.dispatchEvent(new MouseEvent('mouseup'));
    });
  });

  it('shows on-demand diff badge for centralized VCS (P4)', async () => {
    useWorkspaceReviewStore.getState().applySnapshot('E:\\DemoP4', {
      rootPath: 'E:\\DemoP4',
      generatedAtMs: Date.now(),
      source: 'p4',
      truncated: false,
      files: [
        {
          path: 'Source/Actor.cpp',
          oldPath: null,
          status: 'modified',
          binary: false,
          truncated: true,
          lines: [],
        },
      ],
    });

    await act(async () => {
      root.render(<WorkspaceReviewPane rootPath={'E:\\DemoP4'} locale="zh-CN" panelWidth={780} />);
    });

    expect(container.textContent).toContain('Perforce (P4)');
    expect(container.textContent).toContain('单文件按需 Diff');
  });
});
