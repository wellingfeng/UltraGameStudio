import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Code2,
  ExternalLink,
  FileText,
  FileWarning,
  FolderOpen,
  Globe2,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Minimize2,
  PanelRight,
  Scan,
  Video,
  X,
} from 'lucide-react';
import { convertFileSrc } from '@tauri-apps/api/core';
import PreviewFloatingTools from '@/components/floatingTools/PreviewFloatingTools';
import { useMainSurface } from '@/components/MainSurface';
import { fileSource, registerVisibleSource } from '@/components/temporaryChat/context';
import {
  openLocalPath,
  previewLocalFile,
  type LocalFilePreview,
  type WorkspaceChangeFile,
  type WorkspaceChangeLine,
  type WorkspaceChangeLineKind,
} from '@/lib/tauri';
import { useFilePreviewTabs } from '@/store/filePreviewTabs';
import { cn } from '@/lib/cn';
import { createObjectUrlFromBase64, revokeObjectUrl } from '@/lib/objectUrl';
import { readWorkspaceFileDiffOnDemand } from '@/lib/scanHost';
import { useResizableWidth } from '@/lib/useResizableWidth';
import {
  displayFileRefPath,
  isImageFileRef,
  isSpreadsheetPath,
  parentDirectoryPath,
  type FileRef,
} from './lib/filePath';
import { highlightCode } from './lib/highlight';
import Markdown from './Markdown';
import type { OpenFileFn } from './FileChip';
import OfficePreviewPane from './OfficePreviewPane';
import HtmlPreviewPane from './HtmlPreviewPane';
import PdfPreview from './PdfPreview';
import CopyButton from './CopyButton';
import { directImagePreviewSource } from './lib/imagePreview';
import ImagePreviewPane from './ImagePreviewPane';
import ModelViewer from './ModelViewer';
import PreviewZoomControls, { PREVIEW_FLOATING_BAR_CLASS } from './PreviewZoomControls';
import { useCtrlWheelZoom, usePreviewZoom } from './lib/previewZoom';
import { attachAutoHideScroll } from '@/hooks/useAutoHideScroll';
import { isPreviewableModelPath } from './lib/modelLink';
import {
  openFilePreviewMode,
  useFilePreviewLightbox,
  type FilePreviewMode,
} from '@/store/filePreviewLightbox';

type PreviewState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; file: LocalFilePreview }
  | { status: 'error'; message: string };

type DiffState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; diff: WorkspaceChangeFile | null }
  | { status: 'error'; message: string };

const HTML_PREVIEW_EXT = new Set(['html', 'htm', 'xhtml', 'xht', 'shtml', 'hta']);
const MARKDOWN_PREVIEW_EXT = new Set([
  'md',
  'mdx',
  'markdown',
  'mkd',
  'mkdn',
  'mdown',
  'mdwn',
  'mdtxt',
  'mdtext',
  'rmd',
  'qmd',
]);

type TextPreviewMode = 'code' | 'html' | 'markdown';
type FilePreviewDrawerVariant = 'overlay' | 'embedded' | 'main' | 'browser' | 'lightbox';

export interface FilePreviewCustomContent {
  label: string;
  path?: string;
  meta?: string;
  children: ReactNode;
}

export const FILE_PREVIEW_DRAWER_LAYOUT_EVENT =
  'ugs:file-preview-drawer-layout';

export interface FilePreviewDrawerLayoutDetail {
  id: string;
  open: boolean;
  width: number;
  expanded: boolean;
}

const FILE_PREVIEW_DEFAULT_WIDTH = 760;
const FILE_PREVIEW_MIN_WIDTH = 360;
const FILE_PREVIEW_MAX_WIDTH = 1280;
// Keep preview entries in place until their click switches the file; closing
// on pointerdown would reflow the chat before pointerup reaches the entry.
const FILE_PREVIEW_OUTSIDE_POINTER_IGNORE_SELECTOR =
  '[data-file-preview-ignore-outside-pointer="true"], ' +
  '[data-file-preview-trigger="true"]:not(:disabled)';

function publishFilePreviewDrawerLayout(
  detail: FilePreviewDrawerLayoutDetail,
): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<FilePreviewDrawerLayoutDetail>(
      FILE_PREVIEW_DRAWER_LAYOUT_EVENT,
      { detail },
    ),
  );
}

function filePreviewMaxWidth(): number {
  if (typeof window === 'undefined') return FILE_PREVIEW_MAX_WIDTH;
  return Math.max(
    FILE_PREVIEW_MIN_WIDTH,
    Math.min(FILE_PREVIEW_MAX_WIDTH, window.innerWidth - 48),
  );
}

function filePreviewDefaultWidth(): number {
  return Math.min(FILE_PREVIEW_DEFAULT_WIDTH, filePreviewMaxWidth());
}

function shouldIgnoreOutsidePointer(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest(FILE_PREVIEW_OUTSIDE_POINTER_IGNORE_SELECTOR) !== null
  );
}

function extensionFromPath(path: string): string {
  const clean = path.split(/[?#]/, 1)[0] ?? path;
  const base = clean.replace(/[\\/]+$/, '');
  const dot = base.lastIndexOf('.');
  if (dot === -1 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

function languageFromPath(path: string): string {
  const ext = extensionFromPath(path);
  if (ext === 'ts' || ext === 'tsx' || ext === 'mts' || ext === 'cts') return 'typescript';
  if (ext === 'js' || ext === 'jsx' || ext === 'mjs' || ext === 'cjs') return 'javascript';
  if (ext === 'json' || ext === 'jsonc' || ext === 'json5') return 'json';
  if (ext === 'css' || ext === 'scss' || ext === 'sass' || ext === 'less') return 'css';
  if (ext === 'html' || ext === 'htm' || ext === 'xml' || ext === 'svg' || ext === 'vue') {
    return 'xml';
  }
  if (MARKDOWN_PREVIEW_EXT.has(ext)) return 'markdown';
  if (ext === 'yml' || ext === 'yaml') return 'yaml';
  if (ext === 'py' || ext === 'pyw' || ext === 'pyi') return 'python';
  if (ext === 'rs') return 'rust';
  if (ext === 'sh' || ext === 'bash' || ext === 'zsh') return 'bash';
  if (ext === 'ps1' || ext === 'psm1' || ext === 'psd1') return 'powershell';
  if (ext === 'bat' || ext === 'cmd') return 'dos';
  if (ext === 'c' || ext === 'h') return 'c';
  if (ext === 'cc' || ext === 'cpp' || ext === 'cxx' || ext === 'hpp' || ext === 'hh') {
    return 'cpp';
  }
  if (ext === 'cs') return 'csharp';
  if (ext === 'glsl' || ext === 'vert' || ext === 'frag') return 'glsl';
  if (ext === 'hlsl' || ext === 'fx' || ext === 'fxh' || ext === 'usf' || ext === 'ush') {
    return 'hlsl';
  }
  if (ext === 'diff' || ext === 'patch' || ext === 'rej') return 'diff';
  return 'plaintext';
}

function textPreviewModeFromPath(path: string, mime?: string | null): TextPreviewMode {
  const normalizedMime = (mime ?? '').toLowerCase();
  const ext = extensionFromPath(path);
  if (normalizedMime.includes('html') || HTML_PREVIEW_EXT.has(ext)) return 'html';
  if (normalizedMime.includes('markdown') || MARKDOWN_PREVIEW_EXT.has(ext)) {
    return 'markdown';
  }
  return 'code';
}

export { rewriteLocalAssetsInHtml } from './lib/localHtmlAssets';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message === 'NO_BACKEND') {
    return '当前浏览器模式不能读取本机文件。请使用桌面端预览。';
  }
  return err instanceof Error ? err.message : String(err);
}

function useBase64ObjectUrl(
  base64: string | null | undefined,
  mime: string | null | undefined,
): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    setUrl(null);
    if (!base64 || !mime) return;

    let disposed = false;
    let createdUrl: string | null = null;
    let timer: number | null = null;

    const createUrl = async () => {
      try {
        const nextUrl = await createObjectUrlFromBase64(base64, mime);
        if (disposed) {
          revokeObjectUrl(nextUrl);
          return;
        }
        createdUrl = nextUrl;
        setUrl(createdUrl);
      } catch {
        if (!disposed) setUrl(`data:${mime};base64,${base64}`);
      }
    };

    timer = window.setTimeout(() => {
      void createUrl();
    }, 0);

    return () => {
      disposed = true;
      if (timer !== null) window.clearTimeout(timer);
      revokeObjectUrl(createdUrl);
    };
  }, [base64, mime]);

  return url;
}

