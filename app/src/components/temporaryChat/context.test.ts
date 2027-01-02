import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ preview: vi.fn(), thumbnail: vi.fn(), invoke: vi.fn() }));
vi.mock('@/lib/tauri', async (importOriginal) => ({ ...await importOriginal<typeof import('@/lib/tauri')>(), tauriAvailable: () => false, previewLocalFile: mocks.preview, readImageThumbnail: mocks.thumbnail, previewOfficeDocument: vi.fn() }));
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({ ...await importOriginal<typeof import('@tauri-apps/api/core')>(), invoke: mocks.invoke, convertFileSrc: (path: string) => path }));
import { previewOfficeDocument } from '@/lib/tauri';
import { encodeToolPatch } from '@/components/ai/lib/toolEvent';
import { browserSource, currentSource, fileSource, observeCurrentSource, registerVisibleSource, sessionSource } from './context';
import { useStore } from '@/store/useStore';

describe('temporary chat source snapshots', () => {
  beforeEach(() => { vi.clearAllMocks(); useStore.setState({ composer: { ...useStore.getState().composer, workspace: 'E:/Game' }, activeSessionId: null, sessions: [], messages: [] }); });
  it('reads file contents rather than only sharing the path and reports truncation', async () => {
    mocks.preview.mockResolvedValue({ path: 'E:/test.txt', kind: 'text', text: '真实正文', truncated: true });
    const result = await fileSource({ path: 'test.txt', basename: 'test.txt' }, 'E:/').load();
    expect(mocks.preview).toHaveBeenCalledWith('test.txt', { cwd: 'E:/' });
    expect(result).toMatchObject({ text: expect.stringContaining('真实正文'), note: '文件预览已截断' });
  });
  it('sends image bytes and reads the live webpage snapshot', async () => {
    mocks.preview.mockResolvedValue({ path: 'E:/a.png', kind: 'image' });
    mocks.thumbnail.mockResolvedValue({ mime: 'image/jpeg', base64: 'YWJj' });
    expect(await fileSource({ path: 'a.png', basename: 'a.png' }).load()).toMatchObject({ image: { mime: 'image/jpeg', base64: 'YWJj' } });
    mocks.invoke.mockResolvedValue({ title: '当前页面', url: 'https://example.test/', text: '动态正文' });
    expect(await browserSource('https://example.test/', 'browser-2').load()).toMatchObject({ label: '当前页面', text: expect.stringContaining('动态正文') });
    expect(mocks.invoke).toHaveBeenCalledWith('floating_browser_page_context', { browserId: 'browser-2' });
    expect(browserSource('https://example.test/', 'browser-1').key).not.toBe(browserSource('https://example.test/', 'browser-2').key);
  });
  it('chooses the most recently visible source and restores the previous one on close', async () => {
    const a = fileSource({ path: 'a.txt', basename: 'a.txt' });
    const b = browserSource();
    const closeA = registerVisibleSource(a); const closeB = registerVisibleSource(b);
    expect(await currentSource()).toBe(b); closeB(); expect(await currentSource()).toBe(a); closeA();
  });
  it('reads the latest session transcript at load time and keeps the newest part of long sessions', async () => {
    const message = (id: string, role: 'user' | 'assistant', text: string) => ({ id, role, text, ts: 0 }) as never;
    useStore.setState({ activeSessionId: 's1', sessions: [{ id: 's1', title: '卡顿排查' }] as never, messages: [] });
    const source = sessionSource('s1', 'E:/Game');
    expect(source.live).toBe(true);
    expect(source.key).toBe((await currentSource())?.key);
    expect(await source.load()).toBeUndefined();
    useStore.setState({ messages: [message('a', 'user', '为什么卡'), message('b', 'assistant', '扩展宿主无响应')] });
    expect(await source.load()).toMatchObject({ label: '卡顿排查', text: '会话：卡顿排查\n\n用户：为什么卡\n\n助手：扩展宿主无响应' });
    useStore.setState({ messages: [message('a', 'user', '旧开头' + 'x'.repeat(70000)), message('b', 'assistant', '最新结论')] });
    const long = await source.load();
    expect(long?.text.length).toBeLessThanOrEqual(60000);
    expect(long?.text).toContain('最新结论'); expect(long?.text).not.toContain('旧开头');
    expect(long?.note).toContain('仅引用最近');
    useStore.setState({ activeSessionId: 's2' });
    await expect(source.load()).rejects.toThrow('会话已切换');
  });
  it('identifies files, pages and sessions separately and follows changes', async () => {
    const updates = vi.fn();
    useStore.setState({ activeSessionId: 'one' });
    const stop = observeCurrentSource(updates);
    const initial = (await currentSource())?.key;
    await vi.waitFor(() => expect(updates).toHaveBeenCalled());
    useStore.setState({ activeSessionId: 'two' });
    await vi.waitFor(() => expect(updates.mock.lastCall?.[0].key).not.toBe(initial));
    const a = fileSource({ path: 'a.txt', basename: 'a.txt' }, 'E:/Game');
    const same = fileSource({ path: 'E:\\Game\\A.txt', basename: 'A.txt' });
    expect(a.key).toBe(same.key);
    const close = registerVisibleSource(a);
    await vi.waitFor(() => expect(updates.mock.lastCall?.[0].key).toBe(a.key));
    const page = browserSource('https://example.test/');
    const closePage = registerVisibleSource(page);
    await vi.waitFor(() => expect(updates.mock.lastCall?.[0].key).toBe(page.key));
    closePage(); close();
    const current = await currentSource();
    await vi.waitFor(() => expect(updates.mock.lastCall?.[0].key).toBe(current?.key));
    stop();
  });
  it('reads session files concurrently and reuses cached content on subsequent loads', async () => {
    const message = (id: string, role: 'user' | 'assistant', text: string) => ({ id, role, text, ts: 0 }) as never;
    useStore.setState({
      activeSessionId: 's-cache',
      sessions: [{ id: 's-cache', title: '文件缓存' }] as never,
      messages: [message('m1', 'assistant', [
        encodeToolPatch({ id: 't1', name: 'read_file', status: 'done', args: { path: 'E:/Game/a.ts' } }),
        encodeToolPatch({ id: 't2', name: 'read_file', status: 'done', args: { path: 'E:/Game/b.ts' } }),
        '已读取两个文件',
      ].join('\n'))],
    });
    let inFlight = 0;
    let maxInFlight = 0;
    mocks.preview.mockImplementation(async (path: string) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 10));
      inFlight -= 1;
      return { path, kind: 'text', text: `内容:${path}` };
    });
    const source = sessionSource('s-cache', 'E:/Game');
    const first = await source.load();
    expect(maxInFlight).toBe(2);
    expect(first?.text).toContain('内容:E:/Game/a.ts');
    expect(first?.text).toContain('内容:E:/Game/b.ts');
    expect(mocks.preview).toHaveBeenCalledTimes(2);

    const second = await source.load();
    expect(second?.text).toBe(first?.text);
    expect(mocks.preview).toHaveBeenCalledTimes(2);
  });
  it('extracts spreadsheet cells by tab-separated rows and reports row truncation', async () => {
    mocks.preview.mockResolvedValue({ path: 'E:/data.xlsx', kind: 'office', streamPath: 'E:/data.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    vi.mocked(previewOfficeDocument).mockResolvedValue({
      kind: 'spreadsheet', pageCount: 1, pageTitles: ['画质档'], truncated: false,
      pages: [{
        index: 1, title: '画质档', totalRows: 800, shownRows: 200,
        html: '<h2>画质档</h2><table class="preview-grid"><thead><tr><th></th><th>A</th><th>B</th></tr></thead><tbody><tr><th>1</th><td>低</td><td>10</td></tr><tr><th>2</th><td></td><td>20</td></tr></tbody></table><p class="preview-empty">仅显示前 200 行（非空行共 800 行）。</p>',
      }],
    });
    const result = await fileSource({ path: 'data.xlsx', basename: 'data.xlsx' }).load();
    expect(previewOfficeDocument).toHaveBeenCalledWith('E:/data.xlsx', { maxPages: 100, maxRows: 200 });
    expect(result?.text).toContain('画质档\n低\t10\n\t20');
    expect(result?.note).toBe('表格或文档过大，仅引用部分内容');
  });
  it('extracts csv files routed as office previews', async () => {
    mocks.preview.mockResolvedValue({ path: 'E:/data.csv', kind: 'office', streamPath: 'E:/data.csv', mime: 'text/csv' });
    vi.mocked(previewOfficeDocument).mockResolvedValue({
      kind: 'spreadsheet', pageCount: 1, pageTitles: ['data'], truncated: false,
      pages: [{ index: 1, title: 'data', totalRows: 2, shownRows: 2, html: '<h2>data</h2><table class="preview-grid"><tbody><tr><td>a</td><td>b</td></tr></tbody></table>' }],
    });
    const result = await fileSource({ path: 'data.csv', basename: 'data.csv' }).load();
    expect(result?.text).toContain('data\na\tb');
    expect(result?.note).toBeUndefined();
  });
});
