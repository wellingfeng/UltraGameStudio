import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaultComposer } from '@/store/sampleSessions';
import { useStore } from '@/store/useStore';
import { useFilePreviewTabs } from '@/store/filePreviewTabs';
import type { LocalFilePreview } from '@/lib/tauri';
import WorkspaceMainSurface from './WorkspaceMainSurface';

const previewFile = vi.fn(async (path: string): Promise<LocalFilePreview> => ({
  path, fileName: path, kind: 'text', mime: 'text/markdown', text: '# 周报',
  sizeBytes: 8, truncated: false, base64: null,
}));
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  window.localStorage.clear();
  useStore.setState({
    locale: 'zh-CN',
    workspaces: [],
    activeWorkspaceId: null,
    activeSessionId: 'report-session',
    composer: { ...defaultComposer, workspace: 'E:/Game', workspaceFolders: [] },
    messages: [{ id: 'report-message', role: 'user', text: '测试问题', createdAt: 1 }],
    aiEditingSessions: [],
    chattingSessions: [],
    runningSessions: [],
  });
  useFilePreviewTabs.setState(useFilePreviewTabs.getInitialState());
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useFilePreviewTabs.setState(useFilePreviewTabs.getInitialState());
  window.localStorage.clear();
});

const click = async (selector: string) => {
  const button = host.querySelector<HTMLButtonElement>(selector);
  expect(button, selector).not.toBeNull();
  await act(async () => button!.click());
};

it('切到主文件预览时隐藏会话随手聊并显示文件自己的随手聊，切回会话时恢复', async () => {
  await act(async () => root.render(<WorkspaceMainSurface />));
  await click('[aria-label="针对当前会话随手聊"]');
  const sessionChat = () => host.querySelector<HTMLElement>('aside[aria-label="会话随手聊"]:not([hidden])');
  expect(sessionChat()?.querySelector('iframe')?.title).toBe('会话随手聊');

  await act(async () => useFilePreviewTabs.getState().open({
    ref: { path: 'UGS工作周报.md', basename: 'UGS工作周报.md' },
    cwd: 'E:/Game',
    previewFile,
    diffEnabled: false,
    canOpenExternally: false,
  }));
  expect(sessionChat()).toBeNull();
  const fileChat = () => host.querySelector<HTMLElement>('.ugs-main-file-preview-content:not([hidden]) .ugs-preview-chat:not([hidden])');
  expect(fileChat()?.querySelector('iframe')?.title).toBe('文件随手聊：UGS工作周报.md');

  await click('[aria-label="会话信息流"]');
  expect(fileChat()).toBeNull();
  expect(sessionChat()?.querySelector('iframe')?.title).toBe('会话随手聊');
});
