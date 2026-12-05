import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MainFilePreview } from './FilePreviewTabs';
import { useFilePreviewTabs } from '@/store/filePreviewTabs';
import { useStore } from '@/store/useStore';
import type { LocalFilePreview } from '@/lib/tauri';

vi.mock('@/components/temporaryChat/context', () => ({
  fileSource: (ref: { path: string; basename: string }) => ({ key: ref.path, label: ref.basename, load: async () => undefined }),
  registerVisibleSource: () => () => {},
  observeCurrentSource: () => () => {},
}));

const previewFile = async (path: string): Promise<LocalFilePreview> => ({
  path, fileName: path, kind: 'text', mime: 'text/markdown', text: '# 测试\n\n正文',
  sizeBytes: 20, truncated: false, base64: null,
});
let host: HTMLDivElement | undefined;
let root: ReturnType<typeof createRoot> | undefined;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove(); root = undefined; host = undefined;
  useFilePreviewTabs.setState(useFilePreviewTabs.getInitialState());
});

it('切换工作区及会话后，文件与随手聊保留原有阅读位置', async () => {
  useStore.setState({ composer: { ...useStore.getState().composer, workspace: 'E:/First' }, activeSessionId: 'first' });
  useFilePreviewTabs.getState().open({ ref: { path: 'one.md', basename: 'one.md' }, cwd: 'E:/First', previewFile, diffEnabled: false, canOpenExternally: false });
  useFilePreviewTabs.getState().setPreviewChatOpen(true);
  const firstId = useFilePreviewTabs.getState().activeId;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<MainFilePreview />));
  const scroll = host.querySelector<HTMLElement>('.ugs-main-file-preview-content .ai-markdown')!.closest<HTMLElement>('.overflow-auto')!;
  const frame = host.querySelector<HTMLIFrameElement>('iframe[title^="文件随手聊"]')!;
  scroll.scrollTop = 320;
  expect(frame).toBeTruthy();

  await act(async () => useStore.setState({ composer: { ...useStore.getState().composer, workspace: 'E:/Second' }, activeSessionId: 'second' }));
  expect(host.querySelector('.ugs-main-file-preview-content:not([hidden]) .ai-markdown')?.closest('.overflow-auto')).toBe(scroll);
  expect(scroll.scrollTop).toBe(320);
  expect(host.querySelector('.ugs-main-file-preview-content:not([hidden]) iframe[title^="文件随手聊"]')).toBe(frame);

  await act(async () => {
    useFilePreviewTabs.getState().open({ ref: { path: 'two.md', basename: 'two.md' }, cwd: 'E:/Second', previewFile, diffEnabled: false, canOpenExternally: false });
  });
  expect(scroll.closest('.ugs-main-file-preview-content')?.hasAttribute('hidden')).toBe(true);
  await act(async () => useFilePreviewTabs.getState().select(firstId));
  expect(host.querySelector('.ugs-main-file-preview-content:not([hidden]) .ai-markdown')?.closest('.overflow-auto')).toBe(scroll);
  expect(scroll.scrollTop).toBe(320);
  expect(host.querySelector('.ugs-main-file-preview-content:not([hidden]) iframe[title^="文件随手聊"]')).toBe(frame);

  await act(async () => useFilePreviewTabs.getState().select(null));
  await act(async () => useFilePreviewTabs.getState().select(firstId));
  expect(scroll.scrollTop).toBe(320);
  expect(host.querySelector('.ugs-main-file-preview-content:not([hidden]) iframe[title^="文件随手聊"]')).toBe(frame);
});

it('从会话重开同一 HTML 文件时，重读期间保留网页框架', async () => {
  const ref = { path: 'E:/First/report.html', basename: 'report.html' };
  const file: LocalFilePreview = {
    path: ref.path, fileName: ref.basename, kind: 'text', mime: 'text/html',
    text: '<h1>报告正文</h1>', sizeBytes: 20, truncated: false, base64: null,
  };
  let finishRead!: (result: LocalFilePreview) => void;
  const read = vi.fn<typeof previewFile>().mockResolvedValueOnce(file).mockImplementationOnce(
    () => new Promise((resolve) => { finishRead = resolve; }),
  );
  const tab = { ref, cwd: 'E:/First', previewFile: read, diffEnabled: false, canOpenExternally: false };
  useFilePreviewTabs.getState().open(tab);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<MainFilePreview />));
  const selector = 'iframe[title="report.html"]';
  const frame = host.querySelector<HTMLIFrameElement>(selector)!;
  const contents = frame.srcdoc;
  expect(contents).toContain('报告正文');

  await act(async () => useFilePreviewTabs.getState().select(null));
  await act(async () => useFilePreviewTabs.getState().open({ ...tab, ref: { ...ref }, cwd: 'E:/Second' }));
  expect(read).toHaveBeenCalledTimes(2);
  expect(host.querySelector(selector)).toBe(frame);
  await act(async () => finishRead({ ...file }));
  expect(host.querySelector(selector)).toBe(frame);
  expect(frame.srcdoc).toBe(contents);
});