type DiffLineTone = 'added' | 'deleted' | 'replacedAdded' | 'replacedDeleted';

interface DiffPreviewRow {
  key: string;
  text: string;
  newLine: number | null;
  oldLine: number | null;
  anchorLine: number;
  tone: DiffLineTone | null;
  marker: string;
  virtual: boolean;
}

function splitPreviewLines(text: string): string[] {
  if (text.length === 0) return [''];
  const lines = text.split(/\r\n|\r|\n/);
  if (/[ \t]*\r?\n$/.test(text) && lines.length > 1) lines.pop();
  return lines.length > 0 ? lines : [''];
}

function isAddedDiffKind(kind: WorkspaceChangeLineKind): boolean {
  return kind === 'added' || kind === 'replacedAdded';
}

function isDeletedDiffKind(kind: WorkspaceChangeLineKind): boolean {
  return kind === 'deleted' || kind === 'replacedDeleted';
}

function clampLine(line: number, totalLines: number): number {
  return Math.max(1, Math.min(Math.max(1, totalLines + 1), line));
}

function deletedAnchorLine(
  diffLines: WorkspaceChangeLine[],
  index: number,
  totalLines: number,
): number {
  for (let next = index + 1; next < diffLines.length; next += 1) {
    const newLine = diffLines[next]?.newLine;
    if (typeof newLine === 'number' && newLine > 0) {
      return clampLine(newLine, totalLines);
    }
  }
  for (let previous = index - 1; previous >= 0; previous -= 1) {
    const newLine = diffLines[previous]?.newLine;
    if (typeof newLine === 'number' && newLine > 0) {
      return clampLine(newLine + 1, totalLines);
    }
  }
  const oldLine = diffLines[index]?.oldLine;
  return clampLine(typeof oldLine === 'number' && oldLine > 0 ? oldLine : 1, totalLines);
}

function buildDiffPreviewRows(text: string, diff: WorkspaceChangeFile | null): DiffPreviewRow[] {
  const lines = splitPreviewLines(text);
  const totalLines = lines.length;
  const currentLineKinds = new Map<number, DiffLineTone>();
  const deletedBefore = new Map<number, WorkspaceChangeLine[]>();

  for (let index = 0; index < (diff?.lines.length ?? 0); index += 1) {
    const line = diff?.lines[index];
    if (!line) continue;
    if (isAddedDiffKind(line.kind) && typeof line.newLine === 'number') {
      currentLineKinds.set(line.newLine, line.kind);
    } else if (isDeletedDiffKind(line.kind)) {
      const anchor = deletedAnchorLine(diff?.lines ?? [], index, totalLines);
      const bucket = deletedBefore.get(anchor) ?? [];
      bucket.push(line);
      deletedBefore.set(anchor, bucket);
    }
  }

  const rows: DiffPreviewRow[] = [];
  for (let lineNo = 1; lineNo <= totalLines + 1; lineNo += 1) {
    const deleted = deletedBefore.get(lineNo) ?? [];
    for (let index = 0; index < deleted.length; index += 1) {
      const line = deleted[index];
      rows.push({
        key: `deleted:${line.oldLine ?? lineNo}:${index}:${line.content}`,
        text: line.content,
        newLine: null,
        oldLine: line.oldLine ?? null,
        anchorLine: lineNo,
        tone: line.kind,
        marker: '-',
        virtual: true,
      });
    }

    if (lineNo > totalLines) continue;
    const tone = currentLineKinds.get(lineNo) ?? null;
    rows.push({
      key: `line:${lineNo}`,
      text: lines[lineNo - 1] ?? '',
      newLine: lineNo,
      oldLine: null,
      anchorLine: lineNo,
      tone,
      marker: tone ? '+' : '',
      virtual: false,
    });
  }

  return rows;
}

function minimapTop(line: number, totalLines: number): string {
  if (totalLines <= 1) return '0%';
  const top = ((Math.max(1, Math.min(totalLines, line)) - 1) / (totalLines - 1)) * 100;
  return `${top.toFixed(3)}%`;
}

const DIFF_OVERSCAN_ROWS = 60;
const DIFF_FALLBACK_VIEWPORT_HEIGHT = 720;
const DIFF_DEFAULT_CSS_ROW_HEIGHT = 18.1;

function diffRangeForScroll(
  totalRows: number,
  scrollTop: number,
  clientHeight: number,
  cssRowHeight: number,
  zoom: number,
): { start: number; end: number } {
  const visualRowHeight = Math.max(1, cssRowHeight * (zoom > 0 ? zoom : 1));
  const firstVisible = Math.max(0, Math.floor(Math.max(0, scrollTop) / visualRowHeight));
  const viewportRows = Math.max(
    20,
    Math.ceil(
      (clientHeight > 0 ? clientHeight : DIFF_FALLBACK_VIEWPORT_HEIGHT) / visualRowHeight,
    ),
  );
  return {
    start: Math.max(0, firstVisible - DIFF_OVERSCAN_ROWS),
    end: Math.min(totalRows, firstVisible + viewportRows + DIFF_OVERSCAN_ROWS),
  };
}

function findDiffRowIndexForLine(rows: DiffPreviewRow[], line: number): number {
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row.virtual && row.newLine === line) return i;
  }
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i].anchorLine === line) return i;
  }
  return -1;
}

