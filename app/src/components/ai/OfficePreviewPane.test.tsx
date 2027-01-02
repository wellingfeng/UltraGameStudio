import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OfficePreviewPane from './OfficePreviewPane';
import { previewOfficeDocument, renderPresentationPreview, type OfficePreview } from '@/lib/tauri';
import { t, tArgs } from '@/lib/i18n';
import { useStore } from '@/store/useStore';

vi.mock('@/lib/tauri', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/tauri')>()),
  previewOfficeDocument: vi.fn(),
  renderPresentationPreview: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: (path: string) =>
    `http://asset.localhost/${encodeURIComponent(path)}`,
}));

vi.mock('./PdfPreview', () => ({
  default: ({ url }: { url: string }) => createElement('div', { 'data-pdf-url': url }),
}));

const PPTX_MIME =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const NINE_NAMES = [
  '画质档定义|QualityPreset',
  '画质分组|QualityGroup',
  '分辨率|Resolution',
  '阴影|Shadow',
  '后处理|PostProcess',
  '抗锯齿|AntiAliasing',
  '设置项定义|SettingDefinition',
  '平台覆盖|PlatformOverride',
  'MetaData',
];

function mockWorkbook(names: string[], delays: Record<number, number> = {}) {
  vi.mocked(previewOfficeDocument).mockImplementation((_path, opts) => {
    const index = opts?.pageIndex ?? 1;
    const build = (): OfficePreview => ({
      kind: 'spreadsheet',
      pageCount: names.length,
      pageTitles: names,
      truncated: false,
      pages: [
        {
          index,
          title: names[index - 1],
          html: `<h2>${names[index - 1]}</h2><table class="preview-grid"><tbody><tr><td>内容${index}</td></tr></tbody></table>`,
        },
      ],
    });
    const delay = delays[index] ?? 0;
    if (!delay) return Promise.resolve(build());
    return new Promise((resolve) => setTimeout(() => resolve(build()), delay));
  });
}

function frameHtml(container: HTMLElement): string {
  return container.querySelector('iframe')?.getAttribute('srcdoc') ?? '';
}

