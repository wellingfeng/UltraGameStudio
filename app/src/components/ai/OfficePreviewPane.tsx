import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, FileWarning, Loader2 } from 'lucide-react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { previewOfficeDocument, renderPresentationPreview, type OfficePreview, type OfficePreviewPage } from '@/lib/tauri';
import { useStore } from '@/store/useStore';
import { t, tArgs } from '@/lib/i18n';
import { isSpreadsheetPath } from './lib/filePath';
import { usePreviewTheme } from './lib/previewTheme';
import PdfPreview from './PdfPreview';
import PreviewZoomControls, { PREVIEW_FLOATING_BAR_CLASS } from './PreviewZoomControls';
import { usePreviewZoom, withPreviewInteractions } from './lib/previewZoom';
import { cn } from '@/lib/cn';

const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PPTX_MIME =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const PPT_MIME = 'application/vnd.ms-powerpoint';
// Office previews previously disabled scripts entirely. Only the injected
// interaction script is allowed; document-provided scripts remain blocked.
const OFFICE_PREVIEW_NONCE = Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');

/** Rendered inside the sandboxed preview iframe; keeps the extracted OOXML
 *  readable without pulling a stylesheet into the app bundle. */
const OFFICE_STYLE = [
  'html,body{background:var(--bg);color:var(--fg);}',
  'body{margin:0;padding:16px;box-sizing:border-box;font-family:var(--ugs-font-family);line-height:1.6;overflow-wrap:anywhere;}',
  'h2{font-size:15px;font-weight:600;margin:0 0 12px;padding-bottom:8px;border-bottom:1px solid var(--border-soft);}',
  '.preview-slide + .preview-slide{margin-top:24px;padding-top:16px;border-top:1px solid var(--border-soft);}',
  'p{margin:0 0 8px;white-space:pre-wrap;}',
  'table{border-collapse:collapse;font-size:12px;max-width:100%;}',
  'td,th{border:1px solid var(--border);padding:4px 8px;vertical-align:top;}',
  'th{background:var(--panel-2);}',
  'th.preview-row-number{color:var(--fg-faint);text-align:right;font-weight:400;width:44px;}',
  '.preview-empty{color:var(--fg-faint);font-size:12px;}',
  'a{color:var(--accent);}',
  'blockquote{margin-left:0;padding-left:12px;border-left:3px solid var(--border);}',
  'img{max-width:100%;height:auto;}',
  'pre{overflow:auto;padding:12px;background:var(--panel-2);}',
  'hr{border:0;border-top:1px solid var(--border-soft);}',
  '.preview-grid{border-collapse:separate;border-spacing:0;font-size:12px;max-width:none;width:max-content;min-width:100%;line-height:1.45;}',
  '.preview-grid th,.preview-grid td{border:0;border-right:1px solid var(--border);border-bottom:1px solid var(--border);padding:4px 8px;vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere;min-width:72px;max-width:360px;}',
  '.preview-grid thead th{position:sticky;top:0;z-index:2;background:var(--panel-2);font-weight:600;text-align:center;min-width:64px;padding:4px 8px;}',
  '.preview-grid th.preview-row-number{position:sticky;left:0;z-index:1;background:var(--panel-2);color:var(--fg-faint);text-align:right;font-weight:400;min-width:44px;width:44px;max-width:64px;font-variant-numeric:tabular-nums;user-select:none;}',
  '.preview-grid thead th.preview-corner{z-index:3;left:0;min-width:44px;}',
  '.preview-grid td.num{text-align:right;font-variant-numeric:tabular-nums;}',
  '.preview-grid td.err{color:#e5534b;}',
  '.preview-grid td.formula{color:var(--fg-faint);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;}',
].join('');

type OfficeState =
  | { status: 'loading' }
  | { status: 'docx'; html: string }
  | { status: 'presentation'; pdfPath: string }
  | { status: 'paged'; preview: OfficePreview; layoutError?: string }
  | { status: 'error'; message: string };

type PaneProps = {
  path: string;
  streamPath?: string | null;
  mime: string;
  fileName: string;
  floatingControls?: boolean;
};

