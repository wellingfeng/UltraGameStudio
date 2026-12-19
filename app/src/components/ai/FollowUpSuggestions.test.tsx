// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FollowUpSuggestions from './FollowUpSuggestions';

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function getDialog() {
  return document.querySelector<HTMLElement>('[role="alertdialog"]');
}

function getConfirmButton() {
  return Array.from(getDialog()!.querySelectorAll<HTMLButtonElement>('button')).find(
    (button) => button.textContent === '确认执行',
  )!;
}

describe('FollowUpSuggestions', () => {
  it('renders lead text and only activates from the arrow button', async () => {
    const onSelect = vi.fn();
    await act(async () => {
      root.render(
        <FollowUpSuggestions
          locale="zh-CN"
          suggestions={{
            lead: '如果你想把其中一项落到具体实现或测试计划上，我们可以继续：',
            items: [
              '设计 Moon 脸部与衣料环境漫反射权重规则',
              '细化 Moon 角色级主光防跳变与锚点混合逻辑',
            ],
          }}
          onSelect={onSelect}
        />,
      );
    });

    expect(container.textContent).toContain(
      '如果你想把其中一项落到具体实现或测试计划上，我们可以继续：',
    );
    const buttons = container.querySelectorAll<HTMLButtonElement>(
      'button.ugs-followup-item-arrow',
    );
    expect(buttons.length).toBe(2);
    expect(buttons[0].getAttribute('aria-label')).toBe(
      '发送建议：设计 Moon 脸部与衣料环境漫反射权重规则',
    );
    // Card text itself is not clickable.
    const text = container.querySelector<HTMLElement>('.ugs-followup-item-text')!;
    await act(async () => text.click());
    expect(onSelect).not.toHaveBeenCalled();
    expect(getDialog()).toBeNull();
    // Clicking the arrow only opens the confirmation dialog.
    await act(async () => buttons[0].click());
    expect(onSelect).not.toHaveBeenCalled();
    expect(getDialog()).not.toBeNull();
    expect(getDialog()!.textContent).toContain(
      '设计 Moon 脸部与衣料环境漫反射权重规则',
    );
    // Confirming actually sends the suggestion.
    await act(async () => getConfirmButton().click());
    expect(onSelect).toHaveBeenCalledWith(
      '设计 Moon 脸部与衣料环境漫反射权重规则',
    );
    expect(getDialog()).toBeNull();
  });

  it('cancels without executing when the cancel button is clicked', async () => {
    const onSelect = vi.fn();
    await act(async () => {
      root.render(
        <FollowUpSuggestions
          locale="zh-CN"
          suggestions={{ items: ['继续验证'] }}
          onSelect={onSelect}
        />,
      );
    });
    const arrow = container.querySelector<HTMLButtonElement>(
      'button.ugs-followup-item-arrow',
    )!;
    await act(async () => arrow.click());
    expect(getDialog()).not.toBeNull();
    const cancel = Array.from(getDialog()!.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent === '取消',
    )!;
    expect(document.activeElement).toBe(cancel);
    await act(async () => cancel.click());
    expect(getDialog()).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('closes the confirmation dialog on Escape without executing', async () => {
    const onSelect = vi.fn();
    await act(async () => {
      root.render(
        <FollowUpSuggestions
          locale="zh-CN"
          suggestions={{ items: ['继续验证'] }}
          onSelect={onSelect}
        />,
      );
    });
    const arrow = container.querySelector<HTMLButtonElement>(
      'button.ugs-followup-item-arrow',
    )!;
    await act(async () => arrow.click());
    expect(getDialog()).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(getDialog()).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('disables only the arrow action when disabled', async () => {
    const onSelect = vi.fn();
    await act(async () => {
      root.render(
        <FollowUpSuggestions
          locale="zh-CN"
          disabled
          suggestions={{ items: ['继续验证'] }}
          onSelect={onSelect}
        />,
      );
    });
    const button = container.querySelector<HTMLButtonElement>(
      'button.ugs-followup-item-arrow',
    )!;
    expect(button.disabled).toBe(true);
    await act(async () => button.click());
    expect(getDialog()).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('falls back to localized default lead when omitted', async () => {
    await act(async () => {
      root.render(
        <FollowUpSuggestions
          locale="en-US"
          suggestions={{ items: ['Add unit tests for parser'] }}
          onSelect={vi.fn()}
        />,
      );
    });
    expect(container.textContent).toContain("If you'd like to continue, we can:");
  });

  it('renders nothing when items are empty', async () => {
    await act(async () => {
      root.render(
        <FollowUpSuggestions
          locale="zh-CN"
          suggestions={{ lead: '继续：', items: [] }}
          onSelect={vi.fn()}
        />,
      );
    });
    expect(container.firstChild).toBeNull();
  });
});
