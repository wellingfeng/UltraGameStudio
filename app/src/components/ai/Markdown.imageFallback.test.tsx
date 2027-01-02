import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Markdown from './Markdown';
import { useStore } from '@/store/useStore';

describe('MarkdownImage preview failure fallback', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    useStore.setState({ locale: 'zh-CN' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    document.querySelectorAll('[role="menu"]').forEach((menu) => menu.remove());
  });

  it('stops offering preview actions once an inline image fails to load', async () => {
    const onOpenFile = vi.fn();
    await act(async () => {
      root.render(
        <Markdown
          text="![底包图](F:/Project/Game/assets/main.obb.png)"
          cwd="F:/Project/Game"
          onOpenFile={onOpenFile}
        />,
      );
    });

    const img = container.querySelector<HTMLImageElement>('img.ai-generated-image')!;
    expect(img).not.toBeNull();
    const trigger = container.querySelector<HTMLButtonElement>('button.ai-generated-image-trigger')!;
    expect(trigger).not.toBeNull();

    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('[data-file-action="preview-mode-lightbox"]')).not.toBeNull();
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });

    await act(async () => {
      img.dispatchEvent(new Event('error', { bubbles: false }));
    });

    expect(container.querySelector('button.ai-generated-image-trigger')).toBeNull();
    expect(container.querySelector('img.ai-generated-image')).toBeNull();
    expect(container.textContent).toContain('图片加载失败，无法预览');

    const failedBox = container.querySelector<HTMLElement>('[data-image-preview-failed="true"]')!;
    expect(failedBox).not.toBeNull();
    await act(async () => {
      failedBox.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('[data-file-action="open-containing-folder"]')).not.toBeNull();
    expect(document.body.querySelector('[data-file-action="preview-in-app"]')).toBeNull();
    expect(document.body.querySelector('[data-file-action="preview-mode-lightbox"]')).toBeNull();

    await act(async () => {
      failedBox.click();
    });
    expect(onOpenFile).not.toHaveBeenCalled();
  });
});
