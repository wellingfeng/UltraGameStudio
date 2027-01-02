import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AIDock from '@/panels/AIDock';
import { splitTranslator } from '@/lib/splitI18n';
import { notifySessionMessages } from '@/store/channelRegistry';
import { defaultComposer } from '@/store/sampleSessions';
import { workflowSessionKeyId } from '@/store/sessionKey';
import { makeSplitTab } from '@/store/splitLayout';
import { useStore } from '@/store/useStore';
import SessionChatSurface from './SessionChatSurface';

let host: HTMLDivElement;
let root: Root;

async function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(textarea, value);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

beforeEach(() => {
  window.localStorage.clear();
  useStore.setState({
    locale: 'zh-CN',
    activeWorkspaceId: 'ws1',
    activeSessionId: 'sA',
    sessions: [
      { id: 'sA', workspaceId: 'ws1', title: '主会话A', createdAt: 1, isWorkflow: false },
      { id: 'sB', workspaceId: 'ws1', title: '分屏会话B', createdAt: 2, isWorkflow: false },
    ],
    sessionTree: {
      ws1: [
        { id: 'sA', workspaceId: 'ws1', title: '主会话A', createdAt: 1, isWorkflow: false },
        { id: 'sB', workspaceId: 'ws1', title: '分屏会话B', createdAt: 2, isWorkflow: false },
      ],
    },
    workspaces: [
      { id: 'ws1', path: 'E:/Game', name: 'Game', updatedAt: 1, sessionCount: 2, lastActiveSessionId: 'sA' },
    ],
    messages: [
      { id: 'mA1', role: 'user', text: '主会话消息A', createdAt: 10 },
    ],
    composer: { ...defaultComposer, permission: 'edit', workspace: 'E:/Game', workspaceFolders: [] },
    composerDraft: '草稿A',
    composerDrafts: {
      [workflowSessionKeyId({ workspaceId: 'ws1', sessionId: 'sA' })]: '草稿A',
      [workflowSessionKeyId({ workspaceId: 'ws1', sessionId: 'sB' })]: '草稿B',
    },
    composerBySession: {},
    composerHintRowVisible: true,
    aiEditingSessions: [],
    chattingSessions: [],
    runningSessions: [],
    waitingInputSessions: [],
    jobSessions: [],
    jobDetails: [],
  });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('SessionChatSurface 1:1 AIDock binding', () => {
  it('renders identical full AIDock composer controls in primary and split panes with 1:1 isolated drafts and settings', async () => {
    const t = splitTranslator('zh-CN');
    const tabB = makeSplitTab('session', { sessionId: 'sB', workspaceId: 'ws1', title: '分屏会话B' });

    await act(async () => {
      root.render(
        <div style={{ display: 'flex', width: '1400px', height: '800px' }}>
          <div data-testid="pane-primary" style={{ flex: 1 }}>
            <AIDock layout="chat" />
          </div>
          <div data-testid="pane-split" style={{ flex: 1 }}>
            <SessionChatSurface
              tab={tabB}
              active
              t={t}
              onOpenInPrimary={() => {}}
              onOpenFileTab={() => {}}
            />
          </div>
        </div>,
      );
    });

    const primaryPane = host.querySelector<HTMLElement>('[data-testid="pane-primary"]')!;
    const splitPane = host.querySelector<HTMLElement>('[data-testid="pane-split"]')!;

    // Both panes render the exact same full AIDock composer structure.
    const primaryComposer = primaryPane.querySelector<HTMLElement>('[data-ugs-composer]')!;
    const splitComposer = splitPane.querySelector<HTMLElement>('[data-ugs-composer]')!;
    expect(primaryComposer).not.toBeNull();
    expect(splitComposer).not.toBeNull();

    // Only the primary pane owns window titlebar chrome.
    expect(primaryPane.querySelectorAll('[data-testid="chat-title-display"]')).toHaveLength(1);
    expect(splitPane.querySelectorAll('[data-testid="chat-title-display"]')).toHaveLength(0);

    // Every key composer capability exists identically in both panes.
    for (const composer of [primaryComposer, splitComposer]) {
      expect(composer.querySelector('[role="radiogroup"]')).not.toBeNull();
      expect(composer.querySelector('[data-ugs-composer-options-trigger]')).not.toBeNull();
      expect(composer.querySelector('.ugs-composer-send')).not.toBeNull();
      expect(composer.querySelector('textarea')).not.toBeNull();
      // `+`, `/`, `#` buttons
      expect(composer.querySelectorAll('.ugs-ai-input-toolbar button').length).toBeGreaterThanOrEqual(5);
    }

    // 1:1 draft isolation
    const primaryInput = primaryComposer.querySelector<HTMLTextAreaElement>('textarea')!;
    const splitInput = splitComposer.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(primaryInput.value).toBe('草稿A');
    expect(splitInput.value).toBe('草稿B');

    await setTextareaValue(splitInput, '修改后的B草稿');
    expect(splitInput.value).toBe('修改后的B草稿');
    expect(primaryInput.value).toBe('草稿A');
    expect(useStore.getState().composerDraft).toBe('草稿A');
    expect(useStore.getState().composerDrafts[workflowSessionKeyId({ workspaceId: 'ws1', sessionId: 'sB' })]).toBe('修改后的B草稿');

    // 1:1 permission isolation
    const splitRadios = Array.from(splitComposer.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    const primaryRadios = Array.from(primaryComposer.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    expect(splitRadios.length).toBe(primaryRadios.length);
    const uncheckedSplitRadio = splitRadios.find((radio) => radio.getAttribute('aria-checked') === 'false')!;
    await act(async () => {
      uncheckedSplitRadio.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(uncheckedSplitRadio.getAttribute('aria-checked')).toBe('true');
    // Global primary permission must stay 'edit'
    expect(useStore.getState().composer.permission).toBe('edit');
    const keyB = workflowSessionKeyId({ workspaceId: 'ws1', sessionId: 'sB' });
    expect(useStore.getState().composerBySession[keyB]?.composer.permission).not.toBe('edit');

    // Real-time session message push updates ONLY pane B, never pane A
    await act(async () => {
      notifySessionMessages('ws1', 'sB', [
        { id: 'mB1', role: 'user', text: '分屏实时用户消息B', createdAt: 20 },
        { id: 'mB2', role: 'assistant', text: '分屏实时回复B', createdAt: 21 },
      ]);
    });
    expect(splitPane.textContent).toContain('分屏实时用户消息B');
    expect(splitPane.textContent).toContain('分屏实时回复B');
    expect(primaryPane.textContent).toContain('主会话消息A');
    expect(primaryPane.textContent).not.toContain('分屏实时回复B');
  });

  it('sends prompts from a split session bound strictly to externalSession without stealing global activeSessionId', async () => {
    const t = splitTranslator('zh-CN');
    const tabB = makeSplitTab('session', { sessionId: 'sB', workspaceId: 'ws1', title: '分屏会话B' });
    const sendSpy = vi.fn(() => true);
    useStore.setState({ sendPrompt: sendSpy as unknown as ReturnType<typeof useStore.getState>['sendPrompt'] });

    await act(async () => {
      root.render(
        <SessionChatSurface
          tab={tabB}
          active
          t={t}
          onOpenInPrimary={() => {}}
          onOpenFileTab={() => {}}
        />,
      );
    });

    const input = host.querySelector<HTMLTextAreaElement>('[data-ugs-composer] textarea')!;
    await setTextareaValue(input, '检查 B 会话的 Shader 变体');
    const sendBtn = host.querySelector<HTMLButtonElement>('.ugs-composer-send')!;
    await act(async () => {
      sendBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    // Flush async microtasks in submit()
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith(
      '检查 B 会话的 Shader 变体',
      expect.objectContaining({
        externalSession: expect.objectContaining({
          workspaceId: 'ws1',
          sessionId: 'sB',
        }),
      }),
    );
    expect(useStore.getState().activeSessionId).toBe('sA');
    expect(useStore.getState().composerDraft).toBe('草稿A');
    expect(useStore.getState().composerDrafts[workflowSessionKeyId({ workspaceId: 'ws1', sessionId: 'sB' })]).toBe('');
  });
});