function DiffCodePreview({
  filePath,
  text,
  diff,
  language,
  zoom,
  onZoom,
  targetStartLine,
  targetEndLine,
  jumpKey,
  bottomPadding,
}: {
  filePath: string;
  text: string;
  diff: WorkspaceChangeFile | null;
  language: string;
  zoom: number;
  onZoom: (value: number) => void;
  targetStartLine?: number;
  targetEndLine?: number;
  jumpKey?: number;
  bottomPadding?: string;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollLineRef = useRef<number | null>(null);
  useCtrlWheelZoom(scrollRef, zoom, onZoom);
  useEffect(() => {
    const element = scrollRef.current;
    if (element) return attachAutoHideScroll(element, 700, 20, 'both');
  }, []);
  const rows = useMemo(() => buildDiffPreviewRows(text, diff), [diff, text]);
  const totalLines = useMemo(() => splitPreviewLines(text).length, [text]);
  const lineNumberWidth = Math.max(3, String(totalLines).length + 1);
  const markers = useMemo(() => rows.filter((row) => row.tone), [rows]);
  const targetRange = useMemo(() => {
    if (!targetStartLine || targetStartLine < 1 || totalLines < 1) return null;
    const start = Math.min(targetStartLine, totalLines);
    const rawEnd =
      targetEndLine && targetEndLine >= targetStartLine ? targetEndLine : targetStartLine;
    const end = Math.min(rawEnd, totalLines);
    return { start, end };
  }, [targetEndLine, targetStartLine, totalLines]);

  const [rowCssHeight, setRowCssHeight] = useState(DIFF_DEFAULT_CSS_ROW_HEIGHT);
  const [range, setRange] = useState(() => {
    if (targetStartLine && targetStartLine > 0) {
      const approx = Math.min(rows.length, targetStartLine - 1);
      return {
        start: Math.max(0, approx - DIFF_OVERSCAN_ROWS),
        end: Math.min(rows.length, approx + 120),
      };
    }
    return { start: 0, end: Math.min(rows.length, 180) };
  });

  const renderedRows = useMemo(
    () =>
      rows.slice(range.start, range.end).map((row) => {
        const highlighted = highlightCode(row.text, language);
        return { ...row, html: highlighted.html || ' ', highlightClass: highlighted.className };
      }),
    [language, range.end, range.start, rows],
  );

  const syncRangeFromScroll = useCallback(() => {
    const root = scrollRef.current;
    if (!root) return;
    const next = diffRangeForScroll(rows.length, root.scrollTop, root.clientHeight, rowCssHeight, zoom);
    setRange((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
  }, [rowCssHeight, rows.length, zoom]);

  useEffect(() => {
    syncRangeFromScroll();
  }, [filePath, syncRangeFromScroll]);

  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    root.addEventListener('scroll', syncRangeFromScroll, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => syncRangeFromScroll());
      observer.observe(root);
    }
    return () => {
      root.removeEventListener('scroll', syncRangeFromScroll);
      observer?.disconnect();
    };
  }, [syncRangeFromScroll]);

  useLayoutEffect(() => {
    const firstRow = scrollRef.current?.querySelector<HTMLElement>('.ai-file-preview-diff__line');
    const rectHeight = firstRow?.getBoundingClientRect().height ?? 0;
    if (rectHeight > 0 && zoom > 0) {
      const measured = rectHeight / zoom;
      setRowCssHeight((prev) => (Math.abs(prev - measured) > 0.05 ? measured : prev));
    }
  }, [language, range.end, range.start, zoom]);

  const tryScrollTargetIntoView = useCallback((line: number): boolean => {
    const root = scrollRef.current;
    if (!root) return false;
    const target = root.querySelector<HTMLElement>(
      `[data-vcs-line="${line}"], [data-vcs-anchor="${line}"]`,
    );
    if (!target) return false;
    target.scrollIntoView?.({ block: 'center', inline: 'nearest' });
    return true;
  }, []);

  const scrollToLine = useCallback((line: number) => {
    const root = scrollRef.current;
    if (!root || rows.length === 0) return;
    const idx = findDiffRowIndexForLine(rows, line);
    if (idx < 0) return;
    pendingScrollLineRef.current = line;
    const visualRowHeight = Math.max(1, rowCssHeight * (zoom > 0 ? zoom : 1));
    const viewportH = root.clientHeight > 0 ? root.clientHeight : DIFF_FALLBACK_VIEWPORT_HEIGHT;
    const desiredTop = Math.max(0, idx * visualRowHeight - Math.max(0, (viewportH - visualRowHeight) / 2));
    root.scrollTop = desiredTop;
    setRange(diffRangeForScroll(rows.length, desiredTop, viewportH, rowCssHeight, zoom));
    if (tryScrollTargetIntoView(line)) {
      pendingScrollLineRef.current = null;
    }
  }, [rowCssHeight, rows, tryScrollTargetIntoView, zoom]);

  useEffect(() => {
    const pending = pendingScrollLineRef.current;
    if (pending !== null && tryScrollTargetIntoView(pending)) {
      pendingScrollLineRef.current = null;
    }
  });

  useEffect(() => {
    if (!targetRange) return;
    scrollToLine(targetRange.start);
  }, [filePath, jumpKey, scrollToLine, targetRange?.end, targetRange?.start]);

  return (
    <div className="ai-file-preview-diff">
      <div
        ref={scrollRef}
        className="ai-file-preview-diff__scroll"
        style={bottomPadding ? { paddingBottom: bottomPadding } : undefined}
        tabIndex={0}
      >
        <div
          className="ai-file-preview-diff__code"
          style={{ '--line-number-width': `${lineNumberWidth}ch`, zoom } as CSSProperties}
        >
          {range.start > 0 && (
            <div
              className="ai-file-preview-diff__spacer"
              aria-hidden="true"
              style={{ height: `${range.start * rowCssHeight}px` }}
            />
          )}
          {renderedRows.map((row) => {
            const isTargetLine =
              !row.virtual &&
              row.newLine !== null &&
              targetRange !== null &&
              row.newLine >= targetRange.start &&
              row.newLine <= targetRange.end;
            return (
              <div
                key={row.key}
                data-vcs-line={row.newLine ?? undefined}
                data-vcs-anchor={row.anchorLine}
                data-vcs-kind={row.tone ?? undefined}
                data-target-line={isTargetLine ? 'true' : undefined}
                className={
                  'ai-file-preview-diff__line' +
                  (row.tone ? ` ai-file-preview-diff__line--${row.tone}` : '') +
                  (row.virtual ? ' ai-file-preview-diff__line--virtual' : '') +
                  (isTargetLine ? ' ai-file-preview-diff__line--target' : '')
                }
              >
                <span className="ai-file-preview-diff__line-no">
                  {row.virtual ? row.oldLine ?? '' : row.newLine}
                </span>
                <span className="ai-file-preview-diff__marker">{row.marker}</span>
                <code
                  className={`ai-file-preview-diff__text ${row.highlightClass}`}
                  dangerouslySetInnerHTML={{ __html: row.html }}
                />
              </div>
            );
          })}
          {range.end < rows.length && (
            <div
              className="ai-file-preview-diff__spacer"
              aria-hidden="true"
              style={{ height: `${(rows.length - range.end) * rowCssHeight}px` }}
            />
          )}
        </div>
      </div>
      {markers.length > 0 && (
        <div className="ai-file-preview-diff__minimap" aria-label="差异缩略条">
          {markers.map((row, index) => (
            <button
              key={`${row.key}:marker:${index}`}
              type="button"
              className={
                'ai-file-preview-diff__minimap-mark ' +
                (row.tone ? `ai-file-preview-diff__minimap-mark--${row.tone}` : '')
              }
              style={{ top: minimapTop(row.anchorLine, totalLines) }}
              title={`跳转到第 ${row.anchorLine} 行`}
              aria-label={`跳转到第 ${row.anchorLine} 行`}
              onClick={() => scrollToLine(row.anchorLine)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function MarkdownFilePreview({
  file,
  cwd,
  onOpenFile,
  lightbox = false,
}: {
  file: LocalFilePreview;
  cwd?: string;
  onOpenFile: OpenFileFn;
  lightbox?: boolean;
}) {
  const { zoom, setZoom } = usePreviewZoom(file.path);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState<{ src: string; alt: string } | null>(null);
  useCtrlWheelZoom(scrollRef, zoom, setZoom);
  useEffect(() => {
    const element = scrollRef.current;
    if (element) return attachAutoHideScroll(element, 700, 20, 'both');
  }, []);
  useEffect(() => { setImage(null); }, [file.path]);
  useEffect(() => {
    if (!image) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopImmediatePropagation(); setImage(null); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [image]);
  const docDir = file.path ? parentDirectoryPath(file.path) : cwd;
  return <div className="relative flex min-h-0 flex-1 flex-col bg-bg">
    {!lightbox && (
      <div className="flex shrink-0 items-center gap-2 border-b border-border-soft px-3 py-1.5 font-mono text-[10px] text-fg-faint">
        <FileText size={12} />{file.mime ?? 'text/markdown'} · {formatBytes(file.sizeBytes)}
        <div className="ml-auto"><PreviewZoomControls zoom={zoom} onZoom={setZoom} /></div>
      </div>
    )}
    <div ref={scrollRef} className={lightbox ? 'min-h-0 flex-1 overflow-auto px-8 pb-16 pt-6' : 'min-h-0 flex-1 overflow-auto p-4'}>
      <div style={{ zoom }} onClickCapture={(event) => {
        const target = event.target;
        if (!(target instanceof HTMLImageElement) || !(target.currentSrc || target.src)) return;
        event.preventDefault(); event.stopPropagation();
        setImage({ src: target.currentSrc || target.src, alt: target.alt || '图片预览' });
      }}>
        <Markdown text={file.text ?? ''} cwd={docDir} onOpenFile={onOpenFile} />
      </div>
    </div>
    {lightbox && (
      <div data-preview-floating-zoom="true" className={PREVIEW_FLOATING_BAR_CLASS} onClick={(event) => event.stopPropagation()}>
        <PreviewZoomControls zoom={zoom} onZoom={setZoom} floating />
      </div>
    )}
    {image && (lightbox ? (
      <div role="dialog" aria-label="图片查看" className="absolute inset-0 z-30 bg-black/40 backdrop-blur-md">
        <ImagePreviewPane src={image.src} alt={image.alt} presentation="lightbox" onDismiss={() => setImage(null)} />
      </div>
    ) : (
      <div role="dialog" aria-label="图片查看" className="absolute inset-0 z-10 flex flex-col bg-bg">
        <div className="flex justify-end border-b border-border-soft px-3 py-1.5" onClick={(event) => { if (event.target === event.currentTarget) setImage(null); }}><button type="button" onClick={() => setImage(null)} className="rounded px-2 py-1 text-xs text-fg-dim hover:bg-panel-2">关闭</button></div>
        <ImagePreviewPane src={image.src} alt={image.alt} onDismiss={() => setImage(null)} />
      </div>
    ))}
  </div>;
}

interface NestedPreviewState {
  ref: FileRef;
  cwd?: string;
  jumpKey: number;
}

export default function FilePreviewDrawer({
  refData,
  customContent = null,
  cwd,
  previewFile = previewLocalFile,
  diffEnabled = false,
  canOpenExternally = true,
  variant = 'overlay',
  overlayContainerRef,
  expandToMain = false,
  active = true,
  jumpKey,
  dismissOnOutsideInteraction = true,
  onNavigateFile,
  onOpenChat,
  onClose,
}: {
  refData: FileRef | null;
  customContent?: FilePreviewCustomContent | null;
  cwd?: string;
  previewFile?: typeof previewLocalFile;
  diffEnabled?: boolean;
  canOpenExternally?: boolean;
  variant?: FilePreviewDrawerVariant;
  overlayContainerRef?: RefObject<HTMLElement>;
  expandToMain?: boolean;
  active?: boolean;
  jumpKey?: number;
  dismissOnOutsideInteraction?: boolean;
  onNavigateFile?: (ref: FileRef, cwd?: string) => void;
  onOpenChat?: () => void;
  onClose: () => void;
}) {
  const drawerId = useId();
  const embedded = variant !== 'overlay';
  const main = variant === 'main';
  const browser = variant === 'browser';
  const openMainPreview = useFilePreviewTabs((state) => state.open);
  const { setSurface } = useMainSurface();
  const [state, setState] = useState<PreviewState>({ status: 'idle' });
  const [imageLoadFailed, setImageLoadFailed] = useState(false);
  const [diffState, setDiffState] = useState<DiffState>({ status: 'idle' });
  const [isExpanded, setIsExpanded] = useState(false);
  const [nestedPreview, setNestedPreview] = useState<NestedPreviewState | null>(null);
  const [manualJumpCount, setManualJumpCount] = useState(0);
  const asideRef = useRef<HTMLElement | null>(null);
  const embeddedPanelRef = useRef<HTMLDivElement | null>(null);
  const lightboxDialogRef = useRef<HTMLDivElement | null>(null);
  const { width, onResizeStart } = useResizableWidth({
    storageKey: 'ultragamestudio.filePreviewWidth.v1',
    defaultWidth: filePreviewDefaultWidth(),
    min: FILE_PREVIEW_MIN_WIDTH,
    max: filePreviewMaxWidth(),
    edge: 'left',
  });
  const open = Boolean(refData || customContent);
  const directImageSource = directImagePreviewSource(refData);
  const refPath = refData?.path ?? null;
  const file = state.status === 'ready' ? state.file : null;
  const imageLike = !customContent && Boolean(
    directImageSource ||
    file?.kind === 'image' ||
    (!file && refData && (refData.previewKind === 'image' || isImageFileRef(refData))),
  );
  const lightbox = variant === 'lightbox' || (variant === 'overlay' && imageLike);
  const globalLightboxOpen = useFilePreviewLightbox((state) => Boolean(state.target));
  const coveredByGlobalLightbox = variant !== 'lightbox' && globalLightboxOpen;
  const lightboxIsImage = lightbox && imageLike;
  const isModelPreview = Boolean(
    !customContent && refData && isPreviewableModelPath(refData.path),
  );

  useEffect(() => {
    setNestedPreview(null);
  }, [refPath, customContent]);

  useEffect(() => {
    if (!refData || customContent || directImageSource || !active || browser) return;
    return registerVisibleSource(fileSource(refData, cwd));
  }, [refData, cwd, customContent, directImageSource, active, browser]);

  useEffect(() => {
    if (embedded || overlayContainerRef) return;
    const drawerOpen = open && !lightbox;
    publishFilePreviewDrawerLayout({
      id: drawerId,
      open: drawerOpen,
      width: drawerOpen
        ? Math.round(isExpanded ? window.innerWidth : width)
        : 0,
      expanded: drawerOpen && isExpanded,
    });
  }, [drawerId, embedded, lightbox, isExpanded, open, overlayContainerRef, width]);

  useEffect(
    () => () => {
      if (embedded || overlayContainerRef) return;
      publishFilePreviewDrawerLayout({
        id: drawerId,
        open: false,
        width: 0,
        expanded: false,
      });
    },
    [drawerId, embedded, overlayContainerRef],
  );

  useEffect(() => {
    if (embedded && isExpanded) setIsExpanded(false);
  }, [embedded, isExpanded]);

  useEffect(() => {
    if (!refPath || customContent || directImageSource || isModelPreview) {
      setState({ status: 'idle' });
      setIsExpanded(false);
      return;
    }

    let disposed = false;
    // A main preview is keyed by the resolved file. Keep its reader mounted during a re-read.
    setState((previous) => main && previous.status === 'ready' ? previous : { status: 'loading' });
    void previewFile(refPath, { cwd })
      .then((file) => {
        if (!disposed) setState({ status: 'ready', file });
      })
      .catch((err) => {
        if (!disposed) setState({ status: 'error', message: errorMessage(err) });
      });
    return () => {
      disposed = true;
    };
  }, [customContent, cwd, directImageSource, isModelPreview, main, previewFile, refPath]);

  const bareRefName = Boolean(refPath && !refPath.includes('/') && !refPath.includes('\\'));
  const resolvedDiffPath = bareRefName
    ? state.status === 'ready' ? state.file.path : null
    : refPath;
  useEffect(() => {
    if (!refPath || !resolvedDiffPath || !cwd || customContent || directImageSource || isModelPreview || !diffEnabled) {
      setDiffState({ status: 'idle' });
      return;
    }

    let disposed = false;
    setDiffState({ status: 'loading' });
    void readWorkspaceFileDiffOnDemand({ rootPath: cwd, path: resolvedDiffPath })
      .then((diff) => {
        if (!disposed) setDiffState({ status: 'ready', diff });
      })
      .catch((err) => {
        if (!disposed) setDiffState({ status: 'error', message: errorMessage(err) });
      });
    return () => {
      disposed = true;
    };
  }, [customContent, cwd, diffEnabled, directImageSource, isModelPreview, refPath, resolvedDiffPath]);

  useEffect(() => {
    if (!open || !active || nestedPreview || coveredByGlobalLightbox) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (!embedded && isExpanded) {
        setIsExpanded(false);
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, coveredByGlobalLightbox, embedded, isExpanded, nestedPreview, onClose, open]);

  useEffect(() => {
    if (!open || !active || main || browser || lightbox || !dismissOnOutsideInteraction || coveredByGlobalLightbox) return;
    const onPointerDown = (event: PointerEvent) => {
      if (shouldIgnoreOutsidePointer(event.target)) return;
      const target = event.target as Node | null;
      if (!target) return;
      const panel = embedded ? embeddedPanelRef.current : asideRef.current;
      if (panel && panel.contains(target)) return;
      onClose();
    };
    // Defer registration so the click that opened the preview doesn't immediately close it.
    const timer = window.setTimeout(() => {
      document.addEventListener('pointerdown', onPointerDown, true);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [active, browser, coveredByGlobalLightbox, dismissOnOutsideInteraction, embedded, lightbox, main, onClose, open]);

  const { zoom: textZoom, setZoom: setTextZoom } = usePreviewZoom(file?.path ?? '');
  const imageUrl = useBase64ObjectUrl(
    file?.kind === 'image' ? file.base64 : null,
    file?.kind === 'image' ? file.mime : null,
  );
  const imageSrc = file?.kind === 'image'
    ? (file.streamPath ? convertFileSrc(file.streamPath) : imageUrl)
    : null;
  useEffect(() => {
    setImageLoadFailed(false);
  }, [imageSrc, directImageSource]);
  const previewUnavailable = !customContent && (
    state.status === 'error' || file?.kind === 'binary' || imageLoadFailed
  );
  const docDir = file?.path ? parentDirectoryPath(file.path) : cwd;
  const linkedPreviewFile = useMemo<typeof previewLocalFile>(() => {
    if (!docDir || !cwd || docDir === cwd) return previewFile;
    return async (targetPath, opts) => {
      try {
        return await previewFile(targetPath, opts);
      } catch (firstError) {
        if (opts?.cwd && opts.cwd !== cwd) {
          return await previewFile(targetPath, { ...opts, cwd });
        }
        throw firstError;
      }
    };
  }, [cwd, docDir, previewFile]);
  const handleNestedNavigate = useCallback((nextRef: FileRef, nextCwd?: string) => {
    setNestedPreview((prev) => ({
      ref: nextRef,
      cwd: nextCwd,
      jumpKey: (prev?.jumpKey ?? 0) + 1,
    }));
  }, []);
  const handleCloseNested = useCallback(() => setNestedPreview(null), []);
  const handleOpenMarkdownFile = useCallback<OpenFileFn>(
    (targetRef, intent) => {
      const linkCwd = docDir || cwd;
      if (intent?.reveal) {
        void openLocalPath(targetRef.path, { cwd: linkCwd, reveal: true });
        return;
      }
      if (intent?.openContainingFolder) {
        const parent = parentDirectoryPath(targetRef.path) || linkCwd;
        if (!parent) return;
        void openLocalPath(parent, { cwd: linkCwd });
        return;
      }
      if (onNavigateFile) {
        onNavigateFile(targetRef, linkCwd);
        return;
      }
      handleNestedNavigate(targetRef, linkCwd);
    },
    [cwd, docDir, handleNestedNavigate, onNavigateFile],
  );
  const label = customContent?.label ?? file?.fileName ?? refData?.basename ?? '文件预览';
  const path =
    customContent?.path ??
    file?.path ??
    directImageSource ??
    (refData ? displayFileRefPath(refData, cwd) : '');
  // System actions belong to the file reference, not the preview decoder.
  const externalPath = !customContent && !directImageSource && refData
    ? file?.path ?? displayFileRefPath(refData, cwd)
    : null;
  const lineSuffix = refData?.startLine
    ? `:${refData.startLine}${refData.endLine ? `-${refData.endLine}` : ''}`
    : '';
  const textPreviewMode =
    file?.kind === 'text' ? textPreviewModeFromPath(file.path, file.mime) : 'code';
  const vcsDiff = diffState.status === 'ready' ? diffState.diff : null;

  const revealInFolder = () => {
    if (!externalPath) return;
    void openLocalPath(externalPath, { reveal: true }).then((opened) => {
      if (!opened && typeof window !== 'undefined') {
        window.alert(`无法在文件管理器中定位该文件：\n${externalPath}`);
      }
    });
  };
  const openInSystem = () => {
    if (!externalPath) return;
    void openLocalPath(externalPath).then((opened) => {
      if (!opened && typeof window !== 'undefined') {
        window.alert(`无法用系统默认程序打开该文件：\n${externalPath}`);
      }
    });
  };
  const switchMode = (mode: FilePreviewMode) => {
    if (!refData || customContent) return;
    const target = { ref: refData, cwd, previewFile, diffEnabled, canOpenExternally };
    if (mode === 'lightbox') {
      if (lightbox) return;
      if (variant !== 'main' && variant !== 'embedded') onClose();
      openFilePreviewMode('lightbox', target);
      setSurface('chat');
      return;
    }
    if (mode === 'sidebar') {
      if (variant === 'embedded') return;
      if (variant !== 'main') onClose();
      openFilePreviewMode('sidebar', target);
      setSurface('chat');
      return;
    }
    if (variant === 'main') return;
    onClose();
    openMainPreview({
      ref: refData, cwd, previewFile, diffEnabled, canOpenExternally,
    });
    setSurface('chat');
  };

  if (!open) return null;

  const headerButtonClass =
    'flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-panel-2 text-fg-dim transition-colors hover:border-accent hover:text-fg';

  const bodyContent = (
    <>
        {customContent && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-bg">
            {customContent.meta && !lightbox && (
              <div className="flex shrink-0 items-center gap-2 border-b border-border-soft px-3 py-1.5 font-mono text-[10px] text-fg-faint">
                <FileText size={12} />
                {customContent.meta}
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-hidden">{customContent.children}</div>
          </div>
        )}

        {!customContent && !isModelPreview && state.status === 'loading' && (
          <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-fg-dim">
            <Loader2 size={16} className="animate-spin text-accent" />
            读取中
          </div>
        )}

        {!lightbox && !customContent && directImageSource && !previewUnavailable && (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex shrink-0 items-center gap-2 border-b border-border-soft px-3 py-1.5 font-mono text-[10px] text-fg-faint">
              <ImageIcon size={12} />
              {directImageSource.startsWith('data:') ? '嵌入图片' : '远程图片'}
            </div>
            <ImagePreviewPane
              src={directImageSource}
              alt={refData?.basename ?? '图片预览'}
              onLoadError={() => setImageLoadFailed(true)}
            />
          </div>
        )}

        {!customContent && (state.status === 'error' || imageLoadFailed) && (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6">
            <div className="w-full max-w-md rounded-md border border-border bg-panel-2 p-4 text-sm leading-relaxed text-fg-dim">
              <div className="mb-2 flex items-center gap-2 font-medium text-status-error">
                <FileWarning size={16} />
                {imageLoadFailed ? '图片加载失败，无法预览' : '无法预览'}
              </div>
              {state.status === 'error' ? (
                <div className="mb-3">{state.message}</div>
              ) : (
                <div className="mb-3">当前环境无法加载或解码这张图片，可改用系统默认程序打开。</div>
              )}
              {refData && (
                <div className="mb-3">
                  <CopyButton
                    value={displayFileRefPath(refData, cwd)}
                    title="复制路径"
                    label="复制路径"
                    className="text-xs"
                  />
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {externalPath && canOpenExternally && (
                  <>
                    <button
                      type="button"
                      onClick={revealInFolder}
                      className={cn(headerButtonClass, 'w-auto gap-1.5 px-2.5 text-xs')}
                    >
                      <FolderOpen size={13} />
                      在文件夹中显示
                    </button>
                    <button
                      type="button"
                      onClick={openInSystem}
                      className={cn(headerButtonClass, 'w-auto gap-1.5 px-2.5 text-xs')}
                    >
                      <ExternalLink size={13} />
                      用系统默认程序打开
                    </button>
                  </>
                )}
                {lightbox && (
                  <button
                    type="button"
                    onClick={onClose}
                    className={cn(headerButtonClass, 'w-auto px-2.5 text-xs')}
                  >
                    关闭
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {!previewUnavailable && file?.truncated && (lightbox ? (
          <div className="pointer-events-none absolute left-3 top-3 z-20 rounded-full bg-black/55 px-2.5 py-1 text-[11px] text-amber-200 backdrop-blur-md">
            文件较大，已截断显示 · {formatBytes(file.sizeBytes)}
          </div>
        ) : (
          <div className="shrink-0 border-b border-accent-3/30 bg-accent-3/10 px-3 py-1.5 text-xs text-accent-3">
            文件较大，已截断显示。原始大小 {formatBytes(file.sizeBytes)}。
          </div>
        ))}

        {!previewUnavailable && !lightbox && file?.kind === 'image' && file.mime && (file.streamPath || imageUrl) && (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex shrink-0 items-center gap-2 border-b border-border-soft px-3 py-1.5 font-mono text-[10px] text-fg-faint">
              <ImageIcon size={12} />
              {file.mime} · {formatBytes(file.sizeBytes)}
            </div>
            <ImagePreviewPane
              src={imageSrc ?? ''}
              alt={file.fileName}
              onLoadError={() => setImageLoadFailed(true)}
            />
          </div>
        )}

        {isModelPreview && refData && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-bg">
            <ModelViewer src={refData.path} cwd={cwd} label={label} fill floatingControls={lightbox} />
          </div>
        )}

        {file?.kind === 'video' && file.mime && (
          <div className="flex min-h-0 flex-1 flex-col">
            {!lightbox && (
              <div className="flex shrink-0 items-center gap-2 border-b border-border-soft px-3 py-1.5 font-mono text-[10px] text-fg-faint">
                <Video size={12} />
                {file.mime} · {formatBytes(file.sizeBytes)}
              </div>
            )}
            <div className={lightbox ? 'flex min-h-0 flex-1 items-center justify-center bg-black' : 'flex min-h-0 flex-1 items-center justify-center bg-black p-4'}>
              <video
                src={convertFileSrc(file.streamPath ?? file.path)}
                controls
                preload="metadata"
                className={lightbox ? 'max-h-full max-w-full bg-black' : 'max-h-full max-w-full rounded border border-border bg-black'}
              />
            </div>
          </div>
        )}

        {file?.kind === 'text' && textPreviewMode === 'html' && (
          <div className="flex min-h-0 flex-1 flex-col bg-bg">
            {!lightbox && (
              <div className="flex shrink-0 items-center gap-2 border-b border-border-soft bg-panel px-3 py-1.5 font-mono text-[10px] text-fg-faint">
                <Globe2 size={12} />
                {file.mime ?? 'text/html'} · {formatBytes(file.sizeBytes)}
              </div>
            )}
            <HtmlPreviewPane file={file} openLinksExternally={main} floatingControls={lightbox} />
          </div>
        )}

        {file?.kind === 'text' && textPreviewMode === 'markdown' && (
          <MarkdownFilePreview file={file} cwd={cwd} onOpenFile={handleOpenMarkdownFile} lightbox={lightbox} />
        )}

        {file?.kind === 'text' && textPreviewMode === 'code' && (
          <div className={cn('ai-file-preview-code min-h-0 flex-1 overflow-hidden bg-bg', lightbox && 'relative')}>
            {!lightbox ? (
              <div className="flex shrink-0 items-center gap-2 border-b border-border-soft px-3 py-1.5 font-mono text-[10px] text-fg-faint">
                <Code2 size={12} />
                {file.mime ?? 'text/plain'} · {formatBytes(file.sizeBytes)}
                {refData?.startLine && (
                  <button
                    type="button"
                    onClick={() => setManualJumpCount((count) => count + 1)}
                    title={`定位到第 ${refData.startLine}${refData.endLine ? `-${refData.endLine}` : ''} 行`}
                    className="rounded border border-accent/35 bg-accent/10 px-1.5 py-0.5 text-[10px] text-accent transition-colors hover:bg-accent/20"
                  >
                    第 {refData.startLine}{refData.endLine ? `-${refData.endLine}` : ''} 行
                  </button>
                )}
                {diffEnabled && diffState.status === 'loading' && (
                  <span className="flex items-center gap-1"><Loader2 size={10} className="animate-spin" />读取差异中</span>
                )}
                {diffEnabled && diffState.status === 'ready' && vcsDiff && (
                  <span className="text-fg-dim">相对版本库 · +{vcsDiff.lines.filter((line) => isAddedDiffKind(line.kind)).length} / -{vcsDiff.lines.filter((line) => isDeletedDiffKind(line.kind)).length}</span>
                )}
                <div className="ml-auto"><PreviewZoomControls zoom={textZoom} onZoom={setTextZoom} /></div>
              </div>
            ) : (refData?.startLine || (diffEnabled && diffState.status === 'ready' && Boolean(vcsDiff))) && (
              <div className={cn('absolute left-3 z-20 flex items-center gap-2 rounded-full bg-black/55 px-2 py-1 text-[11px] text-white/80 backdrop-blur-md', file?.truncated ? 'top-11' : 'top-3')}>
                {refData?.startLine && (
                  <button
                    type="button"
                    onClick={() => setManualJumpCount((count) => count + 1)}
                    title={`定位到第 ${refData.startLine}${refData.endLine ? `-${refData.endLine}` : ''} 行`}
                    className="rounded-full bg-accent/20 px-2 py-0.5 text-accent hover:bg-accent/30"
                  >
                    第 {refData.startLine}{refData.endLine ? `-${refData.endLine}` : ''} 行
                  </button>
                )}
                {diffEnabled && diffState.status === 'ready' && vcsDiff && (
                  <span>+{vcsDiff.lines.filter((line) => isAddedDiffKind(line.kind)).length} / -{vcsDiff.lines.filter((line) => isDeletedDiffKind(line.kind)).length}</span>
                )}
              </div>
            )}
            {diffEnabled && diffState.status === 'error' && (
              <div role="status" className={lightbox
                ? 'absolute bottom-14 left-1/2 z-20 -translate-x-1/2 rounded-full bg-status-error/20 px-3 py-1 text-xs text-status-error backdrop-blur-md'
                : 'shrink-0 border-b border-status-error/30 bg-status-error/10 px-3 py-1.5 text-xs text-status-error'}>
                差异读取失败：{diffState.message}
              </div>
            )}
            <DiffCodePreview
              filePath={file.path}
              text={file.text ?? ''}
              diff={vcsDiff}
              language={languageFromPath(file.path)}
              zoom={textZoom}
              onZoom={setTextZoom}
              targetStartLine={refData?.startLine}
              targetEndLine={refData?.endLine}
              jumpKey={(jumpKey ?? 0) + manualJumpCount}
              bottomPadding={lightbox ? '3.5rem' : undefined}
            />
            {lightbox && (
              <div data-preview-floating-zoom="true" className={PREVIEW_FLOATING_BAR_CLASS}>
                <PreviewZoomControls zoom={textZoom} onZoom={setTextZoom} floating />
              </div>
            )}
          </div>
        )}

        {file?.kind === 'document' && file.mime && (
          <div className="flex min-h-0 flex-1 flex-col">
            {!lightbox && (
              <div className="flex shrink-0 items-center gap-2 border-b border-border-soft px-3 py-1.5 font-mono text-[10px] text-fg-faint">
                <FileText size={12} />
                {file.mime} · {formatBytes(file.sizeBytes)}
                {file.pageCount ? ` · ${file.pageCount} 页` : ''}
              </div>
            )}
            {file.streamPath ? (
              <PdfPreview url={convertFileSrc(file.streamPath)} floatingControls={lightbox} />
            ) : (
              <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-sm text-fg-dim">
                无法获取 PDF 的流式路径。
              </div>
            )}
          </div>
        )}

        {file?.kind === 'office' && file.mime && (
          <div className="flex min-h-0 flex-1 flex-col">
            {!lightbox && (
              <div className="flex shrink-0 items-center gap-2 border-b border-border-soft px-3 py-1.5 font-mono text-[10px] text-fg-faint">
                <FileText size={12} />
                {file.mime} · {formatBytes(file.sizeBytes)}
                {file.pageCount && !isSpreadsheetPath(file.path) ? ` · ${file.pageCount} 页` : ''}
              </div>
            )}
            <OfficePreviewPane
              path={file.path}
              streamPath={file.streamPath}
              mime={file.mime}
              fileName={file.fileName}
              floatingControls={lightbox}
            />
          </div>
        )}

        {!isModelPreview && file?.kind === 'binary' && (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6">
            <div className="w-full max-w-md rounded-md border border-border bg-panel-2 p-4 text-sm leading-relaxed text-fg-dim">
              <div className="mb-2 flex items-center gap-2 font-medium text-fg">
                <FileWarning size={16} />
                二进制文件，不支持预览
              </div>
              <div className="mb-3">系统未提供此文件的缩略图，应用内无法预览。大小 {formatBytes(file.sizeBytes)}。</div>
              <div className="flex flex-wrap items-center gap-2">
                {externalPath && canOpenExternally && (
                  <>
                    <button
                      type="button"
                      onClick={revealInFolder}
                      className={cn(headerButtonClass, 'w-auto gap-1.5 px-2.5 text-xs')}
                    >
                      <FolderOpen size={13} />
                      在文件夹中显示
                    </button>
                    <button
                      type="button"
                      onClick={openInSystem}
                      className={cn(headerButtonClass, 'w-auto gap-1.5 px-2.5 text-xs')}
                    >
                      <ExternalLink size={13} />
                      用系统默认程序打开
                    </button>
                  </>
                )}
                {lightbox && (
                  <button
                    type="button"
                    onClick={onClose}
                    className={cn(headerButtonClass, 'w-auto px-2.5 text-xs')}
                  >
                    关闭
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
    </>
  );

  const panelContent = (
    <>
        {!embedded && !isExpanded && !lightbox && (
          <div
            onMouseDown={onResizeStart}
            title="拖动调整预览宽度"
            aria-label="拖动调整预览宽度"
            className="group absolute -left-1 bottom-0 top-0 z-20 flex w-2 cursor-col-resize items-center justify-center"
          >
            <div className="h-full w-0.5 bg-transparent transition-colors group-hover:bg-accent/50" />
          </div>
        )}
        {!browser && <header className="flex min-h-0 shrink-0 items-start gap-2 border-b border-border-soft px-3 py-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-sm font-medium text-fg" title={path}>
                {label}
                {lineSuffix && <span className="text-fg-faint">{lineSuffix}</span>}
              </span>
            </div>
            <div
              className="mt-0.5 truncate font-mono text-[10px] text-fg-faint"
              title={path || customContent?.meta}
            >
              {path || customContent?.meta}
            </div>
          </div>
          {refData && !customContent && !previewUnavailable && (
            <button
              type="button"
              onClick={() => switchMode('lightbox')}
              title="放大预览模式（窗口内居中弹层，背景保持可见）"
              aria-label="放大预览模式"
              className={headerButtonClass}
            >
              <Scan size={14} />
            </button>
          )}
          {refData && !customContent && !previewUnavailable && (
            <button
              type="button"
              onClick={() => switchMode('sidebar')}
              title="放到右侧边栏预览（锁定在右侧对比查看）"
              aria-label="右侧预览"
              aria-pressed={variant === 'embedded'}
              className={cn(headerButtonClass, variant === 'embedded' && 'border-accent/60 bg-accent/10 text-accent')}
            >
              <PanelRight size={14} />
            </button>
          )}
          {!main && (!overlayContainerRef || expandToMain) && refData && !customContent && !previewUnavailable && (
            <button
              type="button"
              onClick={() => switchMode('main')}
              title="大预览模式（独立标签页全屏）"
              aria-label="在主区域预览"
              className={headerButtonClass}
            >
              <Maximize2 size={14} />
            </button>
          )}
          {!embedded && !expandToMain && !lightbox && (
            <button
              type="button"
              onClick={() => setIsExpanded((value) => !value)}
              title={isExpanded ? '还原预览宽度' : overlayContainerRef ? '占满区域' : '占满窗口'}
              aria-label={isExpanded ? '还原预览宽度' : overlayContainerRef ? '占满区域' : '占满窗口'}
              className={headerButtonClass}
            >
              {isExpanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
          )}
          {externalPath && canOpenExternally && (
            <button
              type="button"
              onClick={revealInFolder}
              title="在文件夹中显示"
              aria-label="在文件夹中显示"
              className={headerButtonClass}
            >
              <FolderOpen size={14} />
            </button>
          )}
          {externalPath && canOpenExternally && (
            <button
              type="button"
              onClick={openInSystem}
              title="用系统默认程序打开"
              aria-label="用系统默认程序打开"
              className={headerButtonClass}
            >
              <ExternalLink size={14} />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            title="关闭"
            aria-label="关闭"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-faint transition-colors hover:bg-border-soft hover:text-fg"
          >
            <X size={15} />
          </button>
        </header>}
        {!browser && !lightbox && refData && !customContent && !directImageSource && !isModelPreview && !previewUnavailable && active && (
          <PreviewFloatingTools label="针对当前文件随手聊" source={() => fileSource(refData, cwd)} onOpen={main ? onOpenChat : undefined}
            className="ugs-file-preview-floating-tools" />
        )}
        {bodyContent}
    </>
  );

  const nestedDrawer = nestedPreview && (
    <FilePreviewDrawer
      refData={nestedPreview.ref}
      cwd={nestedPreview.cwd}
      previewFile={linkedPreviewFile}
      canOpenExternally={canOpenExternally}
      variant="overlay"
      overlayContainerRef={(lightbox ? lightboxDialogRef : embedded ? embeddedPanelRef : asideRef) as RefObject<HTMLElement>}
      active={active}
      jumpKey={nestedPreview.jumpKey}
      onNavigateFile={handleNestedNavigate}
      onClose={handleCloseNested}
    />
  );

  if (lightbox) {
    const lightboxSrc = directImageSource
      || (file?.kind === 'image'
        ? (file.streamPath ? convertFileSrc(file.streamPath) : imageUrl)
        : null);
    const pillIconButtonClass =
      'flex h-7 w-7 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/15 hover:text-white';
    return createPortal(
      <div
        data-file-lightbox="true"
        data-image-lightbox={lightboxIsImage ? 'true' : undefined}
        data-anchor="viewport"
        data-borderless="true"
        className="fixed inset-0 z-[80] flex items-center justify-center overflow-hidden bg-transparent"
        onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      >
        <div
          ref={lightboxDialogRef}
          role="dialog"
          aria-modal="true"
          aria-label={previewUnavailable ? '无法预览' : lightboxIsImage ? '图片查看' : '放大预览'}
          data-preview-label={`${label}${lineSuffix}`}
          data-preview-path={path}
          className="relative flex h-[82%] w-[89%] flex-col"
          onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
        >
          {!previewUnavailable && (
          <div
            data-preview-mode-toolbar="true"
            className="absolute right-3 top-3 z-30 flex items-center gap-0.5 rounded-full bg-black/55 p-1 text-white/85 opacity-90 shadow-lg backdrop-blur-md transition-opacity hover:opacity-100"
            onClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              title={`当前：放大预览模式 · ${label}${lineSuffix}（点外部或 Esc 关闭）`}
              aria-label="放大预览模式"
              aria-pressed="true"
              className={cn(pillIconButtonClass, 'bg-white/20 text-white')}
            >
              <Scan size={14} />
            </button>
            <button
              type="button"
              onClick={() => switchMode('sidebar')}
              title="放到右侧边栏预览（锁定在右侧对比查看）"
              aria-label="右侧预览"
              className={pillIconButtonClass}
            >
              <PanelRight size={14} />
            </button>
            <button
              type="button"
              onClick={() => switchMode('main')}
              title="放大到大预览模式（独立标签页全屏）"
              aria-label="在主区域预览"
              className={pillIconButtonClass}
            >
              <Maximize2 size={14} />
            </button>
            {externalPath && canOpenExternally && (
              <>
                <span className="mx-0.5 h-4 w-px bg-white/15" aria-hidden="true" />
                <button
                  type="button"
                  onClick={revealInFolder}
                  title="在文件夹中显示"
                  aria-label="在文件夹中显示"
                  className={pillIconButtonClass}
                >
                  <FolderOpen size={14} />
                </button>
                <button
                  type="button"
                  onClick={openInSystem}
                  title="用系统默认程序打开"
                  aria-label="用系统默认程序打开"
                  className={pillIconButtonClass}
                >
                  <ExternalLink size={14} />
                </button>
              </>
            )}
            <span className="mx-0.5 h-4 w-px bg-white/15" aria-hidden="true" />
            <button
              type="button"
              onClick={onClose}
              title="关闭 (Esc)"
              aria-label="关闭"
              className={pillIconButtonClass}
            >
              <X size={16} />
            </button>
          </div>
          )}
          {!previewUnavailable && lightboxIsImage ? (
            lightboxSrc ? (
              <ImagePreviewPane
                src={lightboxSrc}
                alt={label}
                presentation="lightbox"
                onDismiss={onClose}
                onLoadError={() => setImageLoadFailed(true)}
              />
            ) : (
              <div className="flex flex-1 items-center justify-center text-white/85">
                <Loader2 size={24} className="animate-spin" />
                <span className="sr-only">读取中</span>
              </div>
            )
          ) : previewUnavailable ? (
            <div
              data-lightbox-card="true"
              className="relative flex max-h-[80%] w-full max-w-lg flex-none flex-col overflow-hidden rounded-lg border border-border bg-bg shadow-2xl"
            >
              {bodyContent}
            </div>
          ) : (
            <div
              data-lightbox-card="true"
              className="relative flex min-h-0 w-full flex-1 flex-col overflow-hidden rounded-lg border border-border bg-bg shadow-2xl"
            >
              {bodyContent}
            </div>
          )}
          {nestedDrawer}
        </div>
      </div>,
      document.body,
    );
  }

  if (embedded) {
    return (
      <div ref={embeddedPanelRef} className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-panel">
        {panelContent}
        {nestedDrawer}
      </div>
    );
  }

  const overlay = (
    <div className={cn(overlayContainerRef ? 'absolute' : 'fixed', 'inset-0 z-50 pointer-events-none')}>
      <aside
        ref={asideRef}
        className={cn(
          'pointer-events-auto absolute bottom-0 right-0 top-0 flex flex-col bg-panel shadow-2xl',
          isExpanded ? 'left-0' : 'border-l border-border',
        )}
        style={isExpanded ? undefined : { width, maxWidth: overlayContainerRef ? '100%' : undefined }}
      >
        {panelContent}
        {nestedDrawer}
      </aside>
    </div>
  );
  if (overlayContainerRef) {
    return overlayContainerRef.current ? createPortal(overlay, overlayContainerRef.current) : null;
  }
  return overlay;
}