describe('OfficePreviewPane', () => {
  let container: HTMLDivElement;
  let root: Root;
  let rootStyle: string | null;

  beforeEach(() => {
    rootStyle = document.documentElement.getAttribute('style');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.mocked(previewOfficeDocument).mockReset();
    vi.mocked(renderPresentationPreview).mockReset();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    if (rootStyle === null) document.documentElement.removeAttribute('style');
    else document.documentElement.setAttribute('style', rootStyle);
  });

  it.each([
    { mime: PPTX_MIME, extension: 'pptx' },
    { mime: 'application/vnd.ms-powerpoint', extension: 'ppt' },
  ])('loads rendered .$extension slides through the asset protocol', async ({ mime, extension }) => {
    const path = `E:\\分享资料\\案例.${extension}`;
    const pdfPath = 'E:\\预览缓存\\演示.pdf';
    vi.mocked(renderPresentationPreview).mockResolvedValue(pdfPath);

    await act(async () => {
      root.render(createElement(OfficePreviewPane, {
        path, streamPath: path, mime, fileName: `案例.${extension}`,
      }));
    });

    expect(renderPresentationPreview).toHaveBeenCalledExactlyOnceWith(path);
    expect(previewOfficeDocument).not.toHaveBeenCalled();
    expect(container.querySelector('[data-pdf-url]')?.getAttribute('data-pdf-url')).toBe(
      `http://asset.localhost/${encodeURIComponent(pdfPath)}`,
    );
  });

  it('shows the simplified PPTX preview and its page limit when rendering fails', async () => {
    vi.mocked(renderPresentationPreview).mockRejectedValue(new Error('PowerPoint is unavailable'));
    vi.mocked(previewOfficeDocument).mockResolvedValue({
      kind: 'pptx',
      pageCount: 42,
      truncated: true,
      pages: [
        { index: 1, html: '<h2>第 1 页</h2><p>封面</p>' },
        { index: 2, html: '<h2>第 2 页</h2><p>目录</p>' },
      ],
    });

    await act(async () => {
      root.render(
        createElement(OfficePreviewPane, {
          path: 'E:\\deck.pptx',
          streamPath: 'E:\\deck.pptx',
          mime: PPTX_MIME,
          fileName: 'deck.pptx',
        }),
      );
    });
    await act(async () => {});

    const html = frameHtml(container);
    expect(html).toContain('封面');
    expect(html).toContain('目录');
    const locale = useStore.getState().locale;
    expect(container.textContent).toContain(t(locale, 'doc.presentationLayoutFallback'));
    expect(container.querySelector(`[title="${t(locale, 'doc.nextPage')}"]`)).toBeNull();
    expect(container.textContent).toContain(
      tArgs(locale, 'doc.truncatedPages', { shown: 2, total: 42 }),
    );
  });

  it('renders named worksheet tabs, lazy-loads sheets and reuses cached tabs', async () => {
    mockWorkbook(NINE_NAMES);
    await act(async () => {
      root.render(createElement(OfficePreviewPane, {
        path: 'F:\\Config\\Raw\\BaseTables\\h.画质分级系统.xlsx',
        streamPath: 'F:\\Config\\Raw\\BaseTables\\h.画质分级系统.xlsx',
        mime: XLSX_MIME,
        fileName: 'h.画质分级系统.xlsx',
      }));
    });
    await act(async () => {});

    expect(previewOfficeDocument).toHaveBeenNthCalledWith(1, expect.any(String), {
      pageIndex: 1,
      maxPages: 1,
      maxRows: 500,
    });
    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-sheet-index]'));
    expect(tabs).toHaveLength(9);
    expect(tabs[0].textContent).toBe(NINE_NAMES[0]);
    expect(tabs[6].textContent).toBe(NINE_NAMES[6]);
    expect(tabs[8].textContent).toBe('MetaData');
    expect(frameHtml(container)).toContain('内容1');

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-sheet-index="7"]')!.click();
    });
    await act(async () => {});
    expect(previewOfficeDocument).toHaveBeenCalledTimes(2);
    expect(previewOfficeDocument).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ pageIndex: 7 }));
    expect(frameHtml(container)).toContain('内容7');
    expect(frameHtml(container)).not.toContain('内容1');

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-sheet-index="1"]')!.click();
    });
    expect(frameHtml(container)).toContain('内容1');

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-sheet-index="7"]')!.click();
    });
    expect(frameHtml(container)).toContain('内容7');
    expect(previewOfficeDocument).toHaveBeenCalledTimes(2);
    expect(renderPresentationPreview).not.toHaveBeenCalled();
  });

  it('ignores stale sheet responses when switching tabs quickly', async () => {
    mockWorkbook(['一', '二', '三'], { 2: 60 });
    await act(async () => {
      root.render(createElement(OfficePreviewPane, {
        path: 'E:\\book.xlsx', streamPath: 'E:\\book.xlsx', mime: XLSX_MIME, fileName: 'book.xlsx',
      }));
    });
    await act(async () => {});

    let slowClick: Promise<void> | undefined;
    await act(async () => {
      slowClick = (async () => {
        container.querySelector<HTMLButtonElement>('[data-sheet-index="2"]')!.click();
      })();
      await slowClick;
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-sheet-index="3"]')!.click();
    });
    expect(frameHtml(container)).toContain('内容3');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 90));
    });
    expect(frameHtml(container)).toContain('内容3');
    expect(frameHtml(container)).not.toContain('内容2');
  });

  it('updates an open spreadsheet from the app palette without re-reading or losing the sheet', async () => {
    const appRoot = document.documentElement;
    appRoot.style.setProperty('--bg', '#191919');
    appRoot.style.setProperty('--fg', '#d4d4d4');
    appRoot.style.colorScheme = 'dark';
    mockWorkbook(['第一表', '第二表']);
    await act(async () => {
      root.render(createElement(OfficePreviewPane, {
        path: 'E:\\book.xlsx', streamPath: 'E:\\book.xlsx', mime: XLSX_MIME, fileName: 'book.xlsx',
      }));
    });
    await act(async () => {});

    const iframe = container.querySelector('iframe')!;
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe.srcdoc).toContain('Content-Security-Policy');
    expect(iframe.srcdoc).toMatch(/script-src 'nonce-[0-9a-f]+'/);
    expect(iframe.srcdoc).toContain('--bg:#191919;');

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-sheet-index="2"]')!.click();
    });
    await act(async () => {});
    expect(iframe.srcdoc).toContain('内容2');

    await act(async () => {
      appRoot.style.setProperty('--bg', '#f6f7f9');
      appRoot.style.setProperty('--fg', '#202124');
      appRoot.style.colorScheme = 'light';
    });
    expect(iframe.srcdoc).toContain('--bg:#f6f7f9;');
    expect(iframe.srcdoc).toContain('--fg:#202124;');
    expect(iframe.srcdoc).toContain('color-scheme:light;');
    expect(iframe.srcdoc).toContain('内容2');
    expect(previewOfficeDocument).toHaveBeenCalledTimes(2);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-sheet-index="1"]')!.click();
    });
    expect(iframe.srcdoc).toContain('内容1');
    expect(previewOfficeDocument).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.bg-white')).toBeNull();
  });

  it('floats zoom and worksheet controls over the spreadsheet in floating mode', async () => {
    mockWorkbook(['工作表甲', '工作表乙']);
    await act(async () => {
      root.render(createElement(OfficePreviewPane, {
        path: 'E:\\book.xlsx', streamPath: 'E:\\book.xlsx', mime: XLSX_MIME, fileName: 'book.xlsx',
        floatingControls: true,
      }));
    });
    await act(async () => {});

    const floating = container.querySelector('[data-preview-floating-zoom="true"]')!;
    expect(floating).not.toBeNull();
    expect(floating.querySelector('output[aria-label="预览缩放比例"]')).not.toBeNull();
    expect(container.querySelector('.border-b')).toBeNull();
    expect(container.querySelectorAll('[data-sheet-index]')).toHaveLength(0);
    expect(frameHtml(container)).toContain('data-ugs-preview-scrollbar="true"');
    expect(frameHtml(container)).toContain('内容1');

    const locale = useStore.getState().locale;
    await act(async () => {
      container.querySelector<HTMLButtonElement>(`button[title="${t(locale, 'doc.nextPage')}"]`)!.click();
    });
    await act(async () => {});
    expect(frameHtml(container)).toContain('内容2');
    expect(previewOfficeDocument).toHaveBeenCalledTimes(2);
  });

  it.each([
    { ext: 'csv', mime: 'text/csv' },
    { ext: 'tsv', mime: 'text/tab-separated-values' },
    { ext: 'xls', mime: 'application/vnd.ms-excel' },
    { ext: 'xlsb', mime: 'application/vnd.ms-excel.sheet.binary.macroEnabled.12' },
    { ext: 'ods', mime: 'application/vnd.oasis.opendocument.spreadsheet' },
  ])('routes .$ext through the spreadsheet grid previewer', async ({ ext, mime }) => {
    const title = `数据表.${ext}`;
    vi.mocked(previewOfficeDocument).mockResolvedValue({
      kind: 'spreadsheet',
      pageCount: 1,
      pageTitles: [title.replace(/\.[^.]+$/, '')],
      truncated: false,
      pages: [{ index: 1, title: title.replace(/\.[^.]+$/, ''), html: '<h2>数据表</h2><table class="preview-grid"><tbody><tr><td>格子内容</td></tr></tbody></table>' }],
    });
    await act(async () => {
      root.render(createElement(OfficePreviewPane, {
        path: `E:\\${title}`, streamPath: `E:\\${title}`, mime, fileName: title,
      }));
    });
    await act(async () => {});

    expect(previewOfficeDocument).toHaveBeenCalledWith(`E:\\${title}`, expect.objectContaining({ pageIndex: 1 }));
    expect(container.querySelectorAll('[data-sheet-index]')).toHaveLength(1);
    expect(frameHtml(container)).toContain('格子内容');
    expect(frameHtml(container)).toContain('.preview-grid');
    expect(renderPresentationPreview).not.toHaveBeenCalled();
  });

  it('keeps the old content and shows an error when switching to an unreadable sheet fails', async () => {
    vi.mocked(previewOfficeDocument).mockImplementation(async (_path, opts) => {
      if (opts?.pageIndex === 2) throw new Error('第 2 张表损坏');
      return {
        kind: 'spreadsheet', pageCount: 2, pageTitles: ['好表', '坏表'], truncated: false,
        pages: [{ index: 1, title: '好表', html: '<p>正常内容</p>' }],
      };
    });
    await act(async () => {
      root.render(createElement(OfficePreviewPane, {
        path: 'E:\\book.xlsm', streamPath: 'E:\\book.xlsm',
        mime: 'application/vnd.ms-excel.sheet.macroEnabled.12', fileName: 'book.xlsm',
      }));
    });
    await act(async () => {});

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-sheet-index="2"]')!.click();
    });
    await act(async () => {});

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('第 2 张表损坏');
    expect(frameHtml(container)).toContain('正常内容');
  });
});