function wrapOfficeHtml(body: string, theme: string): string {
  return withPreviewInteractions(`<!doctype html><html><head><meta charset="utf-8"><style>${theme}${OFFICE_STYLE}</style></head><body>${body}</body></html>`, { scriptNonce: OFFICE_PREVIEW_NONCE });
}

function ErrorCard({ message }: { message: string }) {
  const locale = useStore((s) => s.locale);
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <div className="max-w-md rounded-md border border-status-error/40 bg-status-error/10 p-4 text-sm leading-relaxed text-fg-dim">
        <div className="mb-2 flex items-center gap-2 font-medium text-status-error">
          <FileWarning size={16} />
          {t(locale, 'doc.cannotRender')}
        </div>
        {message}
      </div>
    </div>
  );
}

function sheetDisplayName(index: number, titles: string[], page?: OfficePreviewPage | null): string {
  return titles[index - 1] || page?.title || `工作表 ${index}`;
}

function applyPreviewTitles(
  preview: OfficePreview,
  prevTitles: string[],
  minCount: number,
): string[] {
  const count = Math.max(preview.pageCount || 0, preview.pageTitles?.length ?? 0, prevTitles.length, minCount);
  if (count <= 0) return [];
  return Array.from({ length: count }, (_, i) => {
    const next = preview.pageTitles?.[i];
    if (next) return next;
    const fromPage = preview.pages.find((p) => p.index === i + 1)?.title;
    return fromPage || prevTitles[i] || `工作表 ${i + 1}`;
  });
}

