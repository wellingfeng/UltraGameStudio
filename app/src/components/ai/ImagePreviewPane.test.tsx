import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ImagePreviewPane from './ImagePreviewPane';

describe('ImagePreviewPane', () => {
  let container: HTMLDivElement;
  let root: Root;
  let viewport: HTMLDivElement;
  const image = () => container.querySelector('img')!;
  const pointer = async (type: string, button: number, x: number, y: number) => {
    const event = new MouseEvent(type, { bubbles: true, button, clientX: x, clientY: y });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    await act(async () => { viewport.dispatchEvent(event); });
  };
  const wheel = async (deltaY: number, x = 400, y = 300) => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY, clientX: x, clientY: y });
    await act(async () => { viewport.dispatchEvent(event); });
    return event;
  };

  beforeEach(async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(createElement(ImagePreviewPane, { src: 'a.png', alt: '测试图片' })); });
    viewport = container.querySelector('.ai-image-preview-viewport')!;
    viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
    viewport.setPointerCapture = vi.fn();
    viewport.hasPointerCapture = vi.fn(() => true);
    viewport.releasePointerCapture = vi.fn();
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    container.remove();
  });

  it('zooms around the cursor and blocks page scrolling', async () => {
    const event = await wheel(-Math.log(2) / 0.002, 600, 400);
    expect(event.defaultPrevented).toBe(true);
    expect(image().style.transform).toBe('translate(-200px, -100px) scale(2)');
    expect(container.querySelector('output')?.textContent).toBe('200%');
    await wheel(Math.log(2) / 0.002, 600, 400);
    expect(image().style.transform).toBe('translate(0px, 0px) scale(1)');
  });

  it('only pans with the left button, captures the pointer, and stops on release', async () => {
    await pointer('pointerdown', 2, 100, 100);
    await pointer('pointermove', 2, 130, 140);
    expect(image().style.transform).toBe('translate(0px, 0px) scale(1)');
    await pointer('pointerdown', 0, 100, 100);
    expect(viewport.setPointerCapture).toHaveBeenCalledWith(1);
    await pointer('pointermove', 0, 130, 140);
    expect(image().style.transform).toBe('translate(30px, 40px) scale(1)');
    expect(viewport.style.cursor).toBe('grabbing');
    await pointer('pointerup', 0, 130, 140);
    expect(viewport.releasePointerCapture).toHaveBeenCalledWith(1);
    await pointer('pointermove', 0, 200, 200);
    expect(image().style.transform).toBe('translate(30px, 40px) scale(1)');
    expect(viewport.style.cursor).toBe('grab');
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    viewport.dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(true);
  });

  it('dismisses only a left click on empty space, not the image or a drag', async () => {
    const onDismiss = vi.fn();
    await act(async () => { root.render(createElement(ImagePreviewPane, { src: 'a.png', alt: '测试图片', onDismiss })); });
    const imagePointer = async (type: string) => {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: 400, clientY: 300 });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      await act(async () => { image().dispatchEvent(event); });
    };
    await imagePointer('pointerdown');
    await imagePointer('pointerup');
    expect(onDismiss).not.toHaveBeenCalled();
    await pointer('pointerdown', 0, 100, 100);
    await pointer('pointermove', 0, 130, 140);
    await pointer('pointermove', 0, 100, 100);
    await pointer('pointerup', 0, 100, 100);
    expect(onDismiss).not.toHaveBeenCalled();
    await pointer('pointerdown', 2, 100, 100);
    await pointer('pointerup', 2, 100, 100);
    expect(onDismiss).not.toHaveBeenCalled();
    await pointer('pointerdown', 0, 100, 100);
    await pointer('pointerup', 0, 102, 101);
    expect(onDismiss).toHaveBeenCalledOnce();
    onDismiss.mockClear();
    await act(async () => { container.querySelector<HTMLButtonElement>('button')!.click(); });
    expect(onDismiss).not.toHaveBeenCalled();
    await act(async () => { container.querySelector<HTMLSpanElement>('span')!.click(); });
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it('clamps zoom and resets size and position on request or image change', async () => {
    await wheel(-100000);
    expect(container.querySelector('output')?.textContent).toBe('1600%');
    await wheel(100000);
    expect(container.querySelector('output')?.textContent).toBe('10%');
    await pointer('pointerdown', 0, 100, 100);
    await pointer('pointermove', 0, 150, 120);
    await act(async () => { container.querySelector('button')!.click(); });
    expect(image().style.transform).toBe('translate(0px, 0px) scale(1)');
    await wheel(-200);
    await act(async () => { root.render(createElement(ImagePreviewPane, { src: 'b.png', alt: '另一张图片' })); });
    expect(image().style.transform).toBe('translate(0px, 0px) scale(1)');
    expect(viewport.style.cursor).toBe('grab');
  });

  it('renders a transparent lightbox with floating zoom controls and outside-click dismissal', async () => {
    const onDismiss = vi.fn();
    await act(async () => {
      root.render(createElement(ImagePreviewPane, {
        src: 'a.png', alt: '测试图片', onDismiss, presentation: 'lightbox',
      }));
    });
    viewport = container.querySelector('.ai-image-preview-viewport')!;
    viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
    viewport.setPointerCapture = vi.fn();
    viewport.hasPointerCapture = vi.fn(() => true);
    viewport.releasePointerCapture = vi.fn();

    expect(container.firstElementChild?.classList.contains('bg-bg')).toBe(false);
    expect(container.textContent).not.toContain('点击空白关闭');
    expect(viewport.classList.contains('pt-14')).toBe(true);
    expect(viewport.classList.contains('pb-14')).toBe(true);
    expect(container.querySelector('img')?.style.maxWidth).toBe('100%');
    expect(container.querySelector('img')?.style.maxHeight).toBe('100%');
    expect(container.textContent).not.toContain('滚轮缩放 · 拖动');

    const buttonByLabel = (label: string) =>
      container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    await act(async () => { buttonByLabel('放大').click(); });
    expect(container.querySelector('output')?.textContent).toBe('125%');
    expect(onDismiss).not.toHaveBeenCalled();
    await act(async () => { buttonByLabel('缩小').click(); });
    expect(container.querySelector('output')?.textContent).toBe('100%');
    await wheel(-1000);
    expect(container.querySelector('output')?.textContent).not.toBe('100%');
    await act(async () => {
      [...container.querySelectorAll('button')].find((b) => b.textContent === '复位')!.click();
    });
    expect(container.querySelector('output')?.textContent).toBe('100%');

    await pointer('pointerdown', 0, 50, 50);
    await pointer('pointerup', 0, 50, 50);
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});
