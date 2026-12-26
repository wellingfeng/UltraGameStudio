import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  Clock,
  ExternalLink,
  FileDiff,
  Filter,
  Loader2,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  Search,
  Square,
} from 'lucide-react';
import { highlightCode } from '@/components/ai/lib/highlight';
import type { FileRef } from '@/components/ai/lib/filePath';
import type { Locale } from '@/lib/i18n';
import { t } from '@/lib/i18n';
import { useResizableWidth } from '@/lib/useResizableWidth';
import type { WorkspaceChangeFile, WorkspaceChangeLine } from '@/lib/tauri';
import { workspacePathKey } from '@/lib/workspaceHistory';
import {
  DEFAULT_REVIEW_FILE_TYPES,
  REVIEW_AUTO_REFRESH_INTERVAL_MS,
  REVIEW_FILE_TYPES,
  classifyReviewFile,
  countDiffLines,
  nextAutoRefreshDelayMs,
  shouldAutoRefreshProjectReview,
  summarizeProjectReview,
  useWorkspaceReviewStore,
  type ReviewFileType,
} from '@/lib/workspaceReview';
import './WorkspaceReviewPane.css';

export type ReviewDiffRowTone =
  | 'added'
  | 'deleted'
  | 'replacedAdded'
  | 'replacedDeleted';

export interface ReviewDiffRow {
  key: string;
  text: string;
  oldLine: number | null;
  newLine: number | null;
  tone: ReviewDiffRowTone | null;
  marker: '+' | '-' | ' ';
}

export type ReviewDiffBlock =
  | { type: 'row'; row: ReviewDiffRow }
  | { type: 'collapsed'; id: string; hiddenCount: number; startIndex: number; endIndex: number };

const HUNK_CONTEXT_LINES = 3;
const EMPTY_REVIEW_FILES: WorkspaceChangeFile[] = [];
const REVIEW_FILE_TYPE_LABEL_KEYS = {
  code: 'review.fileType.code',
  shader: 'review.fileType.shader',
  config: 'review.fileType.config',
  image: 'review.fileType.image',
  binary: 'review.fileType.binary',
  other: 'review.fileType.other',
} as const;

