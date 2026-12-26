import {
  type ReactNode,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Box,
  ChevronRight,
  Code2,
  Crosshair,
  File,
  FileDiff,
  FilePen,
  FileText,
  Folder,
  FolderOpen,
  History,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Loader2,
  Lock,
  LockOpen,
  RefreshCw,
  X,
} from 'lucide-react';
import FilePreviewDrawer from '@/components/ai/FilePreviewDrawer';
import { type FileRef } from '@/components/ai/lib/filePath';
import { hasToolSentinel } from '@/components/ai/lib/toolEvent';
import GameTeamPanel, {
  OPEN_GAME_TEAM_DETAILS_EVENT,
  type OpenGameTeamDetailsEventDetail,
} from '@/panels/GameTeamPanel';
import WorkspaceReviewPane from '@/panels/WorkspaceReviewPane';
import {
  OPEN_PROJECT_RIGHT_PANEL_FILE_PREVIEW_EVENT,
  OPEN_PROJECT_RIGHT_PANEL_SESSION_FILES_EVENT,
  SELECT_PROJECT_RIGHT_PANEL_TAB_EVENT,
  CLOSE_PROJECT_RIGHT_PANEL_EVENT,
  TOGGLE_PROJECT_RIGHT_PANEL_EVENT,
  PROJECT_RIGHT_PANEL_VISIBILITY_EVENT,
  type OpenProjectRightPanelFilePreviewEventDetail,
  type ProjectRightPanelTab,
} from '@/panels/projectRightPanelEvents';
import { t, type Locale } from '@/lib/i18n';
import {
  buildSessionFileTree,
  countSessionFileChanges,
  type SessionFileEntry,
  type SessionFileTreeNode,
} from '@/lib/sessionFiles';
import { collectSessionEditedFiles } from '@/lib/turnFileChanges';
import {
  SESSION_CHANGES_UPDATED_EVENT,
  readPersistedSessionChanges,
  sessionChangesCacheKey,
} from '@/lib/sessionChanges';
import {
  applyProjectFileDragDropEffect,
  finishProjectFileDrag,
  setProjectFileDragData,
  updateProjectFileDragPoint,
} from '@/lib/projectFileDrag';
import {
  PROJECT_FILE_TREE_MIN_WIDTH,
  projectFileTreeDefaultWidth,
  projectFileTreeMaxWidth,
  REVIEW_PANEL_MIN_WIDTH,
  reviewPanelDefaultWidth,
  reviewPanelMaxWidth,
} from '@/lib/projectFileTreeSizing';
import {
  listWorkspaceDirectory,
  openLocalPath,
  engineRevealAsset,
  previewLocalFile,
  collectWorkspacePathsToP4PendingList,
  type WorkspaceChanges,
  type WorkspaceTreeEntry,
} from '@/lib/tauri';
import { useResizableWidth } from '@/lib/useResizableWidth';
import { attachAutoHideScroll } from '@/hooks/useAutoHideScroll';
import {
  normalizeWorkspacePath,
  uniqueWorkspaceHistory,
  workspacePathKey,
} from '@/lib/workspaceHistory';
import {
  isRemoteWorkspacePath,
  listRemoteWorkspaceDirectory,
  previewRemoteWorkspaceFile,
  REMOTE_WORKSPACE_FILES_UPDATED_EVENT,
  type RemoteWorkspaceFilesUpdatedDetail,
} from '@/lib/remoteWorkspace';
import { basename } from '@/lib/folderPicker';
import { useStore } from '@/store/useStore';

type ProjectPanelTab = ProjectRightPanelTab;
type ProjectTreeViewMode = 'tree' | 'preview';
type ProjectEngine = 'unreal' | 'unity' | 'godot' | 'cocos' | 'generic';

type SessionFilesStatus = 'idle' | 'loading' | 'ready';
type SessionFileChangeCounts = ReturnType<typeof countSessionFileChanges>;
type SessionFilesViewState = {
  key: string;
  status: SessionFilesStatus;
  files: SessionFileEntry[];
  counts: SessionFileChangeCounts;
  tree: SessionFileTreeNode[];
};
type SessionPanelWorkWindow = Window & {
  requestIdleCallback?: (
    callback: () => void,
    options?: { timeout?: number },
  ) => number;
  cancelIdleCallback?: (handle: number) => void;
};

type ThumbnailState =
  | { status: 'loading'; lastAccessed: number }
  | { status: 'ready'; dataUrl: string; lastAccessed: number }
  | { status: 'error'; lastAccessed: number };

type ThumbnailCache = Record<string, ThumbnailState>;
type ThumbnailVisibility = Record<string, true>;
type ProjectEntryContextMenuState =
  | null
  | {
      x: number;
      y: number;
      entry: WorkspaceTreeEntry;
      cwd?: string;
      collectP4Paths?: string[];
    };

const EMPTY_SESSION_FILE_COUNTS: SessionFileChangeCounts = {
  added: 0,
  modified: 0,
  deleted: 0,
  renamed: 0,
};
const EMPTY_SESSION_FILES: SessionFileEntry[] = [];
const EMPTY_SESSION_FILE_TREE: SessionFileTreeNode[] = [];

function emptySessionFilesViewState(
  key = '',
  status: SessionFilesStatus = 'idle',
): SessionFilesViewState {
  return {
    key,
    status,
    files: [],
    counts: EMPTY_SESSION_FILE_COUNTS,
    tree: [],
  };
}

function sessionFileEntriesEqual(
  a: SessionFileEntry[],
  b: SessionFileEntry[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((entry, index) => {
    const other = b[index];
    return (
      entry.path === other.path &&
      entry.basename === other.basename &&
      entry.action === other.action &&
      entry.changeStatus === other.changeStatus &&
      entry.touchCount === other.touchCount &&
      entry.lastTouchedAt === other.lastTouchedAt
    );
  });
}

function scheduleSessionPanelWork(callback: () => void): () => void {
  if (typeof window === 'undefined') {
    const timer = globalThis.setTimeout(callback, 0);
    return () => globalThis.clearTimeout(timer);
  }

  const panelWindow = window as SessionPanelWorkWindow;
  let idleHandle: number | null = null;
  const timer = window.setTimeout(() => {
    if (typeof panelWindow.requestIdleCallback === 'function') {
      idleHandle = panelWindow.requestIdleCallback(callback, { timeout: 250 });
      return;
    }
    callback();
  }, 0);

  return () => {
    window.clearTimeout(timer);
    if (
      idleHandle !== null &&
      typeof panelWindow.cancelIdleCallback === 'function'
    ) {
      panelWindow.cancelIdleCallback(idleHandle);
    }
  };
}

type DirectoryState =
  | {
      status: 'loading';
      entries: WorkspaceTreeEntry[];
    }
  | {
      status: 'ready';
      entries: WorkspaceTreeEntry[];
      truncated: boolean;
      totalEntries: number;
    }
  | {
      status: 'error';
      entries: WorkspaceTreeEntry[];
      message: string;
    };

interface WorkspaceTreeState {
  rootPath: string;
  directories: Record<string, DirectoryState>;
  expanded: Record<string, boolean>;
}

type WorkspaceTreeCache = Record<string, WorkspaceTreeState>;

interface ProjectTreeRenderEntry {
  entry: WorkspaceTreeEntry;
  virtualDeleted: boolean;
}

const IMAGE_EXTENSIONS = new Set([
  'png',
  'apng',
  'jpg',
  'jpeg',
  'jpe',
  'jfif',
  'gif',
  'webp',
  'bmp',
  'dib',
  'ico',
  'cur',
  'svg',
  'avif',
]);

const CODE_EXTENSIONS = new Set([
  'c',
  'cc',
  'cpp',
  'cs',
  'css',
  'gd',
  'h',
  'hpp',
  'html',
  'js',
  'json',
  'jsx',
  'rs',
  'ts',
  'tsx',
  'vue',
  'xml',
  'yaml',
  'yml',
]);

const ENGINE_LABELS: Record<ProjectEngine, string> = {
  unreal: 'Unreal',
  unity: 'Unity',
  godot: 'Godot',
  cocos: 'Cocos',
  generic: '项目',
};

const ENGINE_BADGES: Record<ProjectEngine, string> = {
  unreal: 'UE',
  unity: 'UNITY',
  godot: 'GODOT',
  cocos: 'COCOS',
  generic: 'FILE',
};

const THUMBNAIL_CACHE_LIMIT = 96;
const THUMBNAIL_LOAD_BATCH_SIZE = 12;
const THUMBNAIL_ROOT_MARGIN = '280px 0px';
const CONTEXT_MENU_WIDTH = 176;
const CONTEXT_MENU_HEIGHT = 108;
const CONTEXT_MENU_MARGIN = 8;
function projectRightPanelVisible(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia('(min-width: 1024px)').matches;
  }
  return window.innerWidth >= 1024;
}

function findSessionChatOverlayHost(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const surface = document.querySelector<HTMLElement>('[data-ugs-chat-surface]');
  if (!surface) return null;
  return surface.querySelector('aside.ugs-preview-chat:not([hidden])') ? surface : null;
}

function useSessionChatOverlayHost(active: boolean): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(() =>
    active ? findSessionChatOverlayHost() : null,
  );
  useLayoutEffect(() => {
    if (!active) {
      setHost(null);
      return;
    }
    const update = () => setHost(findSessionChatOverlayHost());
    update();
    const surface = document.querySelector<HTMLElement>('[data-ugs-chat-surface]');
    if (!surface || typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(update);
    observer.observe(surface, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden'],
    });
    return () => observer.disconnect();
  }, [active]);
  return active ? host : null;
}

function directoryKey(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return '';
  return name.slice(dot + 1).toLowerCase();
}

function isImageEntry(entry: WorkspaceTreeEntry): boolean {
  return entry.kind === 'file' && IMAGE_EXTENSIONS.has(fileExtension(entry.name));
}

function thumbnailKey(entry: WorkspaceTreeEntry): string {
  return `${entry.path}::${entry.modifiedAtMs ?? ''}::${entry.sizeBytes ?? ''}`;
}

function pruneThumbnailCache(
  cache: ThumbnailCache,
  visibleThumbnails: ThumbnailVisibility,
): ThumbnailCache {
  const readyEntries = Object.entries(cache).filter(
    ([, thumbnail]) => thumbnail.status === 'ready',
  );
  if (readyEntries.length <= THUMBNAIL_CACHE_LIMIT) return cache;

  const evictable = readyEntries
    .filter(([key]) => !visibleThumbnails[key])
    .sort(([, a], [, b]) => a.lastAccessed - b.lastAccessed);
  const overflow = readyEntries.length - THUMBNAIL_CACHE_LIMIT;
  if (overflow <= 0 || evictable.length === 0) return cache;

  const next = { ...cache };
  for (const [key] of evictable.slice(0, overflow)) {
    delete next[key];
  }
  return next;
}

