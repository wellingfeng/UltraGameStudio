import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import InteractionCard, { splitInteractionOption } from './InteractionCard';
import type { Message } from '@/store/types';

function makeMessage(overrides: Partial<Message>): Message {
  return {
    id: 'msg-1',
    role: 'assistant',
    text: '',
    createdAt: Date.now(),
    interactionStatus: 'pending',
    ...overrides,
  };
}

describe('InteractionCard', () => {
  it('renders three-part input card, submits input, and dismisses', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const onAnswer = vi.fn();
    const onDismiss = vi.fn();
    const onDraftChange = vi.fn();
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <InteractionCard
            message={makeMessage({
              interaction: {
                type: 'input',
                prompt: '要我去查一下那条会话走的渠道提示词、把这条约束补进去吗？',
              },
              interactionDraft: { text: '你去检查并加约束吧' },
            })}
            locale="zh-CN"
            active
            onAnswer={onAnswer}
            onDismiss={onDismiss}
            onDraftChange={onDraftChange}
          />,
        );
      });

      expect(container.querySelector('.ugs-interaction-header')).not.toBeNull();
      expect(container.querySelector('.ugs-interaction-body')).not.toBeNull();
      expect(container.querySelector('.ugs-interaction-footer')).not.toBeNull();
      expect(container.querySelector('.ugs-interaction-prompt')?.textContent).toContain(
        '要我去查一下那条会话走的渠道提示词',
      );
      expect(container.querySelector('.ugs-interaction-footer-hint')?.textContent).toContain(
        '正在等你回复',
      );

      const submitBtn = container.querySelector('.ugs-interaction-btn-primary') as HTMLButtonElement;
      expect(submitBtn.disabled).toBe(false);
      await act(async () => submitBtn.click());
      expect(onAnswer).toHaveBeenCalledWith({ kind: 'input', text: '你去检查并加约束吧' });

      const skipBtn = container.querySelector('.ugs-interaction-btn-ghost') as HTMLButtonElement;
      await act(async () => skipBtn.click());
      expect(onDismiss).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('renders indexed select options and submits immediately in single-select mode', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const onAnswer = vi.fn();
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <InteractionCard
            message={makeMessage({
              interaction: {
                type: 'select',
                prompt: '请选择处理方式',
                options: ['最小改动：只修当前组件', '完整重构：抽离独立模块'],
                multi: false,
                allowInput: true,
              },
            })}
            locale="zh-CN"
            active
            onAnswer={onAnswer}
            onDismiss={vi.fn()}
            onDraftChange={vi.fn()}
          />,
        );
      });

      const options = container.querySelectorAll('.ugs-interaction-option');
      expect(options).toHaveLength(2);
      expect(container.querySelectorAll('.ugs-interaction-option-index')[0]?.textContent).toBe('1');
      expect(container.querySelectorAll('.ugs-interaction-option-index')[1]?.textContent).toBe('2');

      await act(async () => (options[1] as HTMLButtonElement).click());
      expect(onAnswer).toHaveBeenCalledWith({
        kind: 'select',
        values: ['完整重构：抽离独立模块'],
      });
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('renders answered and cancelled states cleanly', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <InteractionCard
            message={makeMessage({
              interaction: { type: 'confirm', prompt: '确认应用更改？' },
              interactionStatus: 'answered',
              interactionAnswer: { kind: 'confirm', confirmed: true },
            })}
            locale="zh-CN"
            active={false}
            onAnswer={vi.fn()}
            onDismiss={vi.fn()}
            onDraftChange={vi.fn()}
          />,
        );
      });
      expect(container.querySelector('.ugs-interaction-answered')).not.toBeNull();
      expect(container.textContent).toContain('确认应用更改？');
      expect(container.textContent).toContain('你的回答');

      await act(async () => {
        root.render(
          <InteractionCard
            message={makeMessage({
              interaction: { type: 'confirm', prompt: '确认应用更改？' },
              interactionStatus: 'cancelled',
            })}
            locale="zh-CN"
            active={false}
            onAnswer={vi.fn()}
            onDismiss={vi.fn()}
            onDraftChange={vi.fn()}
          />,
        );
      });
      expect(container.querySelector('.ugs-interaction-cancelled')).not.toBeNull();
      expect(container.textContent).toContain('交互已取消');
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('splits option title and detail', () => {
    expect(splitInteractionOption('方案 A：直接修复')).toEqual({
      title: '方案 A',
      detail: '直接修复',
    });
  });
});