function splitLines(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function isAddedKind(kind: string): kind is 'added' | 'replacedAdded' {
  return kind === 'added' || kind === 'replacedAdded';
}

function isDeletedKind(kind: string): kind is 'deleted' | 'replacedDeleted' {
  return kind === 'deleted' || kind === 'replacedDeleted';
}

function deletedAnchorLine(
  diffLines: WorkspaceChangeLine[],
  index: number,
  totalLines: number,
): number {
  for (let next = index + 1; next < diffLines.length; next += 1) {
    const newLine = diffLines[next]?.newLine;
    if (typeof newLine === 'number' && newLine > 0) {
      return Math.max(1, Math.min(totalLines + 1, newLine));
    }
  }
  for (let previous = index - 1; previous >= 0; previous -= 1) {
    const newLine = diffLines[previous]?.newLine;
    if (typeof newLine === 'number' && newLine > 0) {
      return Math.max(1, Math.min(totalLines + 1, newLine + 1));
    }
  }
  const oldLine = diffLines[index]?.oldLine;
  return Math.max(1, Math.min(totalLines + 1, typeof oldLine === 'number' && oldLine > 0 ? oldLine : 1));
}

export function buildReviewDiffRows(
  text: string | null,
  diff: WorkspaceChangeFile | null,
): ReviewDiffRow[] {
  if (text === null) {
    if (!diff || diff.lines.length === 0) return [];
    return diff.lines.map((line, index) => {
      const added = isAddedKind(line.kind);
      const deleted = isDeletedKind(line.kind);
      const tone: ReviewDiffRowTone | null = added
        ? line.kind
        : deleted
          ? line.kind
          : null;
      return {
        key: `diff:${index}:${line.oldLine ?? ''}:${line.newLine ?? ''}`,
        text: line.content,
        oldLine: line.oldLine ?? null,
        newLine: line.newLine ?? null,
        tone,
        marker: added ? '+' : deleted ? '-' : ' ',
      };
    });
  }

  const lines = splitLines(text);
  const totalLines = lines.length;
  const currentLineKinds = new Map<number, 'added' | 'replacedAdded'>();
  const deletedBefore = new Map<number, WorkspaceChangeLine[]>();

  for (let index = 0; index < (diff?.lines.length ?? 0); index += 1) {
    const line = diff?.lines[index];
    if (!line) continue;
    if (isAddedKind(line.kind) && typeof line.newLine === 'number') {
      currentLineKinds.set(line.newLine, line.kind);
    } else if (isDeletedKind(line.kind)) {
      const anchor = deletedAnchorLine(diff?.lines ?? [], index, totalLines);
      const bucket = deletedBefore.get(anchor) ?? [];
      bucket.push(line);
      deletedBefore.set(anchor, bucket);
    }
  }

  const rows: ReviewDiffRow[] = [];
  for (let lineNo = 1; lineNo <= totalLines + 1; lineNo += 1) {
    const deleted = deletedBefore.get(lineNo) ?? [];
    for (let index = 0; index < deleted.length; index += 1) {
      const line = deleted[index];
      rows.push({
        key: `del:${line.oldLine ?? lineNo}:${index}`,
        text: line.content,
        oldLine: line.oldLine ?? null,
        newLine: null,
        tone: isDeletedKind(line.kind) ? line.kind : 'deleted',
        marker: '-',
      });
    }
    if (lineNo > totalLines) continue;
    const tone = currentLineKinds.get(lineNo) ?? null;
    rows.push({
      key: `line:${lineNo}`,
      text: lines[lineNo - 1] ?? '',
      oldLine: null,
      newLine: lineNo,
      tone,
      marker: tone ? '+' : ' ',
    });
  }
  return rows;
}

export function buildReviewHunkBlocks(
  rows: ReviewDiffRow[],
  expandedRanges: Set<string>,
  contextLines: number = HUNK_CONTEXT_LINES,
): ReviewDiffBlock[] {
  if (rows.length === 0) return [];
  const changedIndices: number[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i].tone !== null) changedIndices.push(i);
  }
  if (changedIndices.length === 0) {
    return rows.map((row) => ({ type: 'row', row }));
  }

  const visible = new Array<boolean>(rows.length).fill(false);
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(rows.length - 1, idx + contextLines);
    for (let i = start; i <= end; i += 1) {
      visible[i] = true;
    }
  }

  const blocks: ReviewDiffBlock[] = [];
  let cursor = 0;
  while (cursor < rows.length) {
    if (visible[cursor]) {
      blocks.push({ type: 'row', row: rows[cursor] });
      cursor += 1;
      continue;
    }
    const start = cursor;
    while (cursor < rows.length && !visible[cursor]) {
      cursor += 1;
    }
    const end = cursor - 1;
    const hiddenCount = end - start + 1;
    const id = `${start}:${end}`;
    if (hiddenCount <= 2 || expandedRanges.has(id)) {
      for (let i = start; i <= end; i += 1) {
        blocks.push({ type: 'row', row: rows[i] });
      }
    } else {
      blocks.push({
        type: 'collapsed',
        id,
        hiddenCount,
        startIndex: start,
        endIndex: end,
      });
    }
  }
  return blocks;
}

function detectLanguage(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'tsx',
    js: 'javascript',
    jsx: 'jsx',
    mjs: 'javascript',
    cjs: 'javascript',
    rs: 'rust',
    py: 'python',
    cpp: 'cpp',
    cc: 'cpp',
    cxx: 'cpp',
    c: 'c',
    h: 'cpp',
    hpp: 'cpp',
    cs: 'csharp',
    json: 'json',
    css: 'css',
    html: 'html',
    xml: 'xml',
    md: 'markdown',
    yaml: 'yaml',
    yml: 'yaml',
    toml: 'toml',
    sh: 'bash',
    ps1: 'powershell',
    lua: 'lua',
    sql: 'sql',
    hlsl: 'cpp',
    usf: 'cpp',
    ush: 'cpp',
    ini: 'ini',
  };
  return map[ext] ?? '';
}