function detectProjectEngine(entries: WorkspaceTreeEntry[] | undefined): ProjectEngine {
  if (!entries || entries.length === 0) return 'generic';
  const names = new Set(entries.map((entry) => entry.name.toLowerCase()));
  const hasDirectory = (name: string) =>
    entries.some(
      (entry) => entry.kind === 'directory' && entry.name.toLowerCase() === name,
    );
  const hasFile = (name: string) =>
    entries.some(
      (entry) => entry.kind === 'file' && entry.name.toLowerCase() === name,
    );

  if (
    entries.some(
      (entry) =>
        entry.kind === 'file' && entry.name.toLowerCase().endsWith('.uproject'),
    )
  ) {
    return 'unreal';
  }
  if (
    hasDirectory('content') &&
    hasDirectory('config') &&
    (hasDirectory('source') || names.has('saved'))
  ) {
    return 'unreal';
  }
  if (hasFile('project.godot')) return 'godot';
  if (
    hasDirectory('assets') &&
    (hasFile('project.json') || hasDirectory('settings'))
  ) {
    return 'cocos';
  }
  if (
    hasDirectory('assets') &&
    hasDirectory('projectsettings') &&
    (hasDirectory('packages') || hasDirectory('library'))
  ) {
    return 'unity';
  }
  return 'generic';
}

function entryPreviewLabel(entry: WorkspaceTreeEntry, engine: ProjectEngine): string {
  if (entry.kind === 'directory') {
    const lower = entry.name.toLowerCase();
    if (engine === 'unreal' && lower === 'content') return 'CONTENT';
    if (engine === 'unity' && lower === 'assets') return 'ASSETS';
    if (engine === 'godot' && lower === 'addons') return 'ADDONS';
    if (engine === 'cocos' && lower === 'assets') return 'ASSETS';
    return 'DIR';
  }

  const ext = fileExtension(entry.name);
  if (IMAGE_EXTENSIONS.has(ext)) return ext.toUpperCase() || 'IMG';

  if (engine === 'unreal') {
    if (ext === 'umap') return 'MAP';
    if (ext === 'uasset') return 'ASSET';
    if (ext === 'uproject') return 'UPROJ';
  }
  if (engine === 'unity') {
    if (ext === 'unity') return 'SCENE';
    if (ext === 'prefab') return 'PREFAB';
    if (ext === 'mat') return 'MAT';
    if (ext === 'asset') return 'ASSET';
    if (ext === 'cs') return 'C#';
  }
  if (engine === 'godot') {
    if (ext === 'tscn' || ext === 'scn') return 'SCENE';
    if (ext === 'tres' || ext === 'res') return 'RES';
    if (ext === 'gd') return 'GD';
    if (entry.name.toLowerCase() === 'project.godot') return 'PROJECT';
  }
  if (engine === 'cocos') {
    if (ext === 'scene') return 'SCENE';
    if (ext === 'prefab') return 'PREFAB';
    if (ext === 'fire') return 'SCENE';
    if (ext === 'ts') return 'TS';
    if (entry.name.toLowerCase() === 'project.json') return 'PROJECT';
  }

  if (CODE_EXTENSIONS.has(ext)) return ext.toUpperCase();
  return ext ? ext.toUpperCase() : 'FILE';
}

function previewSurface(engine: ProjectEngine, entry: WorkspaceTreeEntry): string {
  if (entry.kind === 'directory') {
    return 'linear-gradient(135deg, color-mix(in oklab, var(--accent-2) 34%, var(--panel-2)), var(--panel))';
  }
  if (isImageEntry(entry)) {
    return 'linear-gradient(135deg, color-mix(in oklab, var(--accent-3) 36%, var(--panel-2)), var(--panel))';
  }
  if (engine === 'unreal') {
    return 'linear-gradient(135deg, #111827, #334155 48%, #f59e0b)';
  }
  if (engine === 'unity') {
    return 'linear-gradient(135deg, #0f172a, #1f2937 48%, #38bdf8)';
  }
  if (engine === 'godot') {
    return 'linear-gradient(135deg, #0b1220, #1d4ed8 48%, #60a5fa)';
  }
  if (engine === 'cocos') {
    return 'linear-gradient(135deg, #102331, #145c64 48%, #22d3ee)';
  }
  return 'linear-gradient(135deg, var(--panel-2), color-mix(in oklab, var(--accent) 28%, var(--panel)))';
}

function contextMenuPosition(
  event: ReactMouseEvent,
): Pick<NonNullable<ProjectEntryContextMenuState>, 'x' | 'y'> {
  if (typeof window === 'undefined') {
    return { x: event.clientX, y: event.clientY };
  }
  return {
    x: Math.max(
      CONTEXT_MENU_MARGIN,
      Math.min(
        event.clientX,
        window.innerWidth - CONTEXT_MENU_WIDTH - CONTEXT_MENU_MARGIN,
      ),
    ),
    y: Math.max(
      CONTEXT_MENU_MARGIN,
      Math.min(
        event.clientY,
        window.innerHeight - CONTEXT_MENU_HEIGHT - CONTEXT_MENU_MARGIN,
      ),
    ),
  };
}

function PreviewGlyph({
  entry,
  engine,
}: {
  entry: WorkspaceTreeEntry;
  engine: ProjectEngine;
}) {
  if (entry.kind === 'directory') return <FolderOpen size={28} />;
  if (isImageEntry(entry)) return <ImageIcon size={28} />;
  if (CODE_EXTENSIONS.has(fileExtension(entry.name))) return <Code2 size={28} />;
  if (engine !== 'generic') return <Box size={29} />;
  return <FileText size={28} />;
}

function PreviewCard({
  entry,
  engine,
  thumbnail,
  thumbnailId,
  draggable,
  onVisibilityChange,
  onOpen,
  onDragStart,
  onDrag,
  onDragEnd,
  onContextMenu,
}: {
  entry: WorkspaceTreeEntry;
  engine: ProjectEngine;
  thumbnail?: ThumbnailState;
  thumbnailId: string;
  draggable: boolean;
  onVisibilityChange: (key: string, visible: boolean) => void;
  onOpen: () => void;
  onDragStart: (event: ReactDragEvent<HTMLButtonElement>) => void;
  onDrag: (event: ReactDragEvent<HTMLButtonElement>) => void;
  onDragEnd: (event: ReactDragEvent<HTMLButtonElement>) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}) {
  const cardRef = useRef<HTMLButtonElement | null>(null);
  const dataUrl = thumbnail?.status === 'ready' ? thumbnail.dataUrl : null;
  const label = entryPreviewLabel(entry, engine);
  const imageEntry = isImageEntry(entry);

  useEffect(() => {
    if (!imageEntry) return;
    const node = cardRef.current;
    if (!node) return;

    if (typeof window === 'undefined' || !('IntersectionObserver' in window)) {
      onVisibilityChange(thumbnailId, true);
      return () => onVisibilityChange(thumbnailId, false);
    }

    const observer = new IntersectionObserver(
      ([observed]) => {
        onVisibilityChange(thumbnailId, observed?.isIntersecting === true);
      },
      {
        root: null,
        rootMargin: THUMBNAIL_ROOT_MARGIN,
        threshold: 0.01,
      },
    );
    observer.observe(node);

    return () => {
      observer.disconnect();
      onVisibilityChange(thumbnailId, false);
    };
  }, [imageEntry, onVisibilityChange, thumbnailId]);

  return (
    <button
      ref={cardRef}
      type="button"
      draggable={draggable}
      onDragStart={onDragStart}
      onDrag={onDrag}
      onDragEnd={onDragEnd}
      onContextMenu={onContextMenu}
      onClick={onOpen}
      title={entry.path}
      className={
        'group min-w-0 overflow-hidden rounded-md border border-border bg-panel-2 text-left transition-colors hover:border-accent hover:bg-panel ' +
        (draggable ? 'cursor-grab active:cursor-grabbing ' : 'cursor-default ') +
        (entry.hidden ? 'opacity-65' : '')
      }
    >
      <div
        className="relative flex h-[76px] items-center justify-center overflow-hidden border-b border-border-soft text-white"
        style={{ background: previewSurface(engine, entry) }}
      >
        {dataUrl ? (
          <img
            src={dataUrl}
            alt=""
            draggable={false}
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-black/10 text-white/90">
            <PreviewGlyph entry={entry} engine={engine} />
            <span className="max-w-[86%] truncate text-[10px] font-semibold tracking-normal">
              {engine === 'generic' ? entryPreviewLabel(entry, engine) : ENGINE_BADGES[engine]}
            </span>
          </div>
        )}
        {thumbnail?.status === 'loading' && (
          <Loader2 size={16} className="absolute right-1.5 top-1.5 animate-spin text-white/80" />
        )}
        <span className="absolute bottom-1 left-1 rounded bg-black/55 px-1.5 py-0.5 text-[9px] font-medium leading-none text-white/90">
          {label}
        </span>
      </div>
      <span
        className="block h-9 overflow-hidden px-1.5 py-1 text-[11px] leading-4 text-fg-dim group-hover:text-fg"
        style={{
          display: '-webkit-box',
          WebkitBoxOrient: 'vertical',
          WebkitLineClamp: 2,
        }}
      >
        {entry.name}
      </span>
    </button>
  );
}

