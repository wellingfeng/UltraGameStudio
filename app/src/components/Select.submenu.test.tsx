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

  it('右侧同时展示思考深度与上下文上限两列次级菜单，修改上下文不关闭主列表', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onChange = vi.fn();
    const onSubChange = vi.fn();
    const onContextSubChange = vi.fn();
    await act(async () => {
      root.render(
        <Select
          title="模型"
          options={[
            { id: 'gemini-helium', label: 'Gemini Helium', hint: 'low / medium / high' },
            { id: 'claude-opus', label: 'Claude Opus', hint: 'low / high' },
          ]}
          value="gemini-helium"
          onChange={onChange}
          getSubOptions={() => [
            { id: 'default', label: '默认（不指定）' },
            { id: 'high', label: '高' },
          ]}
          subTitle="思考深度"
          subValue="default"
          onSubChange={onSubChange}
          getContextSubOptions={() => [
            { id: 'auto', label: '自动（按模型默认）' },
            { id: '256000', label: '256K' },
            { id: '1000000', label: '1M' },
          ]}
          getContextSubValue={(id) => (id === 'gemini-helium' ? '256000' : 'auto')}
          getContextSubLabel={(id) => (id === 'gemini-helium' ? '256K' : '自动')}
          contextSubTitle="上下文上限"
          onContextSubChange={onContextSubChange}
          triggerSuffix="默认（不指定）"
        />,
      );
    });
    try {
      await act(async () => {
        container.querySelector<HTMLButtonElement>('button[title="模型"]')?.click();
      });
      const models = container.querySelectorAll<HTMLButtonElement>('[role="option"]');
      expect(models[0].textContent).toContain('默认（不指定）');
      const row0 = models[0].closest('li');
      const contextBtn = row0?.querySelector<HTMLButtonElement>('button[title="上下文上限"]');
      expect(contextBtn?.textContent).toContain('256K');
      expect(row0?.querySelector('button[title="思考深度"]')?.textContent).toContain('low / medium / high');

      await act(async () => {
        contextBtn?.click();
      });
      const menu = document.querySelector('[role="menu"]');
      expect(menu?.getAttribute('aria-label')).toBe('上下文上限');
      const checked = menu?.querySelector('[role="menuitemradio"][aria-checked="true"]');
      expect(checked?.textContent).toContain('256K');

      const opt1M = Array.from(
        menu?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [],
      ).find((btn) => btn.textContent?.includes('1M'));
      await act(async () => {
        opt1M?.click();
      });

      expect(onContextSubChange).toHaveBeenCalledWith('gemini-helium', '1000000');
      expect(onChange).not.toHaveBeenCalled();
      expect(onSubChange).not.toHaveBeenCalled();
      expect(document.querySelector('[role="menu"]')).toBeNull();
      expect(container.querySelector('[role="listbox"]')).not.toBeNull();
    } finally {
      await act(async () => { root.unmount(); });
      container.remove();
    }
  });

  it('右侧同时展示思考深度、上下文上限与 Fast 开关，各自独立操作不关闭主列表', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onChange = vi.fn();
    const onSubChange = vi.fn();
    const onContextSubChange = vi.fn();
    const onFastToggle = vi.fn();
    await act(async () => {
      root.render(
        <Select
          title="模型"
          options={[
            { id: 'claude-opus-5.5', label: 'Claude Opus 5.5', hint: 'low / medium / high' },
            { id: 'gemini-helium', label: 'Gemini Helium', hint: 'low / medium / high' },
          ]}
          value="claude-opus-5.5"
          onChange={onChange}
          getSubOptions={() => [
            { id: 'default', label: '默认（不指定）' },
            { id: 'high', label: '高' },
          ]}
          subTitle="思考深度"
          subValue="default"
          onSubChange={onSubChange}
          getContextSubOptions={() => [
            { id: 'auto', label: '自动（按模型默认）' },
            { id: '256000', label: '256K' },
            { id: '1000000', label: '1M' },
          ]}
          getContextSubValue={(id) => (id === 'claude-opus-5.5' ? '256000' : 'auto')}
          getContextSubLabel={(id) => (id === 'claude-opus-5.5' ? '256K' : '自动')}
          contextSubTitle="上下文上限"
          onContextSubChange={onContextSubChange}
          supportsFast={(id) => id === 'claude-opus-5.5'}
          fastOn={() => false}
          onFastToggle={onFastToggle}
          triggerSuffix="默认（不指定）"
        />,
      );
    });
    try {
      await act(async () => {
        container.querySelector<HTMLButtonElement>('button[title="模型"]')?.click();
      });
      const models = container.querySelectorAll<HTMLButtonElement>('[role="option"]');
      expect(models[0].textContent).toContain('默认（不指定）');
      const row0 = models[0].closest('li');
      const row1 = models[1].closest('li');
      expect(row0?.querySelector('button[title="思考深度"]')?.textContent).toContain('low / medium / high');
      expect(row0?.querySelector('button[title="上下文上限"]')?.textContent).toContain('256K');
      expect(row0?.querySelectorAll('button[role="switch"]')).toHaveLength(1);
      // 不支持 Fast 的行不放开关，但保留等宽占位以对齐列
      expect(row1?.querySelectorAll('button[role="switch"]')).toHaveLength(0);
      expect(row1?.querySelector('span[aria-hidden="true"]')).not.toBeNull();

      // 切换 Fast 开关不关闭主列表，不触发模型/思考/上下文回调
      await act(async () => {
        row0?.querySelector<HTMLButtonElement>('button[role="switch"]')?.click();
      });
      expect(onFastToggle).toHaveBeenCalledWith('claude-opus-5.5', true);
      expect(onChange).not.toHaveBeenCalled();
      expect(onSubChange).not.toHaveBeenCalled();
      expect(onContextSubChange).not.toHaveBeenCalled();
      expect(container.querySelector('[role="listbox"]')).not.toBeNull();
    } finally {
      await act(async () => { root.unmount(); });
      container.remove();
    }
  });

  it('二级菜单直接内联插入到一级菜单对应列之间，并在关闭后隐藏重排', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <Select
            title="模型"
            options={[{ id: 'gpt-6.2-sol', label: 'gpt-6.2-sol', hint: 'low / high' }]}
            value="gpt-6.2-sol"
            onChange={vi.fn()}
            getSubOptions={() => [{ id: 'default', label: '默认（不指定）' }, { id: 'high', label: '高' }]}
            subTitle="思考深度"
            subValue="default"
            onSubChange={vi.fn()}
            getContextSubOptions={() => [
              { id: 'auto', label: '自动（按模型默认）' },
              { id: '256000', label: '256K' },
            ]}
            getContextSubValue={() => 'auto'}
            getContextSubLabel={() => '自动'}
            contextSubTitle="上下文上限"
            onContextSubChange={vi.fn()}
            supportsFast={() => true}
            fastOn={() => false}
            onFastToggle={vi.fn()}
          />,
        );
      });
      await act(async () => {
        container.querySelector<HTMLButtonElement>('button[title="模型"]')?.click();
      });
      const menuContainer = container.querySelector<HTMLElement>('[role="presentation"]');
      const row = container.querySelector<HTMLButtonElement>('[role="option"]')?.closest('li');
      const subBtn = row?.querySelector<HTMLButtonElement>('button[title="思考深度"]');
      const contextBtn = row?.querySelector<HTMLButtonElement>('button[title="上下文上限"]');
      expect(menuContainer).not.toBeNull();
      expect(subBtn).not.toBeNull();
      expect(contextBtn).not.toBeNull();
      expect(menuContainer?.querySelector('[role="menu"]')).toBeNull();

      // 场景 1：点击思考深度 -> 内联插入在思考深度与上下文上限之间
      await act(async () => { subBtn!.click(); });
      let inlineMenu = menuContainer?.querySelector<HTMLElement>('[role="menu"]');
      expect(inlineMenu).not.toBeNull();
      expect(inlineMenu?.getAttribute('data-inline-submenu')).toBe('sub');
      expect(inlineMenu?.style.width).toBe('220px');
      // 右侧有 上下文上限(76) + Fast(44) = 120px
      expect(inlineMenu?.style.right).toBe('120px');
      expect(menuContainer?.querySelector('[data-submenu-header="sub"]')).not.toBeNull();

      const subHeaderTexts = Array.from(
        menuContainer?.querySelectorAll<HTMLElement>('[role="presentation"] > span') ?? [],
      ).map((el) => el.textContent?.trim());
      expect(subHeaderTexts.slice(1)).toEqual(['思考深度', '思考深度', '上下文上限', 'Fast']);

      // 场景 2：点击上下文上限 -> 内联插入在上下文上限与 Fast 之间
      await act(async () => { contextBtn!.click(); });
      inlineMenu = menuContainer?.querySelector<HTMLElement>('[role="menu"]');
      expect(inlineMenu).not.toBeNull();
      expect(inlineMenu?.getAttribute('data-inline-submenu')).toBe('context');
      expect(inlineMenu?.style.width).toBe('168px');
      // 右侧仅 Fast(44) = 44px
      expect(inlineMenu?.style.right).toBe('44px');
      expect(menuContainer?.querySelector('[data-submenu-header="sub"]')).toBeNull();
      expect(menuContainer?.querySelector('[data-submenu-header="context"]')).not.toBeNull();

      const ctxHeaderTexts = Array.from(
        menuContainer?.querySelectorAll<HTMLElement>('[role="presentation"] > span') ?? [],
      ).map((el) => el.textContent?.trim());
      expect(ctxHeaderTexts.slice(1)).toEqual(['思考深度', '上下文上限', '上下文上限', 'Fast']);

      // 场景 3：再次点击同一个触发按钮 -> 隐藏二级菜单并重排回原始 4 列
      await act(async () => { contextBtn!.click(); });
      expect(menuContainer?.querySelector('[role="menu"]')).toBeNull();
      const closedHeaderTexts = Array.from(
        menuContainer?.querySelectorAll<HTMLElement>('[role="presentation"] > span') ?? [],
      ).map((el) => el.textContent?.trim());
      expect(closedHeaderTexts.slice(1)).toEqual(['思考深度', '上下文上限', 'Fast']);
    } finally {
      await act(async () => { root.unmount(); });
      container.remove();
    }
  });
});
