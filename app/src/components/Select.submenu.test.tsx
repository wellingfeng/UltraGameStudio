import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Select from '@/components/Select';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.innerHTML = '';
});

function submenuTriggerFor(option: HTMLElement) {
  return option.parentElement?.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="menu"]:not([role="option"])',
  );
}

describe('Select 二级菜单', () => {
  it('按模型展示不同档位，选择时同时提交模型与档位', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onChange = vi.fn();
    const onSubChange = vi.fn();
    await act(async () => {
      root.render(
        <Select
          title="模型"
          options={[{ id: 'first', label: '模型一' }, { id: 'second', label: '模型二' }, { id: 'plain', label: '无思考' }]}
          value="first"
          onChange={onChange}
          getSubOptions={(model) => model === 'plain' ? [] : [
            { id: 'default', label: '默认（不指定）' },
            { id: model === 'first' ? 'low' : 'high', label: model === 'first' ? '低' : '高' },
          ]}
          subTitle="思考深度"
          subValue="low"
          onSubChange={onSubChange}
          triggerSuffix="低"
        />,
      );
    });
    try {
      const trigger = container.querySelector<HTMLButtonElement>('button[title="模型"]');
      expect(trigger?.textContent).toContain('低');
      await act(async () => { trigger?.click(); });
      const models = container.querySelectorAll<HTMLButtonElement>('[role="option"]');
      expect(models[0].textContent).toContain('低');
      await act(async () => { submenuTriggerFor(models[0])?.click(); });
      const checked = document.querySelector('[role="menuitemradio"][aria-checked="true"]');
      expect(checked?.textContent).toContain('低');
      await act(async () => { submenuTriggerFor(models[1])?.click(); });
      const level = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'))
        .find((option) => option.textContent?.includes('高'));
      expect(level?.getAttribute('aria-checked')).toBe('false');
      await act(async () => { level?.click(); });
      expect(onSubChange).toHaveBeenCalledWith('second', 'high');
      expect(onChange).not.toHaveBeenCalled();
      expect(document.querySelector('[role="menu"]')).toBeNull();
      await act(async () => { trigger?.click(); });
      await act(async () => { container.querySelectorAll<HTMLButtonElement>('[role="option"]')[2].click(); });
      expect(onChange).toHaveBeenCalledWith('plain');
    } finally {
      await act(async () => { root.unmount(); });
      container.remove();
    }
  });

  it('点击模型名直接采用默认思考深度，不必先选档位', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onChange = vi.fn();
    const onSubChange = vi.fn();
    await act(async () => {
      root.render(
        <Select
          title="模型"
          options={[{ id: 'first', label: '模型一' }, { id: 'second', label: '模型二' }]}
          value="first"
          onChange={onChange}
          getSubOptions={() => [
            { id: 'default', label: '默认（不指定）' },
            { id: 'high', label: '高' },
          ]}
          subTitle="思考深度"
          subValue="low"
          onSubChange={onSubChange}
        />,
      );
    });
    try {
      await act(async () => {
        container.querySelector<HTMLButtonElement>('button[title="模型"]')?.click();
      });
      const models = container.querySelectorAll<HTMLButtonElement>('[role="option"]');
      await act(async () => { models[1].click(); });
      expect(onSubChange).toHaveBeenCalledWith('second', 'default');
      expect(onChange).not.toHaveBeenCalled();
      expect(document.querySelector('[role="menu"]')).toBeNull();
      expect(document.querySelector('[role="listbox"]')).toBeNull();
    } finally {
      await act(async () => { root.unmount(); });
      container.remove();
    }
  });

  it('只在支持快速模式的模型右侧放开关，点击不切换模型', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onChange = vi.fn();
    const onFastToggle = vi.fn();
    await act(async () => {
      root.render(
        <Select
          title="模型"
          options={[{ id: 'gpt-6.2-sol', label: 'gpt-6.2-sol' }, { id: 'Hy4', label: 'Hy4' }]}
          value="gpt-6.2-sol"
          onChange={onChange}
          supportsFast={(id) => id === 'gpt-6.2-sol'}
          fastOn={() => false}
          onFastToggle={onFastToggle}
          triggerSuffix="高"
        />,
      );
    });
    try {
      await act(async () => { container.querySelector<HTMLButtonElement>('button[title="模型"]')?.click(); });
      const switches = container.querySelectorAll<HTMLButtonElement>('[role="switch"]');
      expect(switches).toHaveLength(1);
      expect(switches[0]?.getAttribute('aria-label')).toContain('gpt-6.2-sol');
      await act(async () => { switches[0]?.click(); });
      expect(onFastToggle).toHaveBeenCalledWith('gpt-6.2-sol', true);
      expect(onChange).not.toHaveBeenCalled();
      expect(container.querySelector('[role="listbox"]')).not.toBeNull();
    } finally {
      await act(async () => { root.unmount(); });
      container.remove();
    }
  });

  it('触发器优先显示模型名，档位 hint 不挤掉标签也不溢出', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <Select
          title="模型"
          options={[{
            id: 'gemini-4-neon',
            label: 'Gemini 4 Neon',
            hint: 'low / medium / high / xhigh',
          }]}
          value="gemini-4-neon"
          onChange={vi.fn()}
          showSelectedHint={false}
          triggerSuffix="默认（不指定）"
        />,
      );
    });
    try {
      const trigger = container.querySelector<HTMLButtonElement>('button[title="模型"]');
      expect(trigger?.className).toContain('overflow-hidden');
      expect(trigger?.textContent).toContain('Gemini 4 Neon');
      expect(trigger?.textContent).toContain('默认（不指定）');
      expect(trigger?.textContent).not.toContain('low / medium / high / xhigh');
    } finally {
      await act(async () => { root.unmount(); });
      container.remove();
    }
  });
});