function splitFilePath(relativePath: string): { name: string; dir: string } {
  const normalized = relativePath.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  if (slash < 0) return { name: normalized, dir: '' };
  return {
    name: normalized.slice(slash + 1),
    dir: normalized.slice(0, slash),
  };
}

function statusLetter(status: string): string {
  switch (status) {
    case 'added':
      return 'A';
    case 'deleted':
      return 'D';
    case 'renamed':
      return 'R';
    default:
      return 'M';
  }
}

function vcsSourceLabel(source: string): string {
  switch (source) {
    case 'git':
      return 'Git';
    case 'svn':
      return 'SVN';
    case 'p4':
      return 'Perforce (P4)';
    default:
      return 'VCS';
  }
}

function formatRelativeAge(lastRefreshedAtMs: number | null, nowMs: number, locale: Locale): string {
  if (!lastRefreshedAtMs) {
    return t(locale, 'review.neverRefreshed');
  }
  const diffSec = Math.max(0, Math.floor((nowMs - lastRefreshedAtMs) / 1000));
  if (diffSec < 60) {
    return t(locale, 'review.justNow');
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return t(locale, 'review.minutesAgo').replace('{count}', String(diffMin));
  }
  const diffHour = Math.floor(diffMin / 60);
  return t(locale, 'review.hoursAgo').replace('{count}', String(diffHour));
}

export interface WorkspaceReviewPaneProps {
  rootPath: string;
  locale: Locale;
  panelWidth?: number;
  onOpenFilePreview?: (ref: FileRef, cwd: string) => void;
}

