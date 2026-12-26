import { create } from 'zustand';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import {
  cancelWorkspaceVcsStatusScan,
  previewLocalFile,
  readWorkspaceVcsStatusCached,
  scanWorkspaceVcsStatus,
  tauriAvailable,
  workspaceFileDiff,
  type WorkspaceChangeFile,
  type WorkspaceChanges,
  type WorkspaceVcsScanProgress,
} from '@/lib/tauri';
import { workspacePathKey } from '@/lib/workspaceHistory';

/** Default auto-refresh cooldown per project: 30 minutes to avoid overloading P4/SVN servers. */
export const REVIEW_AUTO_REFRESH_INTERVAL_MS = 30 * 60 * 1000;
export const REVIEW_CACHE_KEY = 'review-vcs-v1';
const REVIEW_TIMESTAMPS_STORAGE_KEY = 'ultragamestudio.reviewLastRefreshByProject.v1';
/** VCS 元数据、引擎临时/缓存/生成目录（与后端 VCS_STATUS_EXCLUDED_DIRS 保持一致）。 */
export const REVIEW_EXCLUDED_DIRS = [
  '.ultragamestudio', '.git', '.svn', '.hg', '.vs', '.godot',
  'binaries', 'deriveddatacache', 'intermediate', 'saved', 'stagedbuilds',
  'library', 'temp', 'obj', 'logs', 'usersettings', 'memorycaptures',
];

const REVIEW_GENERATED_FILE_SUFFIXES = ['.generated.h', '.generated.hpp', '.gen.cpp'];

export const REVIEW_FILE_TYPES = ['code', 'shader', 'config', 'image', 'binary', 'other'] as const;
export type ReviewFileType = (typeof REVIEW_FILE_TYPES)[number];
export const DEFAULT_REVIEW_FILE_TYPES: readonly ReviewFileType[] = ['code', 'shader'];

const REVIEW_FILE_EXTENSIONS: Record<Exclude<ReviewFileType, 'other'>, readonly string[]> = {
  shader: [
    'hlsl', 'hlsli', 'usf', 'ush', 'glsl', 'vert', 'frag', 'geom', 'tesc', 'tese',
    'comp', 'wgsl', 'metal', 'shader', 'compute', 'cg', 'cginc', 'slang', 'spv',
    'shadergraph', 'shadersubgraph',
  ],
  config: [
    'json', 'jsonc', 'xml', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'config',
    'env', 'properties', 'props', 'targets', 'sln', 'vcxproj', 'uproject', 'uplugin',
    'editorconfig', 'gitignore', 'gitattributes', 'dockerignore',
  ],
  image: [
    'png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg', 'ico', 'tif', 'tiff', 'tga',
    'psd', 'exr', 'hdr', 'dds',
  ],
  code: [
    'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts', 'rs', 'py', 'cpp', 'cc',
    'cxx', 'c', 'h', 'hh', 'hpp', 'hxx', 'cs', 'java', 'kt', 'kts', 'swift', 'go',
    'rb', 'php', 'lua', 'sql', 'css', 'scss', 'sass', 'less', 'html', 'htm', 'vue',
    'svelte', 'sh', 'bash', 'zsh', 'ps1', 'psm1', 'bat', 'cmd',
  ],
  binary: [
    'dll', 'exe', 'pdb', 'so', 'dylib', 'a', 'lib', 'o', 'obj', 'bin', 'dat', 'uasset',
    'umap', 'ubulk', 'uexp', 'uptnl', 'pak', 'utoc', 'ucas', 'fbx', 'blend', 'wav',
    'mp3', 'ogg', 'flac', 'mp4', 'mov', 'avi', 'webm', 'zip', '7z', 'rar', 'gz', 'pdf',
    'woff', 'woff2', 'ttf', 'otf',
  ],
};

export function classifyReviewFile(
  file: Pick<WorkspaceChangeFile, 'path' | 'binary'>,
): ReviewFileType {
  const name = file.path.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? '';
  const extension = name.includes('.') ? name.split('.').pop() ?? '' : name;
  for (const type of ['shader', 'config', 'image', 'code', 'binary'] as const) {
    if (REVIEW_FILE_EXTENSIONS[type].includes(extension)) return type;
  }
  return file.binary ? 'binary' : 'other';
}

export function isReviewIgnoredPath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/');
  if (
    normalized
      .split('/')
      .some((segment) => REVIEW_EXCLUDED_DIRS.includes(segment.toLowerCase()))
  ) {
    return true;
  }
  const name = normalized.split('/').pop()?.toLowerCase() ?? '';
  return REVIEW_GENERATED_FILE_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

