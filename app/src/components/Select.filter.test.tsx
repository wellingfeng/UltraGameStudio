import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Select from '@/components/Select';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OPTIONS = [
  { id: 'hydrogen', label: 'models/gemini-4-hydrogen' },
  { id: 'flash', label: 'models/gemini-2.5-flash' },
  { id: 'neon', label: 'models/gemini-4-neon' },
];

afterEach(() => {
  document.body.innerHTML = '';
});

describe('Select 模糊筛选', () => {
  it('支持名称片段和按顺序出现的非连续字符', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <Select options={OPTIONS} value="hydrogen" onChange={vi.fn()} title="模型" />,
      );
    });

    const search = async (query: string) => {
      const input = container.querySelector<HTMLInputElement>('input');
      if (!input) throw new Error('search input not found');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      await act(async () => {
        setter?.call(input, query);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      return [...container.querySelectorAll<HTMLElement>('[role="option"]')].map(
        (option) => option.textContent?.replace(/^●/, ''),
      );
    };

    try {
      await act(async () => {
        container.querySelector<HTMLButtonElement>('button[title="模型"]')?.click();
      });
      expect(await search('neo')).toEqual(['models/gemini-4-neon']);
      expect(await search('g4neo')).toEqual(['models/gemini-4-neon']);
      expect(await search('not-a-model')).toEqual([]);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