export default function WorkspaceReviewPane({
  rootPath,
  locale,
  panelWidth = 760,
  onOpenFilePreview,
}: WorkspaceReviewPaneProps) {
  const key = workspacePathKey(rootPath);
  const projectState = useWorkspaceReviewStore((s) => (key ? s.byProject[key] : undefined));
  const hydrateCache = useWorkspaceReviewStore((s) => s.hydrateCache);
  const refreshProject = useWorkspaceReviewStore((s) => s.refreshProject);
  const cancelRefresh = useWorkspaceReviewStore((s) => s.cancelRefresh);
  const loadFileDiff = useWorkspaceReviewStore((s) => s.loadFileDiff);

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [filterText, setFilterText] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'modified' | 'added' | 'deleted'>('all');
  const [selectedFileTypes, setSelectedFileTypes] = useState<Set<ReviewFileType>>(
    () => new Set(DEFAULT_REVIEW_FILE_TYPES),
  );
  const [diffMode, setDiffMode] = useState<'hunks' | 'full'>('hunks');
  const [showFileList, setShowFileList] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [typeFilterOpen, setTypeFilterOpen] = useState(false);
  const [expandedHunks, setExpandedHunks] = useState<Set<string>>(() => new Set());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const typeFilterRef = useRef<HTMLDivElement>(null);

  const compactLayout = panelWidth < 520;
  const { width: fileListWidth, onResizeStart: onFileListResizeStart } = useResizableWidth({
    storageKey: 'ultragamestudio.reviewFileListWidth.v1',
    defaultWidth: 248,
    min: 160,
    max: Math.max(160, panelWidth - 280),
    edge: 'left',
  });

  // Tick relative time label once per minute while mounted.
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!typeFilterOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!typeFilterRef.current?.contains(event.target as Node)) {
        setTypeFilterOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTypeFilterOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [typeFilterOpen]);

  // Hydrate disk cache first, then auto-refresh ONLY if 30min cooldown elapsed (or never refreshed).
  useEffect(() => {
    if (!rootPath) return;
    let disposed = false;
    void hydrateCache(rootPath).then((cached) => {
      if (disposed) return;
      if (shouldAutoRefreshProjectReview(cached?.lastRefreshedAtMs ?? null)) {
        void refreshProject(rootPath, { force: false });
      }
    });
    return () => {
      disposed = true;
    };
  }, [hydrateCache, refreshProject, rootPath]);

  // Schedule a single timer for the next 30-minute boundary while Review pane remains open.
  useEffect(() => {
    if (!rootPath) return;
    const lastTs = projectState?.lastRefreshedAtMs ?? null;
    if (lastTs === null || projectState?.status === 'scanning') return;
    const delay = nextAutoRefreshDelayMs(lastTs, Date.now(), REVIEW_AUTO_REFRESH_INTERVAL_MS);
    const timer = window.setTimeout(() => {
      void refreshProject(rootPath, { force: false });
    }, Math.max(1000, delay));
    return () => window.clearTimeout(timer);
  }, [projectState?.lastRefreshedAtMs, projectState?.status, refreshProject, rootPath]);

  const files = projectState?.files ?? EMPTY_REVIEW_FILES;
  const fileTypeCounts = useMemo(() => {
    const counts: Record<ReviewFileType, number> = {
      code: 0,
      shader: 0,
      config: 0,
      image: 0,
      binary: 0,
      other: 0,
    };
    for (const file of files) counts[classifyReviewFile(file)] += 1;
    return counts;
  }, [files]);
  const filteredFiles = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return files.filter((file) => {
      if (!selectedFileTypes.has(classifyReviewFile(file))) return false;
      if (statusFilter !== 'all' && file.status !== statusFilter) return false;
      if (!q) return true;
      return file.path.toLowerCase().includes(q);
    });
  }, [files, filterText, selectedFileTypes, statusFilter]);

  const activeFile = useMemo(() => {
    if (filteredFiles.length === 0) return null;
    if (selectedPath) {
      const exact = filteredFiles.find((f) => f.path === selectedPath);
      if (exact) return exact;
    }
    return filteredFiles[0];
  }, [filteredFiles, selectedPath]);

  // Reset hunk expansions when switching files.
  useEffect(() => {
    setExpandedHunks(new Set());
  }, [activeFile?.path, rootPath]);

  // Load single-file diff on demand when activeFile changes (cached per refresh cycle).
  useEffect(() => {
    if (!rootPath || !activeFile) return;
    void loadFileDiff(rootPath, activeFile);
  }, [activeFile, loadFileDiff, rootPath]);

  const activeDiffEntry = activeFile
    ? projectState?.fileDiffs[activeFile.path]
    : undefined;

  const diffRows = useMemo(() => {
    if (!activeFile || !activeDiffEntry || activeDiffEntry.status !== 'ready') return [];
    if (activeDiffEntry.binary) return [];
    return buildReviewDiffRows(activeDiffEntry.text, activeDiffEntry.diff);
  }, [activeDiffEntry, activeFile]);

  const diffBlocks = useMemo(() => {
    if (diffMode === 'full') {
      return diffRows.map((row) => ({ type: 'row' as const, row }));
    }
    return buildReviewHunkBlocks(diffRows, expandedHunks);
  }, [diffMode, diffRows, expandedHunks]);

  const activeLanguage = useMemo(
    () => (activeFile ? detectLanguage(activeFile.path) : ''),
    [activeFile],
  );

  const summary = useMemo(() => summarizeProjectReview(projectState), [projectState]);

  const stagedFiles = useMemo(
    () => filteredFiles.filter((f) => f.staged === true),
    [filteredFiles],
  );
  const unstagedFiles = useMemo(
    () => filteredFiles.filter((f) => f.staged !== true),
    [filteredFiles],
  );

  const handleManualRefresh = useCallback(() => {
    if (!rootPath) return;
    void refreshProject(rootPath, { force: true });
  }, [refreshProject, rootPath]);

  const handleCancelRefresh = useCallback(() => {
    if (!rootPath) return;
    void cancelRefresh(rootPath);
  }, [cancelRefresh, rootPath]);

  const toggleFileType = useCallback((type: ReviewFileType) => {
    setSelectedFileTypes((previous) => {
      const next = new Set(previous);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  }, []);

  const handleSelectFile = useCallback(
    (file: WorkspaceChangeFile) => {
      setSelectedPath(file.path);
      if (compactLayout) {
        setShowFileList(false);
      }
    },
    [compactLayout],
  );

  const toggleExpandHunk = useCallback((id: string) => {
    setExpandedHunks((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  if (!rootPath) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-xs text-fg-faint">
        {t(locale, 'projectTree.empty')}
      </div>
    );
  }

  const scanning = projectState?.status === 'scanning';
  const source = projectState?.source ?? 'none';
  const isCentralizedVcs = source === 'p4' || source === 'svn';
  const activeFileParts = activeFile ? splitFilePath(activeFile.path) : null;
  const activeFileCounts = activeDiffEntry?.diff
    ? countDiffLines(activeDiffEntry.diff)
    : activeFile && (typeof activeFile.addedLines === 'number' || typeof activeFile.removedLines === 'number')
      ? { added: activeFile.addedLines ?? 0, removed: activeFile.removedLines ?? 0 }
      : null;

  const renderFileRow = (file: WorkspaceChangeFile) => {
    const parts = splitFilePath(file.path);
    const active = activeFile?.path === file.path;
    const hasStats =
      typeof file.addedLines === 'number' || typeof file.removedLines === 'number';
    return (
      <button
        key={`${file.staged ? 's' : 'u'}:${file.path}`}
        type="button"
        onClick={() => handleSelectFile(file)}
        title={file.path}
        className={
          'ugs-review-file-item' + (active ? ' ugs-review-file-item--active' : '')
        }
      >
        <div className="ugs-review-file-meta">
          <span className="ugs-review-file-name">{parts.name}</span>
          {parts.dir && <span className="ugs-review-file-path">{parts.dir}</span>}
        </div>
        {hasStats && !file.binary && (
          <span className="ugs-review-file-delta">
            <span className="ugs-review-stat-added">+{file.addedLines ?? 0}</span>
            <span className="ugs-review-stat-removed">-{file.removedLines ?? 0}</span>
          </span>
        )}
        <span
          className={`ugs-review-status-badge ugs-review-status-badge--${file.status}`}
          title={file.status}
        >
          {statusLetter(file.status)}
        </span>
      </button>
    );
  };

  return (
    <div className="ugs-review-pane" data-ugs-review-pane="true">
      {/* Top Toolbar */}
      <div className="ugs-review-toolbar">
        <div className="ugs-review-toolbar-left">
          <span className="ugs-review-vcs-pill" data-ugs-review-vcs={source}>
            <FileDiff size={12} className="text-accent" />
            <span>{vcsSourceLabel(source)}</span>
          </span>
          <select
            aria-label={t(locale, 'review.filterStatus')}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
            className="h-[22px] rounded border border-border bg-panel-2 px-1.5 text-[11px] text-fg outline-none focus:border-accent"
          >
            <option value="all">
              {t(locale, 'review.filterAll')} ({files.length})
            </option>
            <option value="modified">{t(locale, 'review.filterModified')}</option>
            <option value="added">{t(locale, 'review.filterAdded')}</option>
            <option value="deleted">{t(locale, 'review.filterDeleted')}</option>
          </select>
          <div className="ugs-review-type-filter" ref={typeFilterRef}>
            <button
              type="button"
              onClick={() => setTypeFilterOpen((open) => !open)}
              title={t(locale, 'review.filterTypes')}
              aria-label={t(locale, 'review.filterTypes')}
              aria-expanded={typeFilterOpen}
              aria-controls="ugs-review-file-type-menu"
              data-ugs-review-type-filter="true"
              className={
                'ugs-review-type-trigger' + (typeFilterOpen ? ' ugs-review-type-trigger--open' : '')
              }
            >
              <Filter size={12} />
              <span>{t(locale, 'review.filterTypes')}</span>
              <ChevronDown size={11} />
            </button>
            {typeFilterOpen && (
              <div
                id="ugs-review-file-type-menu"
                className="ugs-review-type-menu"
                role="group"
                aria-label={t(locale, 'review.filterTypes')}
              >
                {REVIEW_FILE_TYPES.map((type) => (
                  <label key={type} className="ugs-review-type-option">
                    <input
                      type="checkbox"
                      checked={selectedFileTypes.has(type)}
                      onChange={() => toggleFileType(type)}
                      data-ugs-review-file-type={type}
                    />
                    <span>{t(locale, REVIEW_FILE_TYPE_LABEL_KEYS[type])}</span>
                    <span className="ugs-review-type-count">{fileTypeCounts[type]}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
          {summary.hasLineStats ? (
            <span className="ugs-review-stats" data-ugs-review-summary="lines">
              <span className="ugs-review-stat-added">+{summary.addedLines}</span>
              <span className="ugs-review-stat-removed">-{summary.removedLines}</span>
            </span>
          ) : (
            files.length > 0 && (
              <span className="font-mono text-[11px] text-fg-faint">
                {t(locale, 'review.fileCount').replace('{count}', String(files.length))}
              </span>
            )
          )}
        </div>

        <div className="ugs-review-toolbar-right">
          <button
            type="button"
            onClick={() => setSearchOpen((v) => !v)}
            title={t(locale, 'review.searchFiles')}
            aria-label={t(locale, 'review.searchFiles')}
            className={
              'flex h-6 w-6 items-center justify-center rounded text-fg-faint transition-colors hover:bg-panel-2 hover:text-fg ' +
              (searchOpen ? 'bg-panel-2 text-fg' : '')
            }
          >
            <Search size={13} />
          </button>

          {scanning ? (
            <button
              type="button"
              onClick={handleCancelRefresh}
              title={t(locale, 'review.cancelScan')}
              aria-label={t(locale, 'review.cancelScan')}
              className="flex h-6 items-center gap-1 rounded border border-border bg-panel-2 px-2 text-[11px] text-fg hover:border-accent"
            >
              <Square size={10} className="fill-current text-status-error" />
              <span>{t(locale, 'review.cancel')}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleManualRefresh}
              title={t(locale, 'review.refreshNow')}
              aria-label={t(locale, 'review.refreshNow')}
              data-ugs-review-refresh="true"
              className="flex h-6 items-center gap-1 rounded border border-border bg-panel-2 px-2 text-[11px] text-fg-dim transition-colors hover:border-accent hover:text-fg"
            >
              <RefreshCw size={12} />
              <span>{t(locale, 'review.refresh')}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowFileList((v) => !v)}
            title={showFileList ? t(locale, 'review.hideFileList') : t(locale, 'review.showFileList')}
            aria-label={showFileList ? t(locale, 'review.hideFileList') : t(locale, 'review.showFileList')}
            className="flex h-6 w-6 items-center justify-center rounded text-fg-faint transition-colors hover:bg-panel-2 hover:text-fg"
          >
            {showFileList ? <PanelRightClose size={13} /> : <PanelRightOpen size={13} />}
          </button>
        </div>
      </div>

      {/* Cooldown & Status Info Bar */}
      <div className="ugs-review-cooldown-bar" data-ugs-review-cooldown="true">
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          {scanning ? (
            <>
              <Loader2 size={11} className="shrink-0 animate-spin text-accent" />
              <span className="truncate">
                {t(locale, 'review.scanning').replace(
                  '{count}',
                  String(projectState?.scanProgress?.foundItems ?? 0),
                )}
              </span>
            </>
          ) : (
            <>
              <Clock size={11} className="shrink-0" />
              <span className="truncate">
                {t(locale, 'review.lastUpdated').replace(
                  '{time}',
                  formatRelativeAge(projectState?.lastRefreshedAtMs ?? null, nowMs, locale),
                )}
                {' · '}
                {t(locale, 'review.autoRefreshHint')}
              </span>
            </>
          )}
        </span>
        {isCentralizedVcs && (
          <span className="shrink-0 text-[10px] text-fg-faint" title={t(locale, 'review.onDemandDiffTip')}>
            {t(locale, 'review.onDemandDiffBadge')}
          </span>
        )}
      </div>

      {scanning && (
        <div className="ugs-review-progress-track" aria-hidden="true">
          <div className="ugs-review-progress-bar" />
        </div>
      )}

      {projectState?.error && (
        <div className="flex items-center gap-2 border-b border-status-error/30 bg-status-error/10 px-3 py-1.5 text-[11px] text-status-error">
          <AlertTriangle size={13} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate" title={projectState.error}>
            {projectState.error}
          </span>
        </div>
      )}

      {/* Main Split View: Left Diff + Right Changed Files */}
      <div className="ugs-review-pane-body">
        {(!compactLayout || !showFileList) && (
          <div className="ugs-review-diff-col">
            {activeFile ? (
              <>
                <div className="ugs-review-diff-header">
                  <div className="ugs-review-diff-file-title" title={activeFile.path}>
                    <span className="ugs-review-diff-file-name">{activeFileParts?.name}</span>
                    {activeFileParts?.dir && (
                      <span className="ugs-review-diff-file-dir">{activeFileParts.dir}</span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {activeFileCounts && !activeDiffEntry?.binary && (
                      <span className="ugs-review-stats">
                        <span className="ugs-review-stat-added">+{activeFileCounts.added}</span>
                        <span className="ugs-review-stat-removed">-{activeFileCounts.removed}</span>
                      </span>
                    )}
                    <div className="flex rounded bg-panel-2 p-0.5 text-[10px]">
                      <button
                        type="button"
                        onClick={() => setDiffMode('hunks')}
                        className={
                          'rounded px-1.5 py-0.5 transition-colors ' +
                          (diffMode === 'hunks' ? 'bg-panel text-fg' : 'text-fg-faint hover:text-fg')
                        }
                      >
                        {t(locale, 'review.modeHunks')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setDiffMode('full')}
                        className={
                          'rounded px-1.5 py-0.5 transition-colors ' +
                          (diffMode === 'full' ? 'bg-panel text-fg' : 'text-fg-faint hover:text-fg')
                        }
                      >
                        {t(locale, 'review.modeFull')}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadFileDiff(rootPath, activeFile, { force: true })}
                      title={t(locale, 'review.refreshFileDiff')}
                      aria-label={t(locale, 'review.refreshFileDiff')}
                      className="flex h-6 w-6 items-center justify-center rounded text-fg-faint hover:bg-panel-2 hover:text-fg"
                    >
                      <RefreshCw
                        size={12}
                        className={activeDiffEntry?.status === 'loading' ? 'animate-spin text-accent' : ''}
                      />
                    </button>
                    {onOpenFilePreview && activeFile.status !== 'deleted' && (
                      <button
                        type="button"
                        onClick={() =>
                          onOpenFilePreview(
                            {
                              path: activeFile.path,
                              basename: activeFileParts?.name ?? activeFile.path,
                            },
                            rootPath,
                          )
                        }
                        title={t(locale, 'review.openInPreview')}
                        aria-label={t(locale, 'review.openInPreview')}
                        className="flex h-6 w-6 items-center justify-center rounded text-fg-faint hover:bg-panel-2 hover:text-fg"
                      >
                        <ExternalLink size={12} />
                      </button>
                    )}
                  </div>
                </div>

                <div className="ugs-review-diff-scroll ugs-autohide-scroll">
                  {!activeDiffEntry || activeDiffEntry.status === 'loading' ? (
                    <div className="flex h-32 items-center justify-center gap-2 text-xs text-fg-faint">
                      <Loader2 size={14} className="animate-spin text-accent" />
                      <span>{t(locale, 'review.loadingDiff')}</span>
                    </div>
                  ) : activeDiffEntry.status === 'error' ? (
                    <div className="p-4 text-xs text-status-error">
                      {activeDiffEntry.error || t(locale, 'review.diffFailed')}
                    </div>
                  ) : activeDiffEntry.binary ? (
                    <div className="flex h-32 items-center justify-center p-4 text-xs text-fg-faint">
                      {t(locale, 'review.binaryFile')}
                    </div>
                  ) : diffBlocks.length === 0 ? (
                    <div className="flex h-32 items-center justify-center p-4 text-xs text-fg-faint">
                      {t(locale, 'review.noLineDiff')}
                    </div>
                  ) : (
                    <div className="ugs-review-diff-lines">
                      {diffBlocks.map((block) => {
                        if (block.type === 'collapsed') {
                          return (
                            <button
                              key={`fold:${block.id}`}
                              type="button"
                              onClick={() => toggleExpandHunk(block.id)}
                              className="ugs-review-hunk-separator"
                            >
                              <span>
                                @@ {t(locale, 'review.expandLines').replace('{count}', String(block.hiddenCount))} @@
                              </span>
                            </button>
                          );
                        }
                        const { row } = block;
                        const highlighted = highlightCode(row.text, activeLanguage);
                        return (
                          <div
                            key={row.key}
                            className={
                              'ugs-review-diff-row' +
                              (row.tone ? ` ugs-review-diff-row--${row.tone}` : '')
                            }
                          >
                            <span className="ugs-review-diff-lno">
                              {row.newLine ?? row.oldLine ?? ''}
                            </span>
                            <span className="ugs-review-diff-marker">{row.marker}</span>
                            <code
                              className={`ugs-review-diff-code ${highlighted.className}`}
                              dangerouslySetInnerHTML={{ __html: highlighted.html || ' ' }}
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-fg-faint">
                <FileDiff size={22} className="text-fg-faint/70" />
                <p>
                  {source === 'none' && !scanning && projectState?.lastRefreshedAtMs
                    ? t(locale, 'review.noVcsDetected')
                    : t(locale, 'review.noChanges')}
                </p>
              </div>
            )}
          </div>
        )}

        {!compactLayout && showFileList && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t(locale, 'common.resizeSplit')}
            title={t(locale, 'common.resizeSplit')}
            onMouseDown={onFileListResizeStart}
            data-ugs-review-split="true"
            className="group relative z-20 flex w-1.5 shrink-0 cursor-col-resize items-stretch justify-center"
          >
            <div className="h-full w-0.5 bg-transparent transition-colors group-hover:bg-accent/40 group-active:bg-accent/60" />
          </div>
        )}

        {showFileList && (
          <div
            className={
              'ugs-review-files-col' + (compactLayout ? ' ugs-review-files-col--full' : '')
            }
            style={compactLayout ? undefined : { width: fileListWidth }}
          >
            {searchOpen && (
              <div className="ugs-review-files-search">
                <input
                  type="search"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder={t(locale, 'review.searchPlaceholder')}
                  autoFocus
                />
              </div>
            )}

            <div className="ugs-review-files-scroll ugs-autohide-scroll">
              {source === 'git' ? (
                <>
                  <div className="ugs-review-group-title">
                    <span>{t(locale, 'review.stagedChanges')}</span>
                    <span className="font-mono text-[10px]">{stagedFiles.length}</span>
                  </div>
                  {stagedFiles.length === 0 ? (
                    <div className="px-3 py-1 text-[11px] text-fg-faint">
                      {t(locale, 'review.noFileChanges')}
                    </div>
                  ) : (
                    stagedFiles.map(renderFileRow)
                  )}

                  <div className="ugs-review-group-title mt-2">
                    <span>{t(locale, 'review.changes')}</span>
                    <span className="font-mono text-[10px]">{unstagedFiles.length}</span>
                  </div>
                  {unstagedFiles.length === 0 ? (
                    <div className="px-3 py-1 text-[11px] text-fg-faint">
                      {t(locale, 'review.noFileChanges')}
                    </div>
                  ) : (
                    unstagedFiles.map(renderFileRow)
                  )}
                </>
              ) : (
                <>
                  <div className="ugs-review-group-title">
                    <span>{t(locale, 'review.changes')}</span>
                    <span className="font-mono text-[10px]">{filteredFiles.length}</span>
                  </div>
                  {filteredFiles.length === 0 ? (
                    <div className="px-3 py-1 text-[11px] text-fg-faint">
                      {t(locale, 'review.noFileChanges')}
                    </div>
                  ) : (
                    filteredFiles.map(renderFileRow)
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