export function filterReviewFiles(files: WorkspaceChangeFile[]): WorkspaceChangeFile[] {
  return files.filter(
    (file) =>
      !isReviewIgnoredPath(file.path) &&
      !(file.oldPath && isReviewIgnoredPath(file.oldPath)),
  );
}

export type ReviewFileDiffEntry = {
  status: 'loading' | 'ready' | 'error';
  diff: WorkspaceChangeFile | null;
  text: string | null;
  binary: boolean;
  truncated: boolean;
  error?: string;
};

export interface ProjectReviewState {
  rootPath: string;
  status: 'idle' | 'scanning' | 'ready' | 'error';
  source: string;
  files: WorkspaceChangeFile[];
  truncated: boolean;
  lastRefreshedAtMs: number | null;
  error: string | null;
  scanProgress: { scannedSpecs: number; foundItems: number } | null;
  cacheHydrated: boolean;
  fileDiffs: Record<string, ReviewFileDiffEntry>;
}

export interface ProjectReviewSummary {
  fileCount: number;
  addedLines: number;
  removedLines: number;
  hasLineStats: boolean;
}

function createEmptyProjectReview(rootPath: string): ProjectReviewState {
  return {
    rootPath,
    status: 'idle',
    source: 'none',
    files: [],
    truncated: false,
    lastRefreshedAtMs: readStoredRefreshTimestamp(rootPath),
    error: null,
    scanProgress: null,
    cacheHydrated: false,
    fileDiffs: {},
  };
}

function readTimestampMap(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(REVIEW_TIMESTAMPS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        out[key] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeTimestampMap(map: Record<string, number>): void {
  if (typeof window === 'undefined') return;
  try {
    // Keep at most 120 most recent projects in localStorage.
    const entries = Object.entries(map)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 120);
    window.localStorage.setItem(
      REVIEW_TIMESTAMPS_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(entries)),
    );
  } catch {
    // Ignore storage quota errors.
  }
}