function SpreadsheetPreviewView({
  path,
  streamPath,
  fileName,
  floatingControls = false,
}: PaneProps) {
  const locale = useStore((s) => s.locale);
  const theme = usePreviewTheme();
  const source = streamPath || path;
  const { zoom, setZoom, frameRef, onFrameLoad } = usePreviewZoom(source);

  const cacheRef = useRef<Map<number, OfficePreviewPage>>(new Map());
  const requestSeqRef = useRef(0);
  const [activeSheet, setActiveSheet] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [pageTitles, setPageTitles] = useState<string[]>([]);
  const [currentPage, setCurrentPage] = useState<OfficePreviewPage | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [sheetLoading, setSheetLoading] = useState(false);
  const [initialError, setInitialError] = useState<string | null>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    cacheRef.current.clear();
    requestSeqRef.current += 1;
    setActiveSheet(1);
    setPageCount(1);
    setPageTitles([]);
    setCurrentPage(null);
    setInitialError(null);
    setSheetError(null);
    setInitialLoading(true);
    setSheetLoading(false);

    previewOfficeDocument(source, { pageIndex: 1, maxPages: 1, maxRows: 500 })
      .then((preview) => {
        if (disposed) return;
        for (const page of preview.pages) cacheRef.current.set(page.index, page);
        const first = preview.pages.find((p) => p.index === 1) ?? preview.pages[0] ?? null;
        const count = Math.max(preview.pageCount || 0, preview.pages.length, 1);
        setPageCount(count);
        setPageTitles(applyPreviewTitles(preview, [], count));
        setCurrentPage(first);
        setActiveSheet(first?.index ?? 1);
        setInitialLoading(false);
      })
      .catch((err: unknown) => {
        if (disposed) return;
        setInitialError(err instanceof Error ? err.message : String(err));
        setInitialLoading(false);
      });

    return () => {
      disposed = true;
      requestSeqRef.current += 1;
    };
  }, [source]);

  const selectSheet = useCallback((index: number) => {
    if (!Number.isInteger(index) || index < 1) return;
    setSheetError(null);
    const cached = cacheRef.current.get(index);
    if (cached) {
      requestSeqRef.current += 1;
      setCurrentPage(cached);
      setActiveSheet(cached.index);
      setSheetLoading(false);
      return;
    }

    const seq = ++requestSeqRef.current;
    setSheetLoading(true);
    previewOfficeDocument(source, { pageIndex: index, maxPages: 1, maxRows: 500 })
      .then((preview) => {
        if (seq !== requestSeqRef.current) return;
        for (const page of preview.pages) cacheRef.current.set(page.index, page);
        const target = preview.pages.find((p) => p.index === index) ?? preview.pages[0] ?? null;
        if (preview.pageCount > 0) setPageCount(preview.pageCount);
        setPageTitles((prev) => applyPreviewTitles(preview, prev, target ? target.index : index));
        if (target) {
          setCurrentPage(target);
          setActiveSheet(target.index);
        }
        setSheetLoading(false);
      })
      .catch((err: unknown) => {
        if (seq !== requestSeqRef.current) return;
        setSheetError(err instanceof Error ? err.message : String(err));
        setSheetLoading(false);
      });
  }, [source]);

  const frameHtml = useMemo(
    () => wrapOfficeHtml(currentPage?.html ?? '', theme),
    [currentPage?.html, theme],
  );

  if (initialLoading) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-fg-dim">
        <Loader2 size={16} className="animate-spin text-accent" />
        {t(locale, 'doc.rendering')}
      </div>
    );
  }

  if (initialError && !currentPage) {
    return <ErrorCard message={initialError} />;
  }

  const tabCount = Math.max(pageCount, pageTitles.length, 1);
  const tabIndexes = Array.from({ length: tabCount }, (_, i) => i + 1);
  const activeTitle = sheetDisplayName(activeSheet, pageTitles, currentPage);
  const floatNavBtn =
    'flex h-6 w-6 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-35';

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-bg">
      {!floatingControls && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border-soft bg-panel px-2 py-1 text-xs text-fg-dim">
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {tabIndexes.map((index) => {
              const name = sheetDisplayName(index, pageTitles, index === activeSheet ? currentPage : undefined);
              const active = index === activeSheet;
              return (
                <button
                  key={index}
                  type="button"
                  data-sheet-index={index}
                  title={name}
                  aria-pressed={active}
                  onClick={() => selectSheet(index)}
                  className={cn(
                    'whitespace-nowrap rounded px-2 py-1 transition-colors',
                    active
                      ? 'bg-panel-2 font-medium text-fg'
                      : 'text-fg-dim hover:bg-panel-2/60 hover:text-fg',
                  )}
                >
                  {name}
                </button>
              );
            })}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {sheetLoading && <Loader2 size={13} className="animate-spin text-accent" />}
            <PreviewZoomControls zoom={zoom} onZoom={setZoom} />
          </div>
        </div>
      )}

      {sheetError && (floatingControls ? (
        <div role="alert" className="absolute left-3 top-3 z-20 max-w-[70%] truncate rounded-full bg-black/70 px-2.5 py-1 text-[11px] text-red-200">
          {sheetError}
        </div>
      ) : (
        <div role="alert" className="shrink-0 bg-status-error/10 px-3 py-1.5 text-xs text-status-error">
          {sheetError}
        </div>
      ))}

      <iframe
        ref={frameRef}
        onLoad={onFrameLoad}
        title={`${fileName} · ${activeTitle}`}
        sandbox="allow-scripts"
        srcDoc={frameHtml}
        className="min-h-0 flex-1 border-0 bg-bg"
      />

      {floatingControls && (
        <div data-preview-floating-zoom="true" className={cn(PREVIEW_FLOATING_BAR_CLASS, 'gap-2 px-2.5')} onClick={(event) => event.stopPropagation()}>
          <PreviewZoomControls zoom={zoom} onZoom={setZoom} floating />
          <button
            type="button"
            className={floatNavBtn}
            onClick={() => selectSheet(activeSheet - 1)}
            disabled={activeSheet <= 1}
            title={t(locale, 'doc.prevPage')}
            aria-label={t(locale, 'doc.prevPage')}
          >
            <ChevronLeft size={13} />
          </button>
          <select
            aria-label="工作表"
            value={activeSheet}
            onChange={(event) => selectSheet(Number(event.target.value))}
            className="max-w-48 truncate rounded bg-white/10 px-1.5 py-0.5 text-[11px] text-white outline-none"
          >
            {tabIndexes.map((index) => (
              <option key={index} value={index} className="bg-neutral-900 text-white">
                {sheetDisplayName(index, pageTitles, index === activeSheet ? currentPage : undefined)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={floatNavBtn}
            onClick={() => selectSheet(activeSheet + 1)}
            disabled={activeSheet >= tabCount}
            title={t(locale, 'doc.nextPage')}
            aria-label={t(locale, 'doc.nextPage')}
          >
            <ChevronRight size={13} />
          </button>
          {sheetLoading && <Loader2 size={12} className="animate-spin text-white/80" />}
        </div>
      )}
    </div>
  );
}

export default function OfficePreviewPane(props: PaneProps) {
  if (isSpreadsheetPath(props.fileName) || isSpreadsheetPath(props.path)) {
    return <SpreadsheetPreviewView {...props} />;
  }
  return <OfficeDocumentPreviewPane {...props} />;
}

function OfficeDocumentPreviewPane({
  path,
  streamPath,
  mime,
  fileName,
  floatingControls = false,
}: PaneProps) {
  const locale = useStore((s) => s.locale);
  const theme = usePreviewTheme();
  const [state, setState] = useState<OfficeState>({ status: 'loading' });
  const [pageNumber, setPageNumber] = useState(1);
  const { zoom, setZoom, frameRef, onFrameLoad } = usePreviewZoom(path);

  useEffect(() => {
    let disposed = false;
    setState({ status: 'loading' });
    setPageNumber(1);

    if (mime === DOCX_MIME) {
      const source = streamPath ? convertFileSrc(streamPath) : null;
      if (!source) {
        setState({ status: 'error', message: t(locale, 'doc.decodeFailed') });
        return;
      }
      void fetch(source)
        .then((response) => {
          if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
          }
          return response.arrayBuffer();
        })
        .then((buffer) => import('mammoth/mammoth.browser').then((mammoth) =>
          mammoth.convertToHtml({ arrayBuffer: buffer }),
        ))
        .then((result) => {
          if (!disposed) setState({ status: 'docx', html: result.value });
        })
        .catch((err: unknown) => {
          if (!disposed) {
            setState({
              status: 'error',
              message: err instanceof Error ? err.message : String(err),
            });
          }
        });
      return () => {
        disposed = true;
      };
    }

    const source = streamPath || path;
    const readPreview = async (): Promise<OfficeState> => {
      if (mime === PPT_MIME || mime === PPTX_MIME) {
        try {
          return { status: 'presentation', pdfPath: await renderPresentationPreview(source) };
        } catch (err) {
          if (mime === PPT_MIME || disposed) throw err;
          return {
            status: 'paged',
            preview: await previewOfficeDocument(source),
            layoutError: err instanceof Error ? err.message : String(err),
          };
        }
      }
      return { status: 'paged', preview: await previewOfficeDocument(source) };
    };

    void readPreview()
      .then((previewState) => {
        if (!disposed) setState(previewState);
      })
      .catch((err: unknown) => {
        if (!disposed) {
          setState({
            status: 'error',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      });
    return () => {
      disposed = true;
    };
  }, [locale, mime, path, streamPath]);

  if (state.status === 'loading') {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-fg-dim">
        <Loader2 size={16} className="animate-spin text-accent" />
        {t(locale, 'doc.rendering')}
      </div>
    );
  }

  if (state.status === 'error') {
    return <ErrorCard message={state.message} />;
  }

  if (state.status === 'docx') {
    return (
      <div className="relative flex min-h-0 flex-1 flex-col bg-bg">
        {!floatingControls && (
          <div className="flex shrink-0 justify-end border-b border-border-soft bg-panel px-3 py-1.5"><PreviewZoomControls zoom={zoom} onZoom={setZoom} /></div>
        )}
        <iframe
          ref={frameRef}
          onLoad={onFrameLoad}
          title={fileName}
          sandbox="allow-scripts"
          srcDoc={wrapOfficeHtml(state.html, theme)}
          className="min-h-0 flex-1 border-0 bg-bg"
        />
        {floatingControls && (
          <div data-preview-floating-zoom="true" className={PREVIEW_FLOATING_BAR_CLASS} onClick={(event) => event.stopPropagation()}>
            <PreviewZoomControls zoom={zoom} onZoom={setZoom} floating />
          </div>
        )}
      </div>
    );
  }

  if (state.status === 'presentation') {
    return <PdfPreview url={convertFileSrc(state.pdfPath)} floatingControls={floatingControls} />;
  }

  const { preview, layoutError } = state;
  const isSlides = preview.kind === 'pptx';
  const total = Math.max(1, preview.pages.length);
  const current = preview.pages[Math.min(pageNumber, total) - 1];
  const html = isSlides
    ? preview.pages.map((page) => `<section class="preview-slide">${page.html}</section>`).join('')
    : current?.html ?? '';
  const navButton = floatingControls
    ? 'flex h-6 w-6 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-35'
    : 'flex h-6 w-6 items-center justify-center rounded border border-border text-fg-dim transition-colors hover:text-fg disabled:cursor-not-allowed disabled:opacity-40';
  const pageControls = !isSlides && (
    <>
      <button
        type="button"
        className={navButton}
        onClick={() => setPageNumber((value) => Math.max(1, value - 1))}
        disabled={pageNumber <= 1}
        title={t(locale, 'doc.prevPage')}
        aria-label={t(locale, 'doc.prevPage')}
      >
        <ChevronLeft size={13} />
      </button>
      <span className={`font-mono tabular-nums${floatingControls ? ' text-[11px] text-white/85' : ''}`}>
        {tArgs(locale, 'doc.pageOf', { current: pageNumber, total })}
      </span>
      <button
        type="button"
        className={navButton}
        onClick={() => setPageNumber((value) => Math.min(total, value + 1))}
        disabled={pageNumber >= total}
        title={t(locale, 'doc.nextPage')}
        aria-label={t(locale, 'doc.nextPage')}
      >
        <ChevronRight size={13} />
      </button>
    </>
  );

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-bg">
      {layoutError !== undefined && (floatingControls ? (
        <div role="status" title={layoutError} className="absolute left-3 top-3 z-20 max-w-[55%] truncate rounded-full bg-black/60 px-2.5 py-1 text-[11px] text-white/85 backdrop-blur-md">
          {t(locale, 'doc.presentationLayoutFallback')}
        </div>
      ) : (
        <div role="status" title={layoutError} className="shrink-0 border-b border-border-soft px-3 py-1.5 text-xs text-fg-dim">
          {t(locale, 'doc.presentationLayoutFallback')}
        </div>
      ))}
      {floatingControls ? (
        <div data-preview-floating-zoom="true" className={cn(PREVIEW_FLOATING_BAR_CLASS, 'gap-2 px-2.5')} onClick={(event) => event.stopPropagation()}>
          <PreviewZoomControls zoom={zoom} onZoom={setZoom} floating />
          {pageControls}
          {preview.truncated && (
            <span className="text-[11px] text-white/60">
              {tArgs(locale, 'doc.truncatedPages', { shown: preview.pages.length, total: preview.pageCount })}
            </span>
          )}
        </div>
      ) : (
        <div className="flex shrink-0 items-center justify-center gap-3 border-b border-border-soft bg-panel px-3 py-1.5 text-xs text-fg-dim">
          <PreviewZoomControls zoom={zoom} onZoom={setZoom} />
          {pageControls}
          {preview.truncated && (
            <span className="text-fg-faint">
              {tArgs(locale, 'doc.truncatedPages', {
                shown: preview.pages.length,
                total: preview.pageCount,
              })}
            </span>
          )}
        </div>
      )}
      <iframe
        ref={frameRef}
        onLoad={onFrameLoad}
        title={isSlides ? fileName : `${fileName} · ${current?.index ?? 1}`}
        sandbox="allow-scripts"
        srcDoc={wrapOfficeHtml(html, theme)}
        className="min-h-0 flex-1 border-0 bg-bg"
      />
    </div>
  );
}
