import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PROJECT_FILE_DRAG_END_EVENT } from '@/lib/projectFileDrag';
import { useStore } from '@/store/useStore';
import TemporaryChatFrame from './TemporaryChatFrame';

type NativeDropEvent = {
  payload:
    | { type: 'enter' | 'over'; position: { x: number; y: number } }
    | { type: 'drop'; position: { x: number; y: number }; paths: string[] }
    | { type: 'leave' };
};

const native = vi.hoisted(() => {
  const listeners: Array<(event: NativeDropEvent) => void> = [];
  return {
    listeners,
    invoke: vi.fn(async (command: string): Promise<unknown> => command === 'temporary_chat_models' ? [] : false),
    onDragDropEvent: vi.fn(async (listener: (event: NativeDropEvent) => void) => {
      listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      };
    }),
  };
});

vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke, Channel: class {} }));
vi.mock('@tauri-apps/api/webview', () => ({ getCurrentWebview: () => ({ onDragDropEvent: native.onDragDropEvent }) }));
vi.mock('@/lib/tauri', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tauri')>(),
  tauriAvailable: () => true,
}));
vi.mock('./context', () => ({
  observeCurrentSource: () => () => {},
  currentSource: () => undefined,
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  native.listeners.length = 0;
  useStore.setState({ composer: { ...useStore.getState().composer, workspace: 'E:/Game', workspaceFolders: [] } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function renderFrame() {
  await act(async () => root.render(<TemporaryChatFrame title="随手聊" />));
  const iframe = host.querySelector('iframe')!;
  vi.spyOn(iframe, 'getBoundingClientRect').mockReturnValue({
    left: 100, top: 100, right: 400, bottom: 500, width: 300, height: 400, x: 100, y: 100, toJSON: () => ({}),
  } as DOMRect);
  return iframe;
}

it('原生窗口拖入文件后向 iframe 发送完整路径，不落在随手聊区域则忽略', async () => {
  const iframe = await renderFrame();
  await vi.waitFor(() => expect(native.listeners).toHaveLength(1));
  const post = vi.spyOn(iframe.contentWindow!, 'postMessage');
  const listener = native.listeners[0];
  await act(async () => listener({ payload: { type: 'over', position: { x: 200, y: 200 } } }));
  expect(post).toHaveBeenLastCalledWith({ scope: 'ugs-temporary-chat', type: 'drop-active', active: true }, '*');
  await act(async () => listener({ payload: { type: 'drop', position: { x: 200, y: 200 }, paths: ['E:\\Drop\\a.txt'] } }));
  expect(post).toHaveBeenCalledWith({ scope: 'ugs-temporary-chat', type: 'drop-active', active: false }, '*');
  expect(post).toHaveBeenCalledWith({ scope: 'ugs-temporary-chat', type: 'insert-paths', paths: ['E:\\Drop\\a.txt'] }, '*');
  post.mockClear();
  await act(async () => listener({ payload: { type: 'drop', position: { x: 900, y: 900 }, paths: ['E:\\Drop\\outside.txt'] } }));
  expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'insert-paths' }), '*');
});

it('项目树文件拖入随手聊时插入路径，并自动把目录加入会话授权', async () => {
  const iframe = await renderFrame();
  const post = vi.spyOn(iframe.contentWindow!, 'postMessage');
  await act(async () => window.dispatchEvent(new CustomEvent(PROJECT_FILE_DRAG_END_EVENT, {
    detail: { paths: ['E:\\Drops\\a.txt'], clientX: 180, clientY: 220 },
  })));
  expect(post).toHaveBeenCalledWith({ scope: 'ugs-temporary-chat', type: 'insert-paths', paths: ['E:\\Drops\\a.txt'] }, '*');
  await act(async () => window.dispatchEvent(new MessageEvent('message', {
    source: iframe.contentWindow,
    data: { scope: 'ugs-temporary-chat', type: 'paths-dropped', paths: ['E:\\Drops\\a.txt'] },
  })));
  await vi.waitFor(() => expect(useStore.getState().composer.workspaceFolders).toContain('E:\\Drops'));
  expect(native.invoke).toHaveBeenCalledWith('local_path_is_directory', { path: 'E:\\Drops\\a.txt' });
});

it('收到 expand-visual 消息时在主窗口打开横向图解弹层，并支持 Esc 关闭', async () => {
  const iframe = await renderFrame();
  const raw = JSON.stringify({
    type: 'relay',
    title: '横向展开测试',
    stages: [{ head: '输入' }, { head: '输出' }],
  });
  await act(async () => window.dispatchEvent(new MessageEvent('message', {
    source: iframe.contentWindow,
    data: { scope: 'ugs-temporary-chat', type: 'expand-visual', raw, theme: 'paper' },
  })));
  const overlay = document.body.querySelector('.temporary-chat-visual-overlay')!;
  expect(overlay).not.toBeNull();
  expect(overlay.querySelector('.visual-card.is-landscape .vc-title')?.textContent).toBe('横向展开测试');
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  expect(document.body.querySelector('.temporary-chat-visual-overlay')).toBeNull();
});