export function readStoredRefreshTimestamp(rootPath: string): number | null {
  const key = workspacePathKey(rootPath);
  if (!key) return null;
  const map = readTimestampMap();
  const value = map[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function writeStoredRefreshTimestamp(rootPath: string, timestampMs: number): void {
  const key = workspacePathKey(rootPath);
  if (!key || !Number.isFinite(timestampMs) || timestampMs <= 0) return;
  const map = readTimestampMap();
  map[key] = timestampMs;
  writeTimestampMap(map);
}

export function shouldAutoRefreshProjectReview(
  lastRefreshedAtMs: number | null,
  nowMs: number = Date.now(),
  intervalMs: number = REVIEW_AUTO_REFRESH_INTERVAL_MS,
): boolean {
  if (lastRefreshedAtMs === null || !Number.isFinite(lastRefreshedAtMs)) {
    return true;
  }
  return nowMs - lastRefreshedAtMs >= intervalMs;
}

export function nextAutoRefreshDelayMs(
  lastRefreshedAtMs: number | null,
  nowMs: number = Date.now(),
  intervalMs: number = REVIEW_AUTO_REFRESH_INTERVAL_MS,
): number {
  if (lastRefreshedAtMs === null || !Number.isFinite(lastRefreshedAtMs)) {
    return 0;
  }
  return Math.max(0, lastRefreshedAtMs + intervalMs - nowMs);
}

export function countDiffLines(diff: WorkspaceChangeFile | null): {
  added: number;
  removed: number;
} {
  if (!diff) return { added: 0, removed: 0 };
  if (typeof diff.addedLines === 'number' || typeof diff.removedLines === 'number') {
    return {
      added: diff.addedLines ?? 0,
      removed: diff.removedLines ?? 0,
    };
  }
  let added = 0;
  let removed = 0;
  for (const line of diff.lines) {
    if (line.kind === 'added' || line.kind === 'replacedAdded') added += 1;
    else if (line.kind === 'deleted' || line.kind === 'replacedDeleted') removed += 1;
  }
  return { added, removed };
}

export function summarizeProjectReview(
  state: ProjectReviewState | null | undefined,
): ProjectReviewSummary {
  if (!state || state.files.length === 0) {
    return { fileCount: 0, addedLines: 0, removedLines: 0, hasLineStats: false };
  }
  let addedLines = 0;
  let removedLines = 0;
  let hasLineStats = false;
  for (const file of state.files) {
    if (typeof file.addedLines === 'number' || typeof file.removedLines === 'number') {
      addedLines += file.addedLines ?? 0;
      removedLines += file.removedLines ?? 0;
      hasLineStats = true;
    }
  }
  return {
    fileCount: state.files.length,
    addedLines,
    removedLines,
    hasLineStats,
  };
}

interface WorkspaceReviewStore {
  byProject: Record<string, ProjectReviewState>;
  hydrateCache: (rootPath: string) => Promise<ProjectReviewState | null>;
  refreshProject: (rootPath: string, options?: { force?: boolean }) => Promise<boolean>;
  cancelRefresh: (rootPath: string) => Promise<void>;
  loadFileDiff: (
    rootPath: string,
    file: WorkspaceChangeFile,
    options?: { force?: boolean },
  ) => Promise<void>;
  applySnapshot: (rootPath: string, snapshot: WorkspaceChanges) => void;
  _handleProgress: (progress: WorkspaceVcsScanProgress) => void;
}

let progressListenerPromise: Promise<UnlistenFn | null> | null = null;

function ensureVcsProgressListener(): void {
  if (!tauriAvailable() || progressListenerPromise) return;
  progressListenerPromise = listen<WorkspaceVcsScanProgress>(
    'workspace-vcs-scan-progress',
    ({ payload }) => {
      if (!payload?.rootPath) return;
      useWorkspaceReviewStore.getState()._handleProgress(payload);
    },
  ).catch(() => {
    progressListenerPromise = null;
    return null;
  });
}

function joinRootAndRelativePath(rootPath: string, relativePath: string): string {
  const cleanRoot = rootPath.replace(/[\\/]+$/, '');
  const cleanRel = relativePath.replace(/^[\\/]+/, '');
  if (!cleanRoot) return cleanRel;
  const sep = cleanRoot.includes('\\') ? '\\' : '/';
  return `${cleanRoot}${sep}${cleanRel.replace(/[\\/]+/g, sep)}`;
}

export const useWorkspaceReviewStore = create<WorkspaceReviewStore>((set, get) => ({
  byProject: {},

  applySnapshot(rootPath: string, snapshot: WorkspaceChanges) {
    const key = workspacePathKey(rootPath);
    if (!key) return;
    const generatedAtMs =
      typeof snapshot.generatedAtMs === 'number' && snapshot.generatedAtMs > 0
        ? snapshot.generatedAtMs
        : Date.now();
    writeStoredRefreshTimestamp(rootPath, generatedAtMs);
    set((state) => ({
      byProject: {
        ...state.byProject,
        [key]: {
          rootPath,
          status: 'ready',
          source: snapshot.source ?? 'none',
          files: filterReviewFiles(snapshot.files ?? []),
          truncated: Boolean(snapshot.truncated),
          lastRefreshedAtMs: generatedAtMs,
          error: null,
          scanProgress: null,
          cacheHydrated: true,
          fileDiffs: {},
        },
      },
    }));
  },

  async hydrateCache(rootPath: string) {
    const key = workspacePathKey(rootPath);
    if (!key) return null;
    const existing = get().byProject[key];
    if (existing?.cacheHydrated) return existing;

    const storedTs = readStoredRefreshTimestamp(rootPath);
    if (!tauriAvailable()) {
      const next = existing ?? {
        ...createEmptyProjectReview(rootPath),
        lastRefreshedAtMs: storedTs,
        cacheHydrated: true,
      };
      set((state) => ({
        byProject: {
          ...state.byProject,
          [key]: { ...next, cacheHydrated: true },
        },
      }));
      return next;
    }

    try {
      const cached = await readWorkspaceVcsStatusCached(rootPath, REVIEW_CACHE_KEY);
      const cachedTs =
        cached && typeof cached.generatedAtMs === 'number' && cached.generatedAtMs > 0
          ? cached.generatedAtMs
          : null;
      const effectiveTs =
        cachedTs !== null && storedTs !== null
          ? Math.max(cachedTs, storedTs)
          : (cachedTs ?? storedTs);
      if (effectiveTs !== null) {
        writeStoredRefreshTimestamp(rootPath, effectiveTs);
      }

      const current = get().byProject[key];
      // Do not clobber an active scan or newer result.
      if (current?.status === 'scanning') {
        set((state) => ({
          byProject: {
            ...state.byProject,
            [key]: { ...current, cacheHydrated: true },
          },
        }));
        return current;
      }

      const next: ProjectReviewState = cached
        ? {
            rootPath,
            status: 'ready',
            source: cached.source ?? 'none',
            files: filterReviewFiles(cached.files ?? []),
            truncated: Boolean(cached.truncated),
            lastRefreshedAtMs: effectiveTs,
            error: null,
            scanProgress: null,
            cacheHydrated: true,
            fileDiffs: current?.fileDiffs ?? {},
          }
        : {
            ...(current ?? createEmptyProjectReview(rootPath)),
            lastRefreshedAtMs: effectiveTs,
            cacheHydrated: true,
          };

      set((state) => ({
        byProject: {
          ...state.byProject,
          [key]: next,
        },
      }));
      return next;
    } catch {
      const fallback = existing ?? createEmptyProjectReview(rootPath);
      set((state) => ({
        byProject: {
          ...state.byProject,
          [key]: { ...fallback, cacheHydrated: true },
        },
      }));
      return fallback;
    }
  },

  async refreshProject(rootPath: string, options?: { force?: boolean }) {
    const key = workspacePathKey(rootPath);
    if (!key) return false;
    const force = Boolean(options?.force);

    // Ensure disk cache timestamp is loaded first so we never re-scan within 30min after app restart.
    const hydrated = await get().hydrateCache(rootPath);
    const current = get().byProject[key] ?? hydrated ?? createEmptyProjectReview(rootPath);

    if (current.status === 'scanning') {
      return false;
    }
    if (!force && !shouldAutoRefreshProjectReview(current.lastRefreshedAtMs)) {
      return false;
    }
    if (!tauriAvailable()) {
      const now = Date.now();
      writeStoredRefreshTimestamp(rootPath, now);
      set((state) => ({
        byProject: {
          ...state.byProject,
          [key]: {
            ...current,
            status: 'ready',
            lastRefreshedAtMs: now,
            error: null,
            scanProgress: null,
            cacheHydrated: true,
          },
        },
      }));
      return true;
    }

    ensureVcsProgressListener();
    set((state) => ({
      byProject: {
        ...state.byProject,
        [key]: {
          ...current,
          status: 'scanning',
          error: null,
          scanProgress: { scannedSpecs: 0, foundItems: 0 },
          cacheHydrated: true,
        },
      },
    }));

    try {
      await scanWorkspaceVcsStatus(rootPath, REVIEW_CACHE_KEY);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set((state) => {
        const latest = state.byProject[key] ?? current;
        return {
          byProject: {
            ...state.byProject,
            [key]: {
              ...latest,
              status: 'error',
              error: message,
              scanProgress: null,
            },
          },
        };
      });
      return false;
    }
  },

  async cancelRefresh(rootPath: string) {
    const key = workspacePathKey(rootPath);
    if (!key) return;
    if (tauriAvailable()) {
      await cancelWorkspaceVcsStatusScan(rootPath).catch(() => undefined);
    }
    set((state) => {
      const current = state.byProject[key];
      if (!current || current.status !== 'scanning') return state;
      return {
        byProject: {
          ...state.byProject,
          [key]: {
            ...current,
            status: current.lastRefreshedAtMs ? 'ready' : 'idle',
            scanProgress: null,
          },
        },
      };
    });
  },

  async loadFileDiff(
    rootPath: string,
    file: WorkspaceChangeFile,
    options?: { force?: boolean },
  ) {
    const key = workspacePathKey(rootPath);
    if (!key || !file.path) return;
    const force = Boolean(options?.force);
    const currentProject = get().byProject[key] ?? createEmptyProjectReview(rootPath);
    const existingDiff = currentProject.fileDiffs[file.path];
    if (!force && (existingDiff?.status === 'loading' || existingDiff?.status === 'ready')) {
      return;
    }

    set((state) => {
      const proj = state.byProject[key] ?? createEmptyProjectReview(rootPath);
      return {
        byProject: {
          ...state.byProject,
          [key]: {
            ...proj,
            fileDiffs: {
              ...proj.fileDiffs,
              [file.path]: {
                status: 'loading',
                diff: existingDiff?.diff ?? null,
                text: existingDiff?.text ?? null,
                binary: file.binary,
                truncated: false,
              },
            },
          },
        },
      };
    });

    if (!tauriAvailable()) {
      set((state) => {
        const proj = state.byProject[key] ?? createEmptyProjectReview(rootPath);
        return {
          byProject: {
            ...state.byProject,
            [key]: {
              ...proj,
              fileDiffs: {
                ...proj.fileDiffs,
                [file.path]: {
                  status: 'ready',
                  diff: file.lines.length > 0 ? file : null,
                  text: null,
                  binary: file.binary,
                  truncated: file.truncated,
                },
              },
            },
          },
        };
      });
      return;
    }

    try {
      const diffPromise = workspaceFileDiff(rootPath, file.path);
      const previewPromise =
        file.status === 'deleted' || file.binary
          ? Promise.resolve(null)
          : previewLocalFile(joinRootAndRelativePath(rootPath, file.path)).catch(() => null);

      const [diff, preview] = await Promise.all([diffPromise, previewPromise]);
      const isBinary = Boolean(diff?.binary || file.binary || preview?.kind === 'binary');
      const text = preview?.kind === 'text' ? (preview.text ?? '') : null;
      const truncated = Boolean(diff?.truncated || preview?.truncated);
      const counts = !isBinary && diff ? countDiffLines(diff) : null;

      set((state) => {
        const proj = state.byProject[key];
        if (!proj) return state;
        const nextFiles = counts
          ? proj.files.map((item) =>
              item.path === file.path
                ? {
                    ...item,
                    binary: isBinary,
                    addedLines: counts.added,
                    removedLines: counts.removed,
                  }
                : item,
            )
          : proj.files;
        return {
          byProject: {
            ...state.byProject,
            [key]: {
              ...proj,
              files: nextFiles,
              fileDiffs: {
                ...proj.fileDiffs,
                [file.path]: {
                  status: 'ready',
                  diff,
                  text,
                  binary: isBinary,
                  truncated,
                },
              },
            },
          },
        };
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set((state) => {
        const proj = state.byProject[key];
        if (!proj) return state;
        return {
          byProject: {
            ...state.byProject,
            [key]: {
              ...proj,
              fileDiffs: {
                ...proj.fileDiffs,
                [file.path]: {
                  status: 'error',
                  diff: null,
                  text: null,
                  binary: file.binary,
                  truncated: false,
                  error: message,
                },
              },
            },
          },
        };
      });
    }
  },

  _handleProgress(progress: WorkspaceVcsScanProgress) {
    const key = workspacePathKey(progress.rootPath);
    if (!key) return;

    if (progress.phase === 'scanning') {
      set((state) => {
        const proj = state.byProject[key];
        if (!proj) return state;
        return {
          byProject: {
            ...state.byProject,
            [key]: {
              ...proj,
              status: 'scanning',
              scanProgress: {
                scannedSpecs: progress.scannedSpecs,
                foundItems: progress.foundItems,
              },
            },
          },
        };
      });
      return;
    }

    if (progress.phase === 'error') {
      set((state) => {
        const proj = state.byProject[key];
        if (!proj) return state;
        return {
          byProject: {
            ...state.byProject,
            [key]: {
              ...proj,
              status: 'error',
              error: progress.message || 'VCS 状态扫描失败',
              scanProgress: null,
            },
          },
        };
      });
      return;
    }

    if (progress.phase === 'done') {
      const rootPath = get().byProject[key]?.rootPath ?? progress.rootPath;
      void readWorkspaceVcsStatusCached(rootPath, REVIEW_CACHE_KEY)
        .then((cached) => {
          const now = cached?.generatedAtMs || Date.now();
          writeStoredRefreshTimestamp(rootPath, now);
          set((state) => {
            const proj = state.byProject[key] ?? createEmptyProjectReview(rootPath);
            return {
              byProject: {
                ...state.byProject,
                [key]: {
                  ...proj,
                  rootPath,
                  status: 'ready',
                  source: cached?.source ?? proj.source,
                  files: filterReviewFiles(cached?.files ?? []),
                  truncated: Boolean(cached?.truncated ?? progress.truncated),
                  lastRefreshedAtMs: now,
                  error: null,
                  scanProgress: null,
                  cacheHydrated: true,
                  fileDiffs: {},
                },
              },
            };
          });
        })
        .catch(() => {
          const now = Date.now();
          writeStoredRefreshTimestamp(rootPath, now);
          set((state) => {
            const proj = state.byProject[key];
            if (!proj) return state;
            return {
              byProject: {
                ...state.byProject,
                [key]: {
                  ...proj,
                  status: 'ready',
                  lastRefreshedAtMs: now,
                  scanProgress: null,
                },
              },
            };
          });
        });
    }
  },
}));
