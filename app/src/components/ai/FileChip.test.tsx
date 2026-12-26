import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fileExists, openLocalPath, previewLocalFile } from '@/lib/tauri';
import { useStore } from '@/store/useStore';
import FileChip, { FileChipBudgetProvider, VisibleFileChip, FoldedFileChip } from './FileChip';

vi.mock('@/lib/tauri', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/tauri')>()),
  fileExists: vi.fn(),
  openLocalPath: vi.fn(),
  previewLocalFile: vi.fn(),
}));

describe('VisibleFileChip', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    useStore.setState({ locale: 'zh-CN' });
    vi.mocked(fileExists).mockReset();
    vi.mocked(fileExists).mockResolvedValue(true);
    vi.mocked(openLocalPath).mockReset();
    vi.mocked(openLocalPath).mockResolvedValue(true);
    vi.mocked(previewLocalFile).mockReset();
    vi.mocked(previewLocalFile).mockRejectedValue(new Error('thumbnail unavailable'));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    document.querySelectorAll('[role="menu"]').forEach((menu) => menu.remove());
  });

  it('opens TypeScript files in the in-app text preview without invoking the OS', async () => {
    const onOpenFile = vi.fn();

    await act(async () => {
      root.render(
        <VisibleFileChip
          refData={{ path: 'app/src/components/ai/FileChip.tsx', basename: 'FileChip.tsx' }}
          cwd="E:\\UltraGameStudio"
          onOpenFile={onOpenFile}
        />,
      );
    });

    const chip = container.querySelector<HTMLButtonElement>('.ai-file-chip');
    expect(chip).not.toBeNull();

    await act(async () => chip!.click());

    expect(onOpenFile).toHaveBeenCalledWith({
      path: 'app/src/components/ai/FileChip.tsx',
      basename: 'FileChip.tsx',
    });
    expect(openLocalPath).not.toHaveBeenCalled();
  });

  it('opens clipboard images in the in-app preview without invoking the OS', async () => {
    const onOpenFile = vi.fn();
    const refData = {
      path: 'E:\\UltraGameStudio\\.ultragamestudio\\clipboard-images\\screen.png',
      basename: 'screen.png',
    };

    await act(async () => {
      root.render(
        <VisibleFileChip
          refData={refData}
          cwd="E:\\UltraGameStudio"
          onOpenFile={onOpenFile}
        />,
      );
    });

    const chip = container.querySelector<HTMLButtonElement>(
      'button.ai-file-chip-thumb, button.ai-file-chip',
    );
    expect(chip).not.toBeNull();

    await act(async () => chip!.click());

    expect(onOpenFile).toHaveBeenCalledWith(refData);
    expect(openLocalPath).not.toHaveBeenCalled();
  });

  it('offers "open containing folder" on the visible chip menu', async () => {
    const onOpenFile = vi.fn();

    await act(async () => {
      root.render(
        <VisibleFileChip
          refData={{ path: 'src/store/useStore.ts', basename: 'useStore.ts' }}
          cwd="E:\\UltraGameStudio"
          onOpenFile={onOpenFile}
        />,
      );
    });

    const chip = container.querySelector<HTMLButtonElement>('.ai-file-chip');
    expect(chip).not.toBeNull();

    await act(async () => {
      chip!.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 20,
          clientY: 24,
        }),
      );
    });

    const containing = document.body.querySelector<HTMLButtonElement>(
      '[data-file-action="open-containing-folder"]',
    );
    expect(containing?.textContent).toContain('打开所在目录');

    await act(async () => containing!.click());

    expect(onOpenFile).toHaveBeenCalledWith(
      { path: 'src/store/useStore.ts', basename: 'useStore.ts' },
      { openContainingFolder: true },
    );
    expect(openLocalPath).not.toHaveBeenCalled();
  });

  it('keeps the containing-folder menu on folded chips past the budget', async () => {
    const onOpenFile = vi.fn();
    const refData = {
      path: 'E:\\UltraGameStudio\\.ultragamestudio\\clipboard-images\\shot.png',
      basename: 'shot.png',
    };

    await act(async () => {
      root.render(
        <FoldedFileChip
          refData={refData}
          cwd="E:\\UltraGameStudio"
          onOpenFile={onOpenFile}
        />,
      );
    });

    const chip = container.querySelector<HTMLButtonElement>('.ai-file-chip--folded');
    expect(chip).not.toBeNull();

    await act(async () => {
      chip!.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 20,
          clientY: 24,
        }),
      );
    });

    const containing = document.body.querySelector<HTMLButtonElement>(
      '[data-file-action="open-containing-folder"]',
    );
    expect(containing?.textContent).toContain('打开所在目录');

    await act(async () => containing!.click());

    expect(onOpenFile).toHaveBeenCalledWith(refData, {
      openContainingFolder: true,
    });
    expect(openLocalPath).not.toHaveBeenCalled();
  });

  it.each(['visible', 'folded'] as const)('offers all three preview modes in the %s chip context menu', async (kind) => {
    const onOpenFile = vi.fn();
    const refData = { path: 'E:/Game/docs/spec.docx', basename: 'spec.docx' };
    await act(async () => {
      root.render(kind === 'visible'
        ? <VisibleFileChip refData={refData} cwd="E:/Game" onOpenFile={onOpenFile} />
        : <FoldedFileChip refData={refData} cwd="E:/Game" onOpenFile={onOpenFile} label="spec.docx" />);
    });
    const chip = container.querySelector<HTMLButtonElement>('.ai-file-chip')!;
    await act(async () => {
      chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 24 }));
    });
    expect(document.body.querySelector('[data-file-action="preview-mode-lightbox"]')).not.toBeNull();
    expect(document.body.querySelector('[data-file-action="preview-mode-sidebar"]')).not.toBeNull();
    expect(document.body.querySelector('[data-file-action="preview-mode-main"]')).not.toBeNull();
    expect(document.body.querySelector('[data-file-action="preview-mode-sidebar"]')?.textContent).toContain('右侧预览');
  });

  it('checks existence with the original bare name and never blocks clicks on a missing preflight hint', async () => {
    vi.mocked(fileExists).mockResolvedValue(false);
    const onOpenFile = vi.fn();
    const refData = { path: 'UniqueBareShadowFileAlpha.cpp', basename: 'UniqueBareShadowFileAlpha.cpp' };

    await act(async () => {
      root.render(
        <VisibleFileChip refData={refData} cwd="F:/Project/Game" onOpenFile={onOpenFile} />,
      );
    });

    expect(fileExists).toHaveBeenCalledWith('UniqueBareShadowFileAlpha.cpp', { cwd: 'F:/Project/Game' });
    const chip = container.querySelector<HTMLButtonElement>('button.ai-file-chip')!;
    expect(chip).not.toBeNull();
    expect(chip.disabled).toBe(false);

    await act(async () => chip.click());
    expect(onOpenFile).toHaveBeenCalledWith(refData);
  });

  it('keeps the 13th chip clickable with an expand notice that unfolds folded chips', async () => {
    const onOpenFile = vi.fn();
    const refs = Array.from({ length: 13 }, (_, i) => {
      const name = i === 12 ? 'ThirteenthBareChipGamma.cpp' : `VisibleBudgetChip${i + 1}.cpp`;
      return { path: name, basename: name };
    });

    await act(async () => {
      root.render(
        <FileChipBudgetProvider>
          {refs.map((ref) => (
            <FileChip key={ref.path} refData={ref} cwd="F:/Project/Game" onOpenFile={onOpenFile} />
          ))}
        </FileChipBudgetProvider>,
      );
    });

    expect(container.querySelector('.ai-file-chip-limit')).not.toBeNull();
    expect(container.querySelectorAll('button.ai-file-chip').length).toBe(13);
    expect(container.querySelectorAll('.ai-file-chip--folded').length).toBe(1);

    const thirteenth = Array.from(container.querySelectorAll<HTMLButtonElement>('button.ai-file-chip'))
      .find((b) => b.textContent?.includes('ThirteenthBareChipGamma.cpp'))!;
    expect(thirteenth).toBeTruthy();
    await act(async () => thirteenth.click());
    expect(onOpenFile).toHaveBeenCalledWith(refs[12]);

    const expandBtn = container.querySelector<HTMLButtonElement>('button.ai-file-chip-limit')!;
    await act(async () => expandBtn.click());
    expect(container.querySelectorAll('.ai-file-chip--folded').length).toBe(0);
  });
});