function ProjectEntryContextMenu({
  x,
  y,
  revealLabel,
  engineLabel,
  collectToP4Label,
  showEngineItem,
  showCollectToP4Item,
  onReveal,
  onRevealInEngine,
  onCollectToP4PendingList,
}: {
  x: number;
  y: number;
  revealLabel: string;
  engineLabel: string;
  collectToP4Label: string;
  showEngineItem: boolean;
  showCollectToP4Item: boolean;
  onReveal: () => void;
  onRevealInEngine: () => void;
  onCollectToP4PendingList: () => void;
}) {
  return (
    <div
      role="menu"
      data-ugs-project-file-menu="true"
      className="fixed z-[70] min-w-[176px] rounded-md border border-border bg-panel py-1 text-xs text-fg shadow-xl"
      style={{ left: x, top: y }}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {showEngineItem && (
        <button
          type="button"
          role="menuitem"
          onClick={onRevealInEngine}
          className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-border-soft"
        >
          <Crosshair size={13} className="shrink-0 text-fg-faint" />
          <span className="truncate">{engineLabel}</span>
        </button>
      )}
      {showCollectToP4Item && (
        <button
          type="button"
          role="menuitem"
          onClick={onCollectToP4PendingList}
          className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-border-soft"
        >
          <FilePen size={13} className="shrink-0 text-fg-faint" />
          <span className="truncate">{collectToP4Label}</span>
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        onClick={onReveal}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-border-soft"
      >
        <FolderOpen size={13} className="shrink-0 text-fg-faint" />
        <span className="truncate">{revealLabel}</span>
      </button>
    </div>
  );
}

function fileRefFromEntry(entry: WorkspaceTreeEntry): FileRef {
  return {
    path: entry.path,
    basename: entry.name,
  };
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message === 'NO_BACKEND') {
    return '当前浏览器模式不能读取本机文件。请使用桌面端。';
  }
  return err instanceof Error ? err.message : String(err);
}

function compareTreeEntries(a: WorkspaceTreeEntry, b: WorkspaceTreeEntry): number {
  if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
  return a.name
    .toLocaleLowerCase()
    .localeCompare(b.name.toLocaleLowerCase()) || a.name.localeCompare(b.name);
}

function buildRenderEntries(entries: WorkspaceTreeEntry[]): ProjectTreeRenderEntry[] {
  return entries
    .map((entry) => ({ entry, virtualDeleted: false }))
    .sort((a, b) => compareTreeEntries(a.entry, b.entry));
}

function collectSessionTreeFilePaths(node: SessionFileTreeNode): string[] {
  if (node.type === 'file') return [node.entry.path];
  return node.children.flatMap(collectSessionTreeFilePaths);
}

function isP4WorkspaceChanges(snapshot: WorkspaceChanges | null | undefined): boolean {
  return snapshot?.source?.toLocaleLowerCase() === 'p4';
}

function isAbsoluteLocalPath(path: string): boolean {
  const slashPath = path.trim().replace(/\\/g, '/');
  return (
    /^[A-Za-z]:\//.test(slashPath) ||
    /^\/\/[^/]+\/[^/]+/.test(slashPath) ||
    slashPath.startsWith('/')
  );
}

function pathIsInsideRoot(path: string, root: string): boolean {
  const pathKey = workspacePathKey(path);
  const rootKey = workspacePathKey(root);
  if (!pathKey || !rootKey) return false;
  if (pathKey === rootKey) return true;
  const rootPrefix = rootKey.endsWith('/') ? rootKey : `${rootKey}/`;
  return pathKey.startsWith(rootPrefix);
}

function sessionFileCwdForPath(
  path: string,
  roots: readonly string[],
  fallback: string | undefined,
): string | undefined {
  if (!isAbsoluteLocalPath(path)) return fallback;
  const matches = roots
    .map((root) => normalizeWorkspacePath(root))
    .filter((root) => root && pathIsInsideRoot(path, root))
    .sort((a, b) => workspacePathKey(b).length - workspacePathKey(a).length);
  return matches[0] || fallback;
}

function sessionFileBadgeLabel(locale: Locale, entry: SessionFileEntry): string {
  if (entry.changeStatus === 'added') return t(locale, 'sessionFiles.statusAdded');
  if (entry.changeStatus === 'deleted') return t(locale, 'sessionFiles.statusDeleted');
  if (entry.changeStatus === 'renamed') return t(locale, 'sessionFiles.statusRenamed');
  if (entry.changeStatus === 'modified') return t(locale, 'sessionFiles.statusModified');
  return entry.action === 'edited'
    ? t(locale, 'sessionFiles.actionEdited')
    : t(locale, 'sessionFiles.actionRead');
}

function sessionFileBadgeClass(entry: SessionFileEntry): string {
  if (entry.changeStatus === 'added') return 'border-status-success/45 text-status-success';
  if (entry.changeStatus === 'deleted') return 'border-status-error/45 text-status-error';
  if (entry.changeStatus === 'renamed') return 'border-status-warning/45 text-status-warning';
  if (entry.changeStatus === 'modified') return 'border-accent/45 text-accent';
  return entry.action === 'edited'
    ? 'border-accent/45 text-accent'
    : 'border-border-soft text-fg-faint';
}

function sessionFileCountLine(
  locale: Locale,
  total: number,
  counts: ReturnType<typeof countSessionFileChanges>,
): string {
  const base = t(locale, 'sessionFiles.count').replace('{count}', String(total));
  const changed = counts.added + counts.modified + counts.deleted + counts.renamed;
  if (changed === 0) return base;
  const parts = [
    `${t(locale, 'sessionFiles.statusAdded')} ${counts.added}`,
    `${t(locale, 'sessionFiles.statusModified')} ${counts.modified}`,
    `${t(locale, 'sessionFiles.statusDeleted')} ${counts.deleted}`,
  ];
  if (counts.renamed > 0) {
    parts.push(`${t(locale, 'sessionFiles.statusRenamed')} ${counts.renamed}`);
  }
  return `${base} · ${parts.join(' · ')}`;
}

export default function ProjectFileTree() {
  const locale = useStore((s) => s.locale);
  const workspaces = useStore((s) => s.workspaces);
  const activeWorkspaceId = useStore((s) => s.activeWorkspaceId);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const composerWorkspace = useStore((s) => s.composer.workspace);
  const composerWorkspaceFolders = useStore((s) => s.composer.workspaceFolders);
  // 与输入框上方的会话改动汇总共用累计确认改动记录。
  const sessionToolActivityKey = useStore((s) =>
    s.messages
      .filter((message) => message.role === 'assistant' && !message.localOnly && (hasToolSentinel(message.text) || message.fileChanges))
      .map((message) => `${message.id}:${message.createdAt ?? 0}:${message.text}:${JSON.stringify(message.fileChanges ?? null)}`)
      .join('\n'),
  );
  const sessionActivityVersion = useStore(
    (s) =>
      `${s.aiEditingSessions.length}:${s.chattingSessions.length}:${s.runningSessions.length}`,
  );
  const [cache, setCache] = useState<WorkspaceTreeCache>({});
  const cacheRef = useRef(cache);
  const [previewRef, setPreviewRef] = useState<FileRef | null>(null);
  const [pinnedPreviewPath, setPinnedPreviewPath] = useState<string | null>(null);
  useEffect(() => {
    if (!previewRef) setPinnedPreviewPath(null);
  }, [previewRef]);
  const previewPinned = Boolean(previewRef && pinnedPreviewPath === previewRef.path);
  const [panelLocked, setPanelLocked] = useState(() => {
    try {
      return window.localStorage.getItem('ultragamestudio.projectRightPanelLocked.v1') === 'true';
    } catch {
      return false;
    }
  });
  const panelLockedRef = useRef(panelLocked);
  const [panelOpen, setPanelOpen] = useState(panelLocked);
  useEffect(() => {
    panelLockedRef.current = panelLocked;
    try {
      window.localStorage.setItem('ultragamestudio.projectRightPanelLocked.v1', String(panelLocked));
    } catch {
      // Keep locking available when browser storage is unavailable.
    }
  }, [panelLocked]);
  const panelRef = useRef<HTMLElement | null>(null);
  const [teamDetailsPreview, setTeamDetailsPreview] = useState<{
    nodeId?: string;
  } | null>(null);
  // 预览抽屉解析相对路径时使用的工作目录。「文件」标签用当前选中的根目录，
  // 「会话文件」标签则用会话自己的工作目录（见 openSessionFile），二者解耦，
  // 避免会话文件因为文件夹下拉条被切到子目录而解析到错误的绝对路径。
  const [previewCwd, setPreviewCwd] = useState<string | undefined>(undefined);
  const [previewDiffEnabled, setPreviewDiffEnabled] = useState(false);
  useEffect(() => {
    const toggle = () => {
      if (!projectRightPanelVisible()) return;
      setPreviewRef(null);
      setTeamDetailsPreview(null);
      setPreviewDiffEnabled(false);
      setPanelOpen((open) => !open);
    };
    window.addEventListener(TOGGLE_PROJECT_RIGHT_PANEL_EVENT, toggle);
    return () => window.removeEventListener(TOGGLE_PROJECT_RIGHT_PANEL_EVENT, toggle);
  }, []);
  useEffect(() => {
    setPanelOpen(panelLockedRef.current);
    setPreviewRef(null);
    setTeamDetailsPreview(null);
    setPreviewDiffEnabled(false);
  }, [activeWorkspaceId, activeSessionId]);
  // 「工作区改动」tab 已停用（会触发 P4 reconcile 洪水）。改为「会话文件」tab：
  // 只展示当前会话里 AI 修改过的文件；新增/修改/删除来自已落盘缓存。
  const [panelTab, setPanelTab] = useState<ProjectPanelTab>(() => {
    if (typeof window === 'undefined') return 'files';
    const stored = window.localStorage.getItem(
      'ultragamestudio.projectRightPanelTab.v1',
    );
    return stored === 'session' || stored === 'review' ? stored : 'files';
  });
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(PROJECT_RIGHT_PANEL_VISIBILITY_EVENT, { detail: { open: panelOpen, tab: panelTab } }));
  }, [panelOpen, panelTab]);
  const [viewMode, setViewMode] = useState<ProjectTreeViewMode>(() => {
    if (typeof window === 'undefined') return 'tree';
    return window.localStorage.getItem('ultragamestudio.projectFileTreeView.v1') ===
      'preview'
      ? 'preview'
      : 'tree';
  });
  const [previewDirectories, setPreviewDirectories] = useState<Record<string, string>>({});
  const [thumbnailCache, setThumbnailCache] = useState<ThumbnailCache>({});
  const [visibleThumbnails, setVisibleThumbnails] = useState<ThumbnailVisibility>({});
  const [contextMenu, setContextMenu] = useState<ProjectEntryContextMenuState>(null);
  const [collapsedSessionDirs, setCollapsedSessionDirs] = useState<Record<string, true>>({});
  const visibleThumbnailsRef = useRef<ThumbnailVisibility>({});

  useEffect(() => {
    // Embedded previews already own their outside-pointer handling.
    if (!panelOpen || panelLocked || previewRef || teamDetailsPreview) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || panelRef.current?.contains(target)) return;
      const element = target instanceof Element ? target : target.parentElement;
      // Keep the entry in place until click toggles/opens the panel. Closing on
      // pointerdown would reflow the chat and can also make a toggle reopen it.
      if (element?.closest(
        '[aria-controls~="ugs-project-file-panel"]:not(:disabled), ' +
        '[data-file-preview-trigger="true"]:not(:disabled), ' +
        '[data-file-preview-ignore-outside-pointer="true"], ' +
        '[data-ugs-project-file-menu="true"]',
      )) return;
      setPanelOpen(false);
      setContextMenu(null);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [panelOpen, panelLocked, previewRef, teamDetailsPreview]);

  useEffect(() => {
    cacheRef.current = cache;
  }, [cache]);

  useEffect(() => {
    visibleThumbnailsRef.current = visibleThumbnails;
  }, [visibleThumbnails]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [contextMenu]);

  const activeWorkspace = useMemo(
    () => workspaces.find((workspace) => workspace.id === activeWorkspaceId),
    [activeWorkspaceId, workspaces],
  );
  const activeWorkspacePath = activeWorkspace?.path?.trim() ?? '';
  const remoteWorkspaceSelected = isRemoteWorkspacePath(activeWorkspacePath);


  // The right-hand panel browses every folder attached to the active session:
  // the composer's primary workspace plus its extra folders (configured in
  // Project Settings → 概览 and inherited by new sessions). The folder bar lets
  // the user pick which root to browse; the tree below shows that root.
  const rootFolders = useMemo(() => {
    if (remoteWorkspaceSelected) return activeWorkspacePath ? [activeWorkspacePath] : [];
    const folders = uniqueWorkspaceHistory([
      composerWorkspace,
      ...composerWorkspaceFolders,
      activeWorkspacePath,
    ]);
    return folders;
  }, [
    composerWorkspace,
    composerWorkspaceFolders,
    activeWorkspacePath,
    remoteWorkspaceSelected,
  ]);
  const sessionChangesRootPath = rootFolders[0] ?? '';
  const sessionFileCwd = useMemo(
    () =>
      composerWorkspace?.trim() ||
      sessionChangesRootPath?.trim() ||
      rootFolders[0] ||
      undefined,
    [composerWorkspace, sessionChangesRootPath, rootFolders],
  );
  const activeSessionChangesCacheKey = useMemo(
    () =>
      sessionChangesCacheKey(
        activeWorkspaceId,
        activeSessionId,
        sessionChangesRootPath,
      ),
    [activeWorkspaceId, activeSessionId, sessionChangesRootPath],
  );
  const [sessionChangesSnapshotState, setSessionChangesSnapshotState] =
    useState<{
      cacheKey: string;
      snapshot: WorkspaceChanges | null;
    } | null>(null);
  const sessionChangesSnapshot =
    sessionChangesSnapshotState?.cacheKey === activeSessionChangesCacheKey
      ? sessionChangesSnapshotState.snapshot
      : null;
  const [sessionChangesVersion, setSessionChangesVersion] = useState(0);

  useEffect(() => {
    if (typeof window === 'undefined' || !activeSessionChangesCacheKey) return;
    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ cacheKey?: string }>).detail;
      if (detail?.cacheKey === activeSessionChangesCacheKey) {
        setSessionChangesVersion((value) => value + 1);
      }
    };
    window.addEventListener(SESSION_CHANGES_UPDATED_EVENT, onUpdated);
    return () => {
      window.removeEventListener(SESSION_CHANGES_UPDATED_EVENT, onUpdated);
    };
  }, [activeSessionChangesCacheKey]);

  useEffect(() => {
    let cancelled = false;
    if (
      !panelOpen ||
      panelTab !== 'session' ||
      !sessionChangesRootPath ||
      !activeSessionChangesCacheKey
    ) {
      return;
    }
    if (isRemoteWorkspacePath(sessionChangesRootPath)) {
      return;
    }
    const rootPath = sessionChangesRootPath;
    const cacheKey = activeSessionChangesCacheKey;
    const cancelWork = scheduleSessionPanelWork(() => {
      void readPersistedSessionChanges(rootPath, cacheKey)
        .then((snapshot) => {
          if (!cancelled) setSessionChangesSnapshotState({ cacheKey, snapshot });
        })
        .catch(() => {
          if (!cancelled) {
            setSessionChangesSnapshotState({ cacheKey, snapshot: null });
          }
        });
    });
    return () => {
      cancelled = true;
      cancelWork();
    };
  }, [
    panelTab,
    sessionChangesRootPath,
    activeSessionChangesCacheKey,
    sessionChangesVersion,
    sessionActivityVersion,
    panelOpen,
  ]);

  const sessionFilesViewKey = `${activeWorkspaceId ?? ''}:${
    activeSessionId ?? ''
  }:${activeSessionChangesCacheKey ?? ''}`;
  const [sessionFilesState, setSessionFilesState] =
    useState<SessionFilesViewState>(() => emptySessionFilesViewState());
  // 当前会话修改文件：解析消息流和合并持久快照都可能很重。切换会话时先让
  // 信息流完成首帧渲染，再异步填充右侧“会话文件”。
  useEffect(() => {
    if (!panelOpen || panelTab !== 'session') return;

    let cancelled = false;
    const key = sessionFilesViewKey;
    // 信息流流式刷新时纯文本 token 会高频变化；上面的 selector 只让工具哨兵变化
    // 触发本 effect。若当前会话已经 ready（即使文件数为 0），保持原内容和空态，
    // 在后台静默重算后再整体替换；只有切换会话/首次加载时才显示加载态。
    // 否则每来一行 token 都会把整棵会话文件树替换成居中转圈，造成右侧面板闪烁。
    setSessionFilesState((current) =>
      current.key === key && current.status === 'ready'
        ? current
        : emptySessionFilesViewState(key, 'loading'),
    );
    const cancelWork = scheduleSessionPanelWork(() => {
      if (cancelled) return;
      const files = collectSessionEditedFiles(useStore.getState().messages, composerWorkspace || undefined);
      if (cancelled) return;
      const nextState: SessionFilesViewState = {
        key,
        status: 'ready',
        files,
        counts: countSessionFileChanges(files),
        tree: buildSessionFileTree(files),
      };
      setSessionFilesState((current) => {
        if (
          current.key === key &&
          current.status === nextState.status &&
          sessionFileEntriesEqual(current.files, nextState.files)
        ) {
          return current;
        }
        return nextState;
      });
    });

    return () => {
      cancelled = true;
      cancelWork();
    };
  }, [
    panelTab,
    sessionFilesViewKey,
    sessionToolActivityKey,
    composerWorkspace,
    panelOpen,
  ]);
  const sessionFilesReady = sessionFilesState.key === sessionFilesViewKey;
  const sessionFiles = sessionFilesReady
    ? sessionFilesState.files
    : EMPTY_SESSION_FILES;
  const sessionFileChangeCounts = sessionFilesReady
    ? sessionFilesState.counts
    : EMPTY_SESSION_FILE_COUNTS;
  const sessionFileTree = sessionFilesReady
    ? sessionFilesState.tree
    : EMPTY_SESSION_FILE_TREE;
  const sessionFilesStatus: SessionFilesStatus = sessionFilesReady
    ? sessionFilesState.status
    : panelTab === 'session'
      ? 'loading'
      : 'idle';
  const sessionFilesP4CollectEnabled = isP4WorkspaceChanges(sessionChangesSnapshot);
  const cwdForSessionPath = useCallback(
    (path: string) => sessionFileCwdForPath(path, rootFolders, sessionFileCwd),
    [rootFolders, sessionFileCwd],
  );
  const [selectedRootKey, setSelectedRootKey] = useState<string>('');
  const selectedRootPath = useMemo(() => {
    if (rootFolders.length === 0) return '';
    const match = rootFolders.find(
      (path) => workspacePathKey(path) === selectedRootKey,
    );
    return match ?? rootFolders[0];
  }, [rootFolders, selectedRootKey]);
  const activeRootKey = selectedRootPath ? workspacePathKey(selectedRootPath) : '';

  useEffect(() => {
    if (!selectedRootPath) return;
    const key = workspacePathKey(selectedRootPath);
    if (key !== selectedRootKey) setSelectedRootKey(key);
  }, [selectedRootPath, selectedRootKey]);

  const activeTree = activeRootKey ? cache[activeRootKey] : undefined;
  const rootState = activeTree?.directories[''];
  const projectEngine = useMemo(
    () => detectProjectEngine(rootState?.entries),
    [rootState?.entries],
  );
  const previewDirectory = activeRootKey
    ? previewDirectories[activeRootKey] ?? ''
    : '';
  const previewDirectoryKey = directoryKey(previewDirectory);
  const previewDirectoryState = activeTree?.directories[previewDirectoryKey];
  const previewDirectoryEntries = useMemo(
    () => previewDirectoryState?.entries ?? [],
    [previewDirectoryState?.entries],
  );
  const { width, onResizeStart } = useResizableWidth({
    storageKey: 'ultragamestudio.projectFileTreeWidth.v1',
    defaultWidth: projectFileTreeDefaultWidth(),
    min: PROJECT_FILE_TREE_MIN_WIDTH,
    max: projectFileTreeMaxWidth(),
    edge: 'left',
  });
  const { width: reviewWidth, onResizeStart: onReviewResizeStart } = useResizableWidth({
    storageKey: 'ultragamestudio.projectReviewPanelWidth.v1',
    defaultWidth: reviewPanelDefaultWidth(),
    min: REVIEW_PANEL_MIN_WIDTH,
    max: reviewPanelMaxWidth(),
    edge: 'left',
  });
  const fileScrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = fileScrollRef.current;
    if (element) return attachAutoHideScroll(element, 900, 24, 'both');
  }, [panelOpen, previewRef, teamDetailsPreview]);

  const loadDirectory = useCallback(
    async (
      workspaceId: string,
      rootPath: string,
      relativePath: string,
      options: { force?: boolean; sync?: boolean } = {},
    ) => {
      const key = directoryKey(relativePath);
      const current = cacheRef.current[workspaceId];
      const sameRoot = current?.rootPath === rootPath;
      const existing = sameRoot ? current?.directories[key] : undefined;
      if (!options.force && existing) return;

      setCache((prev) => {
        const previous = prev[workspaceId];
        const keepWorkspace = previous?.rootPath === rootPath && !options.force;
        const nextTree: WorkspaceTreeState = {
          rootPath,
          directories: keepWorkspace ? { ...previous.directories } : {},
          expanded: keepWorkspace ? { ...previous.expanded } : {},
        };
        nextTree.directories[key] = {
          status: 'loading',
          entries: keepWorkspace
            ? previous.directories[key]?.entries ?? []
            : [],
        };
        const next = {
          ...prev,
          [workspaceId]: nextTree,
        };
        cacheRef.current = next;
        return next;
      });

      try {
        const listing = isRemoteWorkspacePath(rootPath)
          ? await listRemoteWorkspaceDirectory(rootPath, key, {
              sync: options.sync,
            })
          : await listWorkspaceDirectory(rootPath, key);
        setCache((prev) => {
          const previous = prev[workspaceId];
          if (!previous || previous.rootPath !== rootPath) return prev;
          const nextTree: WorkspaceTreeState = {
            ...previous,
            rootPath: listing.rootPath,
            directories: {
              ...previous.directories,
              [key]: {
                status: 'ready',
                entries: listing.entries,
                truncated: listing.truncated,
                totalEntries: listing.totalEntries,
              },
            },
          };
          const next = {
            ...prev,
            [workspaceId]: nextTree,
          };
          cacheRef.current = next;
          return next;
        });
      } catch (err) {
        setCache((prev) => {
          const previous = prev[workspaceId];
          if (!previous || previous.rootPath !== rootPath) return prev;
          const nextTree: WorkspaceTreeState = {
            ...previous,
            directories: {
              ...previous.directories,
              [key]: {
                status: 'error',
                entries: previous.directories[key]?.entries ?? [],
                message: errorMessage(err),
              },
            },
          };
          const next = {
            ...prev,
            [workspaceId]: nextTree,
          };
          cacheRef.current = next;
          return next;
        });
      }
    },
    [],
  );

  const updateViewMode = useCallback((nextMode: ProjectTreeViewMode) => {
    setViewMode(nextMode);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('ultragamestudio.projectFileTreeView.v1', nextMode);
    }
  }, []);

  const updatePanelTab = useCallback((nextTab: ProjectPanelTab) => {
    setTeamDetailsPreview(null);
    setPanelTab(nextTab);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('ultragamestudio.projectRightPanelTab.v1', nextTab);
    }
  }, []);

  useEffect(() => {
    const selectTab = (event: Event) => {
      const tab = (event as CustomEvent<{ tab: ProjectPanelTab }>).detail?.tab;
      if (tab !== 'files' && tab !== 'session' && tab !== 'review') return;
      const close = panelOpen && panelTab === tab && !previewRef && !teamDetailsPreview;
      setPreviewRef(null);
      setTeamDetailsPreview(null);
      setPreviewDiffEnabled(false);
      updatePanelTab(tab);
      setPanelOpen(!close);
    };
    const closePanel = () => {
      setPanelOpen(false);
      setPreviewRef(null);
      setTeamDetailsPreview(null);
      setPreviewDiffEnabled(false);
    };
    window.addEventListener(SELECT_PROJECT_RIGHT_PANEL_TAB_EVENT, selectTab);
    window.addEventListener(CLOSE_PROJECT_RIGHT_PANEL_EVENT, closePanel);
    return () => {
      window.removeEventListener(SELECT_PROJECT_RIGHT_PANEL_TAB_EVENT, selectTab);
      window.removeEventListener(CLOSE_PROJECT_RIGHT_PANEL_EVENT, closePanel);
    };
  }, [panelOpen, panelTab, previewRef, teamDetailsPreview, updatePanelTab]);

  useEffect(() => {
    const openSessionFiles = () => {
      setPreviewRef(null);
      setTeamDetailsPreview(null);
      setPreviewDiffEnabled(false);
      updatePanelTab('session');
      setPanelOpen(true);
    };
    window.addEventListener(OPEN_PROJECT_RIGHT_PANEL_SESSION_FILES_EVENT, openSessionFiles);
    return () => window.removeEventListener(OPEN_PROJECT_RIGHT_PANEL_SESSION_FILES_EVENT, openSessionFiles);
  }, [updatePanelTab]);

  useEffect(() => {
    const openTeamDetails = (event: Event) => {
      const detail = (event as CustomEvent<OpenGameTeamDetailsEventDetail>).detail;
      setPanelOpen(true);
      setPreviewRef(null);
      setPreviewDiffEnabled(false);
      setTeamDetailsPreview({ nodeId: detail?.nodeId });
    };
    window.addEventListener(OPEN_GAME_TEAM_DETAILS_EVENT, openTeamDetails);
    return () =>
      window.removeEventListener(OPEN_GAME_TEAM_DETAILS_EVENT, openTeamDetails);
  }, []);

  useEffect(() => {
    const openFilePreview = (event: Event) => {
      if (!projectRightPanelVisible()) return;
      const detail =
        (event as CustomEvent<OpenProjectRightPanelFilePreviewEventDetail>)
          .detail;
      if (!detail?.ref) return;

      event.preventDefault();
      if (detail.lock) setPanelLocked(true);
      setPinnedPreviewPath(detail.lock ? detail.ref.path : null);
      setPanelOpen(true);
      setTeamDetailsPreview(null);
      setPreviewCwd(detail.cwd || undefined);
      setPreviewDiffEnabled(true);
      setPreviewRef(detail.ref);
    };
    window.addEventListener(
      OPEN_PROJECT_RIGHT_PANEL_FILE_PREVIEW_EVENT,
      openFilePreview,
    );
    return () =>
      window.removeEventListener(
        OPEN_PROJECT_RIGHT_PANEL_FILE_PREVIEW_EVENT,
        openFilePreview,
      );
  }, []);

  const openSessionFile = useCallback(
    (entry: SessionFileEntry) => {
      setTeamDetailsPreview(null);
      setPreviewCwd(cwdForSessionPath(entry.path) || undefined);
      setPreviewDiffEnabled(true);
      setPreviewRef({ path: entry.path, basename: entry.basename });
    },
    [cwdForSessionPath],
  );

  const toggleSessionDirectory = useCallback((key: string) => {
    setCollapsedSessionDirs((prev) => {
      if (prev[key]) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [key]: true };
    });
  }, []);

  useEffect(() => {
    if (!panelOpen || !activeRootKey || !selectedRootPath) return;
    const tree = cacheRef.current[activeRootKey];
    if (tree?.rootPath === selectedRootPath && tree.directories['']) return;
    void loadDirectory(activeRootKey, selectedRootPath, '');
  }, [activeRootKey, selectedRootPath, loadDirectory, panelOpen]);

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      !activeRootKey ||
      !selectedRootPath ||
      !isRemoteWorkspacePath(selectedRootPath)
    ) {
      return;
    }
    const onRemoteFilesUpdated = (event: Event) => {
      const detail = (event as CustomEvent<RemoteWorkspaceFilesUpdatedDetail>)
        .detail;
      if (detail?.workspacePath !== selectedRootPath) return;
      void loadDirectory(activeRootKey, selectedRootPath, '', { force: true });
      if (previewDirectoryKey) {
        void loadDirectory(activeRootKey, selectedRootPath, previewDirectoryKey, {
          force: true,
        });
      }
    };
    window.addEventListener(
      REMOTE_WORKSPACE_FILES_UPDATED_EVENT,
      onRemoteFilesUpdated,
    );
    return () => {
      window.removeEventListener(
        REMOTE_WORKSPACE_FILES_UPDATED_EVENT,
        onRemoteFilesUpdated,
      );
    };
  }, [activeRootKey, loadDirectory, previewDirectoryKey, selectedRootPath]);

  useEffect(() => {
    setVisibleThumbnails({});
  }, [activeRootKey, previewDirectoryKey, viewMode]);

  useEffect(() => {
    if (viewMode !== 'preview' || !selectedRootPath) return;
    if (isRemoteWorkspacePath(selectedRootPath)) return;
    const imageEntries = previewDirectoryEntries.filter(
      (entry) => isImageEntry(entry) && visibleThumbnails[thumbnailKey(entry)],
    );
    const missing = imageEntries
      .filter((entry) => !thumbnailCache[thumbnailKey(entry)])
      .slice(0, THUMBNAIL_LOAD_BATCH_SIZE);
    if (missing.length === 0) return;

    setThumbnailCache((prev) => {
      const next = { ...prev };
      const now = Date.now();
      for (const entry of missing) {
        const key = thumbnailKey(entry);
        if (!next[key]) {
          next[key] = { status: 'loading', lastAccessed: now };
        }
      }
      return pruneThumbnailCache(next, visibleThumbnailsRef.current);
    });

    for (const entry of missing) {
      const key = thumbnailKey(entry);
      void previewLocalFile(entry.path, { cwd: selectedRootPath })
        .then((result) => {
          if (result.kind !== 'image' || !result.base64 || !result.mime) {
            throw new Error('not image');
          }
          setThumbnailCache((prev) => ({
            ...pruneThumbnailCache(
              {
                ...prev,
                [key]: {
                  status: 'ready',
                  dataUrl: `data:${result.mime};base64,${result.base64}`,
                  lastAccessed: Date.now(),
                },
              },
              visibleThumbnailsRef.current,
            ),
          }));
        })
        .catch(() => {
          setThumbnailCache((prev) => ({
            ...prev,
            [key]: { status: 'error', lastAccessed: Date.now() },
          }));
        });
    }
  }, [
    selectedRootPath,
    previewDirectoryEntries,
    thumbnailCache,
    visibleThumbnails,
    viewMode,
  ]);

  useEffect(() => {
    setThumbnailCache((prev) =>
      pruneThumbnailCache(prev, visibleThumbnailsRef.current),
    );
  }, [visibleThumbnails]);

  const updateThumbnailVisibility = useCallback(
    (key: string, visible: boolean) => {
      setVisibleThumbnails((prev) => {
        if (visible) {
          if (prev[key]) return prev;
          return { ...prev, [key]: true };
        }
        if (!prev[key]) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });

      if (visible) {
        setThumbnailCache((prev) => {
          const thumbnail = prev[key];
          if (!thumbnail) return prev;
          return {
            ...prev,
            [key]: {
              ...thumbnail,
              lastAccessed: Date.now(),
            },
          };
        });
      }
    },
    [],
  );

  const startEntryDrag = useCallback(
    (event: ReactDragEvent<HTMLElement>, entry: WorkspaceTreeEntry) => {
      setProjectFileDragData(event.dataTransfer, entry);
      updateProjectFileDragPoint(event);
      applyProjectFileDragDropEffect(event.dataTransfer);
    },
    [],
  );

  const trackEntryDrag = useCallback((event: ReactDragEvent<HTMLElement>) => {
    updateProjectFileDragPoint(event);
    applyProjectFileDragDropEffect(event.dataTransfer);
  }, []);

  const finishEntryDrag = useCallback((event: ReactDragEvent<HTMLElement>) => {
    finishProjectFileDrag(event);
  }, []);

  const openEntryContextMenu = useCallback(
    (
      event: ReactMouseEvent<HTMLElement>,
      entry: WorkspaceTreeEntry,
      options: { cwd?: string; collectP4Paths?: string[] } = {},
    ) => {
      event.preventDefault();
      event.stopPropagation();
      setContextMenu({
        ...contextMenuPosition(event),
        entry,
        cwd: options.cwd,
        collectP4Paths: options.collectP4Paths,
      });
    },
    [],
  );

  const revealContextMenuEntry = useCallback(() => {
    if (!contextMenu) return;
    const targetPath = contextMenu.entry.path;
    const cwd = contextMenu.cwd || selectedRootPath || undefined;
    setContextMenu(null);
    void openLocalPath(targetPath, {
      cwd,
      reveal: true,
    }).then((opened) => {
      if (!opened && typeof window !== 'undefined') {
        window.alert('当前环境不能打开系统文件浏览器。请使用桌面端。');
      }
    });
  }, [selectedRootPath, contextMenu]);

  const revealContextMenuEntryInEngine = useCallback(() => {
    if (!contextMenu) return;
    const targetPath = contextMenu.entry.path;
    const cwd = contextMenu.cwd || selectedRootPath;
    setContextMenu(null);
    if (!cwd) {
      if (typeof window !== 'undefined') {
        window.alert(t(locale, 'projectTree.revealInEngineUnsupported'));
      }
      return;
    }
    void engineRevealAsset(cwd, targetPath).then((result) => {
      // Only nag with a dialog when the jump did not happen; a successful
      // sync is self-evident in the editor and needs no popup.
      if (!result.ok && typeof window !== 'undefined') {
        window.alert(result.message);
      }
    });
  }, [selectedRootPath, contextMenu, locale]);

  const collectContextMenuEntryToP4PendingList = useCallback(() => {
    if (!contextMenu) return;
    const paths = contextMenu.collectP4Paths ?? [];
    const rootPath =
      contextMenu.cwd ||
      sessionChangesSnapshot?.rootPath ||
      sessionChangesRootPath ||
      undefined;
    setContextMenu(null);

    if (!rootPath || paths.length === 0) {
      if (typeof window !== 'undefined') {
        window.alert(t(locale, 'projectTree.collectToP4PendingListUnsupported'));
      }
      return;
    }

    void collectWorkspacePathsToP4PendingList(rootPath, paths)
      .then((result) => {
        if (typeof window === 'undefined') return;
        const message =
          result.openedCount > 0
            ? t(locale, 'projectTree.collectToP4PendingListDone')
                .replace('{opened}', String(result.openedCount))
                .replace('{requested}', String(result.requestedCount))
            : t(locale, 'projectTree.collectToP4PendingListEmpty');
        window.alert(message);
      })
      .catch((err) => {
        if (typeof window !== 'undefined') {
          window.alert(errorMessage(err));
        }
      });
  }, [
    contextMenu,
    locale,
    sessionChangesRootPath,
    sessionChangesSnapshot?.rootPath,
  ]);

  const toggleDirectory = useCallback(
    (entry: WorkspaceTreeEntry, options: { skipLoad?: boolean } = {}) => {
      if (!activeRootKey || !selectedRootPath) return;
      const key = directoryKey(entry.relativePath);
      const tree = cacheRef.current[activeRootKey];
      const nextExpanded = !(tree?.expanded[key] === true);

      setCache((prev) => {
        const previous = prev[activeRootKey];
        if (!previous) return prev;
        const next = {
          ...prev,
          [activeRootKey]: {
            ...previous,
            expanded: {
              ...previous.expanded,
              [key]: nextExpanded,
            },
          },
        };
        cacheRef.current = next;
        return next;
      });

      if (nextExpanded && !tree?.directories[key] && !options.skipLoad) {
        void loadDirectory(activeRootKey, selectedRootPath, key);
      }
    },
    [activeRootKey, selectedRootPath, loadDirectory],
  );

  const refreshActiveWorkspace = useCallback(() => {
    if (!activeRootKey || !selectedRootPath) return;
    setPreviewDirectories((prev) => ({
      ...prev,
      [activeRootKey]: '',
    }));
    // For remote projects, an explicit refresh should pull the repo's latest
    // commits (sync) — not just re-list the stale first-clone snapshot.
    void loadDirectory(activeRootKey, selectedRootPath, '', {
      force: true,
      sync: isRemoteWorkspacePath(selectedRootPath),
    });
  }, [activeRootKey, selectedRootPath, loadDirectory]);

  const previewProjectFile = useCallback(
    (path: string, opts?: { cwd?: string }) => {
      const cwd = opts?.cwd;
      if (cwd && isRemoteWorkspacePath(cwd)) {
        return previewRemoteWorkspaceFile(cwd, path);
      }
      return previewLocalFile(path, opts);
    },
    [],
  );

  const openPreviewDirectory = useCallback(
    (relativePath: string, options: { skipLoad?: boolean } = {}) => {
      if (!activeRootKey || !selectedRootPath) return;
      const key = directoryKey(relativePath);
      setPreviewDirectories((prev) => ({
        ...prev,
        [activeRootKey]: key,
      }));
      if (!options.skipLoad && !cacheRef.current[activeRootKey]?.directories[key]) {
        void loadDirectory(activeRootKey, selectedRootPath, key);
      }
    },
    [activeRootKey, selectedRootPath, loadDirectory],
  );

  const renderDirectory = useCallback(
    (relativePath: string, level: number): ReactNode => {
      if (!activeTree) return null;
      const key = directoryKey(relativePath);
      const directory = activeTree.directories[key];
      const renderEntries = buildRenderEntries(directory?.entries ?? []);

      if (!directory && renderEntries.length === 0) return null;
      if (
        directory?.status === 'loading' &&
        directory.entries.length === 0 &&
        renderEntries.length === 0
      ) {
        return (
          <div
            className="flex h-7 items-center gap-2 px-2 text-xs text-fg-faint"
            style={{ paddingLeft: 10 + level * 14 }}
          >
            <Loader2 size={13} className="animate-spin text-accent" />
            <span>{t(locale, 'projectTree.loading')}</span>
          </div>
        );
      }
      if (
        directory?.status === 'error' &&
        directory.entries.length === 0 &&
        renderEntries.length === 0
      ) {
        return (
          <div
            className="flex items-start gap-2 px-2 py-1.5 text-xs leading-snug text-status-error"
            style={{ paddingLeft: 10 + level * 14 }}
          >
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            <span className="break-words">{directory.message}</span>
          </div>
        );
      }

      return (
        <>
          {renderEntries.map(({ entry, virtualDeleted }) => {
            const entryKey = directoryKey(entry.relativePath);
            const expanded = activeTree.expanded[entryKey] === true;
            const isDirectory = entry.kind === 'directory';
            const iconStatusClass = isDirectory ? 'text-accent-2' : 'text-fg-faint';

            return (
              <div key={`${virtualDeleted ? 'deleted:' : ''}${entry.path}`}>
                <button
                  type="button"
                  draggable={!virtualDeleted}
                  onDragStart={(event) => {
                    if (virtualDeleted) {
                      event.preventDefault();
                      return;
                    }
                    startEntryDrag(event, entry);
                  }}
                  onDrag={trackEntryDrag}
                  onDragEnd={finishEntryDrag}
                  onContextMenu={(event) => {
                    if (virtualDeleted || remoteWorkspaceSelected) {
                      event.preventDefault();
                      return;
                    }
                    openEntryContextMenu(event, entry);
                  }}
                  onClick={() => {
                    if (isDirectory) {
                      toggleDirectory(entry, { skipLoad: virtualDeleted });
                    } else if (!virtualDeleted) {
                      setTeamDetailsPreview(null);
                      setPreviewCwd(selectedRootPath || undefined);
                      setPreviewDiffEnabled(true);
                      setPreviewRef(fileRefFromEntry(entry));
                    }
                  }}
                  title={entry.path}
                  className={
                    'group flex h-7 w-full min-w-0 items-center gap-1.5 px-2 text-left text-xs transition-colors hover:bg-panel-2 hover:text-fg ' +
                    (virtualDeleted
                      ? 'cursor-default '
                      : remoteWorkspaceSelected && !isDirectory
                        ? 'cursor-pointer '
                        : remoteWorkspaceSelected
                          ? 'cursor-default '
                          : 'cursor-grab active:cursor-grabbing ') +
                    (entry.hidden ? 'text-fg-faint ' : 'text-fg-dim ')
                  }
                  style={{ paddingLeft: 8 + level * 14 }}
                >
                  {isDirectory ? (
                    <ChevronRight
                      size={13}
                      className={
                        'shrink-0 text-fg-faint transition-transform ' +
                        (expanded ? 'rotate-90' : '')
                      }
                    />
                  ) : (
                    <span className="w-[13px] shrink-0" />
                  )}
                  <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
                    {isDirectory ? (
                      expanded ? (
                        <FolderOpen size={14} className={'shrink-0 ' + iconStatusClass} />
                      ) : (
                        <Folder size={14} className={'shrink-0 ' + iconStatusClass} />
                      )
                    ) : (
                      <File size={14} className={'shrink-0 ' + iconStatusClass} />
                    )}
                  </span>
                  <span className="min-w-0 flex-1 truncate">
                    {entry.name}
                  </span>
                </button>
                {isDirectory && expanded && renderDirectory(entry.relativePath, level + 1)}
              </div>
            );
          })}
          {directory?.status === 'ready' && directory.truncated && (
            <div
              className="px-2 py-1 text-[11px] text-fg-faint"
              style={{ paddingLeft: 10 + level * 14 }}
            >
              {t(locale, 'projectTree.truncated').replace(
                '{count}',
                String(directory.totalEntries),
              )}
            </div>
          )}
          {directory?.status === 'error' && directory.entries.length > 0 && (
            <div
              className="px-2 py-1 text-[11px] text-status-error"
              style={{ paddingLeft: 10 + level * 14 }}
            >
              {directory.message}
            </div>
          )}
        </>
      );
    },
    [
      activeTree,
      selectedRootPath,
      finishEntryDrag,
      locale,
      openEntryContextMenu,
      remoteWorkspaceSelected,
      startEntryDrag,
      toggleDirectory,
      trackEntryDrag,
    ],
  );

  const renderPreviewMode = useCallback((): ReactNode => {
    const directory = previewDirectoryState;
    const renderEntries = buildRenderEntries(directory?.entries ?? []);
    const segments = previewDirectoryKey
      ? previewDirectoryKey.split('/').filter(Boolean)
      : [];
    let breadcrumbPath = '';
    const breadcrumbs = segments.map((segment) => {
      breadcrumbPath = directoryKey(
        breadcrumbPath ? `${breadcrumbPath}/${segment}` : segment,
      );
      return { label: segment, path: breadcrumbPath };
    });

    return (
      <div className="space-y-2 px-2 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1 text-[11px] text-fg-faint">
          <button
            type="button"
            onClick={() => openPreviewDirectory('')}
            className="max-w-[7rem] truncate rounded px-1.5 py-0.5 hover:bg-panel-2 hover:text-fg"
            title={selectedRootPath}
          >
            {t(locale, 'projectTree.previewRoot')}
          </button>
          {breadcrumbs.map((crumb) => (
            <span key={crumb.path} className="flex min-w-0 items-center gap-1">
              <span>/</span>
              <button
                type="button"
                onClick={() => openPreviewDirectory(crumb.path)}
                className="max-w-[7rem] truncate rounded px-1.5 py-0.5 hover:bg-panel-2 hover:text-fg"
                title={crumb.path}
              >
                {crumb.label}
              </button>
            </span>
          ))}
          <span className="ml-auto shrink-0 rounded border border-border-soft px-1.5 py-0.5 text-[10px] text-fg-faint">
            {ENGINE_LABELS[projectEngine]}
          </span>
        </div>

        {(!directory && renderEntries.length === 0) ||
        (directory?.status === 'loading' &&
          directory.entries.length === 0 &&
          renderEntries.length === 0) ? (
          <div className="flex h-16 items-center justify-center gap-2 text-xs text-fg-faint">
            <Loader2 size={14} className="animate-spin text-accent" />
            <span>{t(locale, 'projectTree.loading')}</span>
          </div>
        ) : directory?.status === 'error' &&
          directory.entries.length === 0 &&
          renderEntries.length === 0 ? (
          <div className="flex items-start gap-2 rounded-md border border-status-error/40 bg-status-error/10 p-2 text-xs leading-snug text-status-error">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span className="break-words">{directory.message}</span>
          </div>
        ) : renderEntries.length === 0 ? (
          <div className="px-2 py-8 text-center text-xs text-fg-faint">
            {t(locale, 'projectTree.previewEmpty')}
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(92px,1fr))] gap-2">
            {renderEntries.map(({ entry, virtualDeleted }) => {
              const key = thumbnailKey(entry);
              return (
                <PreviewCard
                  key={`${virtualDeleted ? 'deleted:' : ''}${entry.path}`}
                  entry={entry}
                  engine={projectEngine}
                  thumbnailId={key}
                  draggable={!virtualDeleted}
                  thumbnail={
                    !virtualDeleted && !remoteWorkspaceSelected && isImageEntry(entry)
                      ? thumbnailCache[key]
                      : undefined
                  }
                  onVisibilityChange={updateThumbnailVisibility}
                  onDragStart={(event) => {
                    if (virtualDeleted) {
                      event.preventDefault();
                      return;
                    }
                    startEntryDrag(event, entry);
                  }}
                  onDrag={trackEntryDrag}
                  onDragEnd={finishEntryDrag}
                  onContextMenu={(event) => {
                    if (virtualDeleted || remoteWorkspaceSelected) {
                      event.preventDefault();
                      return;
                    }
                    openEntryContextMenu(event, entry);
                  }}
                  onOpen={() => {
                    if (entry.kind === 'directory') {
                      openPreviewDirectory(entry.relativePath, {
                        skipLoad: virtualDeleted,
                      });
                    } else if (
                      !virtualDeleted
                    ) {
                      setTeamDetailsPreview(null);
                      setPreviewCwd(selectedRootPath || undefined);
                      setPreviewDiffEnabled(true);
                      setPreviewRef(fileRefFromEntry(entry));
                    }
                  }}
                />
              );
            })}
          </div>
        )}

        {directory?.status === 'ready' && directory.truncated && (
          <div className="px-1 text-[11px] text-fg-faint">
            {t(locale, 'projectTree.truncated').replace(
              '{count}',
              String(directory.totalEntries),
            )}
          </div>
        )}
        {directory?.status === 'error' && directory.entries.length > 0 && (
          <div className="px-1 text-[11px] text-status-error">{directory.message}</div>
        )}
      </div>
    );
  }, [
    selectedRootPath,
    locale,
    openEntryContextMenu,
    openPreviewDirectory,
    previewDirectoryKey,
    previewDirectoryState,
    projectEngine,
    remoteWorkspaceSelected,
    finishEntryDrag,
    startEntryDrag,
    thumbnailCache,
    trackEntryDrag,
    updateThumbnailVisibility,
  ]);

  const renderSessionFiles = useCallback((): ReactNode => {
    // 只有在还没有任何文件时才显示整树加载转圈；已有内容时即便后台在静默重算
    // 也保持原列表，避免流式刷新期间右侧面板反复闪烁。
    if (sessionFilesStatus === 'loading' && sessionFiles.length === 0) {
      return (
        <div className="flex h-16 items-center justify-center gap-2 px-3 text-xs text-fg-faint">
          <Loader2 size={14} className="animate-spin text-accent" />
          <span>{t(locale, 'sessionFiles.loading')}</span>
        </div>
      );
    }

    if (sessionFiles.length === 0) {
      return (
        <div className="space-y-2 px-3 py-6 text-center">
          <History size={20} className="mx-auto text-fg-faint" />
          <p className="text-xs leading-relaxed text-fg-faint">
            {t(locale, 'sessionFiles.empty')}
          </p>
        </div>
      );
    }

    const renderNodes = (nodes: SessionFileTreeNode[], level: number): ReactNode =>
      nodes.map((node) => {
        if (node.type === 'directory') {
          const expanded = collapsedSessionDirs[node.key] !== true;
          return (
            <div key={node.key}>
              <button
                type="button"
                onClick={() => toggleSessionDirectory(node.key)}
                onContextMenu={(event) =>
                  openEntryContextMenu(
                    event,
                    {
                      name: node.name,
                      path: node.path,
                      relativePath: node.path,
                      kind: 'directory',
                      hidden: false,
                      sizeBytes: null,
                      modifiedAtMs: null,
                    },
                    {
                      cwd: cwdForSessionPath(node.path),
                      collectP4Paths: sessionFilesP4CollectEnabled
                        ? collectSessionTreeFilePaths(node)
                        : undefined,
                    },
                  )
                }
                title={node.path}
                className="group flex h-7 w-full min-w-0 items-center gap-1.5 px-2 text-left text-xs text-fg-dim transition-colors hover:bg-panel-2 hover:text-fg"
                style={{ paddingLeft: 8 + level * 14 }}
              >
                <ChevronRight
                  size={13}
                  className={
                    'shrink-0 text-fg-faint transition-transform ' +
                    (expanded ? 'rotate-90' : '')
                  }
                />
                <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                  {expanded ? (
                    <FolderOpen size={14} className="shrink-0 text-accent-2" />
                  ) : (
                    <Folder size={14} className="shrink-0 text-accent-2" />
                  )}
                </span>
                <span className="min-w-0 flex-1 truncate">{node.name}</span>
                <span className="shrink-0 font-mono text-[10px] text-fg-faint">
                  {node.fileCount}
                </span>
              </button>
              {expanded && renderNodes(node.children, level + 1)}
            </div>
          );
        }

        const entry = node.entry;
        const dragEntry: WorkspaceTreeEntry = {
          name: entry.basename,
          path: entry.path,
          relativePath: entry.path,
          kind: 'file',
          hidden: false,
          sizeBytes: null,
          modifiedAtMs: null,
        };
        const edited = entry.action === 'edited';
        const deleted = entry.changeStatus === 'deleted';
        const badgeLabel = sessionFileBadgeLabel(locale, entry);
        return (
          <button
            key={node.key}
            type="button"
            draggable
            onDragStart={(event) => startEntryDrag(event, dragEntry)}
            onDrag={trackEntryDrag}
            onDragEnd={finishEntryDrag}
            onContextMenu={(event) =>
              openEntryContextMenu(event, dragEntry, {
                cwd: cwdForSessionPath(entry.path),
                collectP4Paths: sessionFilesP4CollectEnabled
                  ? [entry.path]
                  : undefined,
              })
            }
            onClick={() => openSessionFile(entry)}
            title={entry.path}
            className={
              'group flex h-7 w-full min-w-0 cursor-grab items-center gap-1.5 px-2 text-left text-xs text-fg-dim transition-colors hover:bg-panel-2 hover:text-fg active:cursor-grabbing ' +
              (deleted ? 'opacity-80' : '')
            }
            style={{ paddingLeft: 8 + level * 14 }}
          >
            <span className="w-[13px] shrink-0" />
            <span className="flex h-4 w-4 shrink-0 items-center justify-center">
              {edited ? (
                <FilePen size={14} className="shrink-0 text-accent" />
              ) : (
                <FileText size={14} className="shrink-0 text-fg-faint" />
              )}
            </span>
            <span
              className={
                'min-w-0 flex-1 truncate font-mono text-[11px] ' +
                (deleted ? 'line-through' : '')
              }
            >
              {node.name}
            </span>
            <span
              className={
                'shrink-0 rounded border px-1.5 py-0.5 text-[10px] leading-none ' +
                sessionFileBadgeClass(entry)
              }
            >
              {badgeLabel}
            </span>
            {entry.touchCount > 1 && (
              <span className="shrink-0 font-mono text-[10px] text-fg-faint">
                {t(locale, 'sessionFiles.touchCount').replace(
                  '{count}',
                  String(entry.touchCount),
                )}
              </span>
            )}
          </button>
        );
      });

    return (
      <div className="px-2 py-2">
        <p className="px-1 text-[10px] leading-relaxed text-fg-faint">
          {t(locale, 'sessionFiles.hint')}
        </p>
        <div className="mt-1">{renderNodes(sessionFileTree, 0)}</div>
      </div>
    );
  }, [
    collapsedSessionDirs,
    cwdForSessionPath,
    locale,
    sessionFileTree,
    sessionFiles,
    sessionFilesP4CollectEnabled,
    sessionFilesStatus,
    startEntryDrag,
    trackEntryDrag,
    finishEntryDrag,
    openEntryContextMenu,
    openSessionFile,
    toggleSessionDirectory,
  ]);

  const rootLoading = rootState?.status === 'loading';
  const canRefresh = Boolean(selectedRootPath && !rootLoading);
  const projectTreeStatusTitle = selectedRootPath
    ? basename(selectedRootPath) || selectedRootPath
    : activeWorkspace?.name ?? t(locale, 'projectTree.noWorkspace');
  // Folder bar sizing: show every attached folder, but cap the visible height at
  // 3 rows (≈30px each) and scroll beyond that. The bar only renders when there
  // are 2+ folders, so a single-folder project stays compact.
  const FOLDER_ROW_HEIGHT = 30;
  const MAX_VISIBLE_FOLDERS = 3;
  const folderBarMaxHeight = FOLDER_ROW_HEIGHT * MAX_VISIBLE_FOLDERS;
  const previewPanelOpen = Boolean(previewRef || teamDetailsPreview);
  const sessionChatOverlayHost = useSessionChatOverlayHost(
    Boolean(previewRef && !teamDetailsPreview),
  );
  const closeEmbeddedPreview = () => {
    setPanelOpen(panelLocked);
    setPreviewRef(null);
    setTeamDetailsPreview(null);
    setPreviewDiffEnabled(false);
  };

  // 已打开随手聊时，侧边文件预览改用右侧浮层盖在随手聊与信息流之上，避免挤压随手聊到中间。
  if (panelOpen && previewRef && !teamDetailsPreview && sessionChatOverlayHost) {
    return createPortal(
      <aside
        ref={panelRef}
        id="ugs-project-file-panel"
        data-ugs-project-file-panel="true"
        data-ugs-file-preview-overlay="surface"
        className="absolute inset-y-0 right-0 z-40 flex h-full max-w-full flex-col border-l border-border bg-panel shadow-[-20px_0_40px_rgb(0_0_0_/_45%)]"
        style={{ width }}
      >
        <div
          onMouseDown={onResizeStart}
          title={t(locale, 'common.resizeWidth')}
          data-file-preview-ignore-outside-pointer="true"
          className="group absolute -left-1 bottom-0 top-0 z-20 flex w-2 cursor-col-resize items-center justify-center"
        >
          <div className="h-full w-0.5 bg-transparent transition-colors group-hover:bg-accent/40" />
        </div>
        <FilePreviewDrawer
          refData={previewRef}
          cwd={previewCwd}
          previewFile={previewProjectFile}
          diffEnabled={
            previewDiffEnabled &&
            Boolean(previewCwd && !isRemoteWorkspacePath(previewCwd))
          }
          canOpenExternally={!previewCwd || !isRemoteWorkspacePath(previewCwd)}
          variant="embedded"
          dismissOnOutsideInteraction={!previewPinned}
          onClose={closeEmbeddedPreview}
        />
      </aside>,
      sessionChatOverlayHost,
    );
  }

  if (!panelOpen) return null;

  const isReviewTabActive = panelTab === 'review' && !previewPanelOpen;
  const activePanelWidth = isReviewTabActive ? reviewWidth : width;
  const activeResizeStart = isReviewTabActive ? onReviewResizeStart : onResizeStart;

  return (
    <>
      <aside
        ref={panelRef}
        id="ugs-project-file-panel"
        data-ugs-project-file-panel="true"
        data-ugs-project-panel-tab={panelTab}
        className="relative flex h-full shrink-0 flex-col border-l border-border bg-panel"
        style={{ width: activePanelWidth }}
      >
        <div
          onMouseDown={activeResizeStart}
          title={t(locale, 'common.resizeWidth')}
          data-file-preview-ignore-outside-pointer="true"
          className="group absolute -left-1 bottom-0 top-0 z-20 flex w-2 cursor-col-resize items-center justify-center"
        >
          <div className="h-full w-0.5 bg-transparent transition-colors group-hover:bg-accent/40" />
        </div>

        {previewPanelOpen ? (
          <FilePreviewDrawer
            refData={teamDetailsPreview ? null : previewRef}
            customContent={
              teamDetailsPreview
                ? {
                    label: '岗位视角和 Skill',
                    path: '专家视角库 / 岗位视角与 Skill',
                    children: (
                      <GameTeamPanel
                        mode="details"
                        selectedNodeId={teamDetailsPreview.nodeId ?? null}
                      />
                    ),
                  }
                : null
            }
            cwd={previewCwd}
            previewFile={previewProjectFile}
            diffEnabled={
              previewDiffEnabled &&
              Boolean(previewCwd && !isRemoteWorkspacePath(previewCwd))
            }
            canOpenExternally={!previewCwd || !isRemoteWorkspacePath(previewCwd)}
            variant="embedded"
            dismissOnOutsideInteraction={!previewPinned}
            onClose={closeEmbeddedPreview}
          />
        ) : (
          <>
        <header className="shrink-0 border-b border-border-soft px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <button type="button" onClick={() => setPanelOpen(false)}
              aria-label={locale === 'zh-CN' ? '收起文件面板' : 'Close file panel'}
              title={locale === 'zh-CN' ? '收起文件面板' : 'Close file panel'}
              className="ugs-control flex h-7 w-7 shrink-0 items-center justify-center rounded text-fg-faint hover:bg-border-soft hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
              <X size={14} />
            </button>
            <button
              type="button"
              onClick={() => setPanelLocked((locked) => !locked)}
              aria-pressed={panelLocked}
              aria-label={locale === 'zh-CN'
                ? (panelLocked ? '解锁文件面板' : '锁定文件面板')
                : (panelLocked ? 'Unlock file panel' : 'Lock file panel')}
              title={locale === 'zh-CN'
                ? (panelLocked ? '已锁定，点击恢复自动隐藏' : '锁定后保持显示，不再自动隐藏')
                : (panelLocked ? 'Locked. Click to restore auto-hide' : 'Lock to keep the file panel visible')}
              className={'ugs-control flex h-7 w-7 shrink-0 items-center justify-center rounded hover:bg-border-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ' +
                (panelLocked ? 'bg-accent/10 text-accent' : 'text-fg-faint hover:text-fg')}
            >
              {panelLocked ? <Lock size={14} /> : <LockOpen size={14} />}
            </button>
            <div
              role="tablist"
              aria-label="右侧项目面板"
              className="flex min-w-0 flex-1 gap-0.5 rounded-md bg-panel-2/40 p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={panelTab === 'files'}
                onClick={() => updatePanelTab('files')}
                title={t(locale, 'projectTree.title')}
                className={
                  'flex h-7 min-w-0 flex-1 items-center justify-center gap-1.5 rounded px-2 text-xs transition-colors hover:text-fg ' +
                  (panelTab === 'files' ? 'bg-panel-2 text-fg' : 'text-fg-faint')
                }
              >
                <FolderOpen size={13} className="shrink-0 text-accent-2" />
                <span className="truncate">{t(locale, 'projectTree.title')}</span>
              </button>
              {/* 「会话文件」tab：只展示当前会话里 AI 修改过的文件；新增/修改/删除
                  来自已持久化的会话改动缓存，不在面板渲染时发起 VCS 扫描。 */}
              <button
                type="button"
                role="tab"
                aria-selected={panelTab === 'session'}
                onClick={() => updatePanelTab('session')}
                title={t(locale, 'sessionFiles.tab')}
                className={
                  'flex h-7 min-w-0 flex-1 items-center justify-center gap-1.5 rounded px-2 text-xs transition-colors hover:text-fg ' +
                  (panelTab === 'session' ? 'bg-panel-2 text-fg' : 'text-fg-faint')
                }
              >
                <History size={13} className="shrink-0 text-accent" />
                <span className="truncate">{t(locale, 'sessionFiles.tab')}</span>
                {sessionFiles.length > 0 && (
                  <span className="shrink-0 rounded bg-accent/15 px-1 font-mono text-[10px] text-accent">
                    {sessionFiles.length}
                  </span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={panelTab === 'review'}
                onClick={() => updatePanelTab('review')}
                title={t(locale, 'review.title')}
                className={
                  'flex h-7 min-w-0 flex-1 items-center justify-center gap-1.5 rounded px-2 text-xs transition-colors hover:text-fg ' +
                  (panelTab === 'review' ? 'bg-panel-2 text-fg' : 'text-fg-faint')
                }
              >
                <FileDiff size={13} className="shrink-0 text-accent" />
                <span className="truncate">{t(locale, 'review.tab')}</span>
              </button>
            </div>
            {panelTab === 'files' && (
              <div className="ml-auto flex shrink-0 gap-0.5 rounded-md bg-panel-2/40 p-0.5">
                <button
                  type="button"
                  aria-pressed={viewMode === 'tree'}
                  title={t(locale, 'projectTree.treeMode')}
                  onClick={() => updateViewMode('tree')}
                  className={
                    'flex h-6 w-6 items-center justify-center rounded text-fg-faint transition-colors hover:text-fg ' +
                    (viewMode === 'tree' ? 'bg-panel-2 text-fg' : '')
                  }
                >
                  <List size={13} />
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === 'preview'}
                  title={t(locale, 'projectTree.previewMode')}
                  onClick={() => updateViewMode('preview')}
                  className={
                    'flex h-6 w-6 items-center justify-center rounded text-fg-faint transition-colors hover:text-fg ' +
                    (viewMode === 'preview' ? 'bg-panel-2 text-fg' : '')
                  }
                >
                  <LayoutGrid size={13} />
                </button>
              </div>
            )}
          </div>
          <div
            className="mt-1 truncate font-mono text-[10px] text-fg-faint"
            title={
              panelTab === 'session'
                ? t(locale, 'sessionFiles.title')
                : selectedRootPath
            }
          >
            {panelTab === 'session'
              ? sessionFileCountLine(
                  locale,
                  sessionFiles.length,
                  sessionFileChangeCounts,
                )
              : projectTreeStatusTitle}
          </div>
        </header>

        {/* 工作区文件夹条：展示当前会话挂载的多个文件夹（在“项目设置 → 概览”中配置，
            新建对话自动继承）。仅 2 个及以上文件夹时显示；高度随数量增长，但最多显示
            3 个，超出可滚动。点击切换当前浏览的文件夹根。 */}
        {(panelTab === 'files' || panelTab === 'review') && rootFolders.length > 1 && (
          <div
            className="shrink-0 overflow-y-auto border-b border-border-soft px-1.5 py-1"
            style={{ maxHeight: folderBarMaxHeight }}
          >
            {rootFolders.map((path) => {
              const key = workspacePathKey(path);
              const active = key === activeRootKey;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSelectedRootKey(key)}
                  title={path}
                  className={
                    'flex h-[28px] w-full min-w-0 items-center gap-1.5 rounded px-2 text-left text-xs transition-colors ' +
                    (active
                      ? 'bg-panel-2 text-fg'
                      : 'text-fg-dim hover:bg-panel-2/60 hover:text-fg')
                  }
                >
                  {active ? (
                    <FolderOpen size={13} className="shrink-0 text-accent-2" />
                  ) : (
                    <Folder size={13} className="shrink-0 text-fg-faint" />
                  )}
                  <span className="min-w-0 flex-1 truncate">
                    {basename(path) || path}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {panelTab === 'review' ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <WorkspaceReviewPane
              rootPath={selectedRootPath}
              locale={locale}
              panelWidth={activePanelWidth}
              onOpenFilePreview={(ref, cwd) => {
                setTeamDetailsPreview(null);
                setPreviewCwd(cwd);
                setPreviewDiffEnabled(true);
                setPreviewRef(ref);
              }}
            />
          </div>
        ) : (
          <div
            ref={fileScrollRef}
            className={
              'min-h-0 flex-1 ' +
              'overflow-auto py-1 ugs-autohide-scroll'
            }
          >
            {panelTab === 'session' ? (
              renderSessionFiles()
            ) : !selectedRootPath ? (
              <div className="px-3 py-4 text-sm leading-relaxed text-fg-faint">
                {t(locale, 'projectTree.empty')}
              </div>
            ) : viewMode === 'preview' ? (
              renderPreviewMode()
            ) : (
              renderDirectory('', 0)
            )}
          </div>
        )}
        {/* 「会话文件」tab 的列表随消息流实时更新，无需手动刷新按钮；仅文件树 tab
            提供刷新（重新列目录）。 */}
        {panelTab === 'files' && (
          <div className="shrink-0 border-t border-border-soft p-2">
            <button
              type="button"
              disabled={!canRefresh}
              onClick={refreshActiveWorkspace}
              title={t(locale, 'projectTree.refresh')}
              className="flex h-8 w-full items-center justify-center gap-2 rounded-md border border-border bg-panel-2 px-2 text-sm text-fg-dim transition-colors hover:border-accent hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw
                size={14}
                className={rootLoading ? 'animate-spin text-accent' : 'text-fg-faint'}
              />
              <span>
                {rootLoading
                  ? t(locale, 'projectTree.refreshing')
                  : t(locale, 'projectTree.refresh')}
              </span>
            </button>
          </div>
        )}
          </>
        )}
      </aside>

      {contextMenu && (
        <ProjectEntryContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          revealLabel={t(locale, 'projectTree.revealInExplorer')}
          engineLabel={t(locale, 'projectTree.revealInEngine')}
          collectToP4Label={t(locale, 'projectTree.collectToP4PendingList')}
          showEngineItem={
            contextMenu.entry.kind === 'file' && projectEngine !== 'generic'
          }
          showCollectToP4Item={Boolean(contextMenu.collectP4Paths?.length)}
          onReveal={revealContextMenuEntry}
          onRevealInEngine={revealContextMenuEntryInEngine}
          onCollectToP4PendingList={collectContextMenuEntryToP4PendingList}
        />
      )}

    </>
  );
}
