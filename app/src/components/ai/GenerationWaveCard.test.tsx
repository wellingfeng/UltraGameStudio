import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { useStore } from '@/store/useStore';
import GenerationWaveCard, { drawGenerationWaveFrame } from './GenerationWaveCard';

describe('GenerationWaveCard', () => {
  it('renders localized status for image, video, 3D and sprite generation', async () => {
    const prevLocale = useStore.getState().locale;
    useStore.setState({ locale: 'zh-CN' });
    const cases = [
      { kind: 'image' as const, label: '正在生成图片…' },
      { kind: 'video' as const, label: '正在生成视频…' },
      { kind: 'threeD' as const, label: '正在生成 3D 模型…' },
      { kind: 'sprite' as const, label: '正在生成精灵图 / GIF…' },
      { kind: 'animation' as const, label: '正在生成动画…' },
      { kind: 'worldModel' as const, label: '正在生成世界场景…' },
      { kind: 'music' as const, label: '正在生成音乐…' },
      { kind: 'speech' as const, label: '正在生成语音…' },
      { kind: 'meshSearch' as const, label: '正在检索 3D 资产…' },
    ];

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      for (const item of cases) {
        await act(async () => {
          root.render(<GenerationWaveCard kind={item.kind} />);
        });
        const status = container.querySelector('[role="status"]');
        expect(status).not.toBeNull();
        expect(status?.getAttribute('data-generation-kind')).toBe(item.kind);
        expect(status?.getAttribute('aria-label')).toBe(item.label);
        expect(container.textContent).toContain(item.label);
      }
      useStore.setState({ locale: 'en-US' });
      await act(async () => {
        root.render(<GenerationWaveCard kind="image" />);
      });
      expect(container.textContent).toContain('Generating image…');
    } finally {
      useStore.setState({ locale: prevLocale });
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('supports custom phase label and hideBadge', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <GenerationWaveCard kind="image" phase="视觉验证第 1 版…" startedAt={Date.now()} />,
        );
      });
      expect(container.textContent).toContain('视觉验证第 1 版…');

      await act(async () => {
        root.render(<GenerationWaveCard kind="image" hideBadge />);
      });
      expect(container.querySelector('.ugs-gen-wave__badge')).toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('draws RGB dot-matrix wave frames onto a 2D canvas context', () => {
    const gradient = { addColorStop: vi.fn() };
    const ctx = {
      fillStyle: '',
      fillRect: vi.fn(),
      createRadialGradient: vi.fn(() => gradient),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
    } as unknown as CanvasRenderingContext2D;

    drawGenerationWaveFrame(ctx, 300, 300, 0.8);

    expect(ctx.fillRect).toHaveBeenCalled();
    expect(ctx.createRadialGradient).toHaveBeenCalled();
    expect(ctx.arc).toHaveBeenCalled();
    expect(ctx.fill).toHaveBeenCalled();
  });
});
